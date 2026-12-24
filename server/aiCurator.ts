/**
 * Server-Side LLM Primary Curator & Grounding Verifier (Decision 8)
 *
 * Uses @google/genai (or an optional OpenAI-compatible local server configured
 * via AI_CURATION_LOCAL_URL, e.g. oMLX) strictly on the server when
 * ENABLE_AI_SNIPPET_CURATION is enabled. Never imported or called by client code.
 */

import { GoogleGenAI, Type } from '@google/genai';
import { FLASH, type FlashModel, resolveFlashModel } from './aiModels.js';
import {
  ScoredCandidate,
  LabelSource,
  evaluateStructuralGate,
  assignContentLabel,
  findMidSceneContextJump,
  splitSentencesSafe,
  stripDisambiguator,
} from '../src/utils/snippetPipeline.js';
import { MIN_FACTS } from './textUtils.js';
import { extractTemporalMarkers, type ArcStage } from './chronology.js';

const ARC_STAGE_RANK: Record<ArcStage, number> = { background: 0, event: 1, outcome: 2 };
const ARC_STAGES: readonly ArcStage[] = ['background', 'event', 'outcome'];

/** Returns the first arc-order violation, or null when the declared arc is valid. */
export function validateArcOrder(
  facts: Array<{ text: string; arcStage?: unknown }>,
): string | null {
  for (let i = 0; i < facts.length; i += 1) {
    if (!ARC_STAGES.includes(facts[i].arcStage as ArcStage)) {
      return `fact ${i} has missing or invalid arcStage`;
    }
  }
  if (facts.length > 0 && facts[0].arcStage === 'outcome') return 'first fact must not be outcome';
  for (let i = 1; i < facts.length; i += 1) {
    if (ARC_STAGE_RANK[facts[i].arcStage as ArcStage] < ARC_STAGE_RANK[facts[i - 1].arcStage as ArcStage]) {
      return `arcStage decreases at fact ${i} (${facts[i - 1].arcStage} -> ${facts[i].arcStage})`;
    }
  }
  if (!facts.some((f) => f.arcStage === 'event')) return 'no event fact in arc';
  let prevYear: number | null = null;
  for (let i = 0; i < facts.length; i += 1) {
    const year = extractTemporalMarkers(facts[i].text).years[0];
    if (year === undefined) continue;
    if (prevYear !== null && year < prevYear) return `explicit year decreases at fact ${i} (${prevYear} -> ${year})`;
    prevYear = year;
  }
  return null;
}

/** Re-exported so callers (and tests) can build the curator's input without reaching into the pipeline. */
export type { ScoredCandidate };

export interface CuratedFactOutput {
  text: string;
  label: string;
  labelSource: LabelSource;
  score: number;
  sourceCandidateIndex: number;
  arcStage?: ArcStage;
}

export interface AiCurationResult {
  usedLlm: boolean;
  skippedByLlm: boolean;
  skipReason?: string;
  facts: CuratedFactOutput[];
  rejectedByGrounding: Array<{ text: string; reason: string }>;
  fallbackReason?: string;
}

export interface AiGenerateAdapter {
  generateJson(params: {
    model: string;
    systemInstruction: string;
    prompt: string;
    responseSchema: Record<string, unknown>;
  }): Promise<string>;
}

/** Snippet curation is a prose job, so it gets the stronger of the two models. */
const DEFAULT_MODEL: FlashModel = FLASH;
const DEFAULT_MAX_RPM = 15;
const DEFAULT_LOCAL_MAX_RPM = 300;
export const DEFAULT_LOCAL_TIMEOUT_MS = 300_000;

// Sliding-window rate limiter timestamps (epoch ms)
const requestTimestamps: number[] = [];
// Cached auto-discovered model id per local OpenAI-compatible base URL
const discoveredLocalModels = new Map<string, string>();
// Cached raw /v1/models payload per base URL, reused for the reasoning probe.
const discoveredLocalModelPayloads = new Map<string, unknown>();
const warnedInvalidLocalUrls = new Set<string>();

/**
 * Validates and normalizes AI_CURATION_LOCAL_URL (e.g. http://127.0.0.1:8000/
 * or http://127.0.0.1:8000/v1) into an origin+path base without trailing `/`
 * or `/v1`. Only http:/https: URLs are accepted.
 */
export function getLocalLlmBaseUrl(): string | null {
  const raw = (process.env.AI_CURATION_LOCAL_URL || '').trim();
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    if (!warnedInvalidLocalUrls.has(raw)) {
      warnedInvalidLocalUrls.add(raw);
      console.warn(
        `[AiCurator] Ignoring invalid AI_CURATION_LOCAL_URL="${raw}" (expected full URL such as http://127.0.0.1:8000)`
      );
    }
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    if (!warnedInvalidLocalUrls.has(raw)) {
      warnedInvalidLocalUrls.add(raw);
      console.warn(
        `[AiCurator] Ignoring AI_CURATION_LOCAL_URL="${raw}" (only http: and https: schemes are allowed)`
      );
    }
    return null;
  }
  const normalized = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '').replace(/\/v1$/i, '');
  return normalized;
}

