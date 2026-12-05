// story: e02s01 — see specs/epics/archive/e02-depth-conversion-closure/e02s01-*.md
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  buildDeckOpenEvent,
  buildDepthConversionEvent,
  shouldRecordDeckOpen,
} from '../src/services/telemetryService';
import { enqueueTelemetryEvent, getDepthConversionRate, type RawTelemetryEvent } from '../server/telemetryQueue.js';
import { getAnalyticsDashboardMetrics } from '../server/analyticsStore.js';

/**
 * Stories e02s01 + e02s02 — "Dive deeper is the moment DCR measures" and
 * "Deck open is a funnel stage, not a depth conversion".
 *
 * These two stories are one atomic change and this file is why. The producer of
 * GO_DEEPER_OPEN moves from the carousel (src/components/TopicRow.tsx, mid-swipe) to
 * the footer CTA (src/App.tsx, handleKeepReading). A tree with both producers
 * double-counts one deliberate act; a tree with neither has a north star that reads
 * zero, because after e02s02 the event DCR is named for is the only remaining
 * depth signal the footer path can emit. Neither intermediate state is shippable, so
 * the invariant that pins them sits in the same commit as the move.
 *
 * There is no DOM test harness in this repo (no jsdom, no React Testing Library), so
 * the client is covered in two layers:
 *
 *   1. Behavioural, at the boundary. The builders below are the exact payloads the
 *      click path puts on the wire. They are fed to the real server intake
 *      (enqueueTelemetryEvent) and the real DCR + funnel readers are asserted. If a
 *      future change renames the client's eventType, the server switch stops
 *      matching and these tests fail — which is precisely the class of bug that hid
 *      DECK_OPENED in the conversion set for the whole beta.
 *   2. Structural, on the source. Ordering assertions about handleKeepReading and
 *      the single-producer invariant. These are NOT behavioural: they cannot prove a
 *      React render works. scripts/dcr-inflation-measure.mjs is the behavioural gate
 *      for the real browser, and task 6 turns it from a disproof into one.
 */

const APP_SRC = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const TOPIC_ROW_SRC = readFileSync(new URL('../src/components/TopicRow.tsx', import.meta.url), 'utf8');
const NOW = Date.UTC(2026, 10, 25, 12, 0, 0);

/** Feed a client-built payload into the real server intake, as the wire would. */
function send(deviceId: string, payload: ReturnType<typeof buildDepthConversionEvent>): RawTelemetryEvent {
  const event: RawTelemetryEvent = { ...payload, deviceId };
  enqueueTelemetryEvent(event);
  return event;
}

test('e02s01: the footer dive-deeper payload the client builds converts the device server-side', () => {
  const payload = buildDepthConversionEvent({
    cardId: 'e02s01-card',
    topicId: 'e02s01-topic',
    pool: 'hot',
    isResurfaced: false,
  });
  assert.equal(payload.eventType, 'GO_DEEPER_OPEN', 'the event DCR is named after');

  const before = getDepthConversionRate();
  send('e02s01-dev-conversion', payload);
  const after = getDepthConversionRate();

  assert.equal(after.totalActiveSessions, before.totalActiveSessions + 1);
  assert.equal(after.depthConvertedSessions, before.depthConvertedSessions + 1, 'the dive deeper tap is the conversion');
});

test('e02s02: the deck-open payload advances the funnel stage and converts nothing', () => {
  const payload = buildDeckOpenEvent({
    cardId: 'e02s02-card',
    topicId: 'e02s02-topic',
    pool: 'hot',
    isResurfaced: false,
    isFirstVisit: true,
    isFirstTopic: true,
  });
  assert.equal(payload.eventType, 'DECK_OPENED');
  assert.deepEqual(payload.metadata, { pool: 'hot', isResurfaced: false, isFirstVisit: true, isFirstTopic: true },
    'analyticsStore.ts:655 needs isFirstVisit/isFirstTopic on this event for the first-visit funnel');

  const dcrBefore = getDepthConversionRate();
  const funnelBefore = getAnalyticsDashboardMetrics(NOW);

  send('e02s02-dev-builder', payload);

  const dcrAfter = getDepthConversionRate();
  const funnelAfter = getAnalyticsDashboardMetrics(NOW);
  assert.equal(dcrAfter.depthConvertedSessions, dcrBefore.depthConvertedSessions, 'a deck open is never a conversion');
  assert.equal(funnelAfter.funnel.deckOpened - funnelBefore.funnel.deckOpened, 1, 'the deck-open stage is still measured');
  assert.equal(funnelAfter.funnel.deeperKeepReading - funnelBefore.funnel.deeperKeepReading, 0);
});

test('e02s01/e07s03: a swipe or a keyboard advance counts as opening the deck', () => {
  // Decision (ii), 2026-11-25: a swipe is the deliberate act. The next-arrow
  // button (TopicRow.tsx footer), the media-report advance and programmatic
  // restores are advances the app performs, not depth the reader chose, so they
  // must not light up the stage.
  // Revised 2026-12-05 (e07s03): 'keyboard' joins the vocabulary and counts.
  // The 2026-11-25 exclusion rationale — the app moves the carousel *for* the
  // reader — does not apply to a keypress the reader initiated: it is a
  // deliberate act, the same class as a swipe. Counting it is what makes
  // ADR-0001 obligation 9 ("disprove equivalence with data") achievable:
  // keyboard-versus-pointer deck-open rates become comparable.
  // DCR consequence: DCR rises when keyboard parity ships — the rise is
  // attributable to the modality becoming countable, not to a behavior change.
  // The first post-ship measurement is the baseline (no keyboard trend line
  // exists before it).
  assert.equal(shouldRecordDeckOpen('swipe'), true);
  assert.equal(shouldRecordDeckOpen('keyboard'), true, 'the 2026-12-05 revision: a reader-initiated keypress counts');
  assert.equal(shouldRecordDeckOpen('button'), false);
  assert.equal(shouldRecordDeckOpen('report'), false);
  assert.equal(shouldRecordDeckOpen('restore'), false);
});

test('e02s02: the footer CTA is the only producer of the depth conversion', () => {
  const producers = ['src/App.tsx', 'src/components/TopicRow.tsx'].filter((f) =>
    readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').includes('recordGoDeeperOpen(')
  );
  assert.deepEqual(
    producers,
    ['src/App.tsx'],
    'exactly one file may emit GO_DEEPER_OPEN. Two = one act counted twice; zero = DCR reads 0 on deploy.'
  );
  assert.ok(!TOPIC_ROW_SRC.includes('recordGoDeeperOpen('), 'the mid-swipe producer in TopicRow must be deleted');
});

test('e02s01: the conversion is credited only after depth actually arrived', () => {
  const emit = APP_SRC.indexOf('recordGoDeeperOpen(', APP_SRC.indexOf('handleKeepReading'));
  const handler = APP_SRC.indexOf('const handleKeepReading');
  assert.ok(emit > -1, 'handleKeepReading must emit the conversion');
  assert.ok(handler > -1, 'anchor: handleKeepReading exists');

  const fetchLine = APP_SRC.indexOf('fetchTopicChapters(', handler);
  const failedFetchReturn = APP_SRC.indexOf("'Could not load next chapter. Tap to retry.'", handler);
  const zeroChapterReturn = APP_SRC.indexOf('if (fetched.length === 0)', handler);
  const appended = APP_SRC.indexOf('setTopics((prev) =>', handler);

  assert.ok(fetchLine < emit, 'the event must follow the fetch, so a failed fetch cannot emit');
  assert.ok(failedFetchReturn < emit, 'the failed-fetch early return must precede the emission');
  assert.ok(zeroChapterReturn < emit, 'a zero-chapter fetch is treated as covered and must not convert');
  assert.ok(appended < emit, 'the batch must be appended before the reader is credited with depth');
});

test('e02s01: a double tap cannot convert twice (structural guard)', () => {
  // handleKeepReading returns early while a fetch is in flight or when hasMore is
  // false, so an emission placed after that guard is single-shot per accepted tap.
  const guard = APP_SRC.indexOf("if (st?.loading || (st && !st.hasMore)) return;");
  const emit = APP_SRC.indexOf('recordGoDeeperOpen(', APP_SRC.indexOf('handleKeepReading'));
  assert.ok(guard > -1, 'anchor: the in-flight / no-more early return exists in handleKeepReading');
  assert.ok(guard < emit, 'the double-tap guard must run before any emission');
});
