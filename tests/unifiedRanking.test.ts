import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  BONUS_CAPS,
  MAX_PAGEVIEW_TITLES,
  NEUTRAL_BASE_TREND,
  _clearTrendAggregatorForTesting,
  _setTrendAggregatorSnapshotForTesting,
  buildCatalogPageviewsMap,
  buildFeaturedSnapshot,
  buildGoogleTrendsSnapshot,
  buildHackerNewsSnapshot,
  buildRedditTilSnapshot,
  buildSeasonalSnapshot,
  computeUnifiedTrendScore,
  fetchCatalogPageviews,
  parseGoogleTrendsRss,
  type TrendAggregatorSnapshot,
} from '../server/trendAggregator.js';
import {
  _clearLiveEditStateForTesting,
  buildLiveEditSnapshot,
} from '../server/liveEditBooster.js';
import {
  _clearTrendCacheForTesting,
  buildTrendSnapshot,
} from '../server/trendBooster.js';
import {
  allocateCategoryQuotas,
  buildRankedCatalogNames,
  computeHierarchyRollups,
  computePersonalizationRamp,
  normalizeQualityPercentiles,
  scoreUnifiedTopic,
} from '../server/unifiedRanking.js';
import {
  DEFAULT_FEED_CONFIG,
  applyFeedConfigEnvOverrides,
  configureFeedConfig,
  getFeedConfig,
  resetFeedConfig,
} from '../src/config/feedConfig.js';
import { clearMetricsStoreForTesting, recordMetricEvent } from '../server/metricsStore.js';
import {
  clearUserSignalsForTesting,
  getSubcategoryAffinity,
  recordDeviceDownvoteContext,
  recordUserFeedback,
  recordUserSignal,
} from '../server/userSignals.js';
import { setCardsInPoolForTesting } from '../server/contentPool.js';
import { generateFeed, getRankedTopicCatalog } from '../server/feedEngine.js';
import { resolveUpcomingGroups } from '../src/components/LoadingSlide.js';
import { TopicPicker } from '../src/components/TopicPicker.js';
import { DISCOVERY_CATEGORIES, type NarrativeGroup } from '../src/data/curationConfig.js';
import type { RiffleCard } from '../server/types.js';

const NOW = Date.parse('2026-12-20T12:00:00Z');

function makeCard(id: string, over: Partial<RiffleCard> = {}): RiffleCard {
  const title = over.title ?? `Topic ${id}`;
  const group = over.metadata?.narrativeGroup ?? 'HISTORICAL_MYSTERY';
  const parentCategory = over.metadata?.parentCategory ?? 'Category:Ghost ships';
  return {
    id,
    title,
    sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
    mediaType: over.mediaType ?? 'image',
    imageUrl: over.imageUrl ?? `https://example.org/${id}.jpg`,
    videoUrl: over.videoUrl,
    hookSection: {
      title,
      rawText: `${title} is a remarkable archival story grounded in verified records.`,
    },
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: group,
      parentCategory,
      ...(over.metadata ?? {}),
    },
    facts: [1, 2, 3, 4, 5].map((n) => ({
      id: `${id}_f${n}`,
      title: `Fact ${n}`,
      text: `Verified archival fact number ${n} about ${title}.`,
      focusTag: group,
    })),
    relatedTopics: over.relatedTopics ?? [],
    addedAt: new Date(NOW).toISOString(),
    ...over,
  };
}

function emptyAgg(over: Partial<TrendAggregatorSnapshot> = {}): TrendAggregatorSnapshot {
  return {
    pageviews: new Map(),
    pageviewsFetchedAt: NOW,
    featured: null,
    hackerNews: null,
    googleTrends: null,
    redditTil: null,
    seasonal: { fetchedAt: NOW, titleWeights: new Map(), tokenWeights: new Map() },
    ...over,
  };
}

beforeEach(() => {
  resetFeedConfig();
  _clearTrendCacheForTesting();
  _clearTrendAggregatorForTesting();
  _clearLiveEditStateForTesting();
  clearMetricsStoreForTesting();
  clearUserSignalsForTesting();
  setCardsInPoolForTesting([]);
});

