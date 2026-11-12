import { splitSentences, ensureTerminalPunctuation } from './sentenceChunk';

/**
 * Key takeaways (docs/smartscroll-v2.md §2.1) — deterministic extraction,
 * never LLM-generated. Shared by the server (server/chronology.ts) and the
 * seed feed (src/data/seedTopics.ts) so both produce identical results.
 *
 * Operates on plain strings so it can be fed from either SmartScrollFact
 * (server) or FeedCard (frontend) sources.
 */

/** Information density: proper nouns, years, and numerals. */
function densityScore(text: string): number {
  const proper = (text.match(/\b[A-Z][a-z]{2,}\b/g) || []).length;
  const years = (text.match(/\b\d{3,4}\b/g) || []).length;
  const numbers = (text.match(/\b\d+\b/g) || []).length;
  return proper * 2 + years * 3 + numbers;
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
 * Clamps a takeaway to a complete thought (docs/smartscroll-ux-ui-fixes.md #3).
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
 * Extracts exactly up to 3 key takeaways:
 * (a) the hook sentence, (b) the highest-density fact sentence,
 * (c) the final fact (the outcome). Fills from remaining facts if short.
 */
export function buildTakeaways(hookText: string, factTexts: string[]): string[] {
  const candidates: string[] = [];
  const fingerprints = new Set<string>();

  const push = (raw?: string) => {
    if (!raw) return;
    const clamped = clampTakeaway(raw);
    if (!clamped) return;
    const fp = clamped.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!fp || fingerprints.has(fp)) return;
    fingerprints.add(fp);
    candidates.push(clamped);
  };

  // (a) Hook / overview sentence
  const hookSentences = splitSentences(hookText || '');
  push(hookSentences[0]);

  // (b) Highest keyword-density fact
  const densest = [...factTexts].sort((a, b) => densityScore(b) - densityScore(a))[0];
  push(densest);

  // (c) Final fact (outcome)
  push(factTexts[factTexts.length - 1]);

  // Fill from remaining facts if still short
  for (const t of factTexts) {
    if (candidates.length >= 3) break;
    push(t);
  }

  return candidates.slice(0, 3);
}

/** Estimated read time: ~200 wpm ≈ 20 chars/sec. */
export function estimateReadSeconds(hookText: string, factTexts: string[]): number {
  const totalChars =
    (hookText || '').length + factTexts.reduce((n, t) => n + (t || '').length, 0);
  return Math.max(15, Math.ceil(totalChars / 20));
}
