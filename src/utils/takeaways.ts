import { splitSentences, ensureTerminalPunctuation } from './sentenceChunk';

/**
 * Key takeaways (docs/riffle-v2.md §2.1) — deterministic extraction,
 * never LLM-generated. Shared by the server (server/chronology.ts) and the
 * seed feed (src/data/seedTopics.ts) so both produce identical results.
 *
 * Operates on plain strings so it can be fed from either RiffleFact
 * (server) or FeedCard (frontend) sources.
 */

/**
 * Interest ranking (docs/riffle-ux-ui-fixes.md #13): a takeaway is
 * "interesting" when it carries concrete specifics — measurements, dates,
 * percentages, named entities. Encyclopedia filler openers ("This article…",
 * "It was…") are penalized: they are the most generic sentences in a source.
 */
function interestScore(text: string): number {
  const numbers = (text.match(/\b\d+(?:\.\d+)?\b/g) || []).length;
  const percents = (text.match(/\d+\s?%/g) || []).length;
  const years = (text.match(/\b(1[0-9]{3}|20[0-9]{2})\b/g) || []).length;
  const proper = (text.match(/\b[A-Z][a-z]{2,}\b/g) || []).length;
  let score = numbers * 4 + percents * 2 + years * 3 + Math.min(proper, 6) * 2;
  if (/^(this article|this page|it is|it was|he was|she was|the city|the country)\b/i.test(text)) {
    score -= 3;
  }
  return score;
}

const STOPWORDS = new Set(
  'the and of in to was were is are for with on that this from by as at an or but its it his her their which who when one two his hers'.split(' ')
);

/** Content words of a sentence, for near-duplicate suppression. */
function contentWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 3 && !STOPWORDS.has(w))
  );
}

/** True when `a` shares most of its content words with `b` (same fact, rephrased). */
function isNearDuplicate(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0) return false;
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  return shared / a.size > 0.6;
}

/**
 * Boundaries that leave a COMPLETE first clause when a takeaway is split:
 * a semicolon, a colon that is not part of a time ("7:14"), or a comma
 * introducing a relative/adverbial clause ("..., which ...", "..., because ...").
 * Dashes are excluded (a parenthetical "X—Y—Z" leaves a dangling "X"), as are
 * coordinating lists (", and") and bare commas — they routinely leave dangling
 * fragments ("…philosopher, astronomer.", "Returning home after 29 years.")
 * which read as mid-thought endings.
 */
const TAKEAWAY_BOUNDARY =
  /;|:(?!\d)|,\s+(?:which|where|while|that|although|because|whereas|however|yet|so)\s+/gi;

/**
 * Clamps a takeaway to a complete thought (docs/riffle-ux-ui-fixes.md #3).
 * Sentences <= 160 chars are kept as-is. Longer sentences are cut at the first
 * safe boundary (>= 40 chars in) so the kept part is a complete clause. When
 * no safe boundary exists, the whole sentence is kept: a takeaway slightly
 * over the 160-char target is acceptable; a mid-thought fragment is not
 * ("…noticed an interlocking." must never be emitted).
 */
function clampTakeaway(sentence: string): string {
  const s = sentence.trim();
  if (!s) return '';
  if (s.length <= 160) return ensureTerminalPunctuation(s);

  for (const m of s.matchAll(TAKEAWAY_BOUNDARY)) {
    const idx = m.index ?? -1;
    if (idx >= 40) {
      return ensureTerminalPunctuation(s.slice(0, idx));
    }
  }

  return ensureTerminalPunctuation(s);
}

/**
 * Extracts exactly up to 3 key takeaways (docs/riffle-ux-ui-fixes.md #13):
 * the most interesting sentences in the source, kept VERBATIM. Every candidate
 * (hook + fact sentences) is ranked by specificity — numbers, dates,
 * percentages, named entities — and the top distinct sentences win. No
 * rewriting: a takeaway is always an unmodified sentence (or a complete-clause
 * clamp of one, per #3) from the article.
 */
export function buildTakeaways(hookText: string, factTexts: string[]): string[] {
  const candidates: string[] = [];
  const fingerprints = new Set<string>();
  const pickedWordSets: Set<string>[] = [];

  const push = (raw?: string) => {
    if (!raw) return;
    const clamped = clampTakeaway(raw);
    if (!clamped) return;
    const fp = clamped.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!fp || fingerprints.has(fp)) return;
    const words = contentWords(clamped);
    // Near-duplicate of an already-picked takeaway (same fact, rephrased)
    if (pickedWordSets.some((p) => isNearDuplicate(words, p))) return;
    fingerprints.add(fp);
    pickedWordSets.push(words);
    candidates.push(clamped);
  };

  // Rank every source sentence by interest; most specific first.
  const sentences = [
    ...splitSentences(hookText || ''),
    ...factTexts.flatMap((t) => splitSentences(t || '')),
  ]
    .map((s) => s.trim())
    .filter((s) => s.length >= 40) // fragments are not takeaways
    .sort((a, b) => interestScore(b) - interestScore(a));

  for (const s of sentences) {
    if (candidates.length >= 3) break;
    push(s);
  }

  if (candidates.length === 0) {
    const shorter = [
      ...splitSentences(hookText || ''),
      ...factTexts.flatMap((t) => splitSentences(t || '')),
    ]
      .map((s) => s.trim())
      .filter((s) => s.length >= 25)
      .sort((a, b) => interestScore(b) - interestScore(a));
    for (const s of shorter) {
      if (candidates.length >= 3) break;
      push(s);
    }
  }

  return candidates;
}

/** Estimated read time: ~200 wpm ≈ 20 chars/sec. */
export function estimateReadSeconds(hookText: string, factTexts: string[]): number {
  const totalChars =
    (hookText || '').length + factTexts.reduce((n, t) => n + (t || '').length, 0);
  return Math.max(15, Math.ceil(totalChars / 20));
}