test('config defaults and env overrides match approved ranking posture', () => {
  assert.equal(DEFAULT_FEED_CONFIG.flags.unifiedRanking, true);
  assert.equal(DEFAULT_FEED_CONFIG.flags.unifiedRankingShadowMode, false);
  assert.equal(DEFAULT_FEED_CONFIG.flags.firstSessionCuration, false);
  assert.equal(DEFAULT_FEED_CONFIG.rankTrendBaseWeight, 0.75);
  assert.equal(DEFAULT_FEED_CONFIG.rankTrendBonusCap, 0.25);
  assert.equal(DEFAULT_FEED_CONFIG.rankCategoryTemperature, 30);
  assert.equal(DEFAULT_FEED_CONFIG.rankPersonalizationRampK, 12);

  applyFeedConfigEnvOverrides({
    FF_UNIFIED_RANKING: 'false',
    FF_UNIFIED_RANKING_SHADOW_MODE: 'true',
    RANK_CATEGORY_TEMPERATURE: '20',
  });
  const cfg = getFeedConfig();
  assert.equal(cfg.flags.unifiedRanking, false);
  assert.equal(cfg.flags.unifiedRankingShadowMode, true);
  assert.equal(cfg.rankCategoryTemperature, 20);
});

test('buildCatalogPageviewsMap normalizes volume percentile + spike and unfetched defaults to 0.50', () => {
  const pvMap = buildCatalogPageviewsMap([
    { title: 'Low Quiet Article', mean30d: 100, mean7d: 100 },
    { title: 'Mid Steady Article', mean30d: 1000, mean7d: 1000 },
    { title: 'High Spiking Article', mean30d: 10000, mean7d: 40000 },
  ]);
  const low = pvMap.get('lowquietarticle');
  const mid = pvMap.get('midsteadyarticle');
  const high = pvMap.get('highspikingarticle');
  assert.ok(low && mid && high);
  assert.ok(high.baseScore > mid.baseScore && mid.baseScore > low.baseScore);
  assert.equal(low.volumePercentile, 0);
  assert.equal(high.volumePercentile, 1);

  const unfetched = computeUnifiedTrendScore(
    { title: 'Brand New Unfetched Topic' },
    emptyAgg({ pageviews: pvMap }),
    { topviews: null, liveEdits: null, now: NOW }
  );
  assert.equal(unfetched.hasPageviewData, false);
  assert.equal(unfetched.tBase, NEUTRAL_BASE_TREND);
  assert.equal(unfetched.trendScore, 0.75 * NEUTRAL_BASE_TREND);
});

test('new visitor trend base (0.55 * 0.75 = 0.4125) outweighs max quality (0.35) even with zero bonus hits', () => {
  const pvMap = buildCatalogPageviewsMap([
    { title: 'Cold Topic', mean30d: 10, mean7d: 2 },
    { title: 'Popular Topic', mean30d: 50000, mean7d: 250000 },
  ]);
  const agg = emptyAgg({ pageviews: pvMap });

  const hotCardTrend = computeUnifiedTrendScore({ title: 'Popular Topic' }, agg, {
    topviews: null,
    liveEdits: null,
    now: NOW,
  });
  const coldCardTrend = computeUnifiedTrendScore({ title: 'Cold Topic' }, agg, {
    topviews: null,
    liveEdits: null,
    now: NOW,
  });

  // Popular topic with zero quality & zero bonuses beats cold topic with perfect quality!
  const popularLowQ = scoreUnifiedTopic({
    id: 'popular',
    group: 'HISTORICAL_MYSTERY',
    subcategory: 'Category:Ghost ships',
    trend: hotCardTrend,
    qualityNorm: 0,
    visualReadiness: 0.6,
    subcategoryAffinity: 0,
    groupAffinity: 0,
    relatedOverlap: 0,
    hasSubcategorySignal: false,
    signalCount: 0,
    disapprovalDampener: 1,
    sessionDampener: 1,
  });
  const coldMaxQ = scoreUnifiedTopic({
    id: 'cold',
    group: 'HISTORICAL_MYSTERY',
    subcategory: 'Category:Ghost ships',
    trend: coldCardTrend,
    qualityNorm: 1,
    visualReadiness: 0.6,
    subcategoryAffinity: 0,
    groupAffinity: 0,
    relatedOverlap: 0,
    hasSubcategorySignal: false,
    signalCount: 0,
    disapprovalDampener: 1,
    sessionDampener: 1,
  });

  assert.ok(hotCardTrend.tBase > 0.95);
  assert.ok(
    0.55 * 0.75 * 1.0 > 0.35,
    'trend base contribution at s=0 must strictly exceed max quality weight'
  );
  assert.ok(
    popularLowQ.rawScore > coldMaxQ.rawScore,
    `expected popular (${popularLowQ.rawScore.toFixed(2)}) > cold max Q (${coldMaxQ.rawScore.toFixed(2)})`
  );
});

