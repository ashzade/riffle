// story: e02s03 — see specs/epics/archive/e02-depth-conversion-closure/e02s03-*.md
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { SummaryCard } from '../src/components/cards/SummaryCard';
import {
  CHAPTER_PROMISE_QUALITATIVE,
  END_NOTE_COVERED,
  END_NOTE_GENERIC,
  END_NOTE_UNAVAILABLE,
  chapterFooterState,
  chapterPromiseCopy,
  endOfDeckCopy,
  remainingChaptersAfterBatch,
} from '../src/utils/chapterPromise';

/**
 * Story e02s03 — "The footer promise matches the chapters that exist".
 *
 * Two reachable defects, both about the app claiming something it did not
 * observe:
 *
 *   1. A dive deeper that returns zero chapters marked the deck seen and
 *      completed, which made `fullArticleCovered` true and rendered "That's the
 *      full story — every chapter covered." to a reader who had just been
 *      promised another chapter. The chapters route answers only
 *      `{ chapters, hasMore }` (server.ts:1227), so the client never learned
 *      anything about coverage on that path.
 *   2. The recomputed countdown was
 *      `Math.max(1, (t.chaptersRemaining ?? fetched.length + 1) - fetched.length)`,
 *      a floor that can promise a chapter the server never reported, over a
 *      fallback that cannot be reached (the footer CTA is gated on the same
 *      number at FeedContainer.tsx:855, so a tap is impossible while it is
 *      undefined).
 *
 * There is no DOM test harness in this repo (no jsdom, no React Testing
 * Library), so the copy is proven by rendering the real card through
 * `react-dom/server`, which is already a dependency. That asserts the STRING the
 * reader sees — not the flag that used to lie. `src/utils/chapterPromise.ts`
 * holds the three strings and the one arithmetic rule so both the render and the
 * rule are testable without inventing a harness for a copy fix.
 *
 * The final group is structural and says so: it cannot prove a render, only that
 * the dead expression and the false marking stay gone.
 */

const APP_SRC = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const SUMMARY_SRC = readFileSync(
  new URL('../src/components/cards/SummaryCard.tsx', import.meta.url),
  'utf8',
);
// The citation/DCR exclusion is an i01 product decision (e02s03, Decision 2B). It used to be read from
// specs/product/SCOPE_LATEST.yaml, which is a rotating path: when i02 replaced i01's scope the assertion
// started testing the wrong initiative's document. Read the frozen snapshot instead, so the check still
// fails if the exclusion is ever removed from the record that carries it.
const SCOPE_SRC = readFileSync(
  new URL('../specs/product/snapshots/i01-beta-polish/SCOPE_LATEST.yaml', import.meta.url),
  'utf8',
);
const QUEUE_SRC = readFileSync(new URL('../server/telemetryQueue.ts', import.meta.url), 'utf8');

const FEED_SRC = readFileSync(
  new URL('../src/components/FeedContainer.tsx', import.meta.url),
  'utf8',
);

/** Deck fixture: three content cards produce exactly one takeaway, which is what
 * `SummaryCard` needs to render its end-of-topic note at all. */
function fixture(overrides: Record<string, unknown> = {}) {
  const mk = (id: string, extractText: string) => ({
    id,
    extractText,
    sourceUrl: 'https://en.wikipedia.org/wiki/Octopus',
  });
  const summaryCard = mk('summary', 'Key takeaways of the story.');
  const topic = {
    id: 't1',
    cardId: 'card-1',
    displayName: 'Octopus',
    sourceLabel: 'Wiki',
    estimatedReadSeconds: 60,
    cards: [
      mk('c0', 'Octopuses keep changing as they grow older.'),
      mk('c1', 'Older octopuses stop hunting prey.'),
      mk('c2', 'They survive on scavenged food instead.'),
    ],
    ...overrides,
  };
  return { card: summaryCard, topic };
}

