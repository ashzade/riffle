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

/** Clamps a takeaway to <= 160 chars at a semantic boundary (never mid-word ellipses). */
function clampTakeaway(sentence: string): string {
  const s = sentence.trim();
  if (!s) return '';
  if (s.length <= 160) return ensureTerminalPunctuation(s);

  const m = s.match(/[;:—–]|,\s+(?:and|but|which|where|while|that)\s+/i);
  if (m && (m.index ?? 0) > 40 && (m.index ?? 0) < 150) {
    return ensureTerminalPunctuation(s.slice(0, m.index));
  }
  const wordCut = s.lastIndexOf(' ', 159);
  return ensureTerminalPunctuation(s.slice(0, wordCut > 60 ? wordCut : 160));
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