test('multi-source bonuses cap at 0.25 and optional missing sources add 0 cleanly', () => {
  const card = { title: 'Titanic', metadata: { parentCategory: 'Category:Shipwrecks' } };
  const featured = buildFeaturedSnapshot({
    tfa: { title: 'Titanic' },
    news: [{ links: [{ title: 'Titanic' }] }],
    onthisday: [{ text: 'Titanic sinking', pages: [{ title: 'Titanic' }] }],
  }, NOW);
  const hackerNews = buildHackerNewsSnapshot([
    { type: 'story', title: 'Deep look at Titanic', url: 'https://en.wikipedia.org/wiki/Titanic', score: 900 },
  ], NOW);
  const googleTrends = buildGoogleTrendsSnapshot(['Titanic', 'NFL Playoffs'], NOW);
  const redditTil = buildRedditTilSnapshot([
    { title: 'TIL about Titanic', url: 'https://en.wikipedia.org/wiki/Titanic', score: 15000 },
  ], NOW);
  const topviews = buildTrendSnapshot([
    { article: 'Titanic', views: 200000, rank: 1 },
    { article: 'Other', views: 100, rank: 2 },
  ], '2026-12-20', NOW);
  const liveEdits = buildLiveEditSnapshot([
    { event: { wiki: 'enwiki', namespace: 0, type: 'edit', title: 'Titanic', user: 'Alice', timestamp: NOW / 1000 }, at: NOW },
    { event: { wiki: 'enwiki', namespace: 0, type: 'edit', title: 'Titanic', user: 'Bob', timestamp: NOW / 1000 }, at: NOW },
    { event: { wiki: 'enwiki', namespace: 0, type: 'edit', title: 'Titanic', user: 'Carol', timestamp: NOW / 1000 }, at: NOW },
    { event: { wiki: 'enwiki', namespace: 0, type: 'edit', title: 'Titanic', user: 'Dave', timestamp: NOW / 1000 }, at: NOW },
  ], NOW);
  const seasonal = buildSeasonalSnapshot(Date.parse('2026-04-15T12:00:00Z'));

  const breakdown = computeUnifiedTrendScore(
    card,
    emptyAgg({ featured, hackerNews, googleTrends, redditTil, seasonal }),
    { topviews, liveEdits, now: NOW }
  );
  assert.ok(breakdown.rawBonusSum > 0.25, 'raw sum of all bonus sources should exceed cap');
  assert.equal(breakdown.cappedBonus, 0.25);
  assert.equal(breakdown.trendScore, 0.75 * NEUTRAL_BASE_TREND + 0.25);
  assert.ok(BONUS_CAPS.featured <= 0.12);

  // Google Trends RSS parser filters sports/noise
  const rss = `
    <rss><channel>
      <item><title><![CDATA[Voynich manuscript]]></title></item>
      <item><title>NFL Draft Odds</title></item>
      <item><title>Kardashian Tour</title></item>
    </channel></rss>
  `;
  assert.deepEqual(parseGoogleTrendsRss(rss), ['Voynich manuscript']);

  // Missing optional Reddit collector adds 0 with no distortion
  const withoutReddit = computeUnifiedTrendScore(
    card,
    emptyAgg({ featured: null, hackerNews: null, googleTrends: null, redditTil: null }),
    { topviews: null, liveEdits: null, now: NOW }
  );
  assert.equal(withoutReddit.cappedBonus, 0);
  assert.equal(withoutReddit.trendScore, 0.75 * NEUTRAL_BASE_TREND);
});

