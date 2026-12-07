/**
 * ADR-0003 (specs/adr/ADR-0003-ranking-signal-policy.md) pins:
 *
 *  1. External source clicks (WIKI_CLICK / SOURCE_CLICK / CITATION_CLICK) move
 *     the global quality score by exactly the 0.05-weighted Laplace amount,
 *     in BOTH the production and base quality paths.
 *  2. DCR (depthConvertedSessions) is NOT affected by source clicks — they
 *     remain excluded from every north-star metric.
 *  3. Dwell behavior is untouched — calculateActiveDwellEngagement does not
 *     read sourceClicks.
 *  4. Source clicks flow through the existing shouldCountEvent
 *     dedup-window / daily-cap gating before they reach the quality store.
 */
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_RANKING_CONFIG,
  calculateGlobalQuality,
  calculateActiveDwellEngagement,
} from '../server/qualityScore.js';
import { calculateBaseGlobalQuality } from '../server/qualityScore.js';
import {
  clearMetricsStoreForTesting,
  recordMetricEvent,
  getMetricRecord,
} from '../server/metricsStore.js';
import {
  clearUserSignalsForTesting,
  recordUserSignal,
} from '../server/userSignals.js';
import { enqueueTelemetryEvent, getDepthConversionRate } from '../server/telemetryQueue.js';
import type { CardMetricRecord } from '../server/types.js';

const NOW = new Date('2026-06-01T12:00:00.000Z').getTime();
const MINUTE_MS = 60 * 1000;

function makeRecord(partial: Partial<CardMetricRecord> = {}): CardMetricRecord {
  return {
    impressions: 0,
    swipes: 0,
    completions: 0,
    goDeeper: 0,
    saves: 0,
    shares: 0,
    positiveFeedback: 0,
    negativeFeedback: 0,
    visitors: 0,
    returnVisitors: 0,
    hookViewed3s: 0,
    activeDwellMs: 0,
    dwellSamples: 0,
    sourceClicks: 0,
    createdAt: new Date(NOW).toISOString(),
    downvotes: {},
    everDampened: false,
    ...partial,
  };
}

beforeEach(() => {
  clearMetricsStoreForTesting();
  clearUserSignalsForTesting();
});

// ============================================================================
// Criterion 1: source clicks move the quality score by the 0.05-weighted amount
// ============================================================================

test('weight policy: sourceClicks weight is 0.05 with a daily cap', () => {
  assert.equal(DEFAULT_RANKING_CONFIG.weights.sourceClicks, 0.05);
  assert.equal(DEFAULT_RANKING_CONFIG.antiGaming.maxPerDay.sourceClick, 5);
});

test('quality: source clicks add exactly the 0.05-weighted Laplace delta (calibrated path)', () => {
  const w = DEFAULT_RANKING_CONFIG.weights;
  const weightSum =
    Math.abs(w.completion) +
    Math.abs(w.goDeeper) +
    Math.abs(w.saves) +
    Math.abs(w.shares) +
    Math.abs(w.positiveFeedback) +
    Math.abs(w.returnVisit) +
    Math.abs(w.dwell) +
    Math.abs(w.sourceClicks);

  const noClicks = makeRecord({ impressions: 100 });
  const withClicks = makeRecord({ impressions: 100, sourceClicks: 5 });

  const q0 = calculateGlobalQuality(noClicks, DEFAULT_RANKING_CONFIG, NOW);
  const q5 = calculateGlobalQuality(withClicks, DEFAULT_RANKING_CONFIG, NOW);

  // createdAt = now -> decay is 1. Laplace: (sc+1)/(imp+2); delta = 0.05 * 5/102 / weightSum.
  const expected = (w.sourceClicks * (5 / 102)) / weightSum;
  assert.ok(Math.abs(q5 - q0 - expected) < 1e-12, `delta ${q5 - q0} !== ${expected}`);
  assert.ok(q5 > q0, 'source clicks must move quality upward');
});

test('quality: source clicks move the base (cold-start) path by the same delta', () => {
  const w = DEFAULT_RANKING_CONFIG.weights;
  const weightSum =
    Math.abs(w.completion) +
    Math.abs(w.goDeeper) +
    Math.abs(w.saves) +
    Math.abs(w.shares) +
    Math.abs(w.positiveFeedback) +
    Math.abs(w.returnVisit) +
    Math.abs(w.dwell) +
    Math.abs(w.sourceClicks);

  const noClicks = makeRecord({ impressions: 40 });
  const withClicks = makeRecord({ impressions: 40, sourceClicks: 3 });

  const q0 = calculateBaseGlobalQuality(noClicks, DEFAULT_RANKING_CONFIG, NOW);
  const q3 = calculateBaseGlobalQuality(withClicks, DEFAULT_RANKING_CONFIG, NOW);

  const expected = (w.sourceClicks * (3 / 42)) / weightSum;
  assert.ok(Math.abs(q3 - q0 - expected) < 1e-12);
});

test('quality: legacy records without sourceClicks score identically to explicit 0', () => {
  const legacy = makeRecord({ impressions: 25, completions: 2 });
  const explicit = makeRecord({ ...legacy });
  delete (legacy as Partial<CardMetricRecord>).sourceClicks;
  assert.equal(
    calculateGlobalQuality(legacy, DEFAULT_RANKING_CONFIG, NOW),
    calculateGlobalQuality(explicit, DEFAULT_RANKING_CONFIG, NOW)
  );
});

