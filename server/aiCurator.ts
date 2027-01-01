/**
 * Server-Side LLM Primary Curator & Grounding Verifier (Decision 8)
 *
 * Uses @google/genai (or an optional OpenAI-compatible local server configured
 * via AI_CURATION_LOCAL_URL, e.g. oMLX) strictly on the server when
 * ENABLE_AI_SNIPPET_CURATION is enabled. Never imported or called by client code.
 */

import { GoogleGenAI, Type } from '@google/genai';
import { recordUpstreamCall } from './upstreamMetrics.js';
import { FLASH, type FlashModel, resolveFlashModel } from './aiModels.js';
import {
  AI_CURATION_MAX_SHORTLIST,
  ScoredCandidate,
  LabelSource,
  buildActAwareShortlist,
  evaluateStructuralGate,
  assignContentLabel,
  MID_SCENE_PREDICATE_RE,
  splitSentencesSafe,
  stripDisambiguator,
} from '../src/utils/snippetPipeline.js';
import { boundHookText, hasContentOverlap } from '../src/utils/sentenceChunk.js';
import { MAX_FACTS, MIN_FACTS } from './textUtils.js';
import { extractTemporalMarkers, type ArcStage } from './chronology.js';

const ARC_STAGE_RANK: Record<ArcStage, number> = { background: 0, event: 1, outcome: 2 };
const ARC_STAGES: readonly ArcStage[] = ['background', 'event', 'outcome'];

/** Returns the first 3-act arc violation, or null when the declared arc is valid. */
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
  if (!facts.some((f) => f.arcStage === 'background')) return 'missing Act I (background) fact in 3-act arc';
  if (!facts.some((f) => f.arcStage === 'event')) return 'missing Act II (event) fact in 3-act arc';
  if (!facts.some((f) => f.arcStage === 'outcome')) return 'missing Act III (outcome) fact in 3-act arc';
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
  hookText?: string;
  hookCandidateIndex?: number;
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

const FEW_SHOT_VERBATIM_EXAMPLES = `
Few-shot example of valid index-only Hook + 3-Act selection (fictional Greyrock lighthouse):
Candidates:
- [0] (Lead) "The Greyrock lighthouse stood on the harbor cliffs above a fishing town."
- [1] (History) "The keeper of the fictional Greyrock lighthouse was hired in 1950 to light a new lamp on the harbor cliffs."
- [2] (Mystery) "In 1969, during a storm, the keeper saw a green signal blink from the water below the lamp."
- [3] (Aftermath) "By 1975, divers found the signal came from a sunken lantern, and the story became a harbor legend."
- [4] (Aftermath) "Today the lighthouse guides ships safely into the harbor and hosts guided tours."
- [5] (Trivia) "The television series aired 295 episodes between 1991 and 1995 and was hosted by Greg Lee."

Good output (select indices ONLY — NEVER rewrite or return prose):
{
  "skip": false,
  "hook": { "sourceCandidateIndex": 0 },
  "facts": [
    { "sourceCandidateIndex": 1, "label": "ORIGIN", "arcStage": "background" },
    { "sourceCandidateIndex": 2, "label": "MYSTERY", "arcStage": "event" },
    { "sourceCandidateIndex": 3, "label": "DISCOVERY", "arcStage": "outcome" },
    { "sourceCandidateIndex": 4, "label": "LEGACY", "arcStage": "outcome" }
  ]
}
(In real articles, return between ${MIN_FACTS} and ${MAX_FACTS} body facts covering all three acts; skip candidate [5] because it is dry broadcast metadata. If the article lacks ${MIN_FACTS}+ interesting verbatim passages forming a complete 3-act arc, set skip=true.)
`.trim();

const CURATION_SYSTEM_INSTRUCTION = [
  'You are the editorial curator for Riffle, a verbatim micro-learning card app.',
  `From the provided Wikipedia candidate passages, select a compelling Hook (Card 0) and ${MIN_FACTS} to ${MAX_FACTS} body cards strictly by sourceCandidateIndex. NEVER write, paraphrase, shorten, or alter any Wikipedia wording — the server copies each selected candidate verbatim.`,
  'Rules:',
  '1. Return ONLY candidate indices (`sourceCandidateIndex`). Do NOT return a `text` field.',
  '2. Card 0 (`hook`) must be a standalone, context-complete introduction that names or clearly introduces the topic, gives the essential setup (who/what it is and why it is intriguing), and makes complete sense to a reader who knows nothing yet. NEVER pick a mid-story detail, bare anaphoric opener ("The idea...", "The crash...", "The photo..."), physical-description-only opener ("X was described as..."), conviction/outcome/death-toll spoiler, short fragment (< 12 words / 70 chars), causal/subordinate opener ("Because...", "Instead...", "After that...", "The last...", "Eventually..."), relative time phrase ("10 days earlier", "a few days later", "the next morning"), or unresolved pronoun ("he", "she", "they", "it") as `hook`. If no single candidate passage serves as a strong self-contained hook, OMIT `hook` so the server uses the Wikipedia lead summary. Never reuse the hook index in `facts`.',
  `3. Follow the 3-act storytelling rule across \`facts\` using as many cards as necessary per act (${MIN_FACTS}–${MAX_FACTS} total body cards):`,
  '   - Act I (`"arcStage": "background"`): Setup — origin, founding, earliest cultural/historical root, stakes, or baseline context (before later bans, investigations, or modern theories). At least 1 card required.',
  '   - Act II (`"arcStage": "event"`): Confrontation / Turning Point — discovery, anomaly, conflict, or escalation. At least 1 card required.',
  '   - Act III (`"arcStage": "outcome"`): Resolution / Outcome — answer, consequence, or legacy. At least 1 card required.',
  '   Stages MUST be non-decreasing (`background` -> `event` -> `outcome`) and explicit dates/years MUST move forward chronologically without jumping backward. The order in your response is the final published order.',
  '4. Local Context Rule: Every non-hook card MUST be understandable using ONLY its own text, Card 0 (`hook`), or the immediately preceding card (`facts[i-1]`). Do NOT pick a card with pronouns ("he", "she", "it", "they", "him", "this", "that", "the former"), reactive mid-scene predicates ("Utnapishtim could only reveal..."), or definite references ("the signal", "the secret", "the plant", "the play", "the photo", "the idea") that were not introduced on that card, on the hook, or on the immediately preceding card.',
  '5. Do NOT select episode counts, broadcast schedules, birth/death lists, or generic boilerplate.',
  `6. Set skip=true if the article lacks at least ${MIN_FACTS} genuinely interesting, verbatim, context-complete passages that form a full 3-act arc.`,
  '7. Assign each fact a short uppercase label from: DISCOVERY, ANOMALY, MYSTERY, CONTROVERSY, MISCONCEPTION, MECHANISM, ORIGIN, TURNING POINT, LEGACY, or FACT.',
  '8. Before responding, verify: (a) all indices are unique integers in range, (b) all three acts (background, event, outcome) are present in non-decreasing order, (c) explicit years never move backward, and (d) every card resolves cleanly against itself, the hook, or the immediately preceding card.',
  FEW_SHOT_VERBATIM_EXAMPLES,
].join('\n');