test('liveEditBooster dampens revert-churn edit wars', () => {
  const cleanEvents = ['Alice', 'Bob', 'Carol', 'Dave', 'Eve'].map((user) => ({
    event: { wiki: 'enwiki', namespace: 0, type: 'edit', title: 'Quiet Volcano', user, comment: 'Added source', timestamp: NOW / 1000 },
    at: NOW,
  }));
  const churnEvents = ['Alice', 'Bob', 'Carol', 'Dave', 'Eve'].map((user, idx) => ({
    event: {
      wiki: 'enwiki',
      namespace: 0,
      type: 'edit',
      title: 'Quiet Volcano',
      user,
      comment: idx < 3 ? 'Reverted vandalism' : 'Undo last change',
      timestamp: NOW / 1000,
    },
    at: NOW,
  }));

  const cleanSnap = buildLiveEditSnapshot(cleanEvents, NOW);
  const churnSnap = buildLiveEditSnapshot(churnEvents, NOW);
  assert.ok(cleanSnap && churnSnap);
  const cleanNews = cleanSnap.entries.get('quietvolcano')!.news;
  const churnNews = churnSnap.entries.get('quietvolcano')!.news;
  assert.ok(churnNews < cleanNews * 0.5, `expected churn (${churnNews}) << clean (${cleanNews})`);
});

test('personalization ramp shifts smoothly and dampeners override trending spikes', () => {
  assert.equal(computePersonalizationRamp(0, 12), 0);
  assert.equal(computePersonalizationRamp(6, 12), 0.5);
  assert.equal(computePersonalizationRamp(12, 12), 1);
  assert.equal(computePersonalizationRamp(50, 12), 1);

  const hotTrend = {
    tBase: 1,
    rawBonusSum: 0.25,
    cappedBonus: 0.25,
    trendScore: 1,
    matchedSources: ['wiki_pageviews'],
    hasPageviewData: true,
  };
  const downvoted = scoreUnifiedTopic({
    id: 'downvoted',
    group: 'HISTORICAL_MYSTERY',
    subcategory: 'Category:Ghost ships',
    trend: hotTrend,
    qualityNorm: 1,
    visualReadiness: 1,
    subcategoryAffinity: 1,
    groupAffinity: 1,
    relatedOverlap: 1,
    hasSubcategorySignal: true,
    signalCount: 15,
    disapprovalDampener: 0.1,
    sessionDampener: 1,
  });
  const normal = scoreUnifiedTopic({
    id: 'normal',
    group: 'HISTORICAL_MYSTERY',
    subcategory: 'Category:Ghost ships',
    trend: { ...hotTrend, trendScore: 0.4 },
    qualityNorm: 0.5,
    visualReadiness: 0.6,
    subcategoryAffinity: 0.5,
    groupAffinity: 0.5,
    relatedOverlap: 0.2,
    hasSubcategorySignal: true,
    signalCount: 15,
    disapprovalDampener: 1,
    sessionDampener: 1,
  });
  assert.ok(downvoted.rawScore < normal.rawScore);
});

test('allocateCategoryQuotas matches approved τ=30 worked example and enforces caps/spillover', () => {
  const scores = new Map<string, number>([
    ['G1', 75],
    ['G2', 70],
    ['G3', 62],
    ['G4', 55],
    ['G5', 50],
    ['G6', 46],
    ['G7', 40],
  ]);
  const avail = new Map<string, number>([
    ['G1', 10],
    ['G2', 10],
    ['G3', 10],
    ['G4', 10],
    ['G5', 10],
    ['G6', 10],
    ['G7', 10],
  ]);
  const quotas = allocateCategoryQuotas({
    groupScores: scores,
    availableCounts: avail,
    batchSize: 10,
    temperature: 30,
    maxPerGroup: 3,
  });
  assert.deepEqual(
    ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7'].map((g) => quotas.get(g) ?? 0),
    [2, 2, 2, 1, 1, 1, 1]
  );

  // Spillover safety: when only 1 group exists with 6 cards, cap yields to batch fill
  const single = allocateCategoryQuotas({
    groupScores: new Map([['G1', 80]]),
    availableCounts: new Map([['G1', 6]]),
    batchSize: 5,
    temperature: 30,
    maxPerGroup: 3,
  });
  assert.equal(single.get('G1'), 5);
});