export function getLocalLlmModel(): string | undefined {
  const model = (process.env.AI_CURATION_LOCAL_MODEL || '').trim();
  return model || undefined;
}

function getLocalLlmTimeoutMs(): number {
  const raw = Number(process.env.AI_CURATION_LOCAL_TIMEOUT_MS);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_LOCAL_TIMEOUT_MS;
  return Math.min(600_000, Math.max(1_000, Math.round(raw)));
}

/** Test seam: reset cached local model auto-discovery entries. */
export function _clearLocalModelCache(): void {
  discoveredLocalModels.clear();
  discoveredLocalModelPayloads.clear();
  warnedInvalidLocalUrls.clear();
}

function hasGeminiApiKey(): boolean {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

export function isAiCurationEnabled(): boolean {
  const flag = (process.env.ENABLE_AI_SNIPPET_CURATION || '').trim().toLowerCase();
  if (flag !== 'true' && flag !== '1') return false;
  return getLocalLlmBaseUrl() !== null || hasGeminiApiKey();
}

export function getAiCurationModel(): FlashModel {
  return resolveFlashModel(process.env.AI_CURATION_MODEL, DEFAULT_MODEL, 'AI_CURATION_MODEL');
}

export function getAiMaxRpm(): number {
  const raw = Number(process.env.AI_CURATION_MAX_RPM);
  if (Number.isFinite(raw) && raw > 0) return Math.min(300, Math.round(raw));
  return getLocalLlmBaseUrl() ? DEFAULT_LOCAL_MAX_RPM : DEFAULT_MAX_RPM;
}

async function waitForRateLimitSlot(maxRpm: number): Promise<void> {
  const now = Date.now();
  const windowStart = now - 60_000;
  while (requestTimestamps.length > 0 && requestTimestamps[0] < windowStart) {
    requestTimestamps.shift();
  }
  if (requestTimestamps.length >= maxRpm) {
    const waitMs = Math.max(50, requestTimestamps[0] + 60_000 - now + 25);
    await new Promise((r) => setTimeout(r, waitMs));
  }
  requestTimestamps.push(Date.now());
}

const FEW_SHOT_DYK_EXAMPLES = `
Few-shot examples of great Riffle facts (modeled on Wikipedia Did You Know & Featured blurbs):
Example 1 (Antikythera mechanism):
- Candidate: "Computer tomography of the 2,000-year-old fragments revealed gear trains designed to predict lunar eclipses and the four-year cycle of the ancient Olympic Games."
- Output: { "label": "DISCOVERY", "text": "CT scans of the 2,000-year-old bronze fragments revealed gears built to track eclipses and the four-year Olympic Games cycle." }

Example 2 (Tunguska event):
- Candidate: "Despite flattening an estimated 80 million trees across 2,150 square kilometers of Siberian forest in 1908, expeditions found no impact crater."
- Output: { "label": "ANOMALY", "text": "Although the 1908 blast flattened 80 million Siberian trees across 2,150 square kilometers, expeditions never found an impact crater." }

Example 4 (Multi-fact story arc, fictional lighthouse keeper):
- Candidate: "The keeper of the fictional Greyrock lighthouse was hired in 1950 to light a new lamp on the harbor cliffs." -> Output: { "arcStage": "background", "text": "The keeper of the fictional Greyrock lighthouse was hired in 1950 to light a new lamp on the harbor cliffs." }
- Candidate: "In 1969, during a storm, the keeper saw a green signal blink from the water below the lamp." -> Output: { "arcStage": "event", "text": "In 1969, during a storm, the keeper saw a green signal blink from the water below the lamp." }
- Candidate: "By 1975, divers found the signal came from a sunken lantern, and the story became a harbor legend." -> Output: { "arcStage": "outcome", "text": "By 1975, divers found the signal came from a sunken lantern, and the story became a harbor legend." }

Example 3 (Bad dry prose to reject / skip):
- "The television series aired 295 episodes between 1991 and 1995 and was hosted by Greg Lee." -> Boring broadcast metadata; do not pick unless surprising context exists. If the entire article lacks 5+ surprising facts, set skip=true.
`.trim();

const CURATION_SYSTEM_INSTRUCTION = [
  'You are the editorial curator for Riffle, a curiosity micro-learning card app.',
  'From the provided candidate passages of a Wikipedia article, select and lightly tighten 6 to 8 of the most surprising, vivid, self-contained facts (roughly 110–220 characters each).',
  'Rules:',
  '1. NEVER invent numbers, dates, names, or claims not explicitly present in the referenced source candidate.',
  '2. Every output fact must stand alone as a complete grammatical sentence with NO unresolved pronouns (opening OR mid-sentence: "He", "It", "This", "him", "them", "However,") and NO unexplained references ("the secret", "could only reveal", "replied that") that imply an omitted question, request, or prior scene. NEVER delete a pronoun like "him" or "them" just to make a mid-story sentence look standalone.',
  '3. Assign each fact a short uppercase label from: DISCOVERY, ANOMALY, MYSTERY, CONTROVERSY, MISCONCEPTION, MECHANISM, ORIGIN, TURNING POINT, LEGACY, or FACT.',
  '4. Do NOT select episode counts, broadcast schedules, birth/death lists, or generic lead-paragraph definitions.',
  '5. Set skip=true if the article lacks at least 5 genuinely interesting, verifiable facts.',
  '6. Order facts into a smooth narrative arc (Background/Origin -> Key Event/Turning Point -> Discovery/Outcome/Legacy) and keep explicit dates/years moving forward chronologically without jumping back and forth in time. The order in your response is the final published order. Declare arcStage for every fact ("background", "event", or "outcome"): stages must be non-decreasing, include at least one "event", and the first fact must never be "outcome". Before responding, verify the arcStage sequence never decreases (background -> event -> outcome) and explicit years never move backward; fix ordering before answering.',
  '7. Every card must introduce any secondary person, myth, text, place, acronym, or specialized term not already named in the article title using ONLY wording supported by that source candidate. If the source candidate mentions a figure or secret mid-story without saying who they are or what story they belong to (e.g. "Utnapishtim can only tell him the secret of a plant..."), SKIP that candidate instead of rewriting it without context.',
  FEW_SHOT_DYK_EXAMPLES,
].join('\n');

export const CURATION_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    skip: {
      type: Type.BOOLEAN,
      description: 'True if the article lacks enough surprising, self-contained material.',
    },
    skipReason: {
      type: Type.STRING,
      description: 'Brief reason when skip is true.',
    },
    facts: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          sourceCandidateIndex: {
            type: Type.INTEGER,
            description: '0-based index of the source candidate passage this fact came from.',
          },
          text: {
            type: Type.STRING,
            description: 'Tightened, grounded, self-contained fact sentence (110-220 chars).',
          },
          label: {
            type: Type.STRING,
            description: 'Content-derived uppercase label (or FACT).',
          },
          arcStage: {
            type: Type.STRING,
            enum: ['background', 'event', 'outcome'],
            description: 'Narrative role of this fact: background, event, or outcome.',
          },
        },
        required: ['sourceCandidateIndex', 'text', 'label', 'arcStage'],
      },
    },
  },
  required: ['skip', 'facts'],
};