export const CURATION_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    skip: {
      type: Type.BOOLEAN,
      description: 'True if the article lacks enough surprising, verbatim material for a complete 3-act arc.',
    },
    skipReason: {
      type: Type.STRING,
      description: 'Brief reason when skip is true.',
    },
    hook: {
      type: Type.OBJECT,
      description: 'Optional Card 0 hook selected verbatim by candidate index.',
      properties: {
        sourceCandidateIndex: {
          type: Type.INTEGER,
          description: '0-based index of the source candidate passage to use verbatim as Card 0 hook.',
        },
      },
      required: ['sourceCandidateIndex'],
    },
    facts: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          sourceCandidateIndex: {
            type: Type.INTEGER,
            description: '0-based index of the source candidate passage to include verbatim.',
          },
          label: {
            type: Type.STRING,
            description: 'Content-derived uppercase label (or FACT).',
          },
          arcStage: {
            type: Type.STRING,
            enum: ['background', 'event', 'outcome'],
            description: '3-act narrative role: background (Act I), event (Act II), or outcome (Act III).',
          },
        },
        required: ['sourceCandidateIndex', 'label', 'arcStage'],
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
  'today', 'now', 'later', 'then', 'eventually', 'finally', 'instead', 'meanwhile',
  'therefore', 'thus', 'europe', 'asia', 'africa', 'america', 'world', 'war',
  'earth', 'sun', 'moon', 'mars', 'jupiter', 'wikipedia',
]);

const CONTENT_STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'of', 'for', 'with', 'from',
  'by', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'has', 'have', 'had', 'do', 'does',
  'did', 'that', 'this', 'which', 'who', 'whom', 'whose', 'it', 'its', 'as', 'he', 'she',
  'they', 'them', 'his', 'her', 'their', 'our', 'your', 'than', 'then', 'when', 'where',
  'while', 'during', 'over', 'under', 'into', 'out', 'not', 'no', 'such', 'most', 'other',
  'some', 'any', 'all', 'each', 'also', 'however', 'although', 'despite', 'because',
]);

export interface GroundingCheckResult {
  grounded: boolean;
  reason?: string;
}

export interface ContextViolation {
  cardIndex: number;
  reason: 'dangling_pronoun' | 'unintroduced_context';
  detail: string;
}

function normalizeWhitespace(text: string): string {
  return (text || '').replace(/\s+/g, ' ').trim();
}

/**
 * Returns true only when `candidateText` matches `sourceText` verbatim
 * (whitespace-normalized). No paraphrasing, tightening, or pronoun deletion.
 */
export function isVerbatimMatch(candidateText: string, sourceText: string): boolean {
  const cand = normalizeWhitespace(candidateText);
  const src = normalizeWhitespace(sourceText);
  return Boolean(cand) && cand === src;
}

const PERSON_ROLE_RE =
  /\b(?:keeper|king|queen|prince|princess|emperor|empress|pharaoh|tsar|czar|sultan|caliph|pope|bishop|priest|monk|nun|saint|prophet|hero|villain|god|goddess|scientist|researcher|scholar|historian|archaeologist|astronomer|physicist|chemist|biologist|mathematician|engineer|inventor|architect|explorer|captain|commander|admiral|general|officer|soldier|sailor|diver|pilot|astronaut|cosmonaut|guard|detective|judge|lawyer|doctor|physician|surgeon|author|writer|poet|novelist|artist|painter|sculptor|composer|musician|singer|actor|actress|director|founder|leader|president|minister|senator|governor|mayor|man|woman|boy|girl|child|person|brother|sister|father|mother|husband|wife|son|daughter|uncle|aunt|nephew|niece|cousin|friend|lover|partner|wife|widow|widower)\b/i;

const ANAPHORIC_STORY_NOUNS = new Set([
  'secret', 'plant', 'mystery', 'artifact', 'treasure', 'signal', 'codex',
  'manuscript', 'cipher', 'device', 'machine', 'experiment', 'expedition',
  'voyage', 'mission', 'rescue', 'blast', 'disaster', 'pact', 'treaty',
  'betrayal', 'confession', 'accusation', 'verdict', 'legend', 'curse',
  'prophecy', 'vision', 'dream', 'message', 'letter', 'note', 'diary',
  'map', 'formula', 'cure', 'vaccine', 'poison', 'weapon', 'lantern',
  'hoax', 'forgery', 'mechanism', 'fragment',
  'battle', 'situation', 'siege', 'conflict', 'incident', 'crisis',
  'attack', 'trial', 'explosion', 'outbreak', 'epidemic', 'rebellion',
  'raid', 'crash', 'fire', 'storm',
  'hearing', 'inquiry', 'investigation', 'inquest', 'tribunal', 'ruling',
  'settlement', 'affair', 'scandal', 'dispute', 'debate', 'negotiation',
  'summit', 'conference', 'wreck', 'sinking', 'disappearance', 'collapse',
  'arrest', 'conviction', 'appeal', 'lawsuit', 'indictment', 'allegation',
  'conspiracy', 'plot', 'coup', 'uprising', 'revolt', 'protest', 'strike',
  'riot', 'boycott', 'bombing', 'shooting', 'murder', 'assassination',
  'robbery', 'heist', 'theft', 'fraud', 'leak', 'purge', 'mutiny',
  'standoff', 'ordeal', 'controversy', 'catastrophe', 'accident',
  'evacuation', 'takeover', 'resignation', 'dismissal', 'defection',
  'surrender', 'withdrawal', 'invasion', 'blockade', 'embargo', 'breakup',
  'finding',
  'play', 'film', 'movie', 'novel', 'poem', 'song', 'show', 'episode',
  'photo', 'photograph', 'picture', 'image', 'painting', 'statue',
  'idea', 'theory', 'concept', 'claim', 'report', 'article', 'essay',
  'paper', 'study', 'book', 'speech', 'account', 'version', 'document',
]);

