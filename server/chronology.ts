import { RiffleFact } from './types.js';
import { buildTakeaways as buildTakeawaysFromTexts, estimateReadSeconds as estimateReadSecondsFromTexts } from '../src/utils/takeaways.js';

/**
 * Chronology & Logic Engine (docs/riffle-v2.md §1.1).
 *
 * Deterministic, LLM-free narrative structuring:
 * 1. Temporal entity extraction (years, relative chronological keywords).
 * 2. Arc-stage classification (Background / Key Event / Outcome) via keyword
 *    heuristics with a positional prior (Wikipedia prose is already roughly
 *    chronological, so this is a re-rank, not a scramble).
 * 3. Stable deterministic ordering: arc stage rank -> first year -> original index.
 * 4. Key-takeaway extraction for the end-of-deck summary card (§2.1).
 */

export type ArcStage = 'background' | 'event' | 'outcome';

const ARC_STAGE_RANK: Record<ArcStage, number> = { background: 0, event: 1, outcome: 2 };

const YEAR_RE = /\b(\d{1,4})\s?(BC|BCE|AD|CE)?\b/gi;

const RELATIVE_KEYWORDS = [
  'before', 'prior to', 'earlier', 'subsequently', 'afterwards', 'later',
  'then', 'finally', 'eventually', 'meanwhile', 'during', 'after',
];

export interface TemporalMarkers {
  years: number[];
  relative: string[];
}

const BARE_THREE_DIGIT_YEAR_PREFIX_RE = /\b(?:in|by|around|circa|ca\.?|c\.?|year|from|until|before|after|between|since|during)\s+$/i;
const QUANTITY_UNIT_SUFFIX_RE = /^\s+(?:lunar\s+)?(?:months?|years?|days?|hours?|minutes?|seconds?|miles?|kilometers?|km|meters?|metres?|feet|ft|inches?|tons?|tonnes?|kg|kilograms?|pounds?|lbs?|percent|%|people|men|women|soldiers|sailors|passengers|ships?|trees?|coins?|gears?|pages?|episodes?|fragments?|volts?|watts?|degrees?|miles)\b/i;

/** Extracts temporal metadata from a sentence: explicit years + relative keywords. */
export function extractTemporalMarkers(sentence: string): TemporalMarkers {
  const years: number[] = [];
  const maxYear = new Date().getFullYear() + 1;
  for (const m of sentence.matchAll(YEAR_RE)) {
    const rawYear = Number(m[1]);
    const hasEra = m[2] != null;
    const isBce = hasEra && /^BCE?$/i.test(m[2]);
    if (isBce && rawYear >= 1 && rawYear <= 9999) {
      years.push(-rawYear);
    } else if (hasEra && rawYear >= 1 && rawYear <= maxYear) {
      years.push(rawYear);
    } else if (!hasEra && rawYear >= 1000 && rawYear <= maxYear) {
      years.push(rawYear);
    } else if (!hasEra && rawYear >= 100 && rawYear < 1000) {
      const startIdx = m.index ?? 0;
      const prefix = sentence.slice(Math.max(0, startIdx - 16), startIdx);
      const suffix = sentence.slice(startIdx + m[0].length, startIdx + m[0].length + 24);
      if (BARE_THREE_DIGIT_YEAR_PREFIX_RE.test(prefix) && !QUANTITY_UNIT_SUFFIX_RE.test(suffix)) {
        years.push(rawYear);
      }
    }
  }
  const lower = sentence.toLowerCase();
  const relative = RELATIVE_KEYWORDS.filter((kw) => new RegExp(`\\b${kw}\\b`).test(lower));
  return { years, relative };
}

const BACKGROUND_PATTERNS: RegExp[] = [
  /\b(built|founded|established|originated|created|developed|designed|constructed|began|started|initially|originally|recovered|unearthed|excavated|origin|myth|legend|folklore|tradition|civilization|calendar|first\s+(?:described|recorded|mentioned|documented|predicted|reported|proposed|appeared))\b/i,
  /\b(in|from)\s+the\s+(\d+|first|second|third|fourth|fifth|medieval|ancient)\s?century\b/i,
  /\b(ancient|medieval|roman|greek|egyptian|viking|prehistoric|maya|mayan|aztec|incan|babylonian|sumerian|mesopotamian|celtic|norse)\b/i,
];

