/**
 * story: e02s03 — the end-of-deck chapter promise.
 *
 * Two things live here and nowhere else: the arithmetic that turns a
 * server-reported chapter count into the number the footer shows, and the three
 * strings the summary card may end a deck with. They share a module because the
 * card must not state coverage it did not observe — the number and the sentence
 * are one decision, and keeping them apart is how a deck ended up promising
 * another chapter and then claiming every chapter was covered.
 *
 * The strings are exported so tests can assert the copy a reader sees. There is
 * no DOM harness in this repo, so `SummaryCard` is rendered through
 * `react-dom/server` against these values.
 */

/** Server-reported chapters remaining, before this batch. */
export type ServerRemaining = number | undefined;

/**
 * Per-topic dive-deeper state. Owned by App, read by FeedContainer and the row
 * below it. Declared once here because App and FeedContainer each carried their
 * own inline copy of this shape, which is how `unavailable` could be set in one
 * file and be invisible to the other.
 */
export interface TopicChapterState {
  /** Last chapterIndex served — the pagination cursor. */
  lastIndex: number;
  /** The server reports chapters remain past the current deck. */
  hasMore: boolean;
  /** A chapter fetch is in flight (inline button state). */
  loading: boolean;
  /** Transient fetch error from the last dive deeper. */
  error?: string;
  /** A chapter fetch came back empty. Supply ran out — NOT full coverage. */
  unavailable?: boolean;
}

export const CHAPTER_PROMISE_QUALITATIVE = 'The story continues from the same source.';

/**
 * Every chapter the archive holds for this topic was appended and the server
 * reported no further chapter. Not "the whole article": extraction is lossy by
 * construction (40-chapter cap, sections under two passages dropped, the Lead
 * skipped), so the claim is scoped to what this source gave us.
 */
export const END_NOTE_COVERED = 'That\'s every chapter this source gave us.';

/** A dive deeper asked for chapters and the source had none to give. */
export const END_NOTE_UNAVAILABLE = 'No further chapter was available from this source.';

/**
 * Deck ended with no chapter supply involved (legacy decks, no dive deeper).
 * Says where the reader is, not what the deck covered — this line also runs for
 * decks whose chapter extraction failed, where any coverage wording would be a
 * guess.
 */
export const END_NOTE_GENERIC = 'You\'ve reached the end of this deck.';

/**
 * Chapters left after appending a batch, clamped at zero.
 *
 * The server value minus what was consumed — never floored up, and never
 * substituted with a number derived from the batch size. When the server
 * reported nothing the result is zero, which makes the footer copy qualitative
 * rather than specific: an unknown count is not a licence to invent one.
 */
export function remainingChaptersAfterBatch(
  serverRemaining: ServerRemaining,
  fetchedCount: number,
  hasMore: boolean,
): number {
  if (!hasMore) return 0;
  if (typeof serverRemaining !== 'number' || !Number.isFinite(serverRemaining)) return 0;
  return Math.max(0, serverRemaining - fetchedCount);
}

/**
 * The line beneath the dive deeper button, or null when there is nothing to say.
 *
 * `moreChaptersOffered` is whether the CTA is on screen — the card may show this
 * row while the count is unknown (a fetch in flight, a retry pending), which is
 * exactly when a specific number would be a guess.
 */
export function chapterPromiseCopy(chaptersRemaining: number, moreChaptersOffered: boolean): string | null {
  if (chaptersRemaining > 0) {
    const unit = chaptersRemaining === 1 ? 'chapter' : 'chapters';
    return `The story continues — ${chaptersRemaining} more ${unit} from the same source.`;
  }
  return moreChaptersOffered ? CHAPTER_PROMISE_QUALITATIVE : null;
}

export interface EndOfDeckCopyInput {
  /** The reader consumed every chapter the supply had. */
  fullArticleCovered?: boolean;
  /** A dive deeper returned nothing, so coverage was never observed. */
  chaptersUnavailable?: boolean;
}

/**
 * Which sentence closes the deck.
 *
 * An exhausted supply wins over the coverage flag: the zero-chapter path used to
 * set both meanings at once (seen + completed), so precedence is what keeps a
 * regression in either input from restoring the false claim.
 */
export function endOfDeckCopy({ fullArticleCovered, chaptersUnavailable }: EndOfDeckCopyInput): string {
  if (chaptersUnavailable) return END_NOTE_UNAVAILABLE;
  if (fullArticleCovered) return END_NOTE_COVERED;
  return END_NOTE_GENERIC;
}

/** What the row may claim about chapters. Derived in one place (FeedContainer)
 * from the three inputs the footer reads. */
export interface ChapterFooterState {
  hasMoreChapters: boolean;
  fullArticleCovered: boolean;
  chaptersUnavailable: boolean;
}

export interface ChapterFooterInput {
  /** This topic's dive-deeper state, if a dive deeper has happened. */
  keepReading?: TopicChapterState;
  /** Server-reported chapters remaining when the deck was served. */
  topicChaptersRemaining?: number;
  /** Chapters were actually appended to this deck. */
  chaptersConsumed: boolean;
}

/**
 * The CTA follows live state when there is any, and the serve-time count only
 * before the first dive deeper. Coverage requires consumption — that is the whole
 * point of e02s03: an empty chapter response must not earn the coverage claim,
 * and it must earn the exhausted one.
 */
export function chapterFooterState({
  keepReading,
  topicChaptersRemaining,
  chaptersConsumed,
}: ChapterFooterInput): ChapterFooterState {
  const hasMoreChapters = keepReading ? keepReading.hasMore : (topicChaptersRemaining ?? 0) > 0;
  // Two different endings, two different claims. A dive deeper that returned nothing
  // while the reader had already consumed chapters is the supply running DRY — the
  // coverage was observed. The same empty response on a dive that never delivered
  // anything says nothing about coverage, so it may not borrow the covered copy.
  return {
    hasMoreChapters,
    fullArticleCovered: chaptersConsumed && !keepReading?.hasMore,
    chaptersUnavailable: keepReading?.unavailable === true && !chaptersConsumed,
  };
}