test('hierarchy rollups shrink small subcategories toward parent group and normalize quality ties', () => {
  assert.deepEqual(normalizeQualityPercentiles([0.1, 0.1, 0.1]), [0.5, 0.5, 0.5]);
  const q = normalizeQualityPercentiles([0.05, 0.15, 0.25]);
  assert.deepEqual(q, [0, 0.5, 1]);

  const rollups = computeHierarchyRollups([
    {
      id: 't1', group: 'HISTORICAL_MYSTERY', subcategory: 'Category:Ghost ships',
      tBase: 0.9, cappedBonus: 0, trendScore: 0.9, qualityNorm: 0.9, personalScore: 0,
      rampU: 0, rawScore: 90, activeSources: [],
    },
    {
      id: 't2', group: 'HISTORICAL_MYSTERY', subcategory: 'Category:Lost cities',
      tBase: 0.2, cappedBonus: 0, trendScore: 0.2, qualityNorm: 0.2, personalScore: 0,
      rampU: 0, rawScore: 20, activeSources: [],
    },
    {
      id: 't3', group: 'HISTORICAL_MYSTERY', subcategory: 'Category:Lost cities',
      tBase: 0.2, cappedBonus: 0, trendScore: 0.2, qualityNorm: 0.2, personalScore: 0,
      rampU: 0, rawScore: 20, activeSources: [],
    },
    {
      id: 't4', group: 'HISTORICAL_MYSTERY', subcategory: 'Category:Lost cities',
      tBase: 0.2, cappedBonus: 0, trendScore: 0.2, qualityNorm: 0.2, personalScore: 0,
      rampU: 0, rawScore: 20, activeSources: [],
    },
  ]);
  // Single-card Ghost ships shrinks toward parent group average instead of sitting at pure 90
  const ghostScore = rollups.subcategoryScores.get('HISTORICAL_MYSTERY::Category:Ghost ships')!;
  const lostScore = rollups.subcategoryScores.get('HISTORICAL_MYSTERY::Category:Lost cities')!;
  assert.ok(ghostScore < 90 && ghostScore > lostScore);

  // buildRankedCatalogNames emits strictly names, never scores
  const names = buildRankedCatalogNames(rollups, ['HISTORICAL_MYSTERY']);
  assert.deepEqual(Object.keys(names).sort(), ['categories', 'groups']);
  assert.equal(names.categories.HISTORICAL_MYSTERY?.[0], 'Category:Ghost ships');
});

test('getSubcategoryAffinity isolates likes and downvotes within the same narrative group', () => {
  const subcatMap = new Map<string, string>([
    ['ghost_1', 'Category:Ghost ships'],
    ['city_1', 'Category:Lost cities'],
  ]);
  recordUserSignal('dev-sub', 'ghost_1', 'save', NOW);
  recordUserSignal('dev-sub', 'city_1', 'save', NOW);
  recordUserFeedback('dev-sub', 'city_1', 'down', NOW);
  recordDeviceDownvoteContext('dev-sub', 'city_1', 'HISTORICAL_MYSTERY', [], NOW);

  const aff = getSubcategoryAffinity('dev-sub', (id) => subcatMap.get(id), NOW);
  const ghostAff = aff.get('Category:Ghost ships') ?? 0;
  const cityAff = aff.get('Category:Lost cities') ?? 0;
  assert.ok(ghostAff > cityAff, `expected ghost (${ghostAff}) > city (${cityAff})`);
});

