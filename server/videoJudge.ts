/**
 * Gemini video judge — R10 of the media-video policy
 * (specs/tech-architecture/media-video-policy.md §3C, story e11s03).
 *
 * Judges the top-K YouTube hunt candidates once per adapter search (D6) and
 * mirrors aiCurator's contracts: injectable AiGenerateAdapter, bounded
 * retries, deterministic fallback, never throws. Drop rule (D3): a candidate
 * is dropped ONLY on `relevant === false` or `likelyAiGenerated === true`;
 * `productionQuality` is recorded in the log and never gates.
 *
 * Quota posture (D5): shares aiCurator's cooldown — a 429 here pauses text
 * curation and the judge together (same API key, same quota).
 */

import type { AiGenerateAdapter } from './aiCurator.js';
import { getAiCurationModel, isAiCurationInCooldown, openAiCurationCooldown } from './aiCurator.js';

export interface VideoJudgeVerdict {
  index: number;
  relevant?: boolean;
  productionQuality?: number;
  likelyAiGenerated?: boolean;
  rejectReason?: string;
}

export interface VideoJudgeCandidate {
  title?: string;
  description?: string;
}

export interface VideoJudgeResult<T> {
  candidates: T[];
  /** Present when the judge did not run or produced no usable verdicts. */
  fallbackReason?: string;
}

export interface VideoJudgeOptions {
  /** Topic title the candidate videos must directly depict. */
  topicTitle?: string;
  /** Short article/slide context for disambiguating tangential matches. */
  topicSummary?: string;
  /** Test seam: injected adapter (same contract as aiCurator's). */
  adapter?: AiGenerateAdapter;
  maxRetries?: number;
  backoffMs?: number;
  quotaCooldownMs?: number;
  /** Judged window K (D6, default 5). */
  judgeWindow?: number;
}

const JUDGE_SYSTEM_INSTRUCTION = [
  'You vet candidate videos for a mobile trivia deck about a specific topic.',
  'For each candidate, judge whether it directly depicts the given topic and is worth showing.',
  'Reject (relevant=false) when the video is: an off-topic or merely tangentially related match',
  '(for example, a chemistry demo of spontaneous combustion for a topic about spontaneous human',
  'combustion, or a clip that shares some words while missing the core subject); an AI-generated',
  'or TTS content-farm video; a slideshow/compilation with no substance; or clickbait-without-substance.',
  'Set likelyAiGenerated=true only when the content is machine-generated slop (TTS narration over',
  'stock/slideshow visuals, synthetic voice, template titles). productionQuality is a 1-10 note only — it never rejects.',
].join(' ');

const JUDGE_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    verdicts: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          index: { type: 'INTEGER' },
          relevant: { type: 'BOOLEAN' },
          productionQuality: { type: 'INTEGER' },
          likelyAiGenerated: { type: 'BOOLEAN' },
          rejectReason: { type: 'STRING' },
        },
        required: ['index', 'relevant', 'likelyAiGenerated'],
      },
    },
  },
  required: ['verdicts'],
};

// --- module seams ------------------------------------------------------------

let adapterOverride: AiGenerateAdapter | null = null;

/** Test seam: pin the adapter used when opts.adapter is absent. */
export function _setVideoJudgeAdapter(adapter: AiGenerateAdapter | null): void {
  adapterOverride = adapter;
}

/** Flag-gated (default ON when a key exists — policy §Config). */
export function isVideoJudgeEnabled(): boolean {
  const flag = (process.env.MEDIA_FLAG_VIDEO_JUDGE ?? '').trim().toLowerCase();
  if (flag === 'false' || flag === '0') return false;
  const key = (process.env.GEMINI_API_KEY || '').trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

/**
 * Local mirrors of aiCurator's private classifiers. aiCurator deliberately
 * keeps these unexported (its zoom-out contract for e11s03 allows only the
 * `openAiCurationCooldown` addition), so the judge carries its own copies.
 */
function isQuotaError(err: unknown): boolean {
  const msg = String((err as { message?: string })?.message || err || '');
  const status = (err as { status?: number; statusCode?: number })?.status ??
    (err as { statusCode?: number })?.statusCode;
  return status === 429 || /\b429\b|rate limit|exhausted/i.test(msg);
}

function isRetryableStatusError(err: unknown): boolean {
  const msg = String((err as { message?: string })?.message || err || '');
  const status = (err as { status?: number; statusCode?: number })?.status ??
    (err as { statusCode?: number })?.statusCode;
  return (typeof status === 'number' && status >= 500) || /\b(503|502|500)\b/i.test(msg);
}

async function createDefaultGeminiAdapter(): Promise<AiGenerateAdapter | null> {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  try {
    const { GoogleGenAI } = await import('@google/genai');
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'riffle-video-judge' } },
    });
    return {
      async generateJson({ model, systemInstruction, prompt, responseSchema }) {
        const response = await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema,
          },
        });
        return response.text || '';
      },
    };
  } catch (err) {
    // A client we cannot build is a judge we cannot run — keep everything.
    console.warn('[VideoJudge] Gemini client unavailable, keeping all candidates:', err);
    return null;
  }
}

