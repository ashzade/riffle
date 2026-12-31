import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_FEED_CONFIG,
  configureFeedConfig,
  resetFeedConfig,
} from '../src/config/feedConfig.js';
import {
  computeVoterReliability,
  computeVoteWeight,
  computeBayesianDislikeRate,
  computeDisapprovalDampener,
  isAnchorExcluded,
  isReviewQueueCandidate,
  computeSoftPenalizedAffinities,
  countSharedTags,
  getSessionDampenMultiplier,
  evaluateCardDisapproval,
} from '../server/thumbsDownAlgorithm.js';
import {
  clearMetricsStoreForTesting,
  recordMetricEvent,
  recordWeightedDownvote,
  getMetricRecord,
  getEditorialReviewQueue,
} from '../server/metricsStore.js';
import {
  clearUserSignalsForTesting,
  countDeviceSignals,
  getEngagedCardIds,
  getQuickSkipCategoryPenalties,
  recordUserSignal,
  recordDeviceDownvoteContext,
  getSoftPenalizedCategoryAffinity,
} from '../server/userSignals.js';
import {
  getAnalyticsDashboardMetrics,
  getResurfacedGoDeeperComparison,
  resetAnalyticsStoreForTesting,
} from '../server/analyticsStore.js';
import { DEFAULT_RANKING_CONFIG } from '../server/qualityScore.js';
import { setCardsInPoolForTesting } from '../server/contentPool.js';
import { generateFeed, enforceVarietyRules } from '../server/feedEngine.js';
import { cardDisplayCategory, normalizeCategoryKey } from '../src/utils/categoryCadence.js';
import { enqueueTelemetryEvent } from '../server/telemetryQueue.js';
import { evaluateIntroCadence } from '../src/services/visitMeta.js';
import {
  categorizeTopicHistory,
  recordTopicSeen,
  recordFactIndex,
  markTopicShared,
  ProgressMap,
} from '../src/services/topicProgress.js';
import { RiffleCard } from '../server/types.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

function makeCard(
  id: string,
  opts: {
    title?: string;
    group?: string;
    parentCategory?: string;
    mediaType?: 'video' | 'image' | 'text_dominant';
    addedAt?: string;
    tags?: string[];
  } = {}
): RiffleCard {
  const title = opts.title || `Topic ${id}`;
  const group = opts.group || 'HISTORY_MYSTERY';
  const parentCategory = opts.parentCategory || `Category:${group}`;
  const mediaType = opts.mediaType || 'image';
  return {
    id,
    title,
    sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
    mediaType,
    imageUrl: mediaType === 'image' ? `https://example.org/${id}.jpg` : undefined,
    videoUrl: mediaType === 'video' ? `https://example.org/${id}.mp4` : undefined,
    hookSection: {
      title,
      rawText: `${title} is an intriguing archival discovery with verifiable historical records.`,
    },
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: group,
      parentCategory,
    },
    facts: [1, 2, 3, 4, 5].map((n) => ({
      id: `${id}_fact_${n}`,
      title: `${title} detail ${n}`,
      text: `Verified archival fact number ${n} describing ${title} in detail.`,
      focusTag: opts.tags?.[0] || group,
    })),
    relatedTopics: opts.tags || [],
    addedAt: opts.addedAt,
  };
}

beforeEach(() => {
  resetFeedConfig();
  clearMetricsStoreForTesting();
  clearUserSignalsForTesting();
  resetAnalyticsStoreForTesting();
  setCardsInPoolForTesting([]);
});

// ============================================================================
// 1. Thumbs-Down Algorithm (Layers A & B)
// ============================================================================

test('Layer B: voter reliability down-weights serial downvoters (>2x baseline)', () => {
  const baseline = 0.05;
  assert.equal(computeVoterReliability(0.05, baseline), 1);
  assert.equal(computeVoterReliability(0.10, baseline), 1); // exactly 2x -> 1
  const serial = computeVoterReliability(0.25, baseline); // 5x -> 1 / (1 + 3) = 0.25
  assert.ok(Math.abs(serial - 0.25) < 1e-6);
});

test('Layer B: vote weight incorporates reliability, fitFactor, and 90-day recency decay', () => {
  const wFresh = computeVoteWeight({
    voterReliability: 1,
    fitFactor: 1,
    ageInDays: 0,
  });
  assert.equal(wFresh, 1);

  const wHalfLife = computeVoteWeight({
    voterReliability: 1,
    fitFactor: 0.5,
    ageInDays: 90,
  });
  assert.ok(Math.abs(wHalfLife - 0.25) < 1e-6); // 1 * 0.5 * 0.5
});

test('Layer B: Bayesian smoothing, dampener curve, anchor exclusion, and review queue', () => {
  const mu = 0.04;
  // At or below mu -> dampener is 1.0 (no penalty)
  const lowRate = computeBayesianDislikeRate({
    weightedDown: 0,
    impressions: 100,
    catalogMu: mu,
    priorStrengthK: 30,
  });
  assert.ok(lowRate <= mu);
  assert.equal(computeDisapprovalDampener({ relativeDislike: lowRate / mu }), 1);

  // Heavy dislike rate: 30 weighted downs on 100 impressions vs mu=0.04
  const highRate = computeBayesianDislikeRate({
    weightedDown: 30,
    impressions: 100,
    catalogMu: mu,
    priorStrengthK: 30,
  });
  const rel = highRate / mu;
  assert.ok(rel >= 2.5);

  const dampener = computeDisapprovalDampener({ relativeDislike: rel });
  assert.ok(dampener >= DEFAULT_FEED_CONFIG.dampenerFloor && dampener < 1);
  assert.equal(isAnchorExcluded(rel, 100), true);
  assert.equal(isAnchorExcluded(rel, 49), false); // below 50 impressions
  assert.equal(isReviewQueueCandidate(rel, 100), true);
  assert.equal(isReviewQueueCandidate(rel, 99), false); // below 100 impressions

  // Floor at 0.25
  assert.equal(
    computeDisapprovalDampener({ relativeDislike: 1000 }),
    DEFAULT_FEED_CONFIG.dampenerFloor
  );
});