function render(props: object): string {
  // `topic` in the call site means "fields to add to the fixture deck", not
  // "replace the deck" — the card derives its takeaways from topic.cards.
  const { topic: topicOverrides, ...rest } = props as Record<string, unknown>;
  const { card, topic } = fixture((topicOverrides as Record<string, unknown>) ?? {});
  return decode(renderToStaticMarkup(createElement(SummaryCard, { card, topic, ...rest } as never)));
}

/** SSR escapes apostrophes as `&#x27;`; assert against readable copy. */
function decode(html: string): string {
  return html
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, '/')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

const promiseLines = (html: string) => html.match(/The story continues[^<]*/g) ?? [];

const asPattern = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * Built from the exported copy rather than from a fragment of it. A matcher that
 * hardcodes "That's the full story" silently matches nothing once the sentence
 * changes, which turns every "this note is absent" assertion in the file into a
 * vacuous pass.
 */
const NOTE_RE = new RegExp([END_NOTE_COVERED, END_NOTE_UNAVAILABLE, END_NOTE_GENERIC].map(asPattern).join('|'), 'g');
const noteLines = (html: string) => html.match(NOTE_RE) ?? [];

// ---------------------------------------------------------------------------
// Task 1 — the client stops synthesising a remaining-chapter count.
// ---------------------------------------------------------------------------

test('remainingChaptersAfterBatch never raises the count above what the server reported', () => {
  assert.equal(remainingChaptersAfterBatch(3, 1, true), 2);
  assert.equal(remainingChaptersAfterBatch(3, 2, true), 1);
  assert.equal(remainingChaptersAfterBatch(3, 3, true), 0);
});

test('remainingChaptersAfterBatch clamps at zero instead of flooring at one', () => {
  // The old expression was Math.max(1, …): a deck that over-delivered a batch
  // kept promising a chapter that had already been served.
  assert.equal(remainingChaptersAfterBatch(1, 2, true), 0);
  assert.equal(remainingChaptersAfterBatch(0, 4, true), 0);
  assert.equal(remainingChaptersAfterBatch(2, 5, true), 0);
});

test('remainingChaptersAfterBatch invents nothing when the server supplied no count', () => {
  // `?? fetched.length + 1` was the fabrication. It is unreachable as a tap path
  // but it still produced a number out of thin air wherever it was read.
  assert.equal(remainingChaptersAfterBatch(undefined, 2, true), 0);
  assert.equal(remainingChaptersAfterBatch(undefined, 0, true), 0);
});

test('remainingChaptersAfterBatch is zero when the server says there is no more', () => {
  assert.equal(remainingChaptersAfterBatch(5, 1, false), 0);
});

test('the chapter promise is numeric only when the count is real', () => {
  assert.equal(
    chapterPromiseCopy(2, true),
    'The story continues — 2 more chapters from the same source.',
  );
  assert.equal(
    chapterPromiseCopy(1, true),
    'The story continues — 1 more chapter from the same source.',
  );
  assert.equal(chapterPromiseCopy(0, false), null);
});

test('the chapter promise goes qualitative when more may exist but the count is not known', () => {
  assert.equal(chapterPromiseCopy(0, true), CHAPTER_PROMISE_QUALITATIVE);
  assert.equal(CHAPTER_PROMISE_QUALITATIVE, 'The story continues from the same source.');
  assert.doesNotMatch(CHAPTER_PROMISE_QUALITATIVE, /\d/);
});

test('a rendered summary card promises a count only when it has one', () => {
  const numeric = render({ hasMoreChapters: true, onKeepReading: () => undefined, topic: { chaptersRemaining: 2 } });
  assert.deepEqual(promiseLines(numeric), ['The story continues — 2 more chapters from the same source.']);

  const qualitative = render({ hasMoreChapters: true, onKeepReading: () => undefined, topic: { chaptersRemaining: 0 } });
  assert.deepEqual(promiseLines(qualitative), [CHAPTER_PROMISE_QUALITATIVE]);
});

