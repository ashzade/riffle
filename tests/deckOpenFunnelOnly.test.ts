// story: e02s02 — see specs/epics/archive/e02-depth-conversion-closure/e02s02-*.md
import test from 'node:test';
import assert from 'node:assert/strict';

import { enqueueTelemetryEvent, getDepthConversionRate } from '../server/telemetryQueue.js';
import { getMetricRecord } from '../server/metricsStore.js';
import { getDeviceSignals } from '../server/userSignals.js';
import { getAnalyticsDashboardMetrics } from '../server/analyticsStore.js';

/**
 * Story e02s02 — "Deck open is a funnel stage, not a depth conversion".
 *
 * Decision (i), recorded 2026-11-25: advancing past the hook slide is a funnel event.
 * It opens the deck; it does not prove the reader chose depth. Before this story,
 * DECK_OPENED was credited in three separate places that all treat depth as intent:
 *
 *   - server/telemetryQueue.ts:338  — added the device to depthConvertedSessions,
 *     which is the numerator of the north-star DCR.
 *   - server/telemetryQueue.ts:116  — mapped to the 'deckOpened' metric event, and
 *     server/metricsStore.ts:169 turns that into record.goDeeper, which
 *     server/qualityScore.ts:68 weights at 0.22 and :88 caps at 5 per day. A deck open
 *     therefore reordered the feed.
 *   - server/analyticsStore.ts:311  — aliased the event to canonical 'go_deeper_open',
 *     so one deck open was also counted as a keep-reading expansion (:476), a pool
 *     go-deeper (:515) and a surface-skip engagement (:604).
 *
 * Every existing test posts events straight into enqueueTelemetryEvent, which is why the
 * client half of this was never covered: scripts/dcr-inflation-measure.mjs is what proved
 * a real swipe emits nothing at all today. These tests pin the server contract the
 * restored emission will land against.
 *
 * Each assertion is a delta against a fresh read, because analyticsStore and
 * telemetryQueue expose no reset hook for tests and keep module-level state.
 */

/** Fixed clock for the analytics read, matching tests/phase3.test.ts's `NOW` style. */
const NOW = Date.UTC(2026, 10, 25, 12, 0, 0);

function deckOpen(deviceId: string, cardId: string, topicId: string) {
  enqueueTelemetryEvent({ deviceId, cardId, topicId, eventType: 'DECK_OPENED' });
}

test('e02s02: a deck open does not mark the device depth-converted', () => {
  const device = 'e02s02-dev-dcr';
  const before = getDepthConversionRate();

  deckOpen(device, 'e02s02-card-dcr', 'e02s02-topic-dcr');

  const after = getDepthConversionRate();
  assert.equal(after.totalActiveSessions, before.totalActiveSessions + 1, 'the device must still count as an active session');
  assert.equal(
    after.depthConvertedSessions,
    before.depthConvertedSessions,
    'a deck open must never enter depthConvertedSessions — it is the north-star numerator'
  );
});

test('e02s02: a deck open adds no goDeeper weight to the card quality record', () => {
  // applyEventToStores gates global counters on the per-device anti-gaming result:
  // `if (globalEvent && (!hasDevice || countedByUser))` (telemetryQueue.ts:396).
  // mapToUserEvent has no DECK_OPENED case, so countedByUser is false and a NAMED
  // device never reaches recordMetricEvent. The credit therefore lands only on
  // anonymous traffic — which is every visitor who has not been identified, not a
  // corner case. Both classes are pinned so the fix cannot pass by accident.
  const anonCard = 'e02s02-card-anon';
  const namedCard = 'e02s02-card-named';

  enqueueTelemetryEvent({
    deviceId: 'anonymous_client',
    cardId: anonCard,
    topicId: 'e02s02-topic-anon',
    eventType: 'DECK_OPENED',
  });
  deckOpen('e02s02-dev-quality', namedCard, 'e02s02-topic-quality');

  assert.equal(
    getMetricRecord(anonCard).goDeeper,
    0,
    'anonymous deck opens currently add record.goDeeper, which qualityScore weights at 0.22 and caps at 5 per day — this reorders the feed'
  );
  assert.equal(
    getMetricRecord(namedCard).goDeeper,
    0,
    'named devices are already blocked by the countedByUser gate and must stay blocked'
  );
});

test('e02s02: a deck open advances the funnel without a keep-reading credit', () => {
  const before = getAnalyticsDashboardMetrics(NOW);

  deckOpen('e02s02-dev-funnel', 'e02s02-card-funnel', 'e02s02-topic-funnel');

  const after = getAnalyticsDashboardMetrics(NOW);
  assert.equal(after.funnel.deckOpened - before.funnel.deckOpened, 1, 'the deck-open stage must still be measured');
  assert.equal(
    after.funnel.deeperKeepReading - before.funnel.deeperKeepReading,
    0,
    'deck open is not a keep-reading expansion; aliasing it to go_deeper_open made it one'
  );
  assert.equal(
    (after.eventCounts.deck_opened || 0) - (before.eventCounts.deck_opened || 0),
    1,
    'the event needs its own canonical stage rather than borrowing go_deeper_open'
  );
  assert.equal(
    after.eventCounts.go_deeper_open - before.eventCounts.go_deeper_open,
    0,
    'go_deeper_open must count deliberate depth only, or deepDiveRate lies'
  );
});

test('e02s02: a deck open contributes no per-device personalization signal', () => {
  const device = 'e02s02-dev-user';
  const cardId = 'e02s02-card-user';
  const topicId = 'e02s02-topic-user';

  deckOpen(device, cardId, topicId);

  // recordUserSignal keys its map by cardId (see telemetryQueue.ts:196), so both
  // lookups are checked rather than guessed at.
  const signals = getDeviceSignals(device);
  assert.equal(signals.get(cardId)?.goDeeper ?? 0, 0, 'a deck open must not steer the next feed via card affinity');
  assert.equal(signals.get(topicId)?.goDeeper ?? 0, 0, 'a deck open must not steer the next feed via topic interest');
});

test('e02s02: a deliberate go-deeper still converts (guard against over-removal)', () => {
  const device = 'e02s02-dev-guard';
  const before = getDepthConversionRate();

  enqueueTelemetryEvent({
    deviceId: device,
    cardId: 'e02s02-card-guard',
    topicId: 'e02s02-topic-guard',
    eventType: 'GO_DEEPER_OPEN',
  });

  const after = getDepthConversionRate();
  assert.equal(
    after.depthConvertedSessions,
    before.depthConvertedSessions + 1,
    'removing DECK_OPENED must not remove GO_DEEPER_OPEN, which is the moment DCR measures'
  );
});
