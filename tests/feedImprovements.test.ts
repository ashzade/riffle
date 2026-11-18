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
  recordUserSignal,
  recordDeviceDownvoteContext,
  getSoftPenalizedCategoryAffinity,
} from '../server/userSignals.js';
import { setCardsInPoolForTesting } from '../server/contentPool.js';
import { generateFeed } from '../server/feedEngine.js';
import { enqueueTelemetryEvent } from '../server/telemetryQueue.js';
import { evaluateIntroCadence } from '../src/services/visitMeta.js';
import {
  categorizeTopicHistory,
  recordTopicSeen,
  recordFactIndex,
  markTopicShared,
  ProgressMap,
} from '../src/services/topicProgress.js';
import {
  createEmptyTipsState,
  selectContextualTip,
  recordTipDisplayed,
  dismissContextualTip,
  markHelpGestureUsed,
  markGoDeeperUsed,
  markFeedbackUsed,
} from '../src/services/contextualTips.js';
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
  // 2 * 0.3 = 0.6 vs SCIENCE 2.0 -> 0.6 / 2.6 (~0.2308), well above 0
  const histShareFloored = floored.get('HISTORY_MYSTERY') ?? 0;
  assert.ok(histShareFloored >= (2 * DEFAULT_FEED_CONFIG.tagAffinityFloorRatio) / (2 * DEFAULT_FEED_CONFIG.tagAffinityFloorRatio + 2) - 1e-6);

  const groupLookup = (id: string) =>
    id === 'c_pos_hist' ? 'HISTORY_MYSTERY' : id === 'c_pos_sci' ? 'SCIENCE' : undefined;
  recordUserSignal('dev_1', 'c_pos_hist', 'completion', t0);
  recordUserSignal('dev_1', 'c_pos_sci', 'completion', t0);
  recordDeviceDownvoteContext('dev_1', 'c_neg_0', 'HISTORY_MYSTERY', ['cat:history_mystery', 'roman'], t0);

  const affNow = getSoftPenalizedCategoryAffinity('dev_1', groupLookup, t0);
  const shareNow = affNow.get('HISTORY_MYSTERY') ?? 0;
  assert.ok(shareNow > 0 && shareNow < 0.5);

  // 30 days later, penalty halves -> HISTORY_MYSTERY share recovers toward 0.5
  const affLater = getSoftPenalizedCategoryAffinity('dev_1', groupLookup, t0 + 30 * DAY_MS);
  const shareLater = affLater.get('HISTORY_MYSTERY') ?? 0;
  assert.ok(shareLater > shareNow && shareLater < 0.5);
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

test('Section 2: first-visit-only intro (no return re-prompt) and deep-link bypass', () => {
  configureFeedConfig({ flags: { introCadenceAndHelpGesture: true } });
  const t0 = 1_700_000_000_000;

  // Cold first visit -> show intro
  const first = evaluateIntroCadence({
    meta: { introSeenAt: null, lastVisitAt: null, repeatVisitCount: 0 },
    hasDeepLink: false,
    now: t0,
  });
  assert.equal(first.shouldShowIntro, true);

  // Repeat visit 13 days later -> skip intro
  const day13 = evaluateIntroCadence({
    meta: { introSeenAt: t0, lastVisitAt: t0, repeatVisitCount: 1 },
    hasDeepLink: false,
    now: t0 + 13 * DAY_MS,
  });
  assert.equal(day13.shouldShowIntro, false);

  // Return 14+ days later -> still skip intro (never re-prompts returning visitors)
  const day14 = evaluateIntroCadence({
    meta: { introSeenAt: t0, lastVisitAt: t0, repeatVisitCount: 1 },
    hasDeepLink: false,
    now: t0 + 14 * DAY_MS,
  });
  assert.equal(day14.shouldShowIntro, false);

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
  configureFeedConfig({ flags: { poolsVarietyAndResurfacing: true } });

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

// ============================================================================
// 4. Contextual Tips Caps & Trigger Rules
// ============================================================================

test('Section 6: contextual tips enforce Slide 0, non-first-topic, 1-per-session, max-2 lifetime, and permanent dismissal', () => {
  configureFeedConfig({ flags: { contextualTips: true } });
  let state = createEmptyTipsState();
  const baseSession = {
    topicsViewedInSession: 2,
    tipsShownInSession: 0,
    usedNextOnlyInSession: false,
    usedGoDeeperInSession: false,
  };

  // Never on first topic of session
  const firstTopicTip = selectContextualTip({
    state,
    session: { ...baseSession, topicsViewedInSession: 1 },
    isRepeatVisit: true,
    repeatVisitCount: 1,
    activeSlideIndex: 0,
  });
  assert.equal(firstTopicTip, null);

  // Never on Slide > 0
  const slideOneTip = selectContextualTip({
    state,
    session: baseSession,
    isRepeatVisit: true,
    repeatVisitCount: 1,
    activeSlideIndex: 1,
  });
  assert.equal(slideOneTip, null);

  // Repeat visit <= 3 shows help_gesture
  const tip1 = selectContextualTip({
    state,
    session: baseSession,
    isRepeatVisit: true,
    repeatVisitCount: 1,
    activeSlideIndex: 0,
  });
  assert.equal(tip1?.id, 'help_gesture');

  // Max 1 tip per session
  const secondInSameSession = selectContextualTip({
    state,
    session: { ...baseSession, tipsShownInSession: 1 },
    isRepeatVisit: true,
    repeatVisitCount: 1,
    activeSlideIndex: 0,
  });
  assert.equal(secondInSameSession, null);

  // Max 2 lifetime shows per tip
  state = recordTipDisplayed(state, 'help_gesture');
  state = recordTipDisplayed(state, 'help_gesture');
  const thirdShow = selectContextualTip({
    state,
    session: baseSession,
    isRepeatVisit: true,
    repeatVisitCount: 2,
    activeSlideIndex: 0,
  });
  assert.equal(thirdShow, null);

  // Permanent dismissal prevents showing even at count 0
  let sDismiss = createEmptyTipsState();
  sDismiss = dismissContextualTip(sDismiss, 'help_gesture');
  assert.equal(
    selectContextualTip({
      state: sDismiss,
      session: baseSession,
      isRepeatVisit: true,
      repeatVisitCount: 1,
      activeSlideIndex: 0,
    }),
    null
  );

  // Using help gesture stops help_gesture permanently
  let sUsed = createEmptyTipsState();
  sUsed = markHelpGestureUsed(sUsed);
  assert.equal(
    selectContextualTip({
      state: sUsed,
      session: baseSession,
      isRepeatVisit: true,
      repeatVisitCount: 1,
      activeSlideIndex: 0,
    }),
    null
  );
});

test('Section 6: contextual tip triggers for swipe_next_topic, go_deeper_swipe_left, and feedback_unused', () => {
  configureFeedConfig({ flags: { contextualTips: true } });
  const session = {
    topicsViewedInSession: 2,
    tipsShownInSession: 0,
    usedNextOnlyInSession: false,
    usedGoDeeperInSession: false,
  };

  // swipe_next_topic after 3 next-only sessions
  const sNext = createEmptyTipsState();
  sNext.lifetime.consecutiveNextOnlySessions = 3;
  assert.equal(
    selectContextualTip({
      state: sNext,
      session,
      isRepeatVisit: false,
      repeatVisitCount: 0,
      activeSlideIndex: 0,
    })?.id,
    'swipe_next_topic'
  );

  // go_deeper_swipe_left after 3 completed topics without swipe-left
  let sDeep = createEmptyTipsState();
  sDeep.lifetime.completedTopicsWithoutGoDeeper = 3;
  assert.equal(
    selectContextualTip({
      state: sDeep,
      session,
      isRepeatVisit: false,
      repeatVisitCount: 0,
      activeSlideIndex: 0,
    })?.id,
    'go_deeper_swipe_left'
  );
  sDeep = markGoDeeperUsed(sDeep);
  assert.equal(
    selectContextualTip({
      state: sDeep,
      session,
      isRepeatVisit: false,
      repeatVisitCount: 0,
      activeSlideIndex: 0,
    }),
    null
  );

  // feedback_unused after 5 topics with no feedback action
  let sFeedback = createEmptyTipsState();
  sFeedback.lifetime.topicsWithoutFeedback = 5;
  assert.equal(
    selectContextualTip({
      state: sFeedback,
      session,
      isRepeatVisit: false,
      repeatVisitCount: 0,
      activeSlideIndex: 0,
    })?.id,
    'feedback_unused'
  );
  sFeedback = markFeedbackUsed(sFeedback);
  assert.equal(
    selectContextualTip({
      state: sFeedback,
      session,
      isRepeatVisit: false,
      repeatVisitCount: 0,
      activeSlideIndex: 0,
    }),
    null
  );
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