test('generateFeed absorbs s=0 video-first Slot 0 + 6-card group diversity and getRankedTopicCatalog leaks zero scores', () => {
  const groups: NarrativeGroup[] = [
    'HISTORICAL_MYSTERY',
    'SCIENTIFIC_PHENOMENON',
    'LOST_INGENUITY',
    'DISASTERS_AND_FAILURES',
    'CELESTIAL_ODDITIES',
    'CRIME_AND_DECEPTION',
    'INTERNET_FOLKLORE',
  ];
  const cards: RiffleCard[] = [];
  // Over-supply HISTORICAL_MYSTERY heavily to confirm supply skew cannot dominate batch
  for (let i = 0; i < 6; i++) {
    cards.push(makeCard(`hm_${i}`, {
      title: `Mystery ${i}`,
      metadata: {
        curationType: 'automatic',
        slotIndex: 0,
        narrativeGroup: 'HISTORICAL_MYSTERY',
        parentCategory: 'Category:Ghost ships',
      },
    }));
  }
  groups.slice(1).forEach((g, idx) => {
    cards.push(makeCard(`g_${idx}`, {
      title: `Other ${idx}`,
      mediaType: idx === 2 ? 'video' : 'image',
      videoUrl: idx === 2 ? `https://example.org/vid_${idx}.mp4` : undefined,
      metadata: {
        curationType: 'automatic',
        slotIndex: 0,
        narrativeGroup: g,
        parentCategory: DISCOVERY_CATEGORIES[g][0],
      },
    }));
  });
  setCardsInPoolForTesting(cards);

  const pvStats = cards.map((c, idx) => ({
    title: c.title,
    mean30d: idx === 0 ? 500 : 1000 + idx * 500,
    mean7d: idx === 0 ? 500 : 1500 + idx * 600,
  }));
  _setTrendAggregatorSnapshotForTesting(emptyAgg({ pageviews: buildCatalogPageviewsMap(pvStats) }));
  for (const c of cards) {
    recordMetricEvent(c.id, 'impression');
    recordMetricEvent(c.id, 'completion');
  }

  const feed = generateFeed({ deviceId: 'brand-new-device', limit: 8 }, NOW);
  assert.ok(feed.cards.length >= 6);
  // Slot 0 absorbs first-session video-first rule
  assert.equal(feed.cards[0].mediaType, 'video');
  // First 6 cards cover 6 distinct narrative groups despite HISTORICAL_MYSTERY oversupply
  const first6Groups = new Set(feed.cards.slice(0, 6).map((c) => c.metadata.narrativeGroup));
  assert.equal(first6Groups.size, 6);

  // Ranked catalog contract: zero numeric values or score keys anywhere
  const catalog = getRankedTopicCatalog('brand-new-device', NOW);
  assert.deepEqual(Object.keys(catalog).sort(), ['categories', 'groups']);
  assert.ok(catalog.groups.length > 0);
  const serialized = JSON.stringify(catalog);
  assert.doesNotMatch(serialized, /score|rank|trend|weight|quota|\d/i);
  assert.ok(
    !Object.values(catalog.categories).some((list) =>
      list?.some((v) => typeof v !== 'string')
    )
  );
});

test('generateFeed shadow mode keeps legacy order unchanged and FF_UNIFIED_RANKING=false rolls back cleanly', () => {
  const cards = [
    makeCard('a', { title: 'Alpha Cold', metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup: 'HISTORICAL_MYSTERY', parentCategory: 'Category:Ghost ships' } }),
    makeCard('b', { title: 'Beta Hot', metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup: 'SCIENTIFIC_PHENOMENON', parentCategory: 'Category:Rare natural phenomena' } }),
  ];
  setCardsInPoolForTesting(cards);
  for (let i = 0; i < 10; i++) {
    recordMetricEvent('a', 'impression');
    recordMetricEvent('b', 'impression');
    if (i < 8) recordMetricEvent('a', 'completion');
    if (i < 1) recordMetricEvent('b', 'completion');
  }
  _setTrendAggregatorSnapshotForTesting(
    emptyAgg({
      pageviews: buildCatalogPageviewsMap([
        { title: 'Alpha Cold', mean30d: 10, mean7d: 5 },
        { title: 'Beta Hot', mean30d: 100000, mean7d: 500000 },
      ]),
    })
  );

  configureFeedConfig({ flags: { unifiedRanking: false, unifiedRankingShadowMode: false } });
  const legacy = generateFeed({ deviceId: 'dev-rollback', limit: 2 }, NOW);
  assert.equal(legacy.cards[0].id, 'a');

  configureFeedConfig({ flags: { unifiedRanking: true, unifiedRankingShadowMode: true } });
  const shadow = generateFeed({ deviceId: 'dev-shadow', limit: 2 }, NOW);
  assert.equal(shadow.cards[0].id, 'a', 'shadow mode must not alter live card order');

  configureFeedConfig({ flags: { unifiedRanking: true, unifiedRankingShadowMode: false } });
  const unified = generateFeed({ deviceId: 'dev-unified', limit: 2 }, NOW);
  assert.equal(unified.cards[0].id, 'b', 'unified ranking must lift trending topic for new visitor');
});

