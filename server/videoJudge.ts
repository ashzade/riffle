/**
 * Video judge — R10 of the media-video policy
 * (specs/tech-architecture/media-video-policy.md §3C, story e11s03).
 *
 * Judges and ranks the top-K candidate videos once per search (D6). Reuses
 * aiCurator's OpenAI-compatible local LLM adapter when AI_CURATION_LOCAL_URL
 * is configured (taking precedence over Gemini, auto-discovering the model
 * from /v1/models when AI_CURATION_LOCAL_MODEL is blank), otherwise falls back
 * to Gemini via GEMINI_API_KEY.
 *
 * Drop rule (D3): a candidate is dropped ONLY on `relevant === false` or
 * `likelyAiGenerated === true`. Optional `relevanceScore` and
 * `productionQuality` (1–10) re-rank surviving candidates without rejecting.
 *
 * Quota posture (D5): Gemini calls share aiCurator's cooldown — a 429 on
 * Gemini pauses text curation and the judge together. Local LLM calls do not
 * share or trigger Gemini's quota cooldown.
 */

import type { AiGenerateAdapter } from './aiCurator.js';
import {
  createLocalOpenAiAdapter,
  getAiCurationModel,
  getLocalLlmBaseUrl,
  getLocalLlmModel,
  isAiCurationInCooldown,
  openAiCurationCooldown,
} from './aiCurator.js';

export interface VideoJudgeVerdict {
  index: number;
  relevant?: boolean;
  /** 1–10 topical relevance rating used to rank surviving candidates. */
  relevanceScore?: number;
  /** 1–10 production quality rating used lightly in ranking (never rejects). */
  productionQuality?: number;
  likelyAiGenerated?: boolean;
  rejectReason?: string;
}

export interface VideoJudgeCandidate {
  title?: string;
  description?: string;
  channelTitle?: string;
  durationSec?: number;
  views?: number;
  likes?: number;
  /** Optional 0..1 combined judge score stamped onto surviving candidates. */
  judgeScore?: number;
}