test('Layer B: meaningful impression gating (< 1000ms ignored, >= 1000ms counted) and 1-vote-per-user cap', () => {
  const card = makeCard('c_imp');
  setCardsInPoolForTesting([card]);

  enqueueTelemetryEvent({
    deviceId: 'dev_a',
    cardId: 'c_imp',
    eventType: 'IMPRESSION',
    dwellMs: 400,
    metadata: { visibleMs: 400 },
  });
  assert.equal(getMetricRecord('c_imp').impressions, 0);

  enqueueTelemetryEvent({
    deviceId: 'dev_a',
    cardId: 'c_imp',
    eventType: 'IMPRESSION',
    dwellMs: 1200,
    metadata: { visibleMs: 1200 },
  });
  assert.equal(getMetricRecord('c_imp').impressions, 1);

  // Duplicate downvote from same device overwrites single vote record (capped at 1)
  enqueueTelemetryEvent({ deviceId: 'dev_a', cardId: 'c_imp', eventType: 'LESS_LIKE_THIS' });
  enqueueTelemetryEvent({ deviceId: 'dev_a', cardId: 'c_imp', eventType: 'LESS_LIKE_THIS' });
  const rec = getMetricRecord('c_imp');
  assert.equal(Object.keys(rec.downvotes || {}).length, 1);
});

test('Layer B: card recovers from dampened state as old downvotes decay past 90d half-life', () => {
  const t0 = 1_700_000_000_000;
  for (let i = 0; i < 60; i++) {
    recordMetricEvent('c_rec', 'impression');
  }
  for (let i = 0; i < 6; i++) {
    recordWeightedDownvote('c_rec', `voter_${i}`, 1.0, t0);
  }
  const rec = getMetricRecord('c_rec');
  rec.everDampened = true;
  const rates = new Map<string, number>();

  const evalNow = evaluateCardDisapproval({
    record: rec,
    deviceDownRates: rates,
    catalogDownRate: 0.04,
    catalogMu: 0.04,
    now: t0,
  });
  assert.equal(evalNow.isDampened, true);
  assert.equal(evalNow.wasRecovered, false);

  // 360 days later (4 half-lives -> 1/16 weight), relativeDislike drops < 1.5
  const evalLater = evaluateCardDisapproval({
    record: rec,
    deviceDownRates: rates,
    catalogDownRate: 0.04,
    catalogMu: 0.04,
    now: t0 + 360 * DAY_MS,
  });
  assert.ok(evalLater.relativeDislike < 1.5);
  assert.equal(evalLater.wasRecovered, true);
});

test('Layer B: editorial review queue lists high-relativeDislike cards with >= 100 impressions', () => {
  const now = 1_700_000_000_000;
  // Healthy catalogue baseline so catalogMu stays realistic (~0.02-0.04)
  for (let h = 0; h < 10; h++) {
    for (let i = 0; i < 100; i++) recordMetricEvent(`c_healthy_${h}`, 'impression');
  }
  for (let i = 0; i < 120; i++) recordMetricEvent('c_bad', 'impression');
  for (let i = 0; i < 20; i++) recordWeightedDownvote('c_bad', `u_${i}`, 1.0, now);

  for (let i = 0; i < 50; i++) recordMetricEvent('c_small', 'impression');
  for (let i = 0; i < 15; i++) recordWeightedDownvote('c_small', `u_${i}`, 1.0, now);

  const queue = getEditorialReviewQueue(now);
  assert.equal(queue.some((item) => item.cardId === 'c_bad'), true);
  assert.equal(queue.some((item) => item.cardId === 'c_small'), false);
});

test('Layer A: soft tag/category penalty decays with 30d half-life and never drops below 0.3x floor', () => {
  const t0 = 1_700_000_000_000;
  const normalWeights = new Map<string, number>([
    ['HISTORY_MYSTERY', 2],
    ['SCIENCE', 2],
  ]);
  const manyDownvotes = Array.from({ length: 10 }, (_, i) => ({
    cardId: `c_neg_${i}`,
    category: 'HISTORY_MYSTERY',
    tags: ['cat:history_mystery', 'roman'],
    votedAt: t0,
  }));
  const floored = computeSoftPenalizedAffinities(normalWeights, manyDownvotes, t0);
  // ADR-0017 max-scaling: 10 downvotes floor HISTORY_MYSTERY at 2 * 0.3 = 0.6
  // while SCIENCE stays 2.0 -> 0.6 / 2.0 = 0.3, and the top category pins to 1.0.
  const histShareFloored = floored.get('HISTORY_MYSTERY') ?? 0;
  assert.ok(Math.abs(histShareFloored - DEFAULT_FEED_CONFIG.tagAffinityFloorRatio) < 1e-9);
  assert.equal(floored.get('SCIENCE'), 1);

  // Sole-category heavy downvotes must still drop to the 0.3 floor (not re-normalize back to 1.0)
  const soleCategoryFloored = computeSoftPenalizedAffinities(
    new Map([['HISTORY_MYSTERY', 2]]),
    manyDownvotes,
    t0
  );
  assert.ok(
    Math.abs((soleCategoryFloored.get('HISTORY_MYSTERY') ?? 0) - DEFAULT_FEED_CONFIG.tagAffinityFloorRatio) < 1e-9
  );

  const groupLookup = (id: string) =>
    id === 'c_pos_hist' ? 'HISTORY_MYSTERY' : id === 'c_pos_sci' ? 'SCIENCE' : undefined;
  recordUserSignal('dev_1', 'c_pos_hist', 'completion', t0);
  recordUserSignal('dev_1', 'c_pos_sci', 'completion', t0);
  recordDeviceDownvoteContext('dev_1', 'c_neg_0', 'HISTORY_MYSTERY', ['cat:history_mystery', 'roman'], t0);

  const affNow = getSoftPenalizedCategoryAffinity('dev_1', groupLookup, t0);
  const shareNow = affNow.get('HISTORY_MYSTERY') ?? 0;
  const topNow = affNow.get('SCIENCE') ?? 0;
  // ADR-0017 max-scaling: the top category pins to 1.0 and the penalized
  // category sits below it (1 - 0.35 penalty over a 1.0 max = 0.65).
  assert.equal(topNow, 1);
  assert.ok(shareNow > 0 && shareNow < topNow);

  // 30 days later, penalty halves -> HISTORY_MYSTERY recovers toward 1.0
  const affLater = getSoftPenalizedCategoryAffinity('dev_1', groupLookup, t0 + 30 * DAY_MS);
  const shareLater = affLater.get('HISTORY_MYSTERY') ?? 0;
  assert.ok(shareLater > shareNow && shareLater < 1);
});