test('LoadingSlide and TopicPicker honor ranked order with zero numeric scores displayed', () => {
  const rankedOrder = {
    groups: ['INTERNET_FOLKLORE', 'CELESTIAL_ODDITIES', 'LOST_INGENUITY'] as NarrativeGroup[],
    categories: {
      CELESTIAL_ODDITIES: [
        DISCOVERY_CATEGORIES.CELESTIAL_ODDITIES[DISCOVERY_CATEGORIES.CELESTIAL_ODDITIES.length - 1],
        DISCOVERY_CATEGORIES.CELESTIAL_ODDITIES[0],
      ],
    },
  };

  const upcoming = resolveUpcomingGroups({
    selectedGroups: [],
    servingGroups: ['HISTORICAL_MYSTERY', 'CELESTIAL_ODDITIES', 'INTERNET_FOLKLORE', 'LOST_INGENUITY'],
    rankedGroups: rankedOrder.groups,
  });
  assert.deepEqual(upcoming.groups, ['INTERNET_FOLKLORE', 'CELESTIAL_ODDITIES', 'LOST_INGENUITY']);
  assert.equal(upcoming.overflowCount, 1);

  const html = renderToStaticMarkup(
    createElement(TopicPicker, {
      open: true,
      mode: 'onboarding',
      initialFilter: { groups: [] },
      servingGroups: ['HISTORICAL_MYSTERY', 'CELESTIAL_ODDITIES', 'INTERNET_FOLKLORE'],
      rankedOrder,
      initialRefiningGroup: 'CELESTIAL_ODDITIES',
      onDone: () => {},
    })
  );
  const idxFolklore = html.indexOf('data-topic-card="INTERNET_FOLKLORE"');
  const idxCelestial = html.indexOf('data-topic-card="CELESTIAL_ODDITIES"');
  const idxHistory = html.indexOf('data-topic-card="HISTORICAL_MYSTERY"');
  assert.ok(idxFolklore > -1 && idxCelestial > idxFolklore && idxHistory > idxCelestial);
  assert.doesNotMatch(html, /Trending #|score|rank\s*\d+/i);
});

test('fetchCatalogPageviews covers >250 titles, emits progressive snapshots, and stops cleanly on 429', async () => {
  assert.ok(MAX_PAGEVIEW_TITLES >= 1000);

  const titles = Array.from({ length: 260 }, (_, i) => `Archive Topic ${i + 1}`);
  const progressCounts: number[] = [];
  let rateLimitedCalled = false;

  const fullMap = await fetchCatalogPageviews(titles, NOW, {
    progressBatchSize: 100,
    onProgress: (_partial, fetched) => progressCounts.push(fetched),
    onRateLimited: () => {
      rateLimitedCalled = true;
    },
    fetchImpl: async () =>
      new Response(JSON.stringify({ items: [{ views: 100 }, { views: 200 }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  });
  assert.equal(rateLimitedCalled, false);
  assert.equal(fullMap?.size, 260);
  assert.deepEqual(progressCounts, [100, 200, 260]);

  let calls = 0;
  let limited = false;
  const partialMap = await fetchCatalogPageviews(titles.slice(0, 10), NOW, {
    progressBatchSize: 2,
    onRateLimited: () => {
      limited = true;
    },
    fetchImpl: async () => {
      calls += 1;
      if (calls === 4) {
        return new Response(null, { status: 429 });
      }
      return new Response(JSON.stringify({ items: [{ views: 50 * calls }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  assert.equal(limited, true);
  assert.equal(calls, 4);
  assert.equal(partialMap?.size, 3);
});