// ---------------------------------------------------------------------------
// Task 2 — the empty-chapter path is honest instead of silent.
// ---------------------------------------------------------------------------

test('chapterFooterState keeps three different claims apart', () => {
  // The exhausted dive: no chapters consumed, nothing left to offer.
  assert.deepEqual(
    chapterFooterState({
      keepReading: { lastIndex: 0, hasMore: false, loading: false, unavailable: true },
      topicChaptersRemaining: 3,
      chaptersConsumed: false,
    }),
    { hasMoreChapters: false, fullArticleCovered: false, chaptersUnavailable: true },
  );
  // The earned finish: chapters were appended and the supply then ran dry.
  assert.deepEqual(
    chapterFooterState({
      keepReading: { lastIndex: 4, hasMore: false, loading: false },
      topicChaptersRemaining: 0,
      chaptersConsumed: true,
    }),
    { hasMoreChapters: false, fullArticleCovered: true, chaptersUnavailable: false },
  );
  // Supply ran dry AFTER the reader consumed chapters: coverage was observed, so the
  // earned copy wins and the "nothing available" line stands down.
  assert.deepEqual(
    chapterFooterState({
      keepReading: { lastIndex: 4, hasMore: false, loading: false, unavailable: true },
      topicChaptersRemaining: 0,
      chaptersConsumed: true,
    }),
    { hasMoreChapters: false, fullArticleCovered: true, chaptersUnavailable: false },
  );
  // A failed dive keeps the door open (retry) and earns no claim at all.
  assert.deepEqual(
    chapterFooterState({
      keepReading: { lastIndex: 1, hasMore: true, loading: false, error: 'Could not load next chapter. Tap to retry.' },
      topicChaptersRemaining: 2,
      chaptersConsumed: true,
    }),
    { hasMoreChapters: true, fullArticleCovered: false, chaptersUnavailable: false },
  );
  // Never dived: the serve-time count is the only input.
  assert.deepEqual(chapterFooterState({ topicChaptersRemaining: 2, chaptersConsumed: false }), {
    hasMoreChapters: true, fullArticleCovered: false, chaptersUnavailable: false,
  });
  assert.deepEqual(chapterFooterState({ topicChaptersRemaining: undefined, chaptersConsumed: false }), {
    hasMoreChapters: false, fullArticleCovered: false, chaptersUnavailable: false,
  });
});

test('the exhausted derivation renders the exhausted copy, not the coverage claim', () => {
  // Derivation and copy are half the story each; composed here so a change that
  // makes them disagree fails even if both halves stay individually green.
  const footer = chapterFooterState({
    keepReading: { lastIndex: 0, hasMore: false, loading: false, unavailable: true },
    topicChaptersRemaining: 2,
    chaptersConsumed: false,
  });
  const html = render(footer);
  assert.deepEqual(promiseLines(html), []);
  assert.deepEqual(noteLines(html), [END_NOTE_UNAVAILABLE]);
  assert.ok(!html.includes(END_NOTE_COVERED), 'the coverage claim rendered on an exhausted supply');
});

test('a retry with an unknown count keeps the CTA and promises nothing specific', () => {
  const footer = chapterFooterState({
    keepReading: { lastIndex: 1, hasMore: true, loading: false, error: 'Could not load next chapter. Tap to retry.' },
    topicChaptersRemaining: 0,
    chaptersConsumed: true,
  });
  const html = render({ ...footer, onKeepReading: () => undefined, topic: { chaptersRemaining: 0 } });
  assert.deepEqual(promiseLines(html), [CHAPTER_PROMISE_QUALITATIVE]);
});

test('an unfulfilled dive deeper never claims every chapter was covered', () => {
  const html = render({ chaptersUnavailable: true });
  assert.deepEqual(noteLines(html), [END_NOTE_UNAVAILABLE]);
  assert.ok(!html.includes(END_NOTE_COVERED), 'the coverage claim rendered on an exhausted supply');
  assert.equal(END_NOTE_UNAVAILABLE, 'No further chapter was available from this source.');
});

test('earned completion still reads as completion', () => {
  const html = render({ fullArticleCovered: true });
  assert.deepEqual(noteLines(html), [END_NOTE_COVERED]);
  // Chapter extraction is lossy by construction — a 40-chapter cap, sections under
  // two passages dropped, the Lead skipped — so the deck may claim the subset it
  // holds and never the article. This is the whole sentence that decision settled.
  assert.equal(END_NOTE_COVERED, 'That\'s every chapter this source gave us.');
});

test('an exhausted supply outranks an earned-coverage flag if both are somehow set', () => {
  // The zero-chapter path used to set both semantics at once. Precedence here
  // means a regression in one of them cannot silently restore the false claim.
  assert.equal(endOfDeckCopy({ fullArticleCovered: true, chaptersUnavailable: true }), END_NOTE_UNAVAILABLE);
  assert.equal(endOfDeckCopy({ fullArticleCovered: true }), END_NOTE_COVERED);
  assert.equal(endOfDeckCopy({ chaptersUnavailable: true }), END_NOTE_UNAVAILABLE);
  assert.equal(endOfDeckCopy({}), END_NOTE_GENERIC);
  // The generic path says nothing about coverage, so it may not use the word
  // "story": it also runs for decks whose chapter extraction never succeeded.
  assert.equal(END_NOTE_GENERIC, 'You\'ve reached the end of this deck.');
});

test('a deck with no takeaways does not claim a full story it never delivered', () => {
  // SummaryCard renders the generic end line whenever takeaways are empty; on
  // the exhausted path that is the same unearned claim in a different block.
  const bare = decode(
    renderToStaticMarkup(
    createElement(SummaryCard, {
      card: { id: 'summary', extractText: 'Takeaways.', sourceUrl: 'https://en.wikipedia.org/wiki/Octopus' },
      topic: { id: 't1', cardId: 'card-1', displayName: 'Octopus', sourceLabel: 'Wiki', cards: [], estimatedReadSeconds: 60 },
      chaptersUnavailable: true,
    } as never),
    ),
  );
  assert.ok(bare.includes('No further chapter was available'), 'exhausted copy must render without takeaways');
  assert.deepEqual(noteLines(bare), [END_NOTE_UNAVAILABLE], 'a second end note rendered beside the exhausted one');
});

/** Deck with no content cards, so `getDeckTakeaways` returns nothing. */
function renderNoTakeaways(props: Record<string, unknown>): string {
  const { card, topic } = fixture();
  return decode(
    renderToStaticMarkup(
      createElement(SummaryCard, {
        card,
        topic: { ...topic, cards: [] },
        ...props,
      } as never),
    ),
  );
}

test('a live dive deeper leaves no closing sentence on a deck without takeaways', () => {
  // The takeaway list falls back to the end-of-deck line. Gated on `endNote`
  // only, that fallback used to print "That's the full story…" directly under a
  // button offering more chapters.
  assert.deepEqual(noteLines(renderNoTakeaways({ hasMoreChapters: true, onKeepReading: () => undefined })), []);
  // With no CTA the closing line is the only thing the card can say, so it says it.
  assert.deepEqual(noteLines(renderNoTakeaways({})), [END_NOTE_GENERIC]);
});

test('consumption comes from the deck, so a refreshed deck cannot inherit a claim', () => {
  // Review MEDIUM-3: `chaptersSeenTopics` was a session Set nothing ever cleared,
  // and FeedContainer read it as proof the reader saw chapter slides. The deck is
  // the only truth: if no `::chapter-` slide is in it, it may not claim coverage.
  assert.match(
    FEED_SRC,
    /chaptersConsumed: Boolean\(topic\.cards\?\.some\(isChapterExtensionCard\)\)/,
    'FeedContainer must derive consumption from the deck',
  );
  assert.doesNotMatch(FEED_SRC, /chaptersSeenTopicIds/, 'the session Set is back as the source of truth');
  assert.doesNotMatch(APP_SRC, /chaptersSeenTopics/, 'App must not keep chapter-seen state nothing clears');
});

