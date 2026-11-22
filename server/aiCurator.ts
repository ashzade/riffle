/**
 * Server-Side LLM Primary Curator & Grounding Verifier (Decision 8)
 *
 * Uses @google/genai strictly on the server when both GEMINI_API_KEY and
 * ENABLE_AI_SNIPPET_CURATION are enabled. Never imported or called by client code.
 */

import { GoogleGenAI, Type } from '@google/genai';
import {
  ScoredCandidate,
  LabelSource,
  evaluateStructuralGate,
  assignContentLabel,
  stripDisambiguator,
} from '../src/utils/snippetPipeline.js';
import { MIN_FACTS } from './textUtils.js';

export interface CuratedFactOutput {
  text: string;
  label: string;
  labelSource: LabelSource;
  score: number;
  sourceCandidateIndex: number;
}

export interface AiCurationResult {
  usedLlm: boolean;
  skippedByLlm: boolean;
  skipReason?: string;
  facts: CuratedFactOutput[];
  rejectedByGrounding: Array<{ text: string; reason: string }>;
  fallbackReason?: string;
  /** Model that actually served the request (first entry of the chain unless it fell back). */
  model?: string;
}

export interface AiGenerateAdapter {
  generateJson(params: {
    model: string;
    systemInstruction: string;
    prompt: string;
    responseSchema: Record<string, unknown>;
  }): Promise<string>;
}

/**
 * Model preference chain, cheapest/free-tier first. `AI_CURATION_MODEL` may hold a
 * single model id or a comma-separated preference list; the first entry wins and the
 * rest are used as fallbacks when a model is unavailable for this key (402/403/404).
 */
const DEFAULT_MODEL_CHAIN = ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-4-hydrogen'];
const DEFAULT_MAX_RPM = 15;

// Sliding-window rate limiter timestamps (epoch ms)
const requestTimestamps: number[] = [];