// ---------------------------------------------------------------------------
// Strict Grounding Verification (Decision 8)
// ---------------------------------------------------------------------------

const ENTITY_STOPWORDS = new Set([
  'the', 'a', 'an', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'to', 'of', 'and', 'or',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september',
  'october', 'november', 'december', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday',
  'saturday', 'sunday', 'however', 'although', 'despite', 'because', 'during', 'before',
  'after', 'when', 'where', 'while', 'since', 'until', 'though', 'yet', 'but', 'still',
  'first', 'second', 'third', 'new', 'old', 'great', 'north', 'south', 'east', 'west',
  'ancient', 'modern', 'early', 'late', 'researchers', 'scientists', 'historians',
  'astronomers', 'archaeologists', 'ct', 'dna', 'rna', 'nasa', 'us', 'uk', 'un',
]);

const CONTENT_STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'of', 'for', 'with', 'from',
  'by', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'has', 'have', 'had', 'do', 'does',
  'did', 'that', 'this', 'which', 'who', 'whom', 'whose', 'it', 'its', 'as', 'he', 'she',
  'they', 'them', 'his', 'her', 'their', 'our', 'your', 'than', 'then', 'when', 'where',
  'while', 'during', 'over', 'under', 'into', 'out', 'not', 'no', 'such', 'most', 'other',
  'some', 'any', 'all', 'each', 'also', 'however', 'although', 'despite', 'because',
]);

function extractNumbers(text: string): string[] {
  const matches = text.match(/\b\d+(?:[.,]\d+)?%?\b/g) || [];
  return matches.map((m) => m.replace(/,/g, '').replace(/\.0+$/, '').toLowerCase());
}