function keepAll<T>(candidates: T[], fallbackReason: string): VideoJudgeResult<T> {
  console.log(`[VideoJudge] keep-all (${fallbackReason}) — ${candidates.length} candidate(s) unjudged`);
  return { candidates, fallbackReason };
}

/**
 * Judge the top-`judgeWindow` candidates (already in adapter score order).
 * Verdicts for indices outside the window or missing entirely keep the
 * candidate. Never throws; on any fallback the input array is returned as-is.
 */
export async function judgeVideoCandidates<T extends VideoJudgeCandidate>(
  candidates: T[],
  opts: VideoJudgeOptions = {}
): Promise<VideoJudgeResult<T>> {
  if (candidates.length === 0) return { candidates };

  const flag = (process.env.MEDIA_FLAG_VIDEO_JUDGE ?? '').trim().toLowerCase();
  if (flag === 'false' || flag === '0') return keepAll(candidates, 'flag_off');
  const key = (process.env.GEMINI_API_KEY || '').trim();
  if (!key || key === 'MY_GEMINI_API_KEY') return keepAll(candidates, 'no_key');
  if (isAiCurationInCooldown()) return keepAll(candidates, 'cooldown');

  const adapter = opts.adapter ?? adapterOverride ?? (await createDefaultGeminiAdapter());
  if (!adapter) return keepAll(candidates, 'no_client');

  const window = Math.min(opts.judgeWindow ?? 5, candidates.length);
  const judged = candidates.slice(0, window);
  const promptLines: string[] = [];
  if (opts.topicTitle) promptLines.push(`Topic: ${opts.topicTitle}`);
  if (opts.topicSummary) promptLines.push(`Context: ${opts.topicSummary.slice(0, 400)}`);
  promptLines.push('Candidates (index | title | description):');
  promptLines.push(...judged.map((c, i) => `[${i}] ${c.title ?? ''} | ${(c.description ?? '').slice(0, 300)}`));
  const prompt = promptLines.join('\n');

  const maxRetries = opts.maxRetries ?? 2;
  const baseBackoffMs = opts.backoffMs ?? 1200;
  const quotaCooldownMs = opts.quotaCooldownMs ?? 600_000;

  let rawJson = '';
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      rawJson = await adapter.generateJson({
        model: getAiCurationModel(),
        systemInstruction: JUDGE_SYSTEM_INSTRUCTION,
        prompt,
        responseSchema: JUDGE_RESPONSE_SCHEMA,
      });
      break;
    } catch (err) {
      if (isQuotaError(err)) {
        // D5: the shared cooldown pauses text curation AND this judge.
        openAiCurationCooldown(opts.quotaCooldownMs ?? quotaCooldownMs);
        console.warn('[VideoJudge] Gemini quota exhausted — shared cooldown opened; keeping candidates.');
        return keepAll(candidates, 'quota');
      }
      if (isRetryableStatusError(err) && attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, baseBackoffMs * Math.pow(2, attempt)));
        continue;
      }
      return keepAll(candidates, `error:${(err as Error)?.message || String(err)}`);
    }
  }

  let parsed: { verdicts?: VideoJudgeVerdict[] };
  try {
    parsed = JSON.parse(rawJson) as { verdicts?: VideoJudgeVerdict[] };
  } catch {
    return keepAll(candidates, 'invalid_json');
  }

  // D3: drop ONLY on relevant=false or likelyAiGenerated=true. Out-of-window
  // or malformed indices are ignored (missing verdict = keep).
  const drop = new Set<number>();
  for (const v of Array.isArray(parsed.verdicts) ? parsed.verdicts : []) {
    if (!v || !Number.isInteger(v.index) || v.index < 0 || v.index >= window) continue;
    if (Number.isFinite(v.productionQuality)) {
      console.log(`[VideoJudge] candidate ${v.index} productionQuality=${v.productionQuality} (recorded, not gated)`);
    }
    if (v.relevant === false || v.likelyAiGenerated === true) {
      drop.add(v.index);
      console.log(`[VideoJudge] drop candidate ${v.index}: ${v.rejectReason ?? (v.relevant === false ? 'off-topic' : 'likely AI-generated')}`);
    }
  }
  if (drop.size === 0) return { candidates };
  return { candidates: candidates.filter((_, i) => !drop.has(i)) };
}