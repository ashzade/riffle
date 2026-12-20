/**
 * The deck-end line.
 *
 * story: ADR-0016 — this module used to own the chapter promise: the arithmetic
 * behind the "N more chapters" footer row and the three sentences a deck could
 * end with. ADR-0016 removed the Dive Deeper CTA and the chapter-pagination
 * machinery, and with it the coverage claims ("That's every chapter this source
 * gave us.", "No further chapter was available from this source.") and the
 * qualitative promise line.
 *
 * What remains is the one sentence that is true of every ending, including a
 * deck whose chapter extraction failed or whose source is not Wikipedia: where
 * the reader is, not what the deck covered. Every deck now ends with it.
 *
 * The string is exported so tests can assert the copy a reader sees. There is
 * no DOM harness in this repo, so `SummaryCard` is rendered through
 * `react-dom/server` against this value.
 */
export const END_NOTE_GENERIC = 'You\'ve reached the end of this deck.';