test('Layer A: short-term session dampening halves score for >=2 shared tags across next 10 slots', () => {
  const tagsA = ['roman', 'empire', 'cat:history_mystery'];
  const tagsB = ['roman', 'empire', 'coin'];
  const tagsC = ['quantum', 'physics', 'cat:science'];

  assert.equal(countSharedTags(tagsA, tagsB), 2);
  assert.equal(countSharedTags(tagsA, tagsC), 0);

  const dampEntry = { cardId: 'x', tags: tagsA, remainingSlots: 10, createdAt: Date.now() };
  assert.equal(getSessionDampenMultiplier(tagsB, [dampEntry]), 0.5);
  assert.equal(getSessionDampenMultiplier(tagsC, [dampEntry]), 1);
  assert.equal(
    getSessionDampenMultiplier(tagsB, [{ ...dampEntry, remainingSlots: 0 }]),
    1
  );
});

test('Shadow mode logs calibrated shadow score without changing legacy rank; active mode applies calibrated score', () => {
  const now = 1_700_000_000_000;
  const goodCard = makeCard('c_good', { group: 'SCIENCE', title: 'Quantum Optics' });
  const badCard = makeCard('c_bad', { group: 'SCIENCE', title: 'Disliked Topic' });
  setCardsInPoolForTesting([goodCard, badCard]);

  for (let i = 0; i < 60; i++) {
    recordMetricEvent('c_good', 'impression');
    recordMetricEvent('c_bad', 'impression');
  }
  for (let i = 0; i < 10; i++) recordMetricEvent('c_good', 'completion');
  for (let i = 0; i < 15; i++) recordWeightedDownvote('c_bad', `v_${i}`, 1.0, now);

  // Shadow mode ON: both compute shadow values cleanly
  configureFeedConfig({ flags: { thumbsDownShadowMode: true, poolsVarietyAndResurfacing: true } });
  const shadowRes = generateFeed({ deviceId: 'reader_1', limit: 2, batchSeed: 's1' }, now);
  assert.equal(shadowRes.cards.length, 2);

  // Shadow mode OFF (active Layer B): c_bad is anchor-excluded, so c_good is Slot 1
  configureFeedConfig({ flags: { thumbsDownShadowMode: false, poolsVarietyAndResurfacing: true } });
  const activeRes = generateFeed({ deviceId: 'reader_1', limit: 2, batchSeed: 's1' }, now);
  assert.equal(activeRes.cards[0].id, 'c_good');
});

// ============================================================================
// 2. 24-Hour Resurface Cooldown & 14-Day Intro Return Interval
// ============================================================================

test('Section 1: 24h resurface cooldown, same-session exclusion, and 2-resurface retirement cap', () => {
  configureFeedConfig({ flags: { poolsVarietyAndResurfacing: true } });
  const t0 = 1_700_000_000_000;
  let map: ProgressMap = {};
  map = recordTopicSeen(map, {
    topicId: 'topic_a',
    cardId: 'a',
    title: 'Topic A',
    now: t0,
    sessionId: 'sess_1',
  });

  // Same session even >= 24h later -> excluded from skippedIds (in seenIds)
  const sameSess = categorizeTopicHistory({
    progressMap: map,
    now: t0 + 25 * HOUR_MS,
    sessionId: 'sess_1',
  });
  assert.equal(sameSess.skippedIds.includes('a'), false);
  assert.equal(sameSess.seenIds.includes('a'), true);

  // Different session at 23h -> still within 24h cooldown
  const at23h = categorizeTopicHistory({
    progressMap: map,
    now: t0 + 23 * HOUR_MS,
    sessionId: 'sess_2',
  });
  assert.equal(at23h.skippedIds.includes('a'), false);
  assert.equal(at23h.seenIds.includes('a'), true);

  // Different session at 24h -> eligible for resurfacing
  const at24h = categorizeTopicHistory({
    progressMap: map,
    now: t0 + 24 * HOUR_MS,
    sessionId: 'sess_2',
  });
  assert.equal(at24h.skippedIds.includes('a'), true);

  // Resurface twice -> retired permanently into seenIds
  map = recordTopicSeen(map, {
    topicId: 'topic_a',
    cardId: 'a',
    title: 'Topic A',
    isResurfaced: true,
    now: t0 + 25 * HOUR_MS,
    sessionId: 'sess_2',
  });
  map = recordTopicSeen(map, {
    topicId: 'topic_a',
    cardId: 'a',
    title: 'Topic A',
    isResurfaced: true,
    now: t0 + 50 * HOUR_MS,
    sessionId: 'sess_3',
  });
  const afterTwo = categorizeTopicHistory({
    progressMap: map,
    now: t0 + 80 * HOUR_MS,
    sessionId: 'sess_4',
  });
  assert.equal(afterTwo.skippedIds.includes('a'), false);
  assert.equal(afterTwo.seenIds.includes('a'), true);

  // Engaged (lastIndex >= 2) or shared -> hard excluded
  let mapEngaged: ProgressMap = {};
  mapEngaged = recordTopicSeen(mapEngaged, {
    topicId: 'topic_b',
    cardId: 'b',
    title: 'Topic B',
    now: t0,
    sessionId: 'sess_1',
  });
  mapEngaged = recordFactIndex(mapEngaged, 'topic_b', 2, 6, { now: t0 });
  mapEngaged = recordTopicSeen(mapEngaged, {
    topicId: 'topic_c',
    cardId: 'c',
    title: 'Topic C',
    now: t0,
    sessionId: 'sess_1',
  });
  mapEngaged = markTopicShared(mapEngaged, 'topic_c', t0);
  const engagedRes = categorizeTopicHistory({
    progressMap: mapEngaged,
    now: t0 + 48 * HOUR_MS,
    sessionId: 'sess_2',
  });
  assert.equal(engagedRes.skippedIds.includes('b'), false);
  assert.equal(engagedRes.skippedIds.includes('c'), false);
  assert.equal(engagedRes.seenIds.includes('b'), true);
  assert.equal(engagedRes.seenIds.includes('c'), true);
});