const EVENT_PATTERNS: RegExp[] = [
  /\b(discovered|found|unveiled|revealed|announced|launched|introduced|published|presented|elected|appointed|captured|destroyed|died|killed|exploded|erupted|landed|crashed|sank|wrecked|broke|won|defeated|collapsed|ended|concluded|completed)\b/i,
  /\b(in|on)\s+\d{3,4}\b/i,
  /\b(subsequently|then|later|finally|eventually)\b/i,
];

const OUTCOME_PATTERNS: RegExp[] = [
  /\b(led to|resulted|enabled|allowed|made possible|paved the way|influenced|influences|legacy|survived|remains|still|today|now|modern|centuries later|years later|preceded|anticipated|shaped|transformed)\b/i,
];

/** Positional prior: early facts lean background, late facts lean outcome. */
export function positionalStage(index: number, total: number): ArcStage {
  const frac = total <= 1 ? 0 : index / (total - 1);
  if (frac < 0.4) return 'background';
  if (frac < 0.75) return 'event';
  return 'outcome';
}

/**
 * Classifies a sentence into a narrative arc stage. Keyword scores win; when
 * inconclusive (all zero) or tied, the positional prior breaks the tie so the
 * result stays deterministic.
 */
export function classifyArcStage(sentence: string, positionalHint: ArcStage): ArcStage {
  const score = (pats: RegExp[]) => pats.reduce((n, re) => n + (re.test(sentence) ? 1 : 0), 0);
  const scores: Array<[ArcStage, number]> = [
    ['background', score(BACKGROUND_PATTERNS)],
    ['event', score(EVENT_PATTERNS)],
    ['outcome', score(OUTCOME_PATTERNS)],
  ];
  scores.sort((a, b) => b[1] - a[1]);
  if (scores[0][1] === 0) return positionalHint;
  const top = scores.filter((s) => s[1] === scores[0][1]);
  const hinted = top.find((s) => s[0] === positionalHint);
  return (hinted ?? top[0])[0];
}

const NO_YEAR = Number.MAX_SAFE_INTEGER;

function chronologyBucket(stage: ArcStage, firstYear: number): number {
  if (firstYear !== NO_YEAR) return 1;
  if (stage === 'background') return 0;
  if (stage === 'event') return 2;
  return 3;
}

/**
 * Orders facts into a smooth, non-jumping narrative arc:
 *   undated background -> dated facts (strictly chronological) -> undated event -> undated outcome
 * Strictly transitive and stable on ties.
 */
export function orderFactsChronologically(facts: RiffleFact[]): RiffleFact[] {
  const staged = facts.map((fact, index) => {
    const stage = classifyArcStage(fact.text, positionalStage(index, facts.length));
    const years = extractTemporalMarkers(fact.text).years;
    const firstYear = years.length === 0 ? NO_YEAR : stage === 'background' ? Math.min(...years) : years[0];
    return {
      fact,
      stage,
      firstYear,
      bucket: chronologyBucket(stage, firstYear),
      index,
    };
  });

  staged.sort(
    (a, b) =>
      a.bucket - b.bucket ||
      a.firstYear - b.firstYear ||
      ARC_STAGE_RANK[a.stage] - ARC_STAGE_RANK[b.stage] ||
      a.index - b.index
  );

  return staged.map((s) => ({ ...s.fact, arcStage: s.stage }));
}

// ---------------------------------------------------------------------------
// Key takeaways (docs/riffle-v2.md §2.1) — deterministic extraction,
// never LLM-generated.
// ---------------------------------------------------------------------------

/**
 * Extracts up to 3 key takeaways: the most interesting source sentences,
 * ranked by specificity (numbers, dates, percentages, named entities) and
 * kept verbatim (docs/riffle-ux-ui-fixes.md #13).
 * Delegates to the shared implementation in src/utils/takeaways.ts.
 */
export function buildTakeaways(hookText: string, facts: RiffleFact[]): string[] {
  return buildTakeawaysFromTexts(hookText, facts.map((f) => f.text));
}

/** Estimated read time: ~200 wpm ≈ 20 chars/sec. */
export function estimateReadSeconds(hookText: string, facts: RiffleFact[]): number {
  return estimateReadSecondsFromTexts(hookText, facts.map((f) => f.text));
}