export interface VideoJudgeResult<T> {
  candidates: T[];
  /** Normalized 0..1 judge scores aligned to the surviving candidate indices (when returned). */
  scores?: Map<T, number>;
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

const DEFAULT_LOCAL_JUDGE_TIMEOUT_MS = 15_000;

const JUDGE_SYSTEM_INSTRUCTION = [
  'You vet and rank candidate videos for a mobile trivia deck about a specific topic.',
  'For each candidate, judge whether it directly depicts the given topic and is worth showing.',
  'Reject (relevant=false) when the video is: an off-topic or merely tangentially related match',
  '(for example, a chemistry demo of spontaneous combustion for a topic about spontaneous human',
  'combustion, or a clip that shares some words while missing the core subject); an AI-generated',
  'or TTS content-farm video; a slideshow/compilation with no substance; or clickbait-without-substance.',
  'Set likelyAiGenerated=true only when the content is machine-generated slop (TTS narration over',
  'stock/slideshow visuals, synthetic voice, template titles).',
  'Rate relevanceScore (1-10) for how directly the video explains or depicts the topic, and',
  'productionQuality (1-10) for educational clarity and watchability.',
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
          relevanceScore: { type: 'INTEGER' },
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

function hasGeminiKey(): boolean {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

function getLocalJudgeTimeoutMs(): number {
  const raw = Number(process.env.VIDEO_JUDGE_LOCAL_TIMEOUT_MS);
  if (Number.isFinite(raw) && raw > 0) return Math.min(120_000, Math.max(1_000, Math.round(raw)));
  return DEFAULT_LOCAL_JUDGE_TIMEOUT_MS;
}

/** Flag-gated (default ON when either a local LLM URL or GEMINI_API_KEY exists). */
export function isVideoJudgeEnabled(): boolean {
  const flag = (process.env.MEDIA_FLAG_VIDEO_JUDGE ?? '').trim().toLowerCase();
  if (flag === 'false' || flag === '0') return false;
  return getLocalLlmBaseUrl() !== null || hasGeminiKey();
}

function isPermissionOrBillingError(err: unknown): boolean {
  const msg = String((err as { message?: string })?.message || err || '');
  const status = (err as { status?: number; statusCode?: number })?.status ??
    (err as { statusCode?: number })?.statusCode;
  return (
    status === 403 ||
    /\b403\b|PERMISSION_DENIED|free tier is not available|API_KEY_INVALID/i.test(msg)
  );
}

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
  if (!hasGeminiKey()) return null;
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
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
    console.warn('[VideoJudge] Gemini client unavailable, keeping all candidates:', err);
    return null;
  }
}

function keepAll<T>(candidates: T[], fallbackReason: string): VideoJudgeResult<T> {
  console.log(`[VideoJudge] keep-all (${fallbackReason}) — ${candidates.length} candidate(s) unjudged`);
  return { candidates, fallbackReason };
}

function formatCandidateLine(c: VideoJudgeCandidate, index: number): string {
  const meta: string[] = [];
  if (c.channelTitle) meta.push(`channel=${c.channelTitle}`);
  if (Number.isFinite(c.durationSec) && (c.durationSec as number) > 0) meta.push(`duration=${Math.round(c.durationSec as number)}s`);
  if (Number.isFinite(c.views) && (c.views as number) > 0) meta.push(`views=${Math.round(c.views as number)}`);
  if (Number.isFinite(c.likes) && (c.likes as number) > 0) meta.push(`likes=${Math.round(c.likes as number)}`);
  const metaStr = meta.length > 0 ? ` (${meta.join(', ')})` : '';
  return `[${index}] ${c.title ?? ''}${metaStr} | ${(c.description ?? '').slice(0, 500)}`;
}

/**
 * Normalizes judge 1–10 ratings into a 0..1 combined score (75% relevance,
 * 25% production quality). Returns undefined if neither rating was provided.
 */
function normalizeJudgeScore(v: VideoJudgeVerdict): number | undefined {
  const hasRel = Number.isFinite(v.relevanceScore);
  const hasQual = Number.isFinite(v.productionQuality);
  if (!hasRel && !hasQual) return undefined;
  const rel = hasRel ? Math.max(1, Math.min(10, v.relevanceScore as number)) / 10 : 0.5;
  const qual = hasQual ? Math.max(1, Math.min(10, v.productionQuality as number)) / 10 : 0.5;
  return Math.max(0, Math.min(1, 0.75 * rel + 0.25 * qual));
}

/**
 * Judge and re-rank the top-`judgeWindow` candidates (already in adapter score order).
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

  const localBaseUrl = getLocalLlmBaseUrl();
  const hasGemini = hasGeminiKey();
  const usingLocal = localBaseUrl !== null;

  if (!usingLocal && !hasGemini) {
    return keepAll(candidates, 'no_key');
  }
  if (!usingLocal && isAiCurationInCooldown()) {
    return keepAll(candidates, 'cooldown');
  }

  let adapter: AiGenerateAdapter | null = null;
  let model = getAiCurationModel();
  if (opts.adapter) {
    adapter = opts.adapter;
  } else if (adapterOverride) {
    adapter = adapterOverride;
  } else if (usingLocal && localBaseUrl) {
    adapter = createLocalOpenAiAdapter(localBaseUrl, { timeoutMs: getLocalJudgeTimeoutMs() });
    model = (getLocalLlmModel() || '') as typeof model;
  } else {
    adapter = await createDefaultGeminiAdapter();
  }
  if (!adapter) return keepAll(candidates, 'no_client');

  const window = Math.min(opts.judgeWindow ?? 5, candidates.length);
  const judged = candidates.slice(0, window);
  const promptLines: string[] = [];
  if (opts.topicTitle) promptLines.push(`Topic: ${opts.topicTitle}`);
  if (opts.topicSummary) promptLines.push(`Context: ${opts.topicSummary.slice(0, 400)}`);
  promptLines.push('Candidates (index | title (metadata) | description):');
  promptLines.push(...judged.map((c, i) => formatCandidateLine(c, i)));
  const prompt = promptLines.join('\n');

  const maxRetries = opts.maxRetries ?? 2;
  const baseBackoffMs = opts.backoffMs ?? 1200;
  const quotaCooldownMs = opts.quotaCooldownMs ?? 600_000;

  let rawJson = '';
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      rawJson = await adapter.generateJson({
        model,
        systemInstruction: JUDGE_SYSTEM_INSTRUCTION,
        prompt,
        responseSchema: JUDGE_RESPONSE_SCHEMA,
      });
      break;
    } catch (err) {
      if (isPermissionOrBillingError(err)) {
        if (!usingLocal) {
          openAiCurationCooldown(opts.quotaCooldownMs ?? quotaCooldownMs);
          console.warn('[VideoJudge] Gemini access denied (403/billing) — shared cooldown opened; check GEMINI_API_KEY/billing. Keeping candidates.');
        } else {
          console.warn('[VideoJudge] Local LLM access denied — keeping candidates.');
        }
        return keepAll(candidates, 'permission_denied');
      }
      if (isQuotaError(err)) {
        if (!usingLocal) {
          // D5: the shared cooldown pauses text curation AND this judge for Gemini.
          openAiCurationCooldown(opts.quotaCooldownMs ?? quotaCooldownMs);
          console.warn('[VideoJudge] Gemini quota exhausted — shared cooldown opened; keeping candidates.');
        } else {
          console.warn('[VideoJudge] Local LLM rate-limited — keeping candidates.');
        }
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
  const scores = new Map<T, number>();
  let anyScore = false;
  for (const v of Array.isArray(parsed.verdicts) ? parsed.verdicts : []) {
    if (!v || !Number.isInteger(v.index) || v.index < 0 || v.index >= window) continue;
    if (Number.isFinite(v.productionQuality)) {
      console.log(`[VideoJudge] candidate ${v.index} productionQuality=${v.productionQuality} (recorded, not gated)`);
    }
    if (v.relevant === false || v.likelyAiGenerated === true) {
      drop.add(v.index);
      console.log(`[VideoJudge] drop candidate ${v.index}: ${v.rejectReason ?? (v.relevant === false ? 'off-topic' : 'likely AI-generated')}`);
      continue;
    }
    const normalized = normalizeJudgeScore(v);
    if (normalized !== undefined) {
      scores.set(candidates[v.index], normalized);
      anyScore = true;
    }
  }

  const kept = candidates.filter((_, i) => !drop.has(i));
  if (anyScore) {
    // Stable re-rank of judged survivors descending by combined judge score.
    // Candidates without a judge score keep their original relative position below scored ones.
    const ranked = [...kept].sort((a, b) => {
      const sa = scores.get(a);
      const sb = scores.get(b);
      if (sa === undefined && sb === undefined) return 0;
      if (sa === undefined) return 1;
      if (sb === undefined) return -1;
      return sb - sa;
    });
    return { candidates: ranked, scores };
  }
  return { candidates: kept };
}