const LOCALLY_DEFINED_FOLLOW_RE = /^(?:of|called|named|who|which|that|whose|known|titled|labeled|describing|showing)\b/i;
const TEMPORAL_BACKREF_RE =
  /(?:^|[.!?]\s+)(?:[Aa]fter|[Ff]ollowing|[Ss]ince|[Bb]efore|[Dd]espite|[Dd]uring)\s+the\s+((?:[A-Z][a-zA-Z'-]*\s+){1,2})([a-z][a-z'-]{2,})\b(?:\s+([a-z]+))?/g;

function stemSimple(word: string): string {
  const lower = word.toLowerCase();
  if (lower.length > 4 && lower.endsWith('ies')) {
    return `${lower.slice(0, -3)}y`;
  }
  if (lower.length > 4 && lower.endsWith('s') && !lower.endsWith('ss')) {
    return lower.slice(0, -1);
  }
  return lower;
}

function hasTokenOrStem(haystack: string, token: string): boolean {
  const stem = stemSimple(token);
  const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${escaped}`, 'i').test(haystack);
}

const DEVICE_SYNONYMS = ['device', 'machine', 'mechanism', 'computer', 'instrument', 'apparatus', 'contraption'];

function hasAnaphoricMatch(haystack: string, noun: string): boolean {
  if (hasTokenOrStem(haystack, noun)) return true;
  if (noun === 'device' || noun === 'machine' || noun === 'mechanism') {
    return DEVICE_SYNONYMS.some((syn) => hasTokenOrStem(haystack, syn));
  }
  return false;
}

function hasPersonReferent(text: string): boolean {
  if (!text) return false;
  if (PERSON_ROLE_RE.test(text)) return true;
  // Look for a mid-sentence or multi-word capitalized proper noun (excluding common stopwords/months/days).
  const words = text.split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i += 1) {
    const raw = words[i].replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '');
    if (raw.length < 2) continue;
    const base = raw.replace(/['’]s$/i, '');
    if (!/^[A-Z][a-zA-Z'-]{1,}$/.test(base)) continue;
    const lower = base.toLowerCase();
    if (ENTITY_STOPWORDS.has(lower)) continue;
    if (i > 0) return true;
  }
  return false;
}

/**
 * Checks a single sentence for a restrictive/reactive mid-scene predicate whose
 * subject was NOT introduced in `articleTitle` or `localContext` — unlike the
 * legacy check, an unrelated capitalized word elsewhere does NOT silence it.
 */
function findUnintroducedMidSceneSubject(
  sentence: string,
  articleTitle: string | undefined,
  localContext: string
): string | null {
  const trimmed = normalizeWhitespace(sentence).replace(/^\(\s*/, '');
  if (!trimmed) return null;

  let probe = trimmed;
  const commaIdx = probe.indexOf(',');
  if (commaIdx > 0 && commaIdx < 60) {
    const afterClause = probe.slice(commaIdx + 1).trim();
    if (/^\p{Lu}/u.test(afterClause) && MID_SCENE_PREDICATE_RE.test(afterClause)) {
      probe = afterClause;
    }
  }

  const match = MID_SCENE_PREDICATE_RE.exec(probe);
  if (!match) return null;
  const subject = match[1].trim();
  const titleTokens = new Set(
    stripDisambiguator(articleTitle || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2)
  );
  const subjectTokens = subject
    .split(/\s+/)
    .map((w) => w.replace(/^[^A-Za-zÀ-ÖØ-öø-ÿ]+|[^A-Za-zÀ-ÖØ-öø-ÿ'’-]+$/g, '').replace(/['’]s$/i, '').toLowerCase())
    .filter((w) => w.length > 1 && !CONTENT_STOPWORDS.has(w) && !titleTokens.has(w));

  if (subjectTokens.length === 0) return null;
  const ctxLower = localContext.toLowerCase();
  const introduced = subjectTokens.some((tok) => {
    const re = new RegExp(`\\b${tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i');
    return re.test(ctxLower);
  });
  return introduced ? null : subject;
}

/**
 * Sequential local context continuity validator (ADR-0022).
 *
 * Every non-hook card must be understandable using ONLY:
 *   1. The card itself (earlier sentences within the same card)
 *   2. Card 0 (the hook)
 *   3. The immediately preceding card (`cards[i - 1]`)
 *   4. The article title
 *
 * Cards `i - 2` and earlier are intentionally EXCLUDED from the lookback window.
 */
export function validateNarrativeContext(
  hookText: string,
  cards: Array<{ text: string }>,
  articleTitle?: string
): ContextViolation | null {
  const cleanTitle = stripDisambiguator(articleTitle || '');
  const cleanHook = normalizeWhitespace(hookText);

  for (let i = 0; i < cards.length; i += 1) {
    const cardText = normalizeWhitespace(cards[i].text);
    const prevCardText = i > 0 ? normalizeWhitespace(cards[i - 1].text) : '';
    const priorWindow = [cleanHook, prevCardText].filter(Boolean).join(' ');
    const baseContext = [cleanTitle, priorWindow].filter(Boolean).join(' ');
    const sentences = splitSentencesSafe(cardText, articleTitle);

    for (let sIdx = 0; sIdx < sentences.length; sIdx += 1) {
      const sentence = sentences[sIdx];
      const priorInCard = sentences.slice(0, sIdx).join(' ');
      const localContext = [baseContext, priorInCard].filter(Boolean).join(' ');
      const probe = sentence.replace(/^\(\s*/, '');

      // A. Reactive/restrictive mid-scene jump on EVERY sentence (not just sIdx === 0)
      const midSceneSubject = findUnintroducedMidSceneSubject(sentence, articleTitle, localContext);
      if (midSceneSubject) {
        return {
          cardIndex: i,
          reason: 'unintroduced_context',
          detail: midSceneSubject.toLowerCase(),
        };
      }

      // B. Sentence-initial pronouns / demonstratives / former-latter
      if (sIdx === 0) {
        const formerMatch = /^the\s+(former|latter)\b/i.exec(probe);
        if (formerMatch) {
          const hasPair = /\b(?:and|or)\b/i.test(priorWindow);
          if (!hasPair) {
            return { cardIndex: i, reason: 'dangling_pronoun', detail: `the ${formerMatch[1].toLowerCase()}` };
          }
        }

        const demoNpMatch = /^(?:this|that|these|those)\s+([a-z][a-z-]{2,})\b/i.exec(probe);
        if (demoNpMatch) {
          const noun = demoNpMatch[1].toLowerCase();
          if (!CONTENT_STOPWORDS.has(noun) && !/^(?:is|are|was|were|has|have|had|can|could|will|would|may|might|did|does|made|became|led|caused|means|shows|suggests)$/i.test(noun)) {
            if (!hasTokenOrStem(localContext, noun)) {
              return { cardIndex: i, reason: 'dangling_pronoun', detail: `${demoNpMatch[0].toLowerCase()}` };
            }
          }
        }

        const personOpenerMatch = /^(he|she|his|her)\b/i.exec(probe);
        if (personOpenerMatch) {
          if (!hasPersonReferent(baseContext)) {
            return { cardIndex: i, reason: 'dangling_pronoun', detail: personOpenerMatch[1].toLowerCase() };
          }
        }

        const bareOtherOpener = /^(it|its|they|their|this|that|these|those)\b/i.exec(probe);
        if (bareOtherOpener && !demoNpMatch && !priorWindow) {
          return { cardIndex: i, reason: 'dangling_pronoun', detail: bareOtherOpener[1].toLowerCase() };
        }
      }

      // C. Mid-sentence dangling person object/reflexive pronouns without any person referent
      const midPersonMatch = /\b(him|himself|herself|themselves)\b/i.exec(probe);
      if (midPersonMatch) {
        const beforePronoun = probe.slice(0, midPersonMatch.index);
        if (!hasPersonReferent([localContext, beforePronoun].filter(Boolean).join(' '))) {
          return { cardIndex: i, reason: 'dangling_pronoun', detail: midPersonMatch[1].toLowerCase() };
        }
      }

      // D. Unintroduced definite anaphoric nouns (including plural forms and 0–2 modifiers
      // such as proper nouns: "the signal", "the inquiries", "the Gibraltar hearings").
      const defPhraseRe = /\b[Tt]he\s+((?:[A-Za-z][A-Za-z'-]*)(?:\s+[A-Za-z][A-Za-z'-]*){0,2})(?:\s+([a-z]+))?/g;
      for (const m of probe.matchAll(defPhraseRe)) {
        const tokens = m[1].split(/\s+/).filter(Boolean);
        const trailing = (m[2] || '').toLowerCase();
        for (let t = 0; t < tokens.length; t += 1) {
          const tok = tokens[t];
          if (!/^[a-z]{4,}$/.test(tok)) continue;
          const noun = stemSimple(tok);
          if (!ANAPHORIC_STORY_NOUNS.has(noun)) continue;
          // Skip if defined locally right after ("the secret of...", "the plant called...").
          const follower = t + 1 < tokens.length ? tokens[t + 1].toLowerCase() : trailing;
          if (follower && LOCALLY_DEFINED_FOLLOW_RE.test(follower)) continue;
          const modifiers = tokens.slice(0, t);
          const properModifiers = modifiers.filter(
            (w) => /^[A-Z][a-zA-Z'-]{1,}$/.test(w) && !ENTITY_STOPWORDS.has(w.toLowerCase())
          );
          const headKnown = hasAnaphoricMatch(localContext, noun);
          const modifiersKnown = properModifiers.every((mod) => hasTokenOrStem(localContext, mod));
          if (!headKnown || !modifiersKnown) {
            const phrase = [...modifiers, tok].join(' ').toLowerCase();
            return { cardIndex: i, reason: 'unintroduced_context', detail: `the ${phrase}` };
          }
        }
      }

      // E. Temporal/causal back-reference with proper-noun modifier + lowercase head noun
      // (e.g. "After the Gibraltar hearings, ...", "Following the Watergate break-in, ...").
      for (const m of probe.matchAll(TEMPORAL_BACKREF_RE)) {
        const rawModifiers = (m[1] || '').trim();
        const rawNoun = m[2].toLowerCase();
        const follower = (m[3] || '').toLowerCase();
        if (follower && (LOCALLY_DEFINED_FOLLOW_RE.test(follower) || /^(?:in|at|on)$/i.test(follower))) continue;
        const noun = stemSimple(rawNoun);
        const properModifiers = rawModifiers
          .split(/\s+/)
          .filter((w) => /^[A-Z][a-zA-Z'-]{1,}$/.test(w) && !ENTITY_STOPWORDS.has(w.toLowerCase()));
        const headKnown = hasAnaphoricMatch(localContext, noun);
        const modifiersKnown = properModifiers.every((mod) => hasTokenOrStem(localContext, mod));
        if (!headKnown || !modifiersKnown) {
          const phrase = [rawModifiers, rawNoun].filter(Boolean).join(' ').toLowerCase();
          return { cardIndex: i, reason: 'unintroduced_context', detail: `the ${phrase}` };
        }
      }

      // F. Unanchored relative time phrase on a body card with no explicit date anchor
      // in the hook, immediately preceding card, or earlier sentence of the same card.
      const relMatch = HOOK_RELATIVE_TIME_RE.exec(probe);
      if (relMatch) {
        const beforeRel = probe.slice(0, relMatch.index);
        if (!EXPLICIT_DATE_ANCHOR_RE.test(`${localContext} ${beforeRel}`)) {
          return { cardIndex: i, reason: 'unintroduced_context', detail: relMatch[0].toLowerCase() };
        }
      }
    }
  }

  return null;
}

/**
 * Defense-in-depth grounding verifier (ADR-0022):
 *  1. Strictly enforces verbatim match against the source candidate (no rewriting).
 *  2. Checks every sentence for unintroduced mid-scene context jumps.
 *  3. Passes the structural quality gate.
 */
export function verifyFactGrounding(
  generatedText: string,
  sourceText: string,
  articleTitle?: string
): GroundingCheckResult {
  if (!isVerbatimMatch(generatedText, sourceText)) {
    return { grounded: false, reason: 'non_verbatim' };
  }

  const genSentences = splitSentencesSafe(generatedText, articleTitle);
  for (let i = 0; i < genSentences.length; i += 1) {
    const priorInCard = genSentences.slice(0, i).join(' ');
    const midSceneSubject = findUnintroducedMidSceneSubject(genSentences[i], articleTitle, priorInCard);
    if (midSceneSubject) {
      return { grounded: false, reason: `missing_context_jump:${midSceneSubject.toLowerCase()}` };
    }
  }

  const gate = evaluateStructuralGate(generatedText, articleTitle);
  if (!gate.passed) {
    return { grounded: false, reason: `gate_failed:${gate.rejectReason}` };
  }

  return { grounded: true };
}

export interface HookValidationResult {
  passed: boolean;
  rejectReason?: string;
}

const MIN_HOOK_CHARS = 70;
const MIN_HOOK_WORDS = 12;

const HOOK_MID_NARRATIVE_OPENER_RE =
  /^(?:because\b|since\s+(?!(?:\d{3,4}|the\s+\d{3,4}|early|late|mid-|ancient|medieval|modern)\b)|as\s+a\s+result\b|consequently\b|for\s+this\s+reason\b|in\s+response\b|in\s+return\b|instead(?:\s+of)?\b|by\s+then\b|after\s+(?:that|this|these|those|which)\b|afterwards?\b|eventually\b|ultimately\b|later\b|earlier\b|soon\s+after\b|following\s+(?:this|that|these|those)\b|meanwhile\b|on\s+the\s+other\s+hand\b|that\s+same\s+(?:day|night|morning|week|month|year|century)\b|the\s+(?:last|final|next|previous|prior|following|other|same)\b)/i;

const HOOK_ANAPHORIC_OPENER_RE =
  /^the\s+(?:idea|concept|theory|crash|accident|wreck|disaster|story|tale|photo|photograph|picture|pictures|image|images|painting|film|movie|book|play|report|document|article|study|finding|discovery|anomaly|effect|phenomenon|mystery|case|incident|claim|belief|project|plan|method|experiment|event|trial|hearing|verdict|affair)\b(?!\s+(?:of|that|which|who|called|named|titled|known)\b)/i;

const HOOK_PHYSICAL_DESC_OPENER_RE =
  /^[A-Z][a-zA-Z'-]+(?:\s+[A-Z][a-zA-Z'-]+)?\s+was\s+described\s+as\b/;

const HOOK_RELATIVE_TIME_RE =
  /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|several|many|a\s+few)\s+(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?|decades?)\s+(?:earlier|later|beforehand|afterwards?|previously)\b|\bthe\s+(?:previous|following|next)\s+(?:day|morning|afternoon|evening|night|week|month|year)\b/i;

const EXPLICIT_DATE_ANCHOR_RE =
  /\b(?:1\d{3}|20\d{2}|[1-9]\d{1,2}\s*(?:BCE?|CE|AD))\b|\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\b/;

const HOOK_PERSON_PRONOUN_RE = /\b(he|she|him|himself|herself|his|her)\b/i;

const EPONYM_FOLLOW_RE =
  /^\s+(?:schemes?|tests?|effects?|laws?|theorems?|paradox(?:es)?|principles?|syndromes?|diseases?|viruses?|variants?|methods?|models?|machines?|numbers?|scales?|rules?|buttons?|boxes?|knots?|waves?|rays?)\b/i;

function hasHookPersonAntecedent(prefix: string, titleTokens: string[]): boolean {
  if (!prefix.trim()) return false;
  if (titleTokens.some((tok) => hasTokenOrStem(prefix, tok))) return true;
  if (PERSON_ROLE_RE.test(prefix)) return true;

  const wordRe = /\b[A-Z][a-zA-Z'-]{1,}(?:['’]s)?\b/g;
  for (const m of prefix.matchAll(wordRe)) {
    const idx = m.index ?? 0;
    if (idx === 0) continue;
    const base = m[0].replace(/['’]s$/i, '');
    if (ENTITY_STOPWORDS.has(base.toLowerCase())) continue;
    const after = prefix.slice(idx + m[0].length);
    if (EPONYM_FOLLOW_RE.test(after)) continue;
    return true;
  }
  return false;
}

/**
 * Stricter standalone gate for Card 0 (`hook`) candidates selected by the LLM.
 * Body cards may resolve against Card 0 or `facts[i - 1]`, but Card 0 stands
 * completely alone and must introduce the topic without mid-narrative openers,
 * fragments, unanchored relative dates, or unresolved person pronouns.
 */
export function validateHookCandidate(
  rawText: string,
  articleTitle?: string,
  meta?: { sectionTitle?: string; sourceKind?: string }
): HookValidationResult {
  const clean = normalizeWhitespace(rawText);
  if (!clean) return { passed: false, rejectReason: 'too_short_hook' };

  const gate = evaluateStructuralGate(clean, articleTitle);
  if (!gate.passed) {
    return { passed: false, rejectReason: gate.rejectReason };
  }

  const text = gate.text;
  const words = text.split(/\s+/).filter(Boolean);
  if (text.length < MIN_HOOK_CHARS || words.length < MIN_HOOK_WORDS) {
    return { passed: false, rejectReason: 'too_short_hook' };
  }

  if (HOOK_MID_NARRATIVE_OPENER_RE.test(text)) {
    return { passed: false, rejectReason: 'mid_narrative_opener' };
  }

  if (HOOK_ANAPHORIC_OPENER_RE.test(text)) {
    return { passed: false, rejectReason: 'anaphoric_hook_opener' };
  }

  if (HOOK_PHYSICAL_DESC_OPENER_RE.test(text)) {
    return { passed: false, rejectReason: 'weak_description_hook' };
  }

  const relMatch = HOOK_RELATIVE_TIME_RE.exec(text);
  if (relMatch) {
    const beforeRel = text.slice(0, relMatch.index);
    if (!EXPLICIT_DATE_ANCHOR_RE.test(beforeRel)) {
      return { passed: false, rejectReason: 'relative_time_reference' };
    }
  }

  const cleanTitle = stripDisambiguator(articleTitle || '');
  const titleTokens = cleanTitle
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !CONTENT_STOPWORDS.has(w));
  const isLead =
    (meta?.sectionTitle || '').toLowerCase() === 'lead' ||
    meta?.sourceKind === 'wikipedia_summary';
  const hasTitleToken =
    titleTokens.length === 0 || titleTokens.some((tok) => hasTokenOrStem(text, tok));
  if (!hasTitleToken && !isLead) {
    return { passed: false, rejectReason: 'missing_topic_intro' };
  }

  const pronounMatch = HOOK_PERSON_PRONOUN_RE.exec(text);
  if (pronounMatch) {
    const beforePronoun = text.slice(0, pronounMatch.index);
    if (!hasHookPersonAntecedent(beforePronoun, titleTokens)) {
      return { passed: false, rejectReason: 'unresolved_hook_pronoun' };
    }
  }

  return { passed: true };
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
      try {
        const response = await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema,
          },
        });
        recordUpstreamCall('gemini', 'ok');
        return response.text || '';
      } catch (err) {
        recordUpstreamCall('gemini', 'error');
        throw err;
      }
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

function isPermissionOrBillingError(err: unknown): boolean {
  const msg = String((err as { message?: string })?.message || err || '');
  const status = (err as { status?: number; statusCode?: number })?.status ??
    (err as { statusCode?: number })?.statusCode;
  return (
    status === 403 ||
    /\b403\b|PERMISSION_DENIED|free tier is not available|API_KEY_INVALID/i.test(msg)
  );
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
 * Curates a verbatim Hook + 3-Act deck (${MIN_FACTS}–${MAX_FACTS} body cards)
 * strictly by candidate index (ADR-0022). Handles missing keys, disabled flag,
 * rate limits, shared 429 cooldown, `skip: true`, verbatim checks, 3-act
 * completeness, local context continuity, and one hardened repair retry.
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

  const shortlisted = buildActAwareShortlist(input.candidates, AI_CURATION_MAX_SHORTLIST);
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

  const candidateText = (c: ScoredCandidate): string => c.verbatimText ?? c.text;
  const sectionList = Array.from(new Set(shortlisted.map((c) => c.sectionTitle))).join(', ');
  const formattedCandidates = shortlisted
    .map((c, idx) => {
      const text = candidateText(c);
      const overlapsLead =
        Boolean(input.leadSummary) && hasContentOverlap(text, input.leadSummary, input.articleTitle);
      const meta = overlapsLead
        ? `${c.sectionTitle} | ${c.sourceKind} | OVERLAPS_LEAD`
        : `${c.sectionTitle} | ${c.sourceKind}`;
      return `[${idx}] (${meta}) ${text}`;
    })
    .join('\n');

  const basePrompt = [
    `Article Title: ${input.articleTitle}`,
    `Lead Summary: ${input.leadSummary.slice(0, 400)}`,
    `Sections Represented: ${sectionList}`,
    `Shortlisted Candidates (${shortlisted.length}):`,
    formattedCandidates,
    'Note: Candidates tagged OVERLAPS_LEAD restate the default lead hook — avoid selecting them as body facts unless you choose a different hook.',
  ].join('\n\n');

  const invokeAdapterWithGuard = async (
    prompt: string
  ): Promise<{ ok: true; rawJson: string } | { ok: false; fallbackReason: string }> => {
    if (isAiCurationInCooldown()) {
      return { ok: false, fallbackReason: 'llm_cooldown' };
    }
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        await waitForRateLimitSlot(maxRpm);
        const rawJson = await adapter.generateJson({
          model,
          systemInstruction: CURATION_SYSTEM_INSTRUCTION,
          prompt,
          responseSchema: CURATION_RESPONSE_SCHEMA,
        });
        return { ok: true, rawJson };
      } catch (err) {
        if (isPermissionOrBillingError(err)) {
          const cooldownMs = options.quotaCooldownMs ?? getQuotaCooldownMs();
          quotaCooldownUntilMs = Date.now() + cooldownMs;
          console.warn(
            `[AiCurator] "${input.articleTitle}" ${providerLabel} access denied (403/billing) — pausing LLM curation for ${Math.round(cooldownMs / 1000)}s; check your API key/billing in Settings > Secrets. Deterministic selection serves meanwhile.`
          );
          return { ok: false, fallbackReason: 'llm_error:permission_denied' };
        }
        if (isQuotaError(err)) {
          const cooldownMs = options.quotaCooldownMs ?? getQuotaCooldownMs();
          quotaCooldownUntilMs = Date.now() + cooldownMs;
          console.warn(
            `[AiCurator] "${input.articleTitle}" ${providerLabel} quota exhausted — pausing LLM curation for ${Math.round(cooldownMs / 1000)}s; deterministic selection serves meanwhile.`
          );
          return { ok: false, fallbackReason: `llm_error:${(err as Error)?.message || String(err)}` };
        }
        if (isRetryableStatusError(err) && attempt < maxRetries) {
          const delay = baseBackoffMs * Math.pow(2, attempt);
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
        return { ok: false, fallbackReason: `llm_error:${(err as Error)?.message || String(err)}` };
      }
    }
    return { ok: false, fallbackReason: 'llm_error:exhausted_retries' };
  };

  type ParsedPayload = {
    skip?: boolean;
    skipReason?: string;
    hook?: { sourceCandidateIndex?: unknown } | null;
    facts?: Array<{ sourceCandidateIndex?: unknown; text?: unknown; label?: string; arcStage?: unknown }>;
  };

  type AttemptResult =
    | { kind: 'skip'; skipReason?: string }
    | { kind: 'invalid_json' }
    | {
        kind: 'invalid';
        violations: string[];
        fallbackReason: string;
        rejectedByGrounding: Array<{ text: string; reason: string }>;
      }
    | {
        kind: 'ok';
        accepted: CuratedFactOutput[];
        hookText?: string;
        hookCandidateIndex?: number;
        rejectedByGrounding: Array<{ text: string; reason: string }>;
      };

  const parseValidateAtomic = (json: string): AttemptResult => {
    let parsed: ParsedPayload;
    try {
      parsed = JSON.parse(json) as ParsedPayload;
    } catch {
      return { kind: 'invalid_json' };
    }
    if (parsed?.skip === true) return { kind: 'skip', skipReason: parsed.skipReason };

    const violations: string[] = [];
    const hardViolations: string[] = [];
    const rejectedByGrounding: Array<{ text: string; reason: string }> = [];
    const seenIndices = new Set<number>();

    let hookCandidateIndex: number | undefined;
    let hookText: string | undefined;
    if (parsed?.hook != null) {
      const hIdx = parsed.hook.sourceCandidateIndex;
      if (typeof hIdx !== 'number' || !Number.isInteger(hIdx) || hIdx < 0 || hIdx >= shortlisted.length) {
        // Recoverable: fall back to leadSummary instead of discarding a valid deck.
        violations.push(`invalid_hook_index:${String(hIdx)}`);
        rejectedByGrounding.push({ text: '', reason: `invalid_hook_index:${String(hIdx)}` });
      } else {
        const hookSource = shortlisted[hIdx];
        const candidateHook = candidateText(hookSource);
        const boundedHook = boundHookText(candidateHook, 45, 260, input.articleTitle);
        const gate = validateHookCandidate(boundedHook, input.articleTitle, {
          sectionTitle: hookSource.sectionTitle,
          sourceKind: hookSource.sourceKind,
        });
        if (!gate.passed) {
          // Recoverable: fall back to leadSummary instead of discarding a valid deck.
          violations.push(`invalid_hook_gate:${gate.rejectReason}`);
          rejectedByGrounding.push({ text: candidateHook, reason: `invalid_hook_gate:${gate.rejectReason}` });
        } else {
          hookCandidateIndex = hIdx;
          hookText = boundedHook;
          seenIndices.add(hIdx);
        }
      }
    }

    const rawEffectiveHook = hookText ?? input.leadSummary;
    const effectiveHookText = rawEffectiveHook
      ? boundHookText(rawEffectiveHook, 45, 260, input.articleTitle)
      : '';
    const accepted: CuratedFactOutput[] = [];
    const seenText = new Set<string>();

    for (const item of parsed?.facts || []) {
      const idx = item.sourceCandidateIndex;
      if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= shortlisted.length) {
        const rawText = typeof item.text === 'string' ? item.text.trim() : '';
        violations.push(`invalid_source_index:${String(idx)}`);
        hardViolations.push(`invalid_source_index:${String(idx)}`);
        rejectedByGrounding.push({ text: rawText, reason: `invalid_source_index:${String(idx)}` });
        continue;
      }
      if (seenIndices.has(idx)) {
        // Recoverable: prune the duplicate and keep evaluating if enough facts survive.
        const srcText = candidateText(shortlisted[idx]);
        violations.push(`duplicate_source_index:${idx}`);
        rejectedByGrounding.push({ text: srcText, reason: `duplicate_source_index:${idx}` });
        continue;
      }
      seenIndices.add(idx);

      const source = shortlisted[idx];
      const canonicalText = candidateText(source);

      // Defense in depth: if a caller/model echoes `text`, reject any rewrite
      // rather than silently substituting or accepting paraphrased prose.
      if (typeof item.text === 'string' && item.text.trim().length > 0 && !isVerbatimMatch(item.text, canonicalText)) {
        violations.push(`non_verbatim:${idx}`);
        hardViolations.push(`non_verbatim:${idx}`);
        rejectedByGrounding.push({ text: item.text.trim(), reason: 'non_verbatim' });
        continue;
      }

      const gate = verifyFactGrounding(canonicalText, canonicalText, input.articleTitle);
      if (!gate.grounded) {
        // Standalone mid-scene jumps may resolve via hook/previous card, so only
        // fail hard structural issues here; context continuity checks below
        // evaluate across the actual hook + prior-card window.
        if (!gate.reason?.startsWith('missing_context_jump') && gate.reason !== 'gate_failed:dangling_pronoun') {
          violations.push(`${gate.reason}:${idx}`);
          rejectedByGrounding.push({ text: canonicalText, reason: gate.reason || 'grounding_failed' });
          continue;
        }
      }

      if (effectiveHookText && hasContentOverlap(canonicalText, effectiveHookText, input.articleTitle)) {
        // Recoverable: prune the hook-overlapping card instead of discarding the whole deck.
        violations.push(`hook_overlap:${idx}`);
        rejectedByGrounding.push({ text: canonicalText, reason: 'hook_overlap' });
        continue;
      }

      const fp = canonicalText.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 70);
      if (seenText.has(fp)) {
        violations.push(`duplicate_text:${idx}`);
        continue;
      }
      seenText.add(fp);

      const { label, labelSource } = normalizeLabel(item.label, canonicalText, source.sectionTitle);
      accepted.push({
        text: canonicalText,
        label,
        labelSource,
        score: source.score,
        sourceCandidateIndex: idx,
        ...(ARC_STAGES.includes(item.arcStage as ArcStage) ? { arcStage: item.arcStage as ArcStage } : {}),
      });
    }

    if (accepted.length < MIN_FACTS) {
      violations.push(`insufficient_grounded_facts:${accepted.length}`);
      return {
        kind: 'invalid',
        violations,
        fallbackReason: `insufficient_grounded_facts:${accepted.length}`,
        rejectedByGrounding,
      };
    }
    if (hardViolations.length > 0) {
      return {
        kind: 'invalid',
        violations,
        fallbackReason: 'validation_failed',
        rejectedByGrounding,
      };
    }
    if (accepted.length > MAX_FACTS) {
      violations.push(`deck_cap_exceeded:${accepted.length}>${MAX_FACTS}`);
      return {
        kind: 'invalid',
        violations,
        fallbackReason: `deck_cap_exceeded:${accepted.length}`,
        rejectedByGrounding,
      };
    }

    const arcViolation = validateArcOrder(accepted);
    if (arcViolation !== null) {
      violations.push(arcViolation);
      return {
        kind: 'invalid',
        violations,
        fallbackReason: 'arc_order_invalid',
        rejectedByGrounding,
      };
    }

    const contextViolation = validateNarrativeContext(effectiveHookText, accepted, input.articleTitle);
    if (contextViolation !== null) {
      const badCard = accepted[contextViolation.cardIndex];
      const badSnippet = badCard ? badCard.text.slice(0, 80) : '';
      const badRef = badCard ? ` [candidate ${badCard.sourceCandidateIndex}]` : '';
      violations.push(
        `card ${contextViolation.cardIndex}${badRef} ${contextViolation.reason}:${contextViolation.detail}` +
          (badSnippet ? ` ("${badSnippet}")` : '')
      );
      rejectedByGrounding.push({
        text: badCard?.text ?? '',
        reason: `${contextViolation.reason}:${contextViolation.detail}`,
      });
      return {
        kind: 'invalid',
        violations,
        fallbackReason: contextViolation.reason,
        rejectedByGrounding,
      };
    }

    if (violations.length > 0) {
      console.log(
        `[AiCurator] "${input.articleTitle}" pruned ${violations.length} recoverable item(s) and kept ${accepted.length} valid facts: ${violations.join('; ')}`
      );
    }

    return {
      kind: 'ok',
      accepted,
      ...(hookText !== undefined ? { hookText, hookCandidateIndex } : {}),
      rejectedByGrounding,
    };
  };

  let call = await invokeAdapterWithGuard(basePrompt);
  if (!call.ok) {
    return {
      usedLlm: false,
      skippedByLlm: false,
      facts: [],
      rejectedByGrounding: [],
      fallbackReason: call.fallbackReason,
    };
  }

  for (let arcAttempt = 0; arcAttempt <= 1; arcAttempt += 1) {
    const attempt = parseValidateAtomic(call.rawJson);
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
      console.log(`[AiCurator] invalidJson: "${input.articleTitle}" attempt ${arcAttempt + 1}`);
      if (arcAttempt === 1) {
        return {
          usedLlm: false,
          skippedByLlm: false,
          facts: [],
          rejectedByGrounding: [],
          fallbackReason: 'invalid_json_response',
        };
      }
      const jsonRepairPrompt = [
        basePrompt,
        'Previous response was not valid JSON. Return ONLY one complete, valid JSON object matching the schema with no markdown fences, no commentary, and no `text` field.',
      ].join('\n\n');
      call = await invokeAdapterWithGuard(jsonRepairPrompt);
      if (!call.ok) {
        return {
          usedLlm: false,
          skippedByLlm: false,
          facts: [],
          rejectedByGrounding: [],
          fallbackReason: call.fallbackReason,
        };
      }
      continue;
    }
    if (attempt.kind === 'ok') {
      return {
        usedLlm: true,
        skippedByLlm: false,
        ...(attempt.hookText !== undefined
          ? { hookText: attempt.hookText, hookCandidateIndex: attempt.hookCandidateIndex }
          : {}),
        facts: attempt.accepted,
        rejectedByGrounding: attempt.rejectedByGrounding,
      };
    }

    console.log(
      `[AiCurator] validationViolation: "${input.articleTitle}" attempt ${arcAttempt + 1}: ${attempt.violations.join('; ')}`
    );
    if (arcAttempt === 1) {
      return {
        usedLlm: false,
        skippedByLlm: false,
        facts: [],
        rejectedByGrounding: attempt.rejectedByGrounding,
        fallbackReason: attempt.fallbackReason,
      };
    }

    const hookHint = attempt.violations.some((v) => v.startsWith('invalid_hook_'))
      ? ' Omit `hook` (to use the lead summary) or pick a self-contained hook candidate that introduces the topic with full context.'
      : '';
    const repairPrompt = [
      basePrompt,
      `Previous attempt was rejected for: ${attempt.violations.join('; ')}. Return ONLY valid unique candidate indices with NO \`text\` field, include all 3 acts (background -> event -> outcome) with ${MIN_FACTS}-${MAX_FACTS} body cards, ensure forward chronology, and ensure every card resolves against itself, the hook, or the immediately preceding card.${hookHint}`,
    ].join('\n\n');

    call = await invokeAdapterWithGuard(repairPrompt);
    if (!call.ok) {
      return {
        usedLlm: false,
        skippedByLlm: false,
        facts: [],
        rejectedByGrounding: attempt.rejectedByGrounding,
        fallbackReason: call.fallbackReason,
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

// ---------------------------------------------------------------------------
// Curated Topic Save Gate — Rules 1 (Hook), 2 (3-Act Arc), 3 (Local Context)
// ---------------------------------------------------------------------------

export type TopicRuleName = 'hook' | 'three_act_arc' | 'local_context';

export interface TopicRuleResult {
  rule: TopicRuleName;
  passed: boolean;
  reason?: string;
}

export interface TopicEvaluationResult {
  passed: boolean;
  evaluatedBy: 'deterministic' | 'llm';
  rules: {
    hook: TopicRuleResult;
    threeActArc: TopicRuleResult;
    localContext: TopicRuleResult;
  };
  violations: string[];
  failedRule?: TopicRuleName;
  failingCardIndex?: number;
  fallbackReason?: string;
}

export const CURATION_EVAL_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    hookPass: {
      type: Type.BOOLEAN,
      description: 'True only if Card 0 is a standalone, intriguing hook that introduces the topic and makes a reader curious.',
    },
    hookReason: {
      type: Type.STRING,
      description: 'Brief explanation for hookPass.',
    },
    threeActPass: {
      type: Type.BOOLEAN,
      description: 'True only if cards after Card 0 follow a coherent 3-act narrative arc (Act I setup -> Act II event/turn -> Act III resolution/outcome).',
    },
    threeActReason: {
      type: Type.STRING,
      description: 'Brief explanation for threeActPass.',
    },
    contextPass: {
      type: Type.BOOLEAN,
      description: 'True only if every non-hook card has enough context on its own or every relative reference appears in Card 0 (hook) or the immediately preceding card.',
    },
    contextReason: {
      type: Type.STRING,
      description: 'Brief explanation for contextPass, naming the exact unintroduced phrase if false.',
    },
    failingCardIndex: {
      type: Type.INTEGER,
      description: '0-based index into body cards (after the hook) for the first failing card, or -1 if none.',
    },
  },
  required: ['hookPass', 'hookReason', 'threeActPass', 'threeActReason', 'contextPass', 'contextReason'],
};

const EVALUATION_SYSTEM_INSTRUCTION = [
  'You are a strict editorial quality gate for Riffle.',
  'Evaluate whether a curated topic deck satisfies ALL THREE rules before it may be saved:',
  'Rule 1 (hookPass): Card 0 (the intro card) must be a compelling, standalone hook that clearly introduces what the topic is and gets a reader interested. Fail if it is dry metadata, a fragment, a mid-story spoiler, a bare anaphoric opener ("The idea...", "The crash..."), a physical description with no setup, or assumes unstated prior knowledge.',
  'Rule 2 (threeActPass): Every card after Card 0 must follow a coherent 3-act narrative arc — Act I (background/setup/origin), Act II (event/turning point), Act III (outcome/resolution/legacy) — in forward chronological order with all three acts clearly present.',
  'Rule 3 (contextPass): Every non-hook card must have enough context on its own, OR any relative reference (pronoun, definite event/media phrase like "the play" or "the photo", proper noun back-reference, or relative date) must explicitly appear in Card 0 (hook) or the immediately preceding card (card i-1). Cards i-2 and earlier do NOT count. For example, if Card 2 says "After the Gibraltar hearings, Mary Celeste continued in service..." and Card 1 never mentioned Gibraltar hearings (and neither did the hook), contextPass MUST be false and failingCardIndex must be 1.',
  'Be strict: if ANY rule fails, set that rule boolean to false and explain the exact phrase or card at fault.',
].join('\n');

/**
 * Deterministic evaluator checking all three publication rules:
 *   1. Hook: standalone, engaging-length intro via `validateHookCandidate`.
 *   2. 3-act narrative arc: bounds + `validateArcOrder`.
 *   3. Local context: `validateNarrativeContext` (card itself, hook, or card i-1).
 */
export function evaluateCuratedTopic(
  input: {
    articleTitle: string;
    hookText: string;
    facts: Array<{ text: string; arcStage?: unknown }>;
    hookMeta?: { sectionTitle?: string; sourceKind?: string };
  },
  options: { enforceDeckBounds?: boolean } = {}
): TopicEvaluationResult {
  const enforceBounds = options.enforceDeckBounds ?? true;
  const violations: string[] = [];

  const hookCheck = validateHookCandidate(input.hookText, input.articleTitle, input.hookMeta);
  const hook: TopicRuleResult = hookCheck.passed
    ? { rule: 'hook', passed: true }
    : { rule: 'hook', passed: false, reason: hookCheck.rejectReason || 'invalid_hook' };
  if (!hook.passed) {
    violations.push(`hook:${hook.reason}`);
  }

  let arcReason: string | null = null;
  if (input.facts.length === 0) {
    arcReason = 'no_body_facts';
  } else if (enforceBounds && input.facts.length < MIN_FACTS) {
    arcReason = `too_few_facts:${input.facts.length}<${MIN_FACTS}`;
  } else if (enforceBounds && input.facts.length > MAX_FACTS) {
    arcReason = `too_many_facts:${input.facts.length}>${MAX_FACTS}`;
  } else {
    arcReason = validateArcOrder(input.facts);
  }
  const threeActArc: TopicRuleResult = arcReason === null
    ? { rule: 'three_act_arc', passed: true }
    : { rule: 'three_act_arc', passed: false, reason: arcReason };
  if (!threeActArc.passed) {
    violations.push(`three_act_arc:${threeActArc.reason}`);
  }

  const contextViolation = validateNarrativeContext(input.hookText, input.facts, input.articleTitle);
  const localContext: TopicRuleResult = contextViolation === null
    ? { rule: 'local_context', passed: true }
    : {
        rule: 'local_context',
        passed: false,
        reason: `card ${contextViolation.cardIndex} ${contextViolation.reason}:${contextViolation.detail}`,
      };
  if (!localContext.passed) {
    violations.push(`local_context:${localContext.reason}`);
  }

  const failedRule: TopicRuleName | undefined = !hook.passed
    ? 'hook'
    : !threeActArc.passed
      ? 'three_act_arc'
      : !localContext.passed
        ? 'local_context'
        : undefined;

  return {
    passed: failedRule === undefined,
    evaluatedBy: 'deterministic',
    rules: { hook, threeActArc, localContext },
    violations,
    ...(failedRule ? { failedRule, fallbackReason: `eval_failed:${failedRule}` } : {}),
    ...(contextViolation ? { failingCardIndex: contextViolation.cardIndex } : {}),
  };
}

/**
 * Full topic evaluation gate for saving curated topics:
 *  1. Runs deterministic `evaluateCuratedTopic` first (zero LLM cost on obvious failures).
 *  2. Runs an LLM judge across all 3 rules (hook interest, 3-act narrative coherence,
 *     and semantic local-context continuity against hook + immediately preceding card).
 *
 * Defaults to `failClosed: true` so a topic is not saved when evaluation cannot complete.
 */
export async function evaluateCuratedTopicWithAi(
  input: {
    articleTitle: string;
    hookText: string;
    facts: Array<{ text: string; arcStage?: unknown }>;
    hookMeta?: { sectionTitle?: string; sourceKind?: string };
  },
  options: {
    adapter?: AiGenerateAdapter;
    enforceDeckBounds?: boolean;
    failClosed?: boolean;
    maxRpm?: number;
  } = {}
): Promise<TopicEvaluationResult> {
  const deterministic = evaluateCuratedTopic(input, { enforceDeckBounds: options.enforceDeckBounds });
  if (!deterministic.passed) return deterministic;

  const failClosed = options.failClosed ?? true;
  if (!options.adapter && isAiCurationInCooldown()) {
    if (!failClosed) return deterministic;
    return {
      ...deterministic,
      passed: false,
      violations: ['eval_unavailable:llm_cooldown'],
      fallbackReason: 'eval_unavailable:llm_cooldown',
    };
  }

  const defaultTarget = options.adapter ? null : resolveDefaultAdapterAndModel();
  const runner = options.adapter ?? defaultTarget?.adapter ?? null;
  if (!runner) {
    if (!failClosed) return deterministic;
    return {
      ...deterministic,
      passed: false,
      violations: ['eval_unavailable:no_client'],
      fallbackReason: 'eval_unavailable:no_client',
    };
  }

  const model = defaultTarget ? defaultTarget.model : getAiCurationModel();
  const maxRpm = options.maxRpm ?? getAiMaxRpm();
  const prompt = [
    `Article Title: ${input.articleTitle}`,
    `Card 0 (Intro / Hook): ${input.hookText}`,
    'Body Cards (after Card 0):',
    ...input.facts.map((f, i) => `  [${i}] (${String(f.arcStage ?? 'unspecified')}) ${f.text}`),
    'Evaluate Rule 1 (hookPass), Rule 2 (threeActPass), and Rule 3 (contextPass).',
  ].join('\n');

  try {
    await waitForRateLimitSlot(maxRpm);
    const raw = await runner.generateJson({
      model,
      systemInstruction: EVALUATION_SYSTEM_INSTRUCTION,
      prompt,
      responseSchema: CURATION_EVAL_RESPONSE_SCHEMA,
    });
    const parsed = JSON.parse(extractJsonObject(raw)) as {
      hookPass?: unknown;
      hookReason?: unknown;
      threeActPass?: unknown;
      threeActReason?: unknown;
      contextPass?: unknown;
      contextReason?: unknown;
      failingCardIndex?: unknown;
    };
    const hookPass = parsed?.hookPass === true;
    const threeActPass = parsed?.threeActPass === true;
    const contextPass = parsed?.contextPass === true;

    const hook: TopicRuleResult = hookPass
      ? { rule: 'hook', passed: true }
      : { rule: 'hook', passed: false, reason: String(parsed?.hookReason || 'weak_or_incomplete_hook') };
    const threeActArc: TopicRuleResult = threeActPass
      ? { rule: 'three_act_arc', passed: true }
      : { rule: 'three_act_arc', passed: false, reason: String(parsed?.threeActReason || 'invalid_three_act_arc') };
    const localContext: TopicRuleResult = contextPass
      ? { rule: 'local_context', passed: true }
      : { rule: 'local_context', passed: false, reason: String(parsed?.contextReason || 'unintroduced_context') };

    const violations: string[] = [];
    if (!hook.passed) violations.push(`hook:${hook.reason}`);
    if (!threeActArc.passed) violations.push(`three_act_arc:${threeActArc.reason}`);
    if (!localContext.passed) violations.push(`local_context:${localContext.reason}`);

    const failedRule: TopicRuleName | undefined = !hook.passed
      ? 'hook'
      : !threeActArc.passed
        ? 'three_act_arc'
        : !localContext.passed
          ? 'local_context'
          : undefined;
    const failingCardIndex =
      typeof parsed?.failingCardIndex === 'number' &&
      Number.isInteger(parsed.failingCardIndex) &&
      parsed.failingCardIndex >= 0
        ? parsed.failingCardIndex
        : undefined;

    return {
      passed: failedRule === undefined,
      evaluatedBy: 'llm',
      rules: { hook, threeActArc, localContext },
      violations,
      ...(failedRule ? { failedRule, fallbackReason: `eval_failed:${failedRule}` } : {}),
      ...(failingCardIndex !== undefined ? { failingCardIndex } : {}),
    };
  } catch (err) {
    if (isQuotaError(err)) {
      quotaCooldownUntilMs = Math.max(quotaCooldownUntilMs, Date.now() + getQuotaCooldownMs());
    }
    if (!failClosed) return deterministic;
    const msg = (err as Error)?.message || String(err);
    return {
      ...deterministic,
      passed: false,
      violations: [`eval_error:${msg}`],
      fallbackReason: `eval_error:${msg}`,
    };
  }
}