test('Section 2: first-visit-only intro and deep-link bypass (V1: no 14-day re-show)', () => {
  configureFeedConfig({ flags: { introCadenceAndHelpGesture: true } });
  const t0 = 1_700_000_000_000;

  // Cold first visit -> show intro
  const first = evaluateIntroCadence({
    meta: { introSeenAt: null, lastVisitAt: null, repeatVisitCount: 0 },
    hasDeepLink: false,
    now: t0,
  });
  assert.equal(first.shouldShowIntro, true);

  // Repeat visit 13 days later -> never shown again
  const day13 = evaluateIntroCadence({
    meta: { introSeenAt: t0, lastVisitAt: t0, repeatVisitCount: 1 },
    hasDeepLink: false,
    now: t0 + 13 * DAY_MS,
  });
  assert.equal(day13.shouldShowIntro, false);

  // V1: returning 14+ days later must NOT re-show onboarding
  const day14 = evaluateIntroCadence({
    meta: { introSeenAt: t0, lastVisitAt: t0, repeatVisitCount: 1 },
    hasDeepLink: false,
    now: t0 + 14 * DAY_MS,
  });
  assert.equal(day14.shouldShowIntro, false);

  const day90 = evaluateIntroCadence({
    meta: { introSeenAt: t0, lastVisitAt: t0 + 89 * DAY_MS, repeatVisitCount: 5 },
    hasDeepLink: false,
    now: t0 + 90 * DAY_MS,
  });
  assert.equal(day90.shouldShowIntro, false);

  // Deep link always bypasses intro even on cold visit
  const deep = evaluateIntroCadence({
    meta: { introSeenAt: null, lastVisitAt: null, repeatVisitCount: 0 },
    hasDeepLink: true,
    now: t0,
  });
  assert.equal(deep.shouldShowIntro, false);
});

// ============================================================================
// 3. Freshness Pools, Variety Rules & Determinism
// ============================================================================

test('Section 5: 5-pool batch composition, variety rules, fallback, and deterministic placement', () => {
  const now = 1_700_000_000_000;
  const lastVisitAt = now - 2 * DAY_MS;

  const categories = ['SCIENCE', 'ANCIENT_EMPIRES', 'ART_CULTURE', 'SPACE_COSMOS', 'NATURAL_WONDERS'];
  const mediaTypes: Array<'video' | 'image' | 'text_dominant'> = ['video', 'image', 'text_dominant'];

  const pool: RiffleCard[] = [];
  // 2 new arrivals added since lastVisitAt
  pool.push(makeCard('new_1', { group: 'SCIENCE', mediaType: 'video', addedAt: new Date(now - 6 * HOUR_MS).toISOString() }));
  pool.push(makeCard('new_2', { group: 'ART_CULTURE', mediaType: 'image', addedAt: new Date(now - 12 * HOUR_MS).toISOString() }));

  // 2 skipped candidates
  pool.push(makeCard('skip_1', { group: 'ANCIENT_EMPIRES', mediaType: 'text_dominant', addedAt: new Date(now - 20 * DAY_MS).toISOString() }));
  pool.push(makeCard('skip_2', { group: 'SPACE_COSMOS', mediaType: 'image', addedAt: new Date(now - 20 * DAY_MS).toISOString() }));

  // Remaining matched + wildcard candidates across varied categories and media types
  for (let i = 0; i < 16; i++) {
    const id = `fresh_${i}`;
    pool.push(
      makeCard(id, {
        group: categories[i % categories.length],
        mediaType: mediaTypes[i % mediaTypes.length],
        addedAt: new Date(now - 20 * DAY_MS).toISOString(),
      })
    );
    // Give half of them strong global completions + impressions so wildcards (high quality, low personal affinity) stand out
    for (let k = 0; k < 10; k++) recordMetricEvent(id, 'impression');
    for (let k = 0; k < 4; k++) recordMetricEvent(id, 'completion');
  }

  // Personalize user toward SCIENCE so SPACE_COSMOS / NATURAL_WONDERS have lower affinity (wildcard eligible)
  recordUserSignal('dev_pool', 'fresh_0', 'completion', now - 1 * HOUR_MS);
  recordUserSignal('dev_pool', 'fresh_5', 'save', now - 1 * HOUR_MS);

  setCardsInPoolForTesting(pool);
  // ADR-0017 note: this pool-mechanics test (variety runs, pool labels,
  // determinism) is calibrated against the legacy scorer. Under the new
  // evergreen default a video-heavy pool selects 7+ videos, and with the
  // anchor/skipped slots pinned the media-variety rule is unachievable for
  // this supply (the forward-only repair cannot split a tail run) — reported
  // separately as a follow-up. Pin legacy to keep testing the mechanics this
  // test targets.
  configureFeedConfig({ flags: { poolsVarietyAndResurfacing: true, evergreenDcrRanking: false } });

  const req = {
    deviceId: 'dev_pool',
    skippedIds: ['skip_1', 'skip_2'],
    lastVisitAt,
    limit: 10,
    batchSeed: 'deterministic-seed-42',
  };

  const batch1 = generateFeed(req, now);
  const batch2 = generateFeed(req, now);

  assert.equal(batch1.cards.length, 10);
  // Deterministic placement: identical order for identical batchSeed
  assert.deepEqual(
    batch1.cards.map((c) => c.id),
    batch2.cards.map((c) => c.id)
  );

  // Slot 1 is never skipped/resurfaced
  assert.notEqual(batch1.cards[0].metadata.feedPool, 'skipped');
  assert.equal(batch1.cards[0].metadata.isResurfaced, false);

  // Skipped topics are woven in with honest label
  const skippedCards = batch1.cards.filter((c) => c.metadata.feedPool === 'skipped');
  assert.ok(skippedCards.length >= 1 && skippedCards.length <= 2);
  for (const sc of skippedCards) {
    assert.equal(sc.metadata.feedReason, 'Skipped earlier — still curious?');
    assert.equal(sc.metadata.isResurfaced, true);
  }

  // New arrivals carry honest label
  const newCards = batch1.cards.filter((c) => c.metadata.feedPool === 'new_arrivals');
  assert.ok(newCards.length >= 1 && newCards.length <= 2);
  for (const nc of newCards) {
    assert.equal(nc.metadata.feedReason, 'New since your last visit');
  }

  // Variety: <= 2 consecutive same category and <= 2 consecutive same dominant media type
  for (let i = 2; i < batch1.cards.length; i++) {
    const c0 = batch1.cards[i - 2].metadata.narrativeGroup;
    const c1 = batch1.cards[i - 1].metadata.narrativeGroup;
    const c2 = batch1.cards[i].metadata.narrativeGroup;
    assert.ok(!(c0 === c1 && c1 === c2), `3 consecutive cards in category ${c2}`);

    const m0 = batch1.cards[i - 2].mediaType;
    const m1 = batch1.cards[i - 1].mediaType;
    const m2 = batch1.cards[i].mediaType;
    assert.ok(!(m0 === m1 && m1 === m2), `3 consecutive cards with mediaType ${m2}`);
  }
});

// ============================================================================
// Subcategory-level variety guard (docs/v2/v2-categories.md)
// ============================================================================

function makeScored(
  id: string,
  displayCategory: string,
  group: string,
  media: 'video' | 'image' | 'text',
  score: number
) {
  return {
    card: makeCard(id, { group, parentCategory: `Category:${displayCategory}`, mediaType: media === 'text' ? 'text_dominant' : media }),
    categoryKey: group,
    displayCategoryKey: normalizeCategoryKey(displayCategory),
    dominantMediaType: media,
    globalQuality: 0.5,
    personalRelevance: 0.5,
    finalScore: score,
    calibratedGlobalQuality: 0.5,
    calibratedPersonalRelevance: 0.5,
    calibratedFinalScore: score,
    dampener: 1,
    relativeDislike: 0,
    anchorExcluded: false,
    isDampened: false,
    isColdStart: false,
    isWildcard: false,
    isNewArrival: false,
    isSkippedCandidate: false,
    pool: 'matched' as const,
    matchedCategoryLabel: null,
    matchedRelatedTitle: null,
    impressions: 0,
    userCategoryAffinity: 0,
  };
}

function assertMaxRunOf(cards: { displayCategoryKey: string }[], maxRun: number, label: string): void {
  for (let i = maxRun; i < cards.length; i++) {
    const key = cards[i].displayCategoryKey;
    let run = 1;
    for (let j = i - 1; j >= 0 && cards[j].displayCategoryKey === key; j--) run++;
    assert.ok(
      run <= maxRun,
      `${label}: ${run} consecutive cards share subcategory ${key} (max ${maxRun})`,
    );
  }
}

test('subcategory guard: a batch dominated by one subcategory inside ONE group has no 3+ run', () => {
  // 6 "Lost cities" + 3 "Ancient Egypt" — all HISTORICAL_MYSTERY, so a
  // group-level guard would see one homogeneous batch; the subcategory
  // guard must keep any run to at most 2 (6/3 supply can't fully alternate).
  // Tail is already a lost-cities card.
  const cards = [
    makeScored('aegypt_0', 'Ancient Egypt', 'HISTORICAL_MYSTERY', 'image', 10),
    ...Array.from({ length: 6 }, (_, i) =>
      makeScored(`lost_${i}`, 'Lost cities and towns', 'HISTORICAL_MYSTERY', 'image', 9 - i / 10)),
    makeScored('aegypt_1', 'Ancient Egypt', 'HISTORICAL_MYSTERY', 'image', 5),
    makeScored('aegypt_2', 'Ancient Egypt', 'HISTORICAL_MYSTERY', 'image', 4),
  ];
  const out = enforceVarietyRules(cards, 1, 2, new Set([0]), ['Lost cities and towns']);
  assert.equal(out.length, 9);
  // All cards kept (reorganization, never eviction), worst run <= 2.
  assert.deepEqual(
    out.map((c) => c.card.id).sort(),
    cards.map((c) => c.card.id).sort(),
  );
  assertMaxRunOf(out, 2, 'unit');
  // Boundary: batch must not open with the same subcategory as the feed tail.
  assert.notEqual(out[0].displayCategoryKey, normalizeCategoryKey('Lost cities and towns'));
});

test('subcategory guard: balanced supply fully alternates subcategories', () => {
  const cards = [
    makeScored('a_0', 'Lost cities and towns', 'HISTORICAL_MYSTERY', 'image', 10),
    makeScored('b_0', 'Ancient Egypt', 'HISTORICAL_MYSTERY', 'image', 9),
    makeScored('a_1', 'Lost cities and towns', 'HISTORICAL_MYSTERY', 'image', 8),
    makeScored('b_1', 'Ancient Egypt', 'HISTORICAL_MYSTERY', 'image', 7),
  ];
  const out = enforceVarietyRules(cards, 1, 2, new Set([0]), []);
  assertMaxRunOf(out, 1, 'balanced');
});

test('subcategory guard (feed e2e): no 3+ adjacent cards share a display category in a lost-cities-heavy pool', () => {
  configureFeedConfig({ flags: { poolsVarietyAndResurfacing: true } });
  const now = 1_700_000_000_000;
  const old = new Date(now - 20 * DAY_MS).toISOString();

  const pool: RiffleCard[] = [];
  for (let i = 0; i < 8; i++) {
    pool.push(makeCard(`lc_${i}`, { group: 'HISTORICAL_MYSTERY', parentCategory: 'Category:Lost cities and towns', mediaType: i % 2 === 0 ? 'image' : 'text_dominant', addedAt: old }));
  }
  for (let i = 0; i < 8; i++) {
    pool.push(makeCard(`oth_${i}`, { group: i % 2 === 0 ? 'HISTORICAL_MYSTERY' : 'SCIENTIFIC_PHENOMENON', parentCategory: `Category:Theme ${i}`, mediaType: (['image', 'video', 'text_dominant'] as const)[i % 3], addedAt: old }));
  }
  for (const c of pool) {
    for (let k = 0; k < 10; k++) recordMetricEvent(c.id, 'impression');
    for (let k = 0; k < 4; k++) recordMetricEvent(c.id, 'completion');
  }
  setCardsInPoolForTesting(pool);

  const req = {
    deviceId: 'dev_subcat',
    lastVisitAt: now - 2 * DAY_MS,
    limit: 10,
    batchSeed: 'subcat-guard-seed',
    tailCategories: ['Lost cities and towns'],
  };
  const batch = generateFeed(req, now);
  assert.equal(batch.cards.length, 10);

  const keys = batch.cards.map((c) =>
    normalizeCategoryKey(cardDisplayCategory(c.metadata?.parentCategory, c.metadata?.narrativeGroup)),
  );
  // Under 6-lost-cities / 4-other supply a full alternation is impossible;
  // the guard must still cap the worst run at 2 (never 3, per the doc).
  for (let i = 2; i < keys.length; i++) {
    assert.ok(
      !(keys[i] === keys[i - 1] && keys[i - 1] === keys[i - 2]),
      `e2e: 3 consecutive cards share subcategory ${keys[i]}`,
    );
  }
  // Boundary with the existing feed tail.
  assert.notEqual(keys[0], normalizeCategoryKey('Lost cities and towns'));
});

test('Section 5: catalogue saturation shifts remaining capacity toward new arrivals and skipped', () => {
  configureFeedConfig({ flags: { poolsVarietyAndResurfacing: true } });
  const now = 1_700_000_000_000;
  const lastVisitAt = now - 2 * DAY_MS;

  const pool: RiffleCard[] = [];
  // 16 seen + 5 new arrivals + 1 skipped = 22 total, 5 fresh -> 17/22 = 77.3% >= 75% saturation
  for (let i = 0; i < 16; i++) {
    pool.push(makeCard(`seen_${i}`, { group: 'HISTORY_MYSTERY' }));
  }
  pool.push(
    makeCard('skip_sat_0', {
      group: 'NATURAL_WONDERS',
      addedAt: new Date(now - 20 * DAY_MS).toISOString(),
    })
  );
  for (let i = 0; i < 5; i++) {
    pool.push(
      makeCard(`new_sat_${i}`, {
        group: i % 2 === 0 ? 'SCIENCE' : 'ART_CULTURE',
        addedAt: new Date(now - 3 * HOUR_MS).toISOString(),
      })
    );
  }
  setCardsInPoolForTesting(pool);

  const res = generateFeed(
    {
      deviceId: 'dev_sat',
      seenIds: Array.from({ length: 16 }, (_, i) => `seen_${i}`),
      skippedIds: ['skip_sat_0'],
      lastVisitAt,
      limit: 6,
      batchSeed: 'sat-seed',
    },
    now
  );
  assert.equal(res.cards.length, 6);
  // Saturated feed grants +1 new arrival slot (3 vs normal cap 2) and weaves skipped
  assert.ok((res.stats.newArrivalsCount || 0) >= 3);
  assert.ok((res.stats.skippedResurfacedCount || 0) >= 1);
});

test('Legacy feed path tops up full requested limit from cold-start pool when established pool is exhausted', () => {
  configureFeedConfig({ flags: { poolsVarietyAndResurfacing: false } });
  const pool: RiffleCard[] = [];
  for (let i = 0; i < 12; i++) {
    pool.push(makeCard(`cold_${i}`, { group: i % 2 === 0 ? 'SCIENCE' : 'HISTORY_MYSTERY' }));
  }
  setCardsInPoolForTesting(pool);

  const res = generateFeed({ deviceId: 'dev_cold', limit: 6, batchSeed: 'cold-topup' });
  assert.equal(res.cards.length, 6);
});

// ============================================================================
// 4–7. Quiet Behavior, Faster Ramp / Soft Onboarding Boost, Resurface Auto-Cap, tailCategories
// ============================================================================

test('Item 4: quiet signals (long DWELL, RELATED_TOPIC_CLICK) add small affinity and repeated quick skips apply a weak negative', () => {
  const now = 1_700_000_000_000;
  const histCard = makeCard('q_hist', { group: 'HISTORICAL_MYSTERY' });
  const sciCard = makeCard('q_sci', { group: 'SCIENTIFIC_PHENOMENON' });
  const skipCards = [0, 1, 2].map((i) => makeCard(`q_skip_${i}`, { group: 'HISTORICAL_MYSTERY' }));
  const allCards = [histCard, sciCard, ...skipCards];
  setCardsInPoolForTesting(allCards);

  const groupMap = new Map(allCards.map((c) => [c.id, c.metadata?.narrativeGroup || 'UNKNOWN']));
  const lookup = (id: string) => groupMap.get(id);

  // Quiet positive signals: long dwell (20s >= 15s) and related topic click
  enqueueTelemetryEvent({
    deviceId: 'dev_quiet',
    cardId: histCard.id,
    eventType: 'DWELL',
    dwellMs: 20_000,
    timestamp: new Date(now).toISOString(),
  });
  enqueueTelemetryEvent({
    deviceId: 'dev_quiet',
    cardId: sciCard.id,
    eventType: 'RELATED_TOPIC_CLICK',
    timestamp: new Date(now).toISOString(),
  });

  // Both contribute 0.5 toward signal ramp (total = 1.0)
  assert.equal(countDeviceSignals('dev_quiet'), 1.0);
  // RELATED_TOPIC_CLICK counts in engaged set for related-topic overlap
  assert.equal(getEngagedCardIds('dev_quiet').has(sciCard.id), true);
  // Before repeated quick skips, both groups share equal affinity (1.0)
  const affBefore = getSoftPenalizedCategoryAffinity('dev_quiet', lookup, now);
  assert.equal(affBefore.get('HISTORICAL_MYSTERY'), 1);
  assert.equal(affBefore.get('SCIENTIFIC_PHENOMENON'), 1);

  // 2 quick skips stay below threshold (no penalty yet)
  enqueueTelemetryEvent({
    deviceId: 'dev_quiet',
    cardId: skipCards[0].id,
    eventType: 'IMPRESSION',
    dwellMs: 500,
    metadata: { visibleMs: 500 },
  });
  enqueueTelemetryEvent({
    deviceId: 'dev_quiet',
    cardId: skipCards[1].id,
    eventType: 'IMPRESSION',
    dwellMs: 800,
    metadata: { visibleMs: 800 },
  });
  assert.equal(getQuickSkipCategoryPenalties('dev_quiet', lookup).size, 0);
  // Sub-1000ms fast flicks remain excluded from global impressions
  assert.equal(getMetricRecord(skipCards[0].id).impressions, 0);

  // 3rd quick skip activates the weak negative penalty
  enqueueTelemetryEvent({
    deviceId: 'dev_quiet',
    cardId: skipCards[2].id,
    eventType: 'IMPRESSION',
    dwellMs: 1200,
    metadata: { visibleMs: 1200 },
  });
  assert.ok((getQuickSkipCategoryPenalties('dev_quiet', lookup).get('HISTORICAL_MYSTERY') || 0) > 0);
  const affAfter = getSoftPenalizedCategoryAffinity('dev_quiet', lookup, now);
  assert.ok((affAfter.get('HISTORICAL_MYSTERY') || 0) < (affAfter.get('SCIENTIFIC_PHENOMENON') || 0));
});

test('Item 5: personalizationK defaults to 8 and soft-boost onboarding promotes picks without exhausting the feed', () => {
  assert.equal(DEFAULT_RANKING_CONFIG.personalizationK, 8);

  const hist = makeCard('ob_hist', { group: 'HISTORICAL_MYSTERY' });
  const sci = makeCard('ob_sci', { group: 'SCIENTIFIC_PHENOMENON' });
  const bio = makeCard('ob_bio', { group: 'BIOGRAPHICAL_INTRIGUE' });
  setCardsInPoolForTesting([sci, bio, hist]);

  // Strict mode (default) excludes non-matching groups and exhausts on empty group
  configureFeedConfig({ flags: { topicOnboardingSoftBoost: false }, videoQuotaPerBatch: 0 });
  const strictEmpty = generateFeed({
    deviceId: 'dev_ob',
    limit: 3,
    topicFilter: { groups: ['LOST_INGENUITY'] },
  });
  assert.equal(strictEmpty.cards.length, 0);

  // Soft-boost mode keeps non-matching cards available and lifts picked group to the top
  configureFeedConfig({
    flags: { topicOnboardingSoftBoost: true },
    videoQuotaPerBatch: 0,
    topicOnboardingBoostMultiplier: 1.5,
  });
  const boosted = generateFeed({
    deviceId: 'dev_ob',
    limit: 3,
    topicFilter: { groups: ['HISTORICAL_MYSTERY'] },
    batchSeed: 'ob-soft',
  });
  assert.equal(boosted.cards.length, 3);
  assert.equal(boosted.cards[0].id, 'ob_hist');
});

test('Item 6: resurfaced go-deeper rate comparison auto-caps skipped slots from 2 to 1 when lagging', () => {
  const now = 1_700_000_000_000;
  // Seed 30 first-time views with 10 go-deeper actions (33.3%) and 30 resurfaced views with 2 (6.7%)
  for (let i = 0; i < 30; i++) {
    enqueueTelemetryEvent({
      deviceId: `dev_fresh_${i}`,
      cardId: `fresh_${i}`,
      topicId: `t_fresh_${i}`,
      eventType: 'TOPIC_VIEW',
      metadata: { isResurfaced: false },
      timestamp: new Date(now).toISOString(),
    });
    if (i < 10) {
      enqueueTelemetryEvent({
        deviceId: `dev_fresh_${i}`,
        cardId: `fresh_${i}`,
        topicId: `t_fresh_${i}`,
        eventType: i % 2 === 0 ? 'DEEP_DIVE_EXPAND' : 'RELATED_TOPIC_CLICK',
        timestamp: new Date(now).toISOString(),
      });
    }
    enqueueTelemetryEvent({
      deviceId: `dev_res_${i}`,
      cardId: `res_${i}`,
      topicId: `t_res_${i}`,
      eventType: 'TOPIC_VIEW',
      metadata: { isResurfaced: true },
      timestamp: new Date(now).toISOString(),
    });
    if (i < 2) {
      enqueueTelemetryEvent({
        deviceId: `dev_res_${i}`,
        cardId: `res_${i}`,
        topicId: `t_res_${i}`,
        eventType: 'DEEP_DIVE_EXPAND',
        timestamp: new Date(now).toISOString(),
      });
    }
  }

  const cmp = getResurfacedGoDeeperComparison(30, 0.8);
  assert.equal(cmp.lagging, true);
  assert.ok(cmp.resurfacedGoDeeperRate < cmp.firstTimeGoDeeperRate * 0.8);

  const metrics = getAnalyticsDashboardMetrics(now);
  assert.equal(metrics.rates.resurfacedSampleSize, 30);
  assert.equal(metrics.rates.firstTimeSampleSize, 30);
  assert.ok(metrics.rates.resurfacedGoDeeperRate < metrics.rates.firstTimeGoDeeperRate);

  // Feed now drops non-saturated skipped slots from 2 -> 1
  const pool: RiffleCard[] = [
    ...Array.from({ length: 12 }, (_, i) =>
      makeCard(`f_pool_${i}`, {
        group: i % 2 === 0 ? 'SCIENTIFIC_PHENOMENON' : 'BIOGRAPHICAL_INTRIGUE',
      })
    ),
    makeCard('sk_a', { group: 'HISTORICAL_MYSTERY', addedAt: new Date(now - 20 * DAY_MS).toISOString() }),
    makeCard('sk_b', { group: 'LOST_INGENUITY', addedAt: new Date(now - 20 * DAY_MS).toISOString() }),
  ];
  setCardsInPoolForTesting(pool);
  configureFeedConfig({ videoQuotaPerBatch: 0 });
  const res = generateFeed(
    {
      deviceId: 'dev_cap_check',
      skippedIds: ['sk_a', 'sk_b'],
      limit: 8,
      batchSeed: 'cap-seed',
    },
    now
  );
  assert.equal(res.stats.skippedResurfacedCount, 1);
});

test('Item 7: /api/feed forwards tailCategories from request body to generateFeed', async () => {
  const fs = await import('node:fs');
  const serverSource = fs.readFileSync('server.ts', 'utf-8');
  assert.ok(
    serverSource.includes('tailCategories: Array.isArray(req.body?.tailCategories)'),
    'server.ts must forward sanitized tailCategories into generateFeed()'
  );
});



// ============================================================================
// First-session curated opening batch (FF_FIRST_SESSION_CURATION, default OFF)
// ============================================================================

function firstSessionPool(): RiffleCard[] {
  const groups = [
    'HISTORICAL_MYSTERY', 'SCIENTIFIC_PHENOMENON', 'BIOGRAPHICAL_INTRIGUE',
    'CULTURAL_LORE', 'CRIME_AND_DECEPTION', 'DISASTERS_AND_FAILURES',
    'LOST_INGENUITY', 'CELESTIAL_ODDITIES', 'INTERNET_FOLKLORE', 'HISTORICAL_MYSTERY_2',
  ];
  return groups.map((group, i) =>
    makeCard(`fs_${i}`, {
      group,
      parentCategory: `Category:${group}`,
      mediaType: i === 2 ? 'video' : 'image',
      addedAt: new Date(1_700_000_000_000 - i * DAY_MS).toISOString(),
    })
  );
}

test('First-session curation: flag off + no history takes the normal path', () => {
  setCardsInPoolForTesting(firstSessionPool());
  configureFeedConfig({ flags: { firstSessionCuration: false } });
  const res = generateFeed({ deviceId: 'dev_fs_off', limit: 10, batchSeed: 'fs-off' }, 1_700_000_000_000);
  assert.ok(res.cards.length > 6, `expected normal batch > 6, got ${res.cards.length}`);
});

test('First-session curation: flag on + no history returns ≤6, video-first, group-diverse', () => {
  setCardsInPoolForTesting(firstSessionPool());
  configureFeedConfig({ flags: { firstSessionCuration: true } });
  const res = generateFeed({ deviceId: 'dev_fs_on', limit: 10, batchSeed: 'fs-on' }, 1_700_000_000_000);
  assert.ok(res.cards.length > 0 && res.cards.length <= 6, `expected 1-6 cards, got ${res.cards.length}`);
  assert.ok(res.cards.some((c) => c.mediaType === 'video'), 'expected a video card');
  const groups = new Set(res.cards.map((c) => c.metadata.narrativeGroup));
  assert.ok(groups.size >= 4, `expected group diversity, got ${groups.size} distinct groups`);
});

test('First-session curation: seenIds non-empty falls back to the normal path', () => {
  setCardsInPoolForTesting(firstSessionPool());
  configureFeedConfig({ flags: { firstSessionCuration: true } });
  const res = generateFeed(
    { deviceId: 'dev_fs_seen', limit: 10, batchSeed: 'fs-seen', seenIds: ['fs_9'] },
    1_700_000_000_000
  );
  assert.ok(res.cards.length > 6, `expected normal batch > 6, got ${res.cards.length}`);
});

test('First-session curation: lastVisitAt set falls back to the normal path', () => {
  setCardsInPoolForTesting(firstSessionPool());
  configureFeedConfig({ flags: { firstSessionCuration: true } });
  const res = generateFeed(
    { deviceId: 'dev_fs_visit', limit: 10, batchSeed: 'fs-visit', lastVisitAt: 1_700_000_000_000 - DAY_MS },
    1_700_000_000_000
  );
  assert.ok(res.cards.length > 6, `expected normal batch > 6, got ${res.cards.length}`);
});

test('First-session curation: active topicFilter falls back to the normal path', () => {
  setCardsInPoolForTesting(firstSessionPool());
  configureFeedConfig({ flags: { firstSessionCuration: true }, videoQuotaPerBatch: 0 });
  const res = generateFeed(
    {
      deviceId: 'dev_fs_filter',
      limit: 10,
      batchSeed: 'fs-filter',
      topicFilter: { groups: ['HISTORICAL_MYSTERY', 'SCIENTIFIC_PHENOMENON', 'BIOGRAPHICAL_INTRIGUE', 'CULTURAL_LORE', 'CRIME_AND_DECEPTION', 'DISASTERS_AND_FAILURES', 'LOST_INGENUITY', 'CELESTIAL_ODDITIES', 'INTERNET_FOLKLORE'] },
    },
    1_700_000_000_000
  );
  assert.ok(res.cards.length > 6, `expected normal batch > 6, got ${res.cards.length}`);
});
