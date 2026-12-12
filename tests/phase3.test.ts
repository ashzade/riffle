import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_RANKING_CONFIG,
  calculateGlobalQuality,
  calculateActiveDwellEngagement,
} from '../server/qualityScore.js';
import {
  clearMetricsStoreForTesting,
  recordMetricEvent,
  getMetricRecord,
} from '../server/metricsStore.js';
import type { CardMetricRecord } from '../server/types.js';
import { clearUserSignalsForTesting } from '../server/userSignals.js';
import { setCardsInPoolForTesting } from '../server/contentPool.js';
import { generateFeed } from '../server/feedEngine.js';
import { getArchiveStore, currentUtcDateStr } from '../server/archiveStore.js';
import { enqueueTelemetryEvent } from '../server/telemetryQueue.js';
import { getAnalyticsDashboardMetrics } from '../server/analyticsStore.js';
import { resetFeedConfig } from '../src/config/feedConfig.js';
import { normalizeCategoryKey, separateByCategory, cardDisplayCategory } from '../src/utils/categoryCadence.js';
import { RiffleCard } from '../server/types.js';

const HOUR_MS = 60 * 60 * 1000;

function makeCard(
  id: string,
  opts: {
    group?: string;
    mediaType?: 'video' | 'image' | 'text_dominant';
    addedAt?: string;
  } = {}
): RiffleCard {
  const title = `Phase3 Topic ${id}`;
  const group = opts.group || 'HISTORY_MYSTERY';
  return {
    id,
    title,
    sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
    mediaType: opts.mediaType || 'image',
    imageUrl: `https://example.org/${id}.jpg`,
    hookSection: {
      title,
      rawText: `${title} is an intriguing archival discovery with verifiable historical records.`,
    },
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: group,
      parentCategory: `Category:${group}`,
    },
    facts: [1, 2, 3, 4, 5].map((n) => ({
      id: `${id}_fact_${n}`,
      title: `${title} detail ${n}`,
      text: `Verified archival fact number ${n} describing ${title} in detail.`,
      focusTag: group,
    })),
    relatedTopics: [],
    addedAt: opts.addedAt,
  };
}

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
    createdAt: new Date().toISOString(),
    downvotes: {},
    everDampened: false,
    ...partial,
  };
}

beforeEach(() => {
  resetFeedConfig();
  clearMetricsStoreForTesting();
  clearUserSignalsForTesting();
  setCardsInPoolForTesting([]);
});

// ============================================================================
// Task 1: Dwell calibration — active reading dwell as a PRIMARY signal
// ============================================================================

test('dwell engagement: neutral prior at zero data', () => {
  // hook3s prior (0+1)/(0+2) = 0.5, dwell 0 -> 0.5 * 0.5 = 0.25
  assert.ok(Math.abs(calculateActiveDwellEngagement(makeRecord()) - 0.25) < 1e-9);
});

test('dwell engagement: hook 3s + full 45s read scores high', () => {
  const rec = makeRecord({
    impressions: 10,
    hookViewed3s: 8,
    activeDwellMs: 45_000,
    dwellSamples: 1,
  });
  // 0.5 * (9/12) + 0.5 * 1 = 0.875
  assert.ok(Math.abs(calculateActiveDwellEngagement(rec) - 0.875) < 1e-9);
});

test('dwell engagement: per-sample dwell is clamped at 45s (idle tabs cannot inflate)', () => {
  const normal = makeRecord({ activeDwellMs: 45_000, dwellSamples: 1 });
  const idle = makeRecord({ activeDwellMs: 10 * 60_000, dwellSamples: 1 }); // 10 min
  assert.equal(calculateActiveDwellEngagement(idle), calculateActiveDwellEngagement(normal));
});

test('quality weights include dwell (V1: dwell is a primary signal)', () => {
  assert.ok(DEFAULT_RANKING_CONFIG.weights.dwell > 0);
  const base = makeRecord({ impressions: 50, completions: 5, goDeeper: 8, saves: 4 });
  const withDwell = makeRecord({
    ...base,
    hookViewed3s: 40,
    activeDwellMs: 40_000,
    dwellSamples: 5,
  });
  assert.ok(
    calculateGlobalQuality(withDwell, DEFAULT_RANKING_CONFIG) >
      calculateGlobalQuality(base, DEFAULT_RANKING_CONFIG)
  );
});

test('activeDwell metric event accumulates clamped-eligible samples', () => {
  recordMetricEvent('c_dw', 'activeDwell', { dwellMs: 12_000 });
  recordMetricEvent('c_dw', 'activeDwell', { dwellMs: 30_000 });
  recordMetricEvent('c_dw', 'activeDwell', { dwellMs: -5 }); // ignored
  const rec = getMetricRecord('c_dw');
  assert.equal(rec.activeDwellMs, 42_000);
  assert.equal(rec.dwellSamples, 2);
});

// ============================================================================
// Task 2: Feed ordering — Today's Topic (slot 0), shared link, new arrivals
// ============================================================================

const NOW = Date.parse('2026-07-04T12:00:00Z');
const TODAY = currentUtcDateStr(new Date(NOW));

test('feed: Today\u2019s Topic is pinned at slot 0, deterministic by date', () => {
  const cards = [
    makeCard('p1', { group: 'ASTRONOMY' }),
    makeCard('p2', { group: 'OCEANOGRAPHY' }),
    makeCard('p3', { group: 'BIOGRAPHICAL_INTRIGUE' }),
    makeCard('p4', { group: 'ENGINEERING' }),
    makeCard('p5', { group: 'NATURAL_HISTORY' }),
  ];
  setCardsInPoolForTesting(cards);
  const archive = getArchiveStore();
  archive.seedArchiveForTesting(cards);
  archive.setDailyFeatureForTesting(TODAY, 'p3');

  const res = generateFeed({ deviceId: 'dev_a', limit: 5, batchSeed: 's1' }, NOW);
  assert.equal(res.cards[0].id, 'p3');
  assert.equal(res.cards[0].metadata?.isTodaysTopic, true);
  assert.equal(res.cards[0].metadata?.slotIndex, 1);
  assert.equal(res.cards[0].metadata?.feedReason, "Today's Topic");

  // Same date + same seed + same inputs => same slot-0 pick (deterministic).
  const res2 = generateFeed({ deviceId: 'dev_a', limit: 5, batchSeed: 's1' }, NOW);
  assert.equal(res2.cards[0].id, 'p3');
});

test('feed: shared link landing puts the shared topic at slot 0 and Today\u2019s Topic at slot 1', () => {
  const cards = [
    makeCard('q1', { group: 'ASTRONOMY' }),
    makeCard('q2', { group: 'OCEANOGRAPHY' }),
    makeCard('q3', { group: 'BIOGRAPHICAL_INTRIGUE' }),
    makeCard('q4', { group: 'ENGINEERING' }),
    makeCard('q5', { group: 'NATURAL_HISTORY' }),
  ];
  setCardsInPoolForTesting(cards);
  const archive = getArchiveStore();
  archive.seedArchiveForTesting(cards);
  archive.setDailyFeatureForTesting(TODAY, 'q2');

  const res = generateFeed(
    { deviceId: 'dev_b', limit: 5, batchSeed: 's2', sharedTopicId: 'q4' },
    NOW
  );
  assert.equal(res.cards[0].id, 'q4');
  assert.equal(res.cards[0].metadata?.feedReason, 'Shared with you');
  assert.equal(res.cards[1].id, 'q2');
  assert.equal(res.cards[1].metadata?.isTodaysTopic, true);
});

test('feed: a pinned topic the user already saw this session is dropped', () => {
  const cards = [
    makeCard('r1', { group: 'ASTRONOMY' }),
    makeCard('r2', { group: 'OCEANOGRAPHY' }),
    makeCard('r3', { group: 'ENGINEERING' }),
    makeCard('r4', { group: 'NATURAL_HISTORY' }),
  ];
  setCardsInPoolForTesting(cards);
  const archive = getArchiveStore();
  archive.seedArchiveForTesting(cards);
  archive.setDailyFeatureForTesting(TODAY, 'r2');

  const res = generateFeed(
    { deviceId: 'dev_c', limit: 4, batchSeed: 's3', seenIds: ['r2'] },
    NOW
  );
  assert.ok(!res.cards.some((c) => c.id === 'r2'));
  assert.ok(!res.cards.some((c) => c.metadata?.isTodaysTopic));
});

test('feed: cards published since the last visit are flagged isNewSinceLastVisit', () => {
  const published = new Date(NOW - 1 * HOUR_MS).toISOString(); // 1h before "now"
  const cards = [
    makeCard('s1', { group: 'ASTRONOMY', addedAt: published }),
    makeCard('s2', { group: 'OCEANOGRAPHY', addedAt: published }),
    makeCard('s3', { group: 'ENGINEERING', addedAt: published }),
    makeCard('s4', { group: 'NATURAL_HISTORY', addedAt: published }),
  ];
  setCardsInPoolForTesting(cards);
  const archive = getArchiveStore();
  archive.seedArchiveForTesting(cards);

  const res = generateFeed(
    { deviceId: 'dev_d', limit: 4, batchSeed: 's4', lastVisitAt: NOW - 2 * HOUR_MS },
    NOW
  );
  assert.ok(res.cards.length > 0);
  // Every returned card was published after lastVisitAt.
  assert.ok(res.cards.every((c) => c.metadata?.isNewSinceLastVisit === true));

  // Without lastVisitAt the flag must not be set.
  const res2 = generateFeed({ deviceId: 'dev_e', limit: 4, batchSeed: 's5' }, NOW);
  assert.ok(res2.cards.every((c) => c.metadata?.isNewSinceLastVisit == null));
});

test('feed: variety guard never emits 3 consecutive same-category topics', () => {
  const cards = [
    makeCard('t1', { group: 'HISTORY_MYSTERY' }),
    makeCard('t2', { group: 'HISTORY_MYSTERY' }),
    makeCard('t3', { group: 'HISTORY_MYSTERY' }),
    makeCard('t4', { group: 'HISTORY_MYSTERY' }),
    makeCard('t5', { group: 'ASTRONOMY' }),
    makeCard('t6', { group: 'OCEANOGRAPHY' }),
  ];
  setCardsInPoolForTesting(cards);
  for (const c of cards) {
    // Give every card some history so they all clear the cold-start partition.
    recordMetricEvent(c.id, 'impression');
  }
  const res = generateFeed({ deviceId: 'dev_f', limit: 6, batchSeed: 's6' }, NOW);
  assert.equal(res.cards.length, 6);
  const groups = res.cards.map((c) => c.metadata?.parentCategory || '');
  for (let i = 2; i < groups.length; i++) {
    assert.notEqual(
      groups[i] === groups[i - 1] && groups[i - 1] === groups[i - 2],
      true,
      `three consecutive same-category at index ${i}`
    );
  }
});

test('feed: adjacent topics are always from different categories (max 1 consecutive)', () => {
  // 8 cards, one category holds 3 of 8 — a fully-separated arrangement exists
  // (maxCount 3 <= ceil(8/2)), so the guard must return zero adjacent duplicates.
  const at = new Date(NOW).toISOString();
  const cards = [
    makeCard('a1', { group: 'HISTORY_MYSTERY', addedAt: at }),
    makeCard('a2', { group: 'HISTORY_MYSTERY', addedAt: at }),
    makeCard('a3', { group: 'HISTORY_MYSTERY', addedAt: at }),
    makeCard('b1', { group: 'ASTRONOMY', addedAt: at }),
    makeCard('b2', { group: 'ASTRONOMY', addedAt: at }),
    makeCard('c1', { group: 'OCEANOGRAPHY', addedAt: at }),
    makeCard('d1', { group: 'GEOLOGY', addedAt: at }),
    makeCard('e1', { group: 'BOTANY', addedAt: at }),
  ];
  setCardsInPoolForTesting(cards);
  for (const c of cards) recordMetricEvent(c.id, 'impression');
  const res = generateFeed({ deviceId: 'dev_g', limit: 8, batchSeed: 's7' }, NOW);
  assert.ok(res.cards.length >= 5, `expected >=5 cards, got ${res.cards.length}`);
  const cats = res.cards.map((c) =>
    normalizeCategoryKey(c.metadata?.parentCategory || c.metadata?.narrativeGroup || '')
  );
  for (let i = 1; i < cats.length; i++) {
    assert.notEqual(cats[i], cats[i - 1], `adjacent same-category at index ${i}: ${cats[i]}`);
  }
});

test('categoryCadence: normalizeCategoryKey unifies category spellings', () => {
  assert.equal(normalizeCategoryKey('Category: Scientific Phenomenon'), 'scientific phenomenon');
  assert.equal(normalizeCategoryKey('SCIENTIFIC_PHENOMENON'), 'scientific phenomenon');
  assert.equal(normalizeCategoryKey('Scientific-Phenomenon'), 'scientific phenomenon');
  assert.equal(normalizeCategoryKey('scientific   phenomenon'), 'scientific phenomenon');
  assert.equal(normalizeCategoryKey(''), 'UNKNOWN');
  assert.equal(normalizeCategoryKey(null), 'UNKNOWN');
});

test('categoryCadence: cardDisplayCategory mirrors the client transform', () => {
  assert.equal(cardDisplayCategory('Category: Science', 'SCIENTIFIC_PHENOMENON'), 'Science');
  assert.equal(cardDisplayCategory(null, 'SCIENTIFIC_PHENOMENON'), 'SCIENTIFIC PHENOMENON');
  assert.equal(cardDisplayCategory(null, null), 'Historical Archive');
});

test('categoryCadence: separateByCategory keeps adjacent topics in different categories', () => {
  // Dominated by 'imposter' (3 of 8) but separable; the tail is 'astronomy',
  // so index 0 must not be 'astronomy' either.
  const input = [
    'imposter', 'imposter', 'imposter', 'astronomy',
    'oceanography', 'geology', 'botany', 'astronomy',
  ];
  const out = separateByCategory(input, 'astronomy', (s) => s);
  assert.equal(out.length, input.length);
  assert.deepEqual([...out].sort(), [...input].sort());
  let prev = 'astronomy';
  for (const v of out) {
    assert.notEqual(v, prev, `adjacent duplicate: ${prev} -> ${v}`);
    prev = v;
  }
});

test('categoryCadence: separateByCategory is best-effort when one category dominates', () => {
  // 5 of 6 are 'imposter' — no fully-separated arrangement exists, but all
  // items are preserved and adjacent duplicates are minimized (<= 3).
  const input = ['imposter', 'imposter', 'imposter', 'imposter', 'imposter', 'astronomy'];
  const out = separateByCategory(input, 'oceanography', (s) => s);
  assert.deepEqual([...out].sort(), [...input].sort());
  let dups = 0;
  let prev = 'oceanography';
  for (const v of out) {
    if (v === prev) dups += 1;
    prev = v;
  }
  assert.ok(dups <= 3, `expected <=3 adjacent dups, got ${dups}`);
});

// ============================================================================
// Task 3: Thumbs-down — down-weighting (not permanent banishment)
// ============================================================================

test('thumbs-down: a widely disliked card is demoted from the anchor but still served', () => {
  const cards = [
    makeCard('u1', { group: 'ASTRONOMY' }),
    makeCard('u2', { group: 'OCEANOGRAPHY' }),
    makeCard('u3', { group: 'ENGINEERING' }),
  ];
  setCardsInPoolForTesting(cards);
  // u1 is broadly disliked (global counters).
  for (let i = 0; i < 40; i++) recordMetricEvent('u1', 'impression');
  for (let i = 0; i < 30; i++) recordMetricEvent('u1', 'negativeFeedback');
  for (const id of ['u2', 'u3']) {
    for (let i = 0; i < 40; i++) recordMetricEvent(id, 'impression');
    for (let i = 0; i < 12; i++) recordMetricEvent(id, 'positiveFeedback');
  }

  const res = generateFeed({ deviceId: 'dev_g', limit: 3, batchSeed: 's7' }, NOW);
  // Not banished: it still surfaces in the batch…
  assert.ok(res.cards.some((c) => c.id === 'u1'), 'disliked card must still be served');
  // …but the anchor (slot 0) is not the disliked card.
  assert.notEqual(res.cards[0].id, 'u1');
});

test('thumbs-down: a single dislike never bans a card', () => {
  const cards = [
    makeCard('v1', { group: 'ASTRONOMY' }),
    makeCard('v2', { group: 'OCEANOGRAPHY' }),
  ];
  setCardsInPoolForTesting(cards);
  recordMetricEvent('v1', 'impression');
  recordMetricEvent('v1', 'impression');
  recordMetricEvent('v1', 'negativeFeedback'); // exactly one dislike

  const res = generateFeed({ deviceId: 'dev_h', limit: 2, batchSeed: 's8' }, NOW);
  assert.ok(res.cards.some((c) => c.id === 'v1'));
});

// ============================================================================
// Task 4: V1 funnel telemetry + quality guardrail inputs
// ============================================================================

function funnelDelta(before: any, after: any, key: string): number {
  return after.funnel[key] - before.funnel[key];
}

test('funnel: events map impression -> hook_viewed_3s -> deck_opened -> deck_completed -> deeper', () => {
  const card = 'f1';
  const topic = 'topic_f1';
  const before = getAnalyticsDashboardMetrics(NOW);

  // TOPIC_VIEW is the topic-level funnel entry (impression stage).
  enqueueTelemetryEvent({ deviceId: 'dev_i', cardId: card, topicId: topic, eventType: 'TOPIC_VIEW' });
  enqueueTelemetryEvent({ deviceId: 'dev_i', cardId: card, topicId: topic, eventType: 'HOOK_VIEWED_3S' });
  enqueueTelemetryEvent({ deviceId: 'dev_i', cardId: card, topicId: topic, eventType: 'DECK_OPENED' });
  enqueueTelemetryEvent({ deviceId: 'dev_i', cardId: card, topicId: topic, eventType: 'TOPIC_COMPLETE' });
  enqueueTelemetryEvent({
    deviceId: 'dev_i',
    cardId: card,
    topicId: topic,
    eventType: 'RELATED_TOPIC_CLICK',
    metadata: { relatedTitle: 'Something else' },
  });

  const after = getAnalyticsDashboardMetrics(NOW);
  assert.equal(funnelDelta(before, after, 'impressions'), 1);
  assert.equal(funnelDelta(before, after, 'hookViewed3s'), 1);
  assert.equal(funnelDelta(before, after, 'deckOpened'), 1);
  assert.equal(funnelDelta(before, after, 'deckCompleted'), 1);
  assert.equal(funnelDelta(before, after, 'deeperRelatedTopic'), 1);
});

test('funnel: external source clicks are NEVER deeper actions (ADR-0003: small quality weight only)', () => {
  const card = 'f2';
  const before = getAnalyticsDashboardMetrics(NOW);
  for (const type of ['CITATION_CLICK', 'WIKI_CLICK', 'SOURCE_CLICK'] as const) {
    enqueueTelemetryEvent({ deviceId: 'dev_j', cardId: card, topicId: 'topic_f2', eventType: type });
  }
  const after = getAnalyticsDashboardMetrics(NOW);
  assert.equal(funnelDelta(before, after, 'deeperKeepReading'), 0);
  assert.equal(funnelDelta(before, after, 'deeperRelatedTopic'), 0);
  assert.equal(funnelDelta(before, after, 'deeperSaved'), 0);
  assert.equal(funnelDelta(before, after, 'deeperShared'), 0);
  assert.equal(funnelDelta(before, after, 'deckOpened'), 0);
  // Still recorded for debugging/analytics; ADR-0003 gives it a small quality
  // weight, but the deeper-action funnel is untouched.
  assert.equal(after.eventCounts.source_click - before.eventCounts.source_click, 1);
});

test('funnel: share-landing sessions are tracked (share -> read-through)', () => {
  const card = 'f3';
  const topic = 'topic_f3';
  const before = getAnalyticsDashboardMetrics(NOW);
  // A session opened from a shared link, reading 3 topics.
  for (let i = 0; i < 3; i++) {
    enqueueTelemetryEvent({
      deviceId: 'dev_k',
      cardId: `${card}_${i}`,
      topicId: `${topic}_${i}`,
      eventType: 'TOPIC_VIEW',
      refShare: true,
    });
  }
  const after = getAnalyticsDashboardMetrics(NOW);
  assert.ok(funnelDelta(before, after, 'shareLandingSessions') >= 1);
  // Audit Fix #1: reading >= 3 topics is the READ-THROUGH metric, no longer
  // conflated with "deep" (which now requires a deliberate depth action).
  assert.ok(funnelDelta(before, after, 'shareLandingReadThroughSessions') >= 1);
  assert.equal(
    funnelDelta(before, after, 'shareLandingDeepSessions'),
    0,
    'read-through alone is not depth — the two metrics must not be conflated again'
  );
});

test('funnel: share-landing depth requires a deliberate depth action (Audit Fix #1)', () => {
  const topic = 'topic_f3d';
  const before = getAnalyticsDashboardMetrics(NOW);
  // A share-landing session that views a topic and then completes it.
  enqueueTelemetryEvent({ deviceId: 'dev_k2', cardId: 'f3d_0', topicId: `${topic}_0`, eventType: 'TOPIC_VIEW', refShare: true });
  enqueueTelemetryEvent({ deviceId: 'dev_k2', cardId: 'f3d_0', topicId: `${topic}_0`, eventType: 'TOPIC_COMPLETE', refShare: true });
  const after = getAnalyticsDashboardMetrics(NOW);
  assert.ok(funnelDelta(before, after, 'shareLandingSessions') >= 1);
  assert.ok(
    funnelDelta(before, after, 'shareLandingDeepSessions') >= 1,
    'completing a topic is a deliberate depth action — it counts as share-landing depth'
  );
  // Read-through (>= 3 topics) is a separate axis: this session viewed only 1.
  assert.equal(funnelDelta(before, after, 'shareLandingReadThroughSessions'), 0);
});

test('guardrails: dashboard exposes thumbs-down / reports / broken-image per-1k rates', () => {
  enqueueTelemetryEvent({ deviceId: 'dev_l', cardId: 'g1', topicId: 'topic_g1', eventType: 'TOPIC_VIEW' });
  enqueueTelemetryEvent({ deviceId: 'dev_l', cardId: 'g1', topicId: 'topic_g1', eventType: 'LESS_LIKE_THIS' });
  const metrics = getAnalyticsDashboardMetrics(NOW);
  assert.ok(typeof metrics.qualityGuardrails.thumbsDownPer1kViews === 'number');
  assert.ok(typeof metrics.qualityGuardrails.mediaReportsPer1kViews === 'number');
  assert.ok(typeof metrics.qualityGuardrails.brokenImagesPer1kViews === 'number');
  assert.ok(metrics.qualityGuardrails.thumbsDownTotal >= 1);
});
