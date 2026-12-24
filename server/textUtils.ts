/**
 * Shared server-side text sanitization & sentence utilities.
 *
 * Extracted from `contentPool.ts` so the pre-narrated source harvest
 * (`preNarrated.ts`, docs/pre-narrated-sources-plan.md) can reuse the exact
 * same cleaning rules as the Wikipedia pipeline. `contentPool.ts` re-exports
 * these to preserve its public surface.
 */

import { RiffleCard, RiffleFact } from './types.js';
import { hasContentOverlap } from '../src/utils/sentenceChunk.js';
import { chunkIntoCards } from '../src/utils/cardChunking.js';
import { cleanSnippetText, splitSentencesSafe } from '../src/utils/snippetPipeline.js';

/**
 * Standardized deck size (ADR-0022, superseding ADR-0007's 10-card cap):
 * 5–15 fact cards per topic. The 15 is a hard cap enforced in
 * `standardizeFacts` and in `curateArticleWithAi` before returning; the 5 is a
 * hard floor enforced at every card build site (harvest top-up + rejection,
 * `cleanCard`, pre-narrated builder, feed/share gates) — a topic that cannot
 * reach 5 facts is never published.
 */
export const MIN_FACTS = 5;
export const MAX_FACTS = 15;

/**
 * True when a card meets the 5-fact floor (docs/riffle-improvements.md §3).
 * Used by the feed and share gates so a sub-5 topic can never be served,
 * regardless of how it entered the pool.
 */
export function meetsMinFacts(card: { facts?: RiffleFact[] }): boolean {
  return (card.facts?.length ?? 0) >= MIN_FACTS;
}

/**
 * Archive serving stub (V1 vision gap F-01, docs/v2/v1-gap-audit-and-plan.md):
 * a compact, rankable view of a PERMANENT-ARCHIVE topic whose full deck is
 * loaded lazily for the batch that is actually returned. It carries the hook,
 * category, media feel and quality score the ranker needs but no fact slides,
 * so the fact-floor check has to know about it.
 */
export function isArchiveDeckStub(card: {
  metadata?: { deckServing?: string; archiveFactCount?: number };
}): boolean {
  return card.metadata?.deckServing === 'archive' && (card.metadata?.archiveFactCount ?? 0) >= MIN_FACTS;
}

/**
 * The single fact-floor rule the FEED uses (V1 gap F-01): a real card needs
 * MIN_FACTS facts, and an archive stub needs MIN_FACTS STORED fact slides —
 * which is exactly the count the serving index verified when it built the
 * stub. Nothing else may pass.
 */
export function deckMeetsFactFloor(card: {
  facts?: RiffleFact[];
  metadata?: { deckServing?: string; archiveFactCount?: number };
}): boolean {
  return isArchiveDeckStub(card) || meetsMinFacts(card);
}

/**
 * Content Sourcing (docs/content_sourcing_prd.md §3.2): true for cards whose
 * text is a verbatim source passage. Such cards are single-slide, factless,
 * and must never be re-processed (no fact gating, no text sanitization,
 * no snippet-pipeline re-scoring) — the feed engine and pool cleanup skip
 * them on this flag.
 */
export function isVerbatimCard(card: { metadata?: { sourceOrigin?: string } }): boolean {
  return card.metadata?.sourceOrigin === 'verbatim';
}

/**
 * Standardizes a card's fact list to the 5–10 card structure
 * (docs/riffle-improvements.md §3):
 *  - facts longer than the 160–220 char target are split at sentence
 *    boundaries into multiple facts (one idea per card) using the exact same
 *    chunker the client applies, so the deck the client builds can never grow
 *    beyond the declared total,
 *  - duplicates (content fingerprint) and hook-overlapping facts are dropped,
 *  - the list is trimmed to MAX_FACTS (hard cap),
 *  - `declaredCardCount` is (re)computed from the actual list: hook + facts +
 *    takeaways, so the declared total always matches the real card list.
 *
 * Note: this function can only shrink or split the fact list — it cannot
 * create content — so the MIN_FACTS floor is enforced by the callers (top-up
 * + rejection), not here.
 *
 * Idempotent: facts already within the target bounds pass through unchanged
 * (a trailing period may be normalized).
 */
export function standardizeFacts(
  card: RiffleCard,
  options: { keepAuthoredCards?: boolean } = {}
): RiffleCard {
  const hookText = card.hookSection?.rawText || '';

  // `keepAuthoredCards` is for content the app did not chunk itself (a pipeline deck). Everything
  // below exists to turn article sentences into a presentable deck; applied to cards somebody
  // wrote and judged, it destroys them — and it still has to declare a total that matches what
  // the client will render, which is the one part of this function that is never optional.
  if (options.keepAuthoredCards) {
    const facts = (card.facts || []).map((fact) => ({ ...fact, text: fact.text.trim() }));
    return { ...card, facts, declaredCardCount: 1 + facts.length + 1 };
  }

  const expanded: RiffleFact[] = [];
  for (const fact of card.facts || []) {
    const chunks = chunkIntoCards(fact.text, { minWords: 20, maxWords: 60, articleTitle: card.title });
    chunks.forEach((chunk, i) => {
      expanded.push({
        ...fact,
        id: i === 0 ? fact.id : `${fact.id}_part_${i + 1}`,
        text: chunk,
        // Only the first part keeps the fact's media; continuation parts are
        // text-dominant pacing cards (mirrors the client's modularization).
        mediaUrl: i === 0 ? fact.mediaUrl : undefined,
        mediaType: i === 0 ? fact.mediaType : 'text_dominant',
        videoUrl: i === 0 ? fact.videoUrl : undefined,
        videoThumbnailUrl: i === 0 ? fact.videoThumbnailUrl : undefined,
        youtubeVideoId: i === 0 ? fact.youtubeVideoId : undefined,
      });
    });
  }

  const seenFingerprints = new Set<string>();
  const keptTexts: string[] = [];
  const facts = expanded
    .filter((f) => f.text.length > 30)
    .filter((f) => {
      const fingerprint = normalizeContentFingerprint(f.text).slice(0, 80);
      if (!fingerprint || seenFingerprints.has(fingerprint)) return false;
      // No repetition within a topic: drop facts that restate the hook or an
      // already-kept fact (robust phrase/similarity match, not just substring).
      if (hookText && hasOverviewOverlap(f.text, hookText, card.title)) return false;
      if (keptTexts.some((kept) => hasOverviewOverlap(f.text, kept, card.title))) return false;
      seenFingerprints.add(fingerprint);
      keptTexts.push(f.text);
      return true;
    })
    .slice(0, MAX_FACTS);

  return {
    ...card,
    facts,
    declaredCardCount: 1 + facts.length + 1, // hook + facts + takeaways
  };
}

/**
 * Normalizes a topic title, slug, or search term into a canonical alphanumeric key
 * for strict deduplication across feeds, seeds, and recommendation endpoints.
 * Strips leading articles ("the", "a", "an") and all non-alphanumeric characters.
 */
export function normalizeTopicKey(raw: string): string {
  if (!raw) return '';
  return raw
    .toLowerCase()
    .trim()
    .replace(/^(the|a|an)\s+/i, '')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Strict regex-based sanitization pipeline:
 * 1. Strip Citations: /\[\d+\]|\[citation needed\]/gi
 * 2. Interface Removal: editing handles, HTML tags, coordinates, table artifacts
 */
export function sanitizeText(raw: string): string {
  return cleanSnippetText(raw);
}

/**
 * Splits text into sentences on terminal punctuation, protecting dot
 * abbreviations ("Jr.", "U.S.", "e.g.") and titles containing "?" or "!".
 */
export function splitProtectedSentences(text: string, articleTitle?: string): string[] {
  return splitSentencesSafe(text, articleTitle);
}

export function normalizeContentFingerprint(text: string): string {
  return sanitizeText(text).toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function hasOverviewOverlap(candidate: string, overview: string, subject?: string): boolean {
  return hasContentOverlap(candidate, overview, subject);
}

/**
 * Deprecated legacy pronoun substitution (Decision 5): never guesses or substitutes
 * unverified subject referents. Use `resolveOpenerConservatively` from
 * `src/utils/snippetPipeline.ts` instead.
 */
export function resolveLeadingPronouns(rawText: string, _subjectTitle: string): string {
  return cleanSnippetText(rawText);
}

/**
 * When `hookText` is a truncated prefix of `sentence` (because `boundHookText`
 * split a long opening sentence at a clause boundary), returns the remaining
 * clause formatted as a standalone sentence. Returns null if `sentence` does
 * not extend beyond `hookText`.
 */
export function extractHookRemainder(sentence: string, hookText: string): string | null {
  const cleanSentence = sanitizeText(sentence);
  const hookBase = sanitizeText(hookText).replace(/[.!?]+$/, '').trim();
  if (!cleanSentence || !hookBase) return null;
  if (cleanSentence.length <= hookBase.length + 35) return null;
  if (!cleanSentence.toLowerCase().startsWith(hookBase.toLowerCase())) return null;

  let rest = cleanSentence
    .slice(hookBase.length)
    .replace(/^[,;:\s—–-]+/, '')
    .trim();
  if (!rest) return null;
  if (/^which\b/i.test(rest)) {
    rest = rest.replace(/^which\b/i, 'This');
  } else {
    rest = rest.replace(/^(?:and|or|but)\s+/i, '').trim();
  }
  if (rest.length < 30) return null;

  const capitalized = rest.charAt(0).toUpperCase() + rest.slice(1);
  return /[.!?]["')\]]*$/.test(capitalized) ? capitalized : `${capitalized}.`;
}