export function isAiCurationEnabled(): boolean {
  const flag = (process.env.ENABLE_AI_SNIPPET_CURATION || '').trim().toLowerCase();
  if (flag !== 'true' && flag !== '1') return false;
  const key = (process.env.GEMINI_API_KEY || '').trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

/** Ordered list of models to try; index 0 is the preferred model. */
export function getAiCurationModels(): string[] {
  const raw = (process.env.AI_CURATION_MODEL || '').trim();
  if (!raw) return [...DEFAULT_MODEL_CHAIN];
  const models = raw
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
  return models.length ? models : [...DEFAULT_MODEL_CHAIN];
}

/** Preferred model (kept for backwards compatibility with single-model callers). */
export function getAiCurationModel(): string {
  return getAiCurationModels()[0];
}

export function getAiMaxRpm(): number {
  const raw = Number(process.env.AI_CURATION_MAX_RPM);
  return Number.isFinite(raw) && raw > 0 ? Math.min(300, Math.round(raw)) : DEFAULT_MAX_RPM;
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

Example 3 (Bad dry prose to reject / skip):
- "The television series aired 295 episodes between 1991 and 1995 and was hosted by Greg Lee." -> Boring broadcast metadata; do not pick unless surprising context exists. If the entire article lacks 5+ surprising facts, set skip=true.
`.trim();

const CURATION_SYSTEM_INSTRUCTION = [
  'You are the editorial curator for Riffle, a curiosity micro-learning card app.',
  'From the provided candidate passages of a Wikipedia article, select and lightly tighten 6 to 8 of the most surprising, vivid, self-contained facts (roughly 110–220 characters each).',
  'Rules:',
  '1. NEVER invent numbers, dates, names, or claims not explicitly present in the referenced source candidate.',
  '2. Every output fact must stand alone as a complete grammatical sentence without unresolved pronouns ("He", "It", "This", "However,").',
  '3. Assign each fact a short uppercase label from: DISCOVERY, ANOMALY, MYSTERY, CONTROVERSY, MISCONCEPTION, MECHANISM, ORIGIN, TURNING POINT, LEGACY, or FACT.',
  '4. Do NOT select episode counts, broadcast schedules, birth/death lists, or generic lead-paragraph definitions.',
  '5. Set skip=true if the article lacks at least 5 genuinely interesting, verifiable facts.',
  FEW_SHOT_DYK_EXAMPLES,
].join('\n');

const CURATION_RESPONSE_SCHEMA = {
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
        },
        required: ['sourceCandidateIndex', 'text', 'label'],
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

function createDefaultGeminiAdapter(): AiGenerateAdapter {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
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
}

function isRetryableStatusError(err: unknown): boolean {
  const msg = String((err as { message?: string })?.message || err || '');
  const status = (err as { status?: number; statusCode?: number })?.status ??
    (err as { statusCode?: number })?.statusCode;
  return status === 429 || (typeof status === 'number' && status >= 500) || /\b(429|rate limit|resource exhausted|503|502|500)\b/i.test(msg);
}

/**
 * True when the *model itself* cannot be served by this key/project (billing-blocked,
 * not enabled, unknown id). Retrying the same model is pointless there, so callers walk
 * to the next entry of the preference chain instead.
 */
export function isModelUnavailableError(err: unknown): boolean {
  const msg = String((err as { message?: string })?.message || err || '');
  const status =
    (err as { status?: number })?.status ?? (err as { statusCode?: number })?.statusCode;
  if (status === 402 || status === 403 || status === 404) return true;
  return /\b(402|403|404)\b|payment required|prepayment|credits are depleted|permission denied|not found|not available|unsupported generation method/i.test(
    msg
  );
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

  const shortlisted = input.candidates.slice(0, 20);
  if (shortlisted.length < MIN_FACTS) {
    return {
      usedLlm: false,
      skippedByLlm: false,
      facts: [],
      rejectedByGrounding: [],
      fallbackReason: 'insufficient_candidates',
    };
  }

  const adapter = options.adapter || createDefaultGeminiAdapter();
  const models = getAiCurationModels();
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
  let servedBy = '';
  let lastError = '';
  let modelBlocked = false;
  for (const model of models) {
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        await waitForRateLimitSlot(maxRpm);
        rawJson = await adapter.generateJson({
          model,
          systemInstruction: CURATION_SYSTEM_INSTRUCTION,
          prompt,
          responseSchema: CURATION_RESPONSE_SCHEMA,
        });
        servedBy = model;
        break;
      } catch (err) {
        lastError = (err as Error)?.message || String(err);
        if (isModelUnavailableError(err)) {
          modelBlocked = true;
          break; // next model in the preference chain
        }
        modelBlocked = false;
        if (isRetryableStatusError(err) && attempt < maxRetries) {
          const delay = baseBackoffMs * Math.pow(2, attempt);
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
        break; // non-retryable, non-model error: fail like before
      }
    }
    if (rawJson || !modelBlocked) break;
  }

  if (!rawJson) {
    return {
      usedLlm: false,
      skippedByLlm: false,
      facts: [],
      rejectedByGrounding: [],
      model: servedBy || models[0],
      fallbackReason: `llm_error:${lastError}`,
    };
  }

  let parsed: {
    skip?: boolean;
    skipReason?: string;
    facts?: Array<{ sourceCandidateIndex?: number; text?: string; label?: string }>;
  };
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      usedLlm: false,
      skippedByLlm: false,
      facts: [],
      rejectedByGrounding: [],
      fallbackReason: 'invalid_json_response',
    };
  }

  if (parsed?.skip === true) {
    return {
      usedLlm: false,
      skippedByLlm: true,
      skipReason: parsed.skipReason || 'llm_skipped_low_interest_article',
      facts: [],
      rejectedByGrounding: [],
      model: servedBy,
    };
  }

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
    });
  }

  if (accepted.length < MIN_FACTS) {
    return {
      usedLlm: false,
      skippedByLlm: false,
      facts: [],
      rejectedByGrounding,
      model: servedBy,
      fallbackReason: `insufficient_grounded_facts:${accepted.length}`,
    };
  }

  return {
    usedLlm: true,
    skippedByLlm: false,
    facts: accepted.slice(0, 8),
    rejectedByGrounding,
    model: servedBy,
  };
}

/**
 * Optional LLM-as-judge quality comparison helper (Decision 10).
 * Silent null return when GEMINI_API_KEY is absent.
 */
export async function judgeDeckQualityWithAi(
  articleTitle: string,
  factsA: string[],
  factsB: string[],
  adapter?: AiGenerateAdapter
): Promise<{ winner: 'A' | 'B' | 'tie'; reasoning: string } | null> {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  if (!adapter && (!key || key === 'MY_GEMINI_API_KEY')) {
    return null;
  }

  const runner = adapter || createDefaultGeminiAdapter();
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
    let raw = '';
    for (const model of getAiCurationModels()) {
      try {
        raw = await runner.generateJson({
          model,
          systemInstruction:
            'You are an impartial editorial quality judge comparing two sets of encyclopedia fact cards.',
          prompt,
          responseSchema: schema,
        });
        break;
      } catch (err) {
        if (!isModelUnavailableError(err)) throw err;
      }
    }
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const winner = parsed?.winner === 'A' || parsed?.winner === 'B' ? parsed.winner : 'tie';
    return { winner, reasoning: String(parsed?.reasoning || '') };
  } catch {
    return null;
  }
}