test('a batch that produced no readable card credits neither depth nor coverage', () => {
  // Review HIGH-1: chapters can arrive as rows whose passages are all blank
  // (chapterCards.ts skips them), which used to mark the deck seen and emit
  // GO_DEEPER_OPEN for a reader who was served nothing.
  const handler = APP_SRC.indexOf('handleKeepReading');
  const blankBatch = APP_SRC.indexOf('if (newCards.length === 0)', handler);
  const emit = APP_SRC.indexOf('recordGoDeeperOpen(', handler);
  assert.ok(blankBatch > handler, 'the zero-content batch branch is gone from App.tsx');
  assert.ok(blankBatch < emit, 'a dive that appended no readable slide must return before the DCR credit');
  const branch = APP_SRC.slice(blankBatch, APP_SRC.indexOf('return;', blankBatch));
  assert.match(branch, /unavailable: !hasMore/, 'exhaustion must be marked only when the server says there is no more');
  assert.doesNotMatch(branch, /setChaptersSeenTopics|recordGoDeeperOpen/, 'the branch may not mark seen or credit depth');
});

// ---------------------------------------------------------------------------
// Task 3 — scope and code agree on citation clicks (Decision 2B).
// ---------------------------------------------------------------------------

test('the scope records that source opens are tracked but never credited to DCR', () => {
  assert.match(SCOPE_SRC, /never credited/i);
  // The server policy stays put: the document moved, the exclusion did not.
  assert.match(QUEUE_SRC, /never count toward DCR/);
});

test('the client never credits a citation click to depth', () => {
  assert.doesNotMatch(APP_SRC, /recordCitationClick/);
});

// ---------------------------------------------------------------------------
// Structural — necessary, not behavioural. Labelled as such.
// ---------------------------------------------------------------------------

test('App.tsx keeps no synthesised chapter count and no seen-marking on the empty path', () => {
  assert.ok(!APP_SRC.includes('fetched.length + 1'), 'dead fallback returned to App.tsx');
  assert.ok(!/Math\.max\(1,\s*\(?t\.chaptersRemaining/.test(APP_SRC), 'Math.max(1, …) floor returned to App.tsx');

  const emptyAt = APP_SRC.indexOf('if (fetched.length === 0)');
  assert.ok(emptyAt > 0, 'the zero-chapter branch is gone from App.tsx');
  const emptyBranch = APP_SRC.slice(emptyAt, emptyAt + 900);
  assert.ok(
    emptyBranch.includes('unavailable: true'),
    'the zero-chapter path must mark the supply exhausted, not the deck covered',
  );
  assert.ok(
    emptyBranch.includes('setCompletedFactTopicIds'),
    'the zero-chapter path must still retire the deck from resurfacing',
  );
});

test('SummaryCard renders its copy through the module instead of hardcoding coverage claims', () => {
  for (const note of [END_NOTE_COVERED, END_NOTE_UNAVAILABLE, END_NOTE_GENERIC]) {
    assert.ok(
      !SUMMARY_SRC.includes(note),
      `end-note copy is hardcoded in SummaryCard again — it must come from chapterPromise.ts: ${note}`,
    );
  }
  assert.match(SUMMARY_SRC, /endOfDeckCopy\(/);
  assert.match(SUMMARY_SRC, /chapterPromiseCopy\(/);
});

test('FeedContainer derives the footer through the module', () => {
  assert.match(FEED_SRC, /chapterFooterState\(\{/);
  assert.ok(
    !/if \(st\) return st\.hasMore;/.test(FEED_SRC),
    'the inline hasMoreChapters derivation returned — it is the one that conflated supply with coverage',
  );
});