function extractNamedEntities(text: string, articleTitle?: string): string[] {
  const titleTokens = new Set(
    stripDisambiguator(articleTitle || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
  );
  const words = text.split(/\s+/).filter(Boolean);
  const entities: string[] = [];
  for (let i = 0; i < words.length; i++) {
    // Skip sentence-initial token (normal capitalization)
    if (i === 0) continue;
    const raw = words[i].replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '');
    if (raw.length < 2) continue;
    // Strip possessive 's
    const base = raw.replace(/['’]s$/i, '');
    if (!/^[A-Z][a-zA-Z0-9-]{1,}$/.test(base) && !/^[A-Z]{2,}$/.test(base)) continue;
    const lower = base.toLowerCase();
    if (ENTITY_STOPWORDS.has(lower) || titleTokens.has(lower)) continue;
    entities.push(lower);
  }
  return Array.from(new Set(entities));
}

function tokenizeContent(text: string): string[] {
  return (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !CONTENT_STOPWORDS.has(w));
}

export interface GroundingCheckResult {
  grounded: boolean;
  reason?: string;
}

/**
 * Verifies every generated card against its source passage:
 *  1. Every number in generatedText appears in sourceText.
 *  2. Every named entity in generatedText appears in sourceText (or article title).
 *  3. Content-token overlap (containment) >= 0.55 and shared n-gram/token floor.
 *  4. Passes the structural quality gate.
 */
export function verifyFactGrounding(
  generatedText: string,
  sourceText: string,
  articleTitle?: string
): GroundingCheckResult {
  const genSentences = splitSentencesSafe(generatedText, articleTitle);
  const midSceneSubject = findMidSceneContextJump(genSentences[0] || generatedText, {
    articleTitle,
  });
  if (midSceneSubject) {
    return { grounded: false, reason: `missing_context_jump:${midSceneSubject.toLowerCase()}` };
  }

  const gate = evaluateStructuralGate(generatedText, articleTitle);
  if (!gate.passed) {
    return { grounded: false, reason: `gate_failed:${gate.rejectReason}` };
  }

  const normalizedSource = sourceText.toLowerCase().replace(/,/g, '');

  // 1. Every number must appear in sourceText
  const genNumbers = extractNumbers(generatedText);
  const srcNumbers = new Set(extractNumbers(sourceText));
  for (const num of genNumbers) {
    const bare = num.replace(/%$/, '');
    if (!srcNumbers.has(num) && !srcNumbers.has(bare) && !normalizedSource.includes(bare)) {
      return { grounded: false, reason: `unsourced_number:${num}` };
    }
  }

  // 2. Every named entity must appear in sourceText
  const entities = extractNamedEntities(generatedText, articleTitle);
  for (const ent of entities) {
    const entRe = new RegExp(`\\b${ent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i');
    if (!entRe.test(sourceText)) {
      return { grounded: false, reason: `unsourced_entity:${ent}` };
    }
  }

  // 3. Token / bigram containment threshold
  const genTokens = tokenizeContent(generatedText);
  const srcTokens = tokenizeContent(sourceText);
  if (genTokens.length === 0 || srcTokens.length === 0) {
    return { grounded: false, reason: 'empty_tokens' };
  }

  const srcSet = new Set(srcTokens);
  const matched = genTokens.filter((t) => srcSet.has(t)).length;
  const containment = matched / genTokens.length;
  if (containment < 0.55) {
    return { grounded: false, reason: `low_token_overlap:${containment.toFixed(2)}` };
  }

  if (genTokens.length >= 6) {
    const srcBigrams = new Set<string>();
    for (let i = 0; i + 1 < srcTokens.length; i++) {
      srcBigrams.add(`${srcTokens[i]} ${srcTokens[i + 1]}`);
    }
    let bigramHits = 0;
    for (let i = 0; i + 1 < genTokens.length; i++) {
      if (srcBigrams.has(`${genTokens[i]} ${genTokens[i + 1]}`)) bigramHits += 1;
    }
    const bigramRatio = bigramHits / Math.max(1, genTokens.length - 1);
    if (bigramRatio < 0.12 && matched < 4) {
      return { grounded: false, reason: `low_ngram_overlap:${bigramRatio.toFixed(2)}` };
    }
  }

  return { grounded: true };
}

const VALID_LLM_LABELS = new Set([
  'DISCOVERY',
  'ANOMALY',
  'MYSTERY',
  'CONTROVERSY',
  'MISCONCEPTION',
  'MECHANISM',
  'ORIGIN',
  'TURNING POINT',
  'LEGACY',
  'FACT',
]);

function normalizeLabel(rawLabel: string | undefined, text: string, sectionTitle?: string): {
  label: string;
  labelSource: LabelSource;
} {
  const clean = (rawLabel || '').trim().toUpperCase();
  if (VALID_LLM_LABELS.has(clean)) {
    return { label: clean, labelSource: 'llm' };
  }
  return assignContentLabel(text, sectionTitle);
}

function convertSchemaToJsonSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(convertSchemaToJsonSchema);
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === 'type' && typeof v === 'string') {
      out[k] = v.toLowerCase();
    } else {
      out[k] = convertSchemaToJsonSchema(v);
    }
  }
  return out;
}

/**
 * Normalizes raw text from local/OpenAI-compatible models that may include
 * `<think>...</think>` blocks, markdown code fences, or brief wrapper prose
 * around the JSON object.
 */
export function extractJsonObject(raw: string): string {
  const withoutThinking = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fencedMatch = withoutThinking.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : withoutThinking;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return candidate.slice(firstBrace, lastBrace + 1);
  }
  return candidate;
}

async function resolveLocalModel(
  baseUrl: string,
  explicitModel: string | undefined,
  headers: Record<string, string>,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<string> {
  if (explicitModel) return explicitModel;
  const cached = discoveredLocalModels.get(baseUrl);
  if (cached) return cached;

  const res = await fetchImpl(`${baseUrl}/v1/models`, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).slice(0, 200);
    throw Object.assign(
      new Error(`Local LLM /v1/models HTTP ${res.status}${body ? `: ${body}` : ''}`),
      { status: res.status }
    );
  }
  const payload = (await res.json()) as { data?: Array<{ id?: unknown }> };
  const firstId = payload?.data?.find((m) => typeof m?.id === 'string' && m.id.trim().length > 0)?.id;
  if (typeof firstId !== 'string') {
    throw new Error(`Local LLM at ${baseUrl} returned no models from /v1/models; set AI_CURATION_LOCAL_MODEL`);
  }
  const trimmed = firstId.trim();
  discoveredLocalModels.set(baseUrl, trimmed);
  discoveredLocalModelPayloads.set(baseUrl, payload);
  console.log(`[AiCurator] Auto-discovered local LLM model "${trimmed}" at ${baseUrl}`);
  return trimmed;
}

/**
 * Detection rule (documented per brief): prefer an explicit `reasoning_effort`
 * field, then `think`, then `chat_template_kwargs`. A `reasoning` capability /
 * efforts mention on a 2xx response is treated as ambiguous-but-supported
 * (live backend accepts reasoning_effort:"none" though its efforts list omits
 * `none`), so it falls back to reasoning_effort:"none" with the 400-bare retry
 * as safety net. No mention at all => no suppression field.
 */
export function detectReasoningSuppression(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object') return null;
  const json = JSON.stringify(payload).toLowerCase();
  if (json.includes('"reasoning_effort"')) return { reasoning_effort: 'none' };
  if (/(^|[^a-z])think([^a-z]|$)|"think"/.test(json)) return { think: false };
  if (json.includes('"chat_template_kwargs"')) return { chat_template_kwargs: { enable_thinking: false } };
  if (/reasoning|efforts/.test(json)) return { reasoning_effort: 'none' };
  return null;
}

export async function probeReasoningSuppression(
  baseUrl: string,
  options: { apiKey?: string; fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<Record<string, unknown> | null> {
  const normalizedBase = baseUrl.replace(/\/+$/, '').replace(/\/v1$/i, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = {};
  if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`;
  let payload: unknown;
  try {
    const res = await fetchImpl(`${normalizedBase}/v1/models`, {
      method: 'GET', headers, signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    });
    if (!res.ok) {
      console.warn(`[AiCurator] Reasoning-suppression probe GET ${normalizedBase}/v1/models returned HTTP ${res.status}; sending no suppression field.`);
      return null;
    }
    payload = await res.json();
  } catch (err) {
    console.warn(`[AiCurator] Reasoning-suppression probe GET ${normalizedBase}/v1/models failed (${(err as Error)?.message || err}); sending no suppression field.`);
    return null;
  }
  const suppression = detectReasoningSuppression(payload);
  if (!suppression) {
    console.info(`[AiCurator] Reasoning-suppression probe of ${normalizedBase}/v1/models found no reasoning_effort, think, chat_template_kwargs, or reasoning capability; sending no suppression field.`);
  }
  return suppression;
}

export function createLocalOpenAiAdapter(
  baseUrl: string,
  options: {
    apiKey?: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  } = {}
): AiGenerateAdapter {
  const normalizedBase = baseUrl.replace(/\/+$/, '').replace(/\/v1$/i, '');
  const apiKey = (options.apiKey ?? process.env.AI_CURATION_LOCAL_API_KEY ?? '').trim();
  const timeoutMs = options.timeoutMs ?? getLocalLlmTimeoutMs();
  const fetchImpl = options.fetchImpl ?? fetch;
  let suppressionPromise: Promise<Record<string, unknown> | null> | null = null;
  const getSuppression = (): Promise<Record<string, unknown> | null> => {
    const cached = discoveredLocalModelPayloads.get(normalizedBase);
    if (cached !== undefined) {
      const detected = detectReasoningSuppression(cached);
      if (!detected) console.info(`[AiCurator] Reasoning-suppression check of cached ${normalizedBase}/v1/models payload found no reasoning_effort, think, chat_template_kwargs, or reasoning capability; sending no suppression field.`);
      return Promise.resolve(detected);
    }
    suppressionPromise ??= probeReasoningSuppression(normalizedBase, { apiKey, fetchImpl });
    return suppressionPromise;
  };

  return {
    async generateJson({ model, systemInstruction, prompt, responseSchema }) {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      }
      const resolvedModel = await resolveLocalModel(
        normalizedBase,
        model.trim() || undefined,
        headers,
        timeoutMs,
        fetchImpl
      );
      const jsonSchema = JSON.stringify(convertSchemaToJsonSchema(responseSchema));
      const systemContent = [
        systemInstruction,
        `Respond with ONLY a valid JSON object matching this schema (no markdown fences, no commentary): ${jsonSchema}`,
      ].join('\n\n');

      const suppression = await getSuppression();
      const sendRequest = async (includeResponseFormat: boolean, includeSuppression: boolean) => {
        const body: Record<string, unknown> = {
          model: resolvedModel,
          temperature: 0.2,
          messages: [
            { role: 'system', content: systemContent },
            { role: 'user', content: prompt },
          ],
        };
        if (includeResponseFormat) {
          body.response_format = { type: 'json_object' };
        }
        if (includeSuppression && suppression) Object.assign(body, suppression);
        return fetchImpl(`${normalizedBase}/v1/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      };

      let res = await sendRequest(true, true);
      if (res.status === 400) {
        // Some backends reject response_format: json_object or the reasoning-suppression field.
        res = await sendRequest(false, false);
      }
      if (!res.ok) {
        const errBody = (await res.text().catch(() => '')).slice(0, 300);
        throw Object.assign(
          new Error(`Local LLM HTTP ${res.status}${errBody ? `: ${errBody}` : ''}`),
          { status: res.status }
        );
      }

      const payload = (await res.json()) as {
        choices?: Array<{ message?: { content?: unknown } }>;
      };
      const content = payload?.choices?.[0]?.message?.content;
      const text = typeof content === 'string' ? content : '';
      return extractJsonObject(text);
    },
  };
}

function createDefaultGeminiAdapter(): AiGenerateAdapter | null {
  if (!hasGeminiApiKey()) return null;
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();

  let ai: GoogleGenAI;
  try {
    ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  } catch (err) {
    // A client we cannot build is a model we cannot use. Throwing from here would
    // escape the fallback below and cost the article its topic.
    console.warn('[AiCurator] Gemini client unavailable, using deterministic curation:', err);
    return null;
  }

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
}

function resolveDefaultAdapterAndModel(): {
  adapter: AiGenerateAdapter | null;
  model: string;
  provider: 'local' | 'gemini';
} {
  const localUrl = getLocalLlmBaseUrl();
  if (localUrl) {
    return {
      adapter: createLocalOpenAiAdapter(localUrl),
      model: getLocalLlmModel() ?? '',
      provider: 'local',
    };
  }
  return {
    adapter: createDefaultGeminiAdapter(),
    model: getAiCurationModel(),
    provider: 'gemini',
  };
}

/**
 * 5xx and transport failures are worth a retry. A 429 is NOT: on the free tier
 * it means the daily quota is spent, and retrying three times per curation
 * hammers a wall for hours. Quota errors instead open a cooldown window (see
 * `quotaCooldownUntilMs`) during which no LLM is attempted at all.
 */
export function isRetryableStatusError(err: unknown): boolean {
  const msg = String((err as { message?: string })?.message || err || '');
  const code = (err as { code?: string; name?: string })?.code;
  const name = (err as { name?: string })?.name;
  const status = (err as { status?: number; statusCode?: number })?.status ??
    (err as { statusCode?: number })?.statusCode;
  if (name === 'AbortError' || name === 'TimeoutError' || code === 'ECONNABORTED' || code === 'ETIMEDOUT') return true;
  if (/\b(ECONNABORTED|ETIMEDOUT)\b|timed?\s*out|timeout|abort(ed|ion)?/i.test(msg)) return true;
  return (typeof status === 'number' && status >= 500) || /\b(503|502|500)\b/i.test(msg);
}

function isQuotaError(err: unknown): boolean {
  const msg = String((err as { message?: string })?.message || err || '');
  const status = (err as { status?: number; statusCode?: number })?.status ??
    (err as { statusCode?: number })?.statusCode;
  return status === 429 || /\b429\b|rate limit|exhausted/i.test(msg);
}

///: After a 429 the LLM path is closed for this window so every subsequent
///: curation falls back immediately instead of burning a retry chain per topic.
let quotaCooldownUntilMs = 0;

function getQuotaCooldownMs(): number {
  const raw = Number(process.env.AI_CURATION_QUOTA_COOLDOWN_MS ?? 600_000);
  return Number.isFinite(raw) ? Math.max(0, raw) : 600_000;
}

export function isAiCurationInCooldown(now = Date.now()): boolean {
  return now < quotaCooldownUntilMs;
}

/** Test seam: force the cooldown clock to a known state. */
export function _setAiCurationCooldownUntilMs(value: number): void {
  quotaCooldownUntilMs = value;
}

/**
 * e11s03 (D5): shared cooldown-opening handle for sibling LLM consumers (the
 * video judge) — same API key, same quota, one pause switch.
 */
export function openAiCurationCooldown(ms: number): void {
  quotaCooldownUntilMs = Math.max(quotaCooldownUntilMs, Date.now() + Math.max(0, ms));
}

/**
 * Curates 6-8 facts from the article's top ~20 shortlisted candidates via Gemini.
 * Handles missing keys, disabled flag, rate limits (exponential backoff), errors,
 * `skip: true`, and strict grounding checks — falling back cleanly on failure.
 */
export async function curateArticleWithAi(
  input: {
    articleTitle: string;
    leadSummary: string;
    candidates: ScoredCandidate[];
  },
  options: {
    adapter?: AiGenerateAdapter;
    forceEnable?: boolean;
    maxRetries?: number;
    baseBackoffMs?: number;
    maxRpm?: number;
    /** Cooldown opened by a quota error; 0 disables the cooldown entirely. */
    quotaCooldownMs?: number;
  } = {}
): Promise<AiCurationResult> {
  if (!options.forceEnable && !isAiCurationEnabled()) {
    return {
      usedLlm: false,
      skippedByLlm: false,
      facts: [],
      rejectedByGrounding: [],
      fallbackReason: 'ai_curation_disabled_or_no_key',
    };
  }

  const shortlisted = [...input.candidates.slice(0, 20)].sort((a, b) => (a.sourceOrder ?? Number.MAX_SAFE_INTEGER) - (b.sourceOrder ?? Number.MAX_SAFE_INTEGER));
  if (shortlisted.length < MIN_FACTS) {
    return {
      usedLlm: false,
      skippedByLlm: false,
      facts: [],
      rejectedByGrounding: [],
      fallbackReason: 'insufficient_candidates',
    };
  }

  // No adapter is not an error: it means curation falls back to deterministic
  // selection, which is what the product wants when the model is unusable.
  if (isAiCurationInCooldown()) {
    const leftS = Math.ceil((quotaCooldownUntilMs - Date.now()) / 1000);
    console.log(`[AiCurator] "${input.articleTitle}" LLM not attempted: quota cooldown active (${leftS}s left)`);
    return {
      usedLlm: false,
      skippedByLlm: false,
      facts: [],
      rejectedByGrounding: [],
      fallbackReason: 'llm_cooldown',
    };
  }
  const defaultTarget = options.adapter ? null : resolveDefaultAdapterAndModel();
  const adapter = options.adapter ?? defaultTarget?.adapter ?? null;
  if (!adapter) {
    return {
      usedLlm: false,
      skippedByLlm: false,
      facts: [],
      rejectedByGrounding: [],
      fallbackReason: 'llm_unavailable:no_client',
    };
  }
  const model = defaultTarget ? defaultTarget.model : getAiCurationModel();
  const providerLabel = defaultTarget?.provider === 'local' ? 'Local LLM' : 'Gemini';
  const maxRetries = options.maxRetries ?? 2;
  const baseBackoffMs = options.baseBackoffMs ?? 1200;
  const maxRpm = options.maxRpm ?? getAiMaxRpm();

  const sectionList = Array.from(new Set(shortlisted.map((c) => c.sectionTitle))).join(', ');
  const formattedCandidates = shortlisted
    .map((c, idx) => `[${idx}] (${c.sectionTitle} | ${c.sourceKind}) ${c.text}`)
    .join('\n');

  const prompt = [
    `Article Title: ${input.articleTitle}`,
    `Lead Summary: ${input.leadSummary.slice(0, 400)}`,
    `Sections Represented: ${sectionList}`,
    `Shortlisted Candidates (${shortlisted.length}):`,
    formattedCandidates,
  ].join('\n\n');

  let rawJson = '';
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      await waitForRateLimitSlot(maxRpm);
      rawJson = await adapter.generateJson({
        model,
        systemInstruction: CURATION_SYSTEM_INSTRUCTION,
        prompt,
        responseSchema: CURATION_RESPONSE_SCHEMA,
      });
      break;
    } catch (err) {
      if (isQuotaError(err)) {
        const cooldownMs = options.quotaCooldownMs ?? getQuotaCooldownMs();
        quotaCooldownUntilMs = Date.now() + cooldownMs;
        console.warn(
          `[AiCurator] "${input.articleTitle}" ${providerLabel} quota exhausted — pausing LLM curation for ${Math.round(cooldownMs / 1000)}s; deterministic selection serves meanwhile.`
        );
        return {
          usedLlm: false,
          skippedByLlm: false,
          facts: [],
          rejectedByGrounding: [],
          fallbackReason: `llm_error:${(err as Error)?.message || String(err)}`,
        };
      }
      if (isRetryableStatusError(err) && attempt < maxRetries) {
        const delay = baseBackoffMs * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }
      return {
        usedLlm: false,
        skippedByLlm: false,
        facts: [],
        rejectedByGrounding: [],
        fallbackReason: `llm_error:${(err as Error)?.message || String(err)}`,
      };
    }
  }

  type AttemptResult =
    | { kind: 'skip'; skipReason?: string }
    | { kind: 'invalid_json' }
    | { kind: 'insufficient'; count: number; rejectedByGrounding: Array<{ text: string; reason: string }> }
    | { kind: 'ok'; accepted: CuratedFactOutput[]; rejectedByGrounding: Array<{ text: string; reason: string }> };

  const parseGroundAndCheck = (json: string): AttemptResult => {
    let parsed: {
      skip?: boolean;
      skipReason?: string;
      facts?: Array<{ sourceCandidateIndex?: number; text?: string; label?: string; arcStage?: unknown }>;
    };
    try {
      parsed = JSON.parse(json);
    } catch {
      return { kind: 'invalid_json' };
    }
    if (parsed?.skip === true) return { kind: 'skip', skipReason: parsed.skipReason };

    const accepted: CuratedFactOutput[] = [];
    const rejectedByGrounding: Array<{ text: string; reason: string }> = [];
    const seenText = new Set<string>();
    for (const item of parsed?.facts || []) {
      const idx = typeof item.sourceCandidateIndex === 'number' ? item.sourceCandidateIndex : -1;
      const text = typeof item.text === 'string' ? item.text.trim() : '';
      if (!text) continue;
      if (idx < 0 || idx >= shortlisted.length) {
        rejectedByGrounding.push({ text, reason: `invalid_source_index:${idx}` });
        continue;
      }
      const source = shortlisted[idx];
      const check = verifyFactGrounding(text, source.text, input.articleTitle);
      if (!check.grounded) {
        rejectedByGrounding.push({ text, reason: check.reason || 'grounding_failed' });
        continue;
      }
      const fp = text.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 70);
      if (seenText.has(fp)) continue;
      seenText.add(fp);
      const { label, labelSource } = normalizeLabel(item.label, text, source.sectionTitle);
      accepted.push({
        text,
        label,
        labelSource,
        score: source.score,
        sourceCandidateIndex: idx,
        ...(ARC_STAGES.includes(item.arcStage as ArcStage) ? { arcStage: item.arcStage as ArcStage } : {}),
      });
    }
    if (accepted.length < MIN_FACTS) return { kind: 'insufficient', count: accepted.length, rejectedByGrounding };
    return { kind: 'ok', accepted, rejectedByGrounding };
  };

  for (let arcAttempt = 0; arcAttempt <= 1; arcAttempt += 1) {
    const attempt = parseGroundAndCheck(rawJson);
    if (attempt.kind === 'skip') {
      return {
        usedLlm: false,
        skippedByLlm: true,
        skipReason: attempt.skipReason || 'llm_skipped_low_interest_article',
        facts: [],
        rejectedByGrounding: [],
      };
    }
    if (attempt.kind === 'invalid_json') {
      return { usedLlm: false, skippedByLlm: false, facts: [], rejectedByGrounding: [], fallbackReason: 'invalid_json_response' };
    }
    if (attempt.kind === 'insufficient') {
      return {
        usedLlm: false,
        skippedByLlm: false,
        facts: [],
        rejectedByGrounding: attempt.rejectedByGrounding,
        fallbackReason: `insufficient_grounded_facts:${attempt.count}`,
      };
    }
    const violation = validateArcOrder(attempt.accepted);
    if (violation === null) {
      return {
        usedLlm: true,
        skippedByLlm: false,
        facts: attempt.accepted.slice(0, 8),
        rejectedByGrounding: attempt.rejectedByGrounding,
      };
    }
    console.log(`[AiCurator] arcViolation: "${input.articleTitle}" attempt ${arcAttempt + 1}: ${violation}`);
    if (arcAttempt === 1) {
      return {
        usedLlm: false,
        skippedByLlm: false,
        facts: [],
        rejectedByGrounding: attempt.rejectedByGrounding,
        fallbackReason: 'arc_order_invalid',
      };
    }
    try {
      rawJson = await adapter.generateJson({
        model,
        systemInstruction: CURATION_SYSTEM_INSTRUCTION,
        prompt: `${prompt}\n\nPrevious attempt was rejected: ${violation}. Fix the ordering and re-declare arcStage for every fact.`,
        responseSchema: CURATION_RESPONSE_SCHEMA,
      });
    } catch (err) {
      return {
        usedLlm: false,
        skippedByLlm: false,
        facts: [],
        rejectedByGrounding: attempt.rejectedByGrounding,
        fallbackReason: `llm_error:${(err as Error)?.message || String(err)}`,
      };
    }
  }
  // Unreachable: loop always returns.
  return { usedLlm: false, skippedByLlm: false, facts: [], rejectedByGrounding: [], fallbackReason: 'arc_order_invalid' };
}

/**
 * Optional LLM-as-judge quality comparison helper (Decision 10).
 * Silent null return when neither AI_CURATION_LOCAL_URL nor GEMINI_API_KEY is configured.
 */
export async function judgeDeckQualityWithAi(
  articleTitle: string,
  factsA: string[],
  factsB: string[],
  adapter?: AiGenerateAdapter
): Promise<{ winner: 'A' | 'B' | 'tie'; reasoning: string } | null> {
  const defaultTarget = adapter ? null : resolveDefaultAdapterAndModel();
  const runner = adapter ?? defaultTarget?.adapter ?? null;
  if (!runner) return null; // no client is the same outcome as a failed call: no judgement
  const model = defaultTarget ? defaultTarget.model : getAiCurationModel();
  const prompt = [
    `Article: ${articleTitle}`,
    `Deck A:\n${factsA.map((f, i) => `${i + 1}. ${f}`).join('\n')}`,
    `Deck B:\n${factsB.map((f, i) => `${i + 1}. ${f}`).join('\n')}`,
    'Which deck has more surprising, accurate, self-contained micro-facts without fragments, boilerplate, or dry metadata?',
  ].join('\n\n');

  const schema = {
    type: Type.OBJECT,
    properties: {
      winner: { type: Type.STRING, description: 'A, B, or tie' },
      reasoning: { type: Type.STRING },
    },
    required: ['winner', 'reasoning'],
  };

  try {
    const raw = await runner.generateJson({
      model,
      systemInstruction:
        'You are an impartial editorial quality judge comparing two sets of encyclopedia fact cards.',
      prompt,
      responseSchema: schema,
    });
    const parsed = JSON.parse(raw);
    const winner = parsed?.winner === 'A' || parsed?.winner === 'B' ? parsed.winner : 'tie';
    return { winner, reasoning: String(parsed?.reasoning || '') };
  } catch {
    return null;
  }
}
