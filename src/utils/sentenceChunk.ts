/**
 * Sentence-boundary helpers for viewport text fitting.
 *
 * The fit logic prefers to truncate at sentence boundaries so a chunk that
 * doesn't fit at the minimum font size never ends mid-sentence.
 */

/**
 * Split text into sentences. Splits on whitespace that follows terminal
 * punctuation (. ? !), keeping the punctuation attached to its sentence.
 * Collapses internal whitespace runs so re-joining is stable.
 */
export function splitSentences(text: string): string[] {
  const parts = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  return parts.length > 0 ? parts : [text.trim()];
}

/** True when the text ends with terminal punctuation (optionally closed by a quote/paren). */
export function endsWithTerminalPunctuation(text: string): boolean {
  return /[.!?]["')\]]*$/.test(text.trim());
}
