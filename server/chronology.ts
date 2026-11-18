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

const YEAR_RE = /\b(\d{3,4})\s?(?:BC|BCE|AD|CE)?\b/gi;

const RELATIVE_KEYWORDS = [
  'before', 'prior to', 'earlier', 'subsequently', 'afterwards', 'later',
  'then', 'finally', 'eventually', 'meanwhile', 'during', 'after',
];

export interface TemporalMarkers {
  years: number[];
  relative: string[];
}

/** Extracts temporal metadata from a sentence: explicit years + relative keywords. */
export function extractTemporalMarkers(sentence: string): TemporalMarkers {
  const years: number[] = [];
  const maxYear = new Date().getFullYear() + 1;
  for (const m of sentence.matchAll(YEAR_RE)) {
    const y = Number(m[1]);
    if (y >= 100 && y <= maxYear) years.push(y);
  }
  const lower = sentence.toLowerCase();
  const relative = RELATIVE_KEYWORDS.filter((kw) => new RegExp(`\\b${kw}\\b`).test(lower));
  return { years, relative };
}

const BACKGROUND_PATTERNS: RegExp[] = [
  /\b(built|founded|established|originated|created|developed|designed|constructed|began|started|initially|originally|recovered|unearthed|excavated|origin)\b/i,
  /\b(in|from)\s+the\s+(\d+|first|second|third|fourth|fifth|medieval|ancient)\s?century\b/i,
  /\b(ancient|medieval|roman|greek|egyptian|viking|prehistoric)\b/i,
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
function positionalStage(index: number, total: number): ArcStage {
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

/**
 * Orders facts into the deterministic narrative arc:
 *   Background / Origin -> Key Event / Core Finding -> Outcome / Impact
 * Stable sort guarantees facts with no temporal signal keep their original
 * relative order (Wikipedia prose is already roughly chronological).
 */
export function orderFactsChronologically(facts: RiffleFact[]): RiffleFact[] {
  const hasStructuralOrder = facts.some(
    (f) => typeof f.sectionIndex === 'number' || typeof f.paragraphIndex === 'number' || typeof f.orderIndex === 'number'
  );

  const staged = facts.map((fact, index) => {
    const stage = classifyArcStage(fact.text, positionalStage(index, facts.length));
    return {
      fact,
      stage,
      sectionOrder: typeof fact.sectionIndex === 'number' ? fact.sectionIndex : Number.MAX_SAFE_INTEGER,
      paragraphOrder: typeof fact.paragraphIndex === 'number' ? fact.paragraphIndex : Number.MAX_SAFE_INTEGER,
      docOrder: typeof fact.orderIndex === 'number' ? fact.orderIndex : index,
      firstYear: extractTemporalMarkers(fact.text).years[0] ?? Number.MAX_SAFE_INTEGER,
      index,
    };
  });

  if (hasStructuralOrder) {
    // Natural narrative order (Setup -> Turn -> Consequence): strictly follow
    // source section/paragraph progression rather than shuffling by heuristics.
    staged.sort(
      (a, b) =>
        a.sectionOrder - b.sectionOrder ||
        a.paragraphOrder - b.paragraphOrder ||
        a.docOrder - b.docOrder ||
        a.index - b.index
    );
  } else {
    staged.sort(
      (a, b) =>
        ARC_STAGE_RANK[a.stage] - ARC_STAGE_RANK[b.stage] ||
        a.firstYear - b.firstYear ||
        a.index - b.index
    );
  }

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