test('telemetry: each accepted source-click type increments the card counter', () => {
  const clickTypes = ['WIKI_CLICK', 'SOURCE_CLICK', 'CITATION_CLICK'] as const;
  for (const [i, type] of clickTypes.entries()) {
    enqueueTelemetryEvent({
      deviceId: `dev_sc_${i}`,
      cardId: `sc_${i}`,
      topicId: `topic_sc_${i}`,
      eventType: type,
    });
    assert.equal(getMetricRecord(`sc_${i}`).sourceClicks, 1, type);
  }
});

test('telemetry: anonymous source clicks count toward quality (no device gate)', () => {
  enqueueTelemetryEvent({
    deviceId: '',
    cardId: 'sc_anon',
    topicId: 'topic_sc_anon',
    eventType: 'WIKI_CLICK',
  });
  assert.equal(getMetricRecord('sc_anon').sourceClicks, 1);
});

// ============================================================================
// Criterion 4 (supporting): the existing dedup-window / daily-cap gate applies
// ============================================================================

test('anti-gaming: repeated source clicks are deduped inside the 5-min window', () => {
  const t0 = NOW;
  const first = recordUserSignal('dev_dedup', 'card_d', 'sourceClick', t0);
  assert.ok(first !== null);
  const again = recordUserSignal('dev_dedup', 'card_d', 'sourceClick', t0 + 60 * 1000);
  assert.equal(again, null, 'second click inside the dedup window must be dropped');
});

test('anti-gaming: source clicks are capped at 5 per device per card per day', () => {
  const t0 = NOW;
  let counted = 0;
  for (let i = 0; i < 8; i++) {
    // Space beyond the 5-min dedup window, but the same UTC day.
    const now = t0 + i * 10 * MINUTE_MS;
    const rec = recordUserSignal('dev_cap', 'card_cap', 'sourceClick', now);
    if (rec !== null) counted += 1;
  }
  assert.equal(counted, 5, 'daily cap is maxPerDay.sourceClick = 5');
});

test('telemetry: end-to-end gating — only the first click from a device lands', () => {
  enqueueTelemetryEvent({
    deviceId: 'dev_e2e',
    cardId: 'card_e2e',
    topicId: 'topic_e2e',
    eventType: 'WIKI_CLICK',
  });
  enqueueTelemetryEvent({
    deviceId: 'dev_e2e',
    cardId: 'card_e2e',
    topicId: 'topic_e2e',
    eventType: 'WIKI_CLICK',
  });
  assert.equal(getMetricRecord('card_e2e').sourceClicks, 1);
});

// ============================================================================
// Criterion 2: DCR (and by construction every north-star metric) is unchanged
// ============================================================================

test('DCR: source clicks never convert a session', () => {
  const before = getDepthConversionRate();
  enqueueTelemetryEvent({
    deviceId: 'dev_dcr_sc',
    cardId: 'card_dcr',
    topicId: 'topic_dcr',
    eventType: 'WIKI_CLICK',
  });
  enqueueTelemetryEvent({
    deviceId: 'dev_dcr_sc',
    cardId: 'card_dcr',
    topicId: 'topic_dcr',
    eventType: 'DEEP_DIVE_EXPAND', // outside the dedup window from the click above
  });
  enqueueTelemetryEvent({
    deviceId: 'dev_dcr_sc2',
    cardId: 'card_dcr',
    topicId: 'topic_dcr',
    eventType: 'SOURCE_CLICK',
  });
  const after = getDepthConversionRate();
  assert.equal(after.depthConvertedSessions - before.depthConvertedSessions, 1);
  // Only the DEEP_DIVE_EXPAND session converted; the click-only sessions did not.
  assert.ok(after.depthConvertedSessions >= 1);
});

test('DCR: a click-only session adds no converted session', () => {
  const before = getDepthConversionRate();
  for (const type of ['WIKI_CLICK', 'SOURCE_CLICK', 'CITATION_CLICK'] as const) {
    enqueueTelemetryEvent({
      deviceId: `dev_dcr_only_${type}`,
      cardId: 'card_dcr_only',
      topicId: 'topic_dcr_only',
      eventType: type,
    });
  }
  const after = getDepthConversionRate();
  assert.equal(after.depthConvertedSessions, before.depthConvertedSessions);
});

// ============================================================================
// Criterion 3: dwell behavior is unchanged
// ============================================================================

test('dwell: calculateActiveDwellEngagement ignores sourceClicks entirely', () => {
  const base = makeRecord({
    impressions: 10,
    hookViewed3s: 8,
    activeDwellMs: 30_000,
    dwellSamples: 2,
  });
  const withClicks = makeRecord({
    impressions: 10,
    hookViewed3s: 8,
    activeDwellMs: 30_000,
    dwellSamples: 2,
    sourceClicks: 50,
  });
  assert.equal(
    calculateActiveDwellEngagement(withClicks, NOW),
    calculateActiveDwellEngagement(base, NOW)
  );
});

test('dwell: telemetry DWELL handling is untouched by the source-click path', () => {
  enqueueTelemetryEvent({
    deviceId: 'dev_dwell',
    cardId: 'card_dwell',
    topicId: 'topic_dwell',
    eventType: 'DWELL',
    dwellMs: 12_000,
  });
  const rec = getMetricRecord('card_dwell');
  assert.equal(rec.activeDwellMs, 12_000);
  assert.equal(rec.dwellSamples, 1);
  assert.equal(rec.sourceClicks, 0);
});

test('metrics: direct sourceClick event accumulates like other counters', () => {
  recordMetricEvent('card_direct', 'sourceClick');
  recordMetricEvent('card_direct', 'sourceClick');
  assert.equal(getMetricRecord('card_direct').sourceClicks, 2);
});