/**
 * Sentence-boundary helpers and micro-content modularization utilities.
 *
 * Rules (docs/riffle-v2.md §1.1):
 * 1. Strict Semantic Boundaries: Card split logic must break only at sentence-ending
 *    punctuation (., !, ?). Never truncate mid-phrase or append ellipses (...).
 * 2. Sentence Target Bounds: Enforce a hard target of 160–220 characters per card.
 *    If a single sentence exceeds 220 characters, rewrite it into two self-contained
 *    sentences during the extraction step.
 * 3. Step-Based Font Sizing Brackets:
 *    - Short (< 120 chars): 1.5rem (24px) / line-height: 1.4
 *    - Medium (120–200 chars): 1.25rem (20px) / line-height: 1.4
 *    - Long (> 200 chars): 1.0rem (16px) / line-height: 1.5
 */

import { FeedCard } from '../types';

/**
 * Split text into raw sentences. Splits on whitespace that follows terminal
 * punctuation (. ? !), protecting abbreviations like "U.S.", "Dr.", "e.g.".
 */
export function splitSentences(text: string): string[] {
  if (!text) return [];

  // Protect common dot-abbreviations before splitting. Capitalized titles
  // (Jr., Dr., ...) are matched case-sensitively so a sentence that genuinely
  // ends in a lowercase word like "no." still splits; lowercase conventions
  // (vs., e.g., ...) are matched case-insensitively.
  const protectedText = text
    .replace(/\b(Jr\.|Sr\.|Dr\.|Mr\.|Mrs\.|Ms\.|Prof\.|St\.|Gen\.|Col\.|Capt\.|No\.|U\.S\.)/g, (match) =>
      match.replace(/\./g, '§DOT§')
    )
    .replace(/\b(vs\.|etc\.|e\.g\.|i\.e\.|approx\.)/gi, (match) =>
      match.replace(/\./g, '§DOT§')
    )
    .replace(/([A-Z])\.(?:\s+([A-Z])\.)+/g, (m) => m.replace(/\./g, '§DOT§'))
    .replace(/\b([A-Z])\.([A-Z])\./g, '$1§DOT§$2§DOT§');

  // Split on terminal punctuation, allowing closing quotes/brackets between
  // the punctuation and the following whitespace ("…children." The next…").
  // The capturing group keeps each boundary attached to the sentence that
  // ends with it, so closing quotes stay with their sentence. A decimal like
  // "3.5" never matches (no whitespace follows the dot), same as before.
  const raw = protectedText.split(/([.!?]+["'’”)\]]*\s+)/);
  const parts: string[] = [];
  for (let i = 0; i < raw.length; i += 2) {
    const segment = (raw[i] ?? '') + (raw[i + 1] ?? '');
    const s = segment.replace(/§DOT§/g, '.').replace(/\s+/g, ' ').trim();
    if (s) parts.push(s);
  }

  return parts.length > 0 ? parts : [text.trim()];
}

/** True when the text ends with terminal punctuation (. ? !), optionally
 * followed by closing quotes/brackets ("…children."). */
export function endsWithTerminalPunctuation(text: string): boolean {
  return /[.!?]["'’”)\]]*$/.test(text.trim());
}

/**
 * Ensure text ends with terminal punctuation (. ! ?), never appending ellipses.
 * A trailing semicolon/colon/dash is converted to a period so rewritten
 * halves read as complete sentences ("…crown;." is never emitted).
 */
export function ensureTerminalPunctuation(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  if (endsWithTerminalPunctuation(trimmed)) return trimmed;
  const dashOrColon = trimmed.match(/([;:—–]["'’”)\]]*)\s*$/);
  if (dashOrColon) {
    return trimmed.slice(0, dashOrColon.index) + '.';
  }
  return `${trimmed}.`;
}

/**
 * Capitalizes the first character of a string.
 */
function capitalizeFirst(str: string): string {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/**
 * If a single sentence exceeds 220 characters, rewrites/splits it into two
 * self-contained sentences ending in strict terminal punctuation (., !, ?).
 * NEVER appends ellipses (... or …).
 */
export function rewriteLongSentence(sentence: string, maxChars = 220): string[] {
  const clean = sentence.trim();
  if (clean.length <= maxChars) {
    return [ensureTerminalPunctuation(clean)];
  }

  const center = clean.length / 2;

  // 1. Look for strong punctuation boundaries (semicolons, colons, em-dashes)
  const strongPunctMatches = Array.from(clean.matchAll(/[;:—–]/g));
  for (const m of strongPunctMatches) {
    const idx = m.index ?? -1;
    if (idx >= 40 && idx <= maxChars - 25) {
      const part1 = ensureTerminalPunctuation(clean.slice(0, idx));
      const part2 = ensureTerminalPunctuation(capitalizeFirst(clean.slice(idx + 1).trim()));
      return [part1, part2];
    }
  }

  // 2. Look for comma + conjunction or participle boundaries (e.g. ", attempting ", ", and ", ", or ", ", while ")
  const conjunctionRegex = /,\s+(?:and|but|or|nor|for|while|where|which|although|because|whereas|however|so|yet|attempting|placing|using|leading|resulting|serving|hoping|seeking|recording|measuring)\s+/gi;
  const conjMatches = Array.from(clean.matchAll(conjunctionRegex));
  let bestConjIdx = -1;
  let bestConjLen = 0;
  let bestConjDist = Infinity;
  for (const m of conjMatches) {
    const idx = m.index ?? -1;
    if (idx >= 35 && idx <= maxChars - 25) {
      const dist = Math.abs(idx - center);
      if (dist < bestConjDist) {
        bestConjDist = dist;
        bestConjIdx = idx;
        bestConjLen = m[0].length;
      }
    }
  }
  if (bestConjIdx !== -1) {
    const part1 = ensureTerminalPunctuation(clean.slice(0, bestConjIdx));
    let rest = clean.slice(bestConjIdx + bestConjLen).trim();
    if (/^which\b/i.test(clean.slice(bestConjIdx, bestConjIdx + bestConjLen))) {
      rest = `This ${rest}`;
    }
    const part2 = ensureTerminalPunctuation(capitalizeFirst(rest));
    return [part1, part2];
  }

  // 3. Look for any natural comma boundary closest to center
  const commaMatches = Array.from(clean.matchAll(/,\s+/g));
  let bestCommaIdx = -1;
  let bestCommaDist = Infinity;
  for (const m of commaMatches) {
    const idx = m.index ?? -1;
    if (idx >= 40 && idx <= maxChars - 25) {
      const dist = Math.abs(idx - center);
      if (dist < bestCommaDist) {
        bestCommaDist = dist;
        bestCommaIdx = idx;
      }
    }
  }
  if (bestCommaIdx !== -1) {
    const part1 = ensureTerminalPunctuation(clean.slice(0, bestCommaIdx));
    const part2 = ensureTerminalPunctuation(capitalizeFirst(clean.slice(bestCommaIdx + 1).trim()));
    return [part1, part2];
  }

  // 4. No safe grammatical boundary found — keep the sentence whole rather
  //    than splitting mid-clause ("…granted to individuals or." must never
  //    happen). A single card slightly over 220 chars is acceptable; a
  //    broken clause is not.
  return [ensureTerminalPunctuation(clean)];
}

/** Counts whitespace-separated words. */
export function countWords(text: string): number {
  return (text || '').split(/\s+/).filter(Boolean).length;
}

/**
 * Bite-size word cap (docs/riffle-improvements.md §3): one idea per card,
 * ~45 words max body text. Splits an over-cap card at sentence boundaries;
 * a single sentence over the cap falls back to word-boundary grouping (never
 * mid-word). The 160–220 char target above already keeps most cards under the
 * cap — this is the backstop for punctuation-poor runs.
 */
export function boundByWordCap(text: string, maxWords = 45): string[] {
  if (countWords(text) <= maxWords) return [text];

  const pieces: string[] = [];
  let buffer = '';
  for (const sentence of splitSentences(text)) {
    if (buffer && countWords(`${buffer} ${sentence}`) > maxWords) {
      pieces.push(buffer);
      buffer = '';
    }
    buffer = buffer ? `${buffer} ${sentence}` : sentence;
    // A single sentence far over the cap is flushed whole rather than held
    // until the buffer becomes a page of text.
    if (countWords(buffer) > maxWords * 2) {
      pieces.push(buffer);
      buffer = '';
    }
  }
  if (buffer) pieces.push(buffer);

  const bounded: string[] = [];
  for (const piece of pieces) {
    if (countWords(piece) <= maxWords) {
      bounded.push(ensureTerminalPunctuation(piece));
      continue;
    }
    // Last resort: group at word boundaries (mid-clause breaks are preferable
    // to an unbounded card; each group is capitalized + terminated).
    const words = piece.split(/\s+/).filter(Boolean);
    for (let i = 0; i < words.length; i += maxWords) {
      const group = words.slice(i, i + maxWords).join(' ');
      bounded.push(ensureTerminalPunctuation(capitalizeFirst(group)));
    }
  }
  return bounded;
}

/**
 * Enforces the bite-size word/char cap (~45 words / ~260 chars) on Card 0
 * (narrative hook) without splitting Card 0 into multiple slides and without
 * appending ellipses. Accumulates complete sentences from the start; if even
 * the opening sentence exceeds the cap, tries a clean clause boundary via
 * `rewriteLongSentence`, falling back to `boundByWordCap` as a last resort.
 */
export function boundHookText(text: string, maxWords = 45, maxChars = 260): string {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';

  if (countWords(clean) <= maxWords && clean.length <= maxChars) {
    return ensureTerminalPunctuation(clean);
  }

  const sentences = splitSentences(clean);
  let buffer = '';

  for (const rawSentence of sentences) {
    const sentence = ensureTerminalPunctuation(rawSentence);
    const candidate = buffer ? `${buffer} ${sentence}` : sentence;
    if (countWords(candidate) <= maxWords && candidate.length <= maxChars) {
      buffer = candidate;
    } else {
      break;
    }
  }

  if (buffer) {
    return ensureTerminalPunctuation(buffer);
  }

  const first = sentences[0] || clean;
  const rewritten = rewriteLongSentence(first, maxChars);
  if (rewritten.length > 0) {
    let clauseBuf = '';
    for (const part of rewritten) {
      const candidate = clauseBuf ? `${clauseBuf} ${part}` : part;
      if (countWords(candidate) <= maxWords && candidate.length <= maxChars) {
        clauseBuf = candidate;
      } else {
        break;
      }
    }
    if (clauseBuf) {
      return ensureTerminalPunctuation(clauseBuf);
    }
    if (countWords(rewritten[0]) <= maxWords && rewritten[0].length <= maxChars * 1.15) {
      return ensureTerminalPunctuation(rewritten[0]);
    }
  }

  const bounded = boundByWordCap(first, maxWords);
  const firstBounded = bounded[0] || first;
  if (firstBounded.length <= maxChars) {
    return ensureTerminalPunctuation(firstBounded);
  }
  const words = firstBounded.split(/\s+/).filter(Boolean);
  let out = '';
  for (const w of words) {
    const next = out ? `${out} ${w}` : w;
    if (next.length > maxChars - 1 && out) break;
    out = next;
  }
  return ensureTerminalPunctuation(out || words[0] || '');
}

/**
 * Dev-time guardrail (docs/riffle-v2.md §1.1): warns when a card exceeds
 * the 220-character maximum. Purely diagnostic — never mutates content.
 * Each distinct over-bound text warns only once: a topic's cards are
 * modularized by several consumers (takeaways, read time, deck, row), and
 * the same card must not spam the console four times.
 */
const warnedOverBound = new Set<string>();

export function assertCardBounds(text: string, maxChars = 220): void {
  if (text.length > maxChars) {
    if (!warnedOverBound.has(text)) {
      if (warnedOverBound.size > 500) warnedOverBound.clear();
      warnedOverBound.add(text);
      console.warn(`[sentenceChunk] Card exceeds ${maxChars}-char bound (${text.length} chars):`, text.slice(0, 80) + '…');
    }
  }
  if (countWords(text) > 45) {
    const key = `words:${text}`;
    if (!warnedOverBound.has(key)) {
      if (warnedOverBound.size > 500) warnedOverBound.clear();
      warnedOverBound.add(key);
      console.warn(`[sentenceChunk] Card exceeds ~45-word bound (${countWords(text)} words):`, text.slice(0, 80) + '…');
    }
  }
}

/**
 * Last-resort splitter for runs that contain no usable grammatical boundary
 * (e.g. a long list of measurements with no terminal punctuation). Splits at
 * the whitespace nearest the center, recursively, until every piece is within
 * `max` chars. Guarantees a bounded card length so no card can overflow its
 * container; a mid-clause break at ~2x the bound is preferable to a card that
 * scrolls a page of text.
 */
function hardSplit(text: string, max: number): string[] {
  const clean = text.trim();
  if (clean.length <= max) return [clean];

  const mid = Math.floor(clean.length / 2);
  let idx = -1;
  const re = /\s+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean)) !== null) {
    if (m.index <= mid) idx = m.index;
    else break;
  }

  if (idx === -1) {
    // No whitespace at all (single giant token) — break at the hard limit.
    return [clean.slice(0, max), ...hardSplit(clean.slice(max), max)];
  }

  const left = clean.slice(0, idx);
  const right = clean.slice(idx).trim();
  return [...hardSplit(left, max), ...hardSplit(right, max)];
}

/**
 * Enforces hard target of 160–220 characters per card and strict semantic boundaries:
 * - Breaks ONLY at sentence-ending punctuation (. ! ?).
 * - Never truncates mid-phrase or appends ellipses (...).
 * - If a single sentence exceeds 220 characters, rewrites it into two self-contained sentences.
 */
export function splitIntoTargetBoundCards(text: string, targetMin = 160, targetMax = 220): string[] {
  const clean = text.trim();
  if (!clean) return [];

  // Step 1: Split into raw sentences
  const rawSentences = splitSentences(clean);

  // Step 2: Ensure no single sentence exceeds 220 characters (rewrite if needed)
  const normalizedSentences: string[] = [];
  for (const s of rawSentences) {
    if (s.length > 220) {
      const rewritten = rewriteLongSentence(s, 220);
      normalizedSentences.push(...rewritten);
    } else {
      normalizedSentences.push(ensureTerminalPunctuation(s));
    }
  }

  // Step 3: Group sentences to target 160–220 characters per card
  const cards: string[] = [];
  let buffer = '';

  for (const sentence of normalizedSentences) {
    if (!buffer) {
      buffer = sentence;
      continue;
    }

    const combinedLength = buffer.length + 1 + sentence.length;

    // If buffer is still under targetMin (160 chars) and combining stays within the 220 max
    if (buffer.length < targetMin && combinedLength <= targetMax) {
      buffer = `${buffer} ${sentence}`;
    } else if (combinedLength <= targetMax) {
      buffer = `${buffer} ${sentence}`;
    } else {
      // Buffer is complete
      cards.push(ensureTerminalPunctuation(buffer));
      buffer = sentence;
    }
  }

  if (buffer) {
    cards.push(ensureTerminalPunctuation(buffer));
  }

  // Hard cap: punctuation-free runs can survive the passes above arbitrarily
  // long (a single "sentence" with no . ! ? and no safe comma/semicolon).
  // Split any card still beyond 2x the char bound so card height stays
  // bounded, then enforce the ~45-word bite-size cap (docs/riffle-improvements.md §3).
  const hardMax = targetMax * 2;
  const bounded: string[] = [];
  for (const card of cards) {
    if (card.length <= hardMax) {
      bounded.push(...boundByWordCap(card));
      continue;
    }
    // -1 so parts stay within hardMax even after ensureTerminalPunctuation appends a period
    hardSplit(card, hardMax - 1).forEach((part) => {
      if (part) bounded.push(...boundByWordCap(ensureTerminalPunctuation(capitalizeFirst(part))));
    });
  }

  return bounded;
}

export interface FontBracket {
  fontSize: string;
  lineHeight: string;
  className: string;
  category: 'short' | 'medium' | 'long';
}

/**
 * Step-based font sizing brackets (Set 1.1, updated for the 160–220 bound):
 * - Short (< 120 chars): 1.5rem (24px) / line-height: 1.4
 * - Medium (120–200 chars): 1.25rem (20px) / line-height: 1.4
 * - Long (> 200 chars): 1.0rem (16px) / line-height: 1.5
 */
export function getFontBracket(charLength: number): FontBracket {
  if (charLength < 120) {
    return {
      fontSize: '1.5rem',
      lineHeight: '1.4',
      className: 'text-[1.5rem] leading-[1.4]',
      category: 'short',
    };
  }
  if (charLength <= 200) {
    return {
      fontSize: '1.25rem',
      lineHeight: '1.4',
      className: 'text-[1.25rem] leading-[1.4]',
      category: 'medium',
    };
  }
  return {
    fontSize: '1.0rem',
    lineHeight: '1.5',
    className: 'text-[1.0rem] leading-[1.5]',
    category: 'long',
  };
}

/**
 * Modularizes an array of cards for a topic:
 * Enforces strict semantic boundaries (., !, ?), target 160–220 chars per card,
 * and eliminates ellipses and mid-phrase truncation.
 */
export function modularizeTopicCards(rawCards: FeedCard[]): FeedCard[] {
  if (!rawCards || rawCards.length === 0) return [];

  const modularized: FeedCard[] = [];

  rawCards.forEach((card) => {
    // Card 0 (Narrative Hook) protection: Never split Card 0 into multiple slides,
    // but still enforce the bite-size cap (~45 words / ~260 chars) so hook cards
    // never overflow the bottom sheet with multi-paragraph Wikipedia leads.
    if (card.cardType === 'narrative') {
      const bounded = boundHookText(card.extractText || '');
      modularized.push(
        bounded && bounded !== card.extractText
          ? { ...card, extractText: bounded }
          : card
      );
      return;
    }

    const text = (card.extractText || '').trim();
    if (!text) return;

    // Apply strict target bounds modularization (160-220 chars per card)
    const chunks = splitIntoTargetBoundCards(text, 160, 220);
    chunks.forEach((c) => assertCardBounds(c));
    if (chunks.length <= 1) {
      modularized.push({
        ...card,
        extractText: ensureTerminalPunctuation(chunks[0] || text),
        boldEmphasisPhrase: (chunks[0] || text).slice(0, 80),
      });
      return;
    }

    chunks.forEach((chunk, chunkIdx) => {
      const isFirst = chunkIdx === 0;
      const subCardId = isFirst ? card.id : `${card.id}_part_${chunkIdx + 1}`;

      modularized.push({
        ...card,
        id: subCardId,
        cardType: 'statement',
        extractText: ensureTerminalPunctuation(chunk),
        boldEmphasisPhrase: chunk.slice(0, Math.min(80, chunk.length)),
        // First chunk keeps the original mediaType & video. Continuation chunks keep mediaUrl
        // so that if dedupe-suppressed by TopicRow, they still retain the background wash.
        mediaUrl: card.mediaUrl,
        videoUrl: isFirst ? card.videoUrl : undefined,
        videoThumbnailUrl: isFirst ? card.videoThumbnailUrl : undefined,
        youtubeVideoId: isFirst ? card.youtubeVideoId : undefined,
        mediaType: isFirst ? card.mediaType : 'text_dominant',
      });
    });
  });

  return modularized;
}
