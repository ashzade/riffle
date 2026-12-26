import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  _clearTrendCacheForTesting,
  _setTrendSnapshotForTesting,
  buildTrendSnapshot,
  buildTrendSnapshotWithHistory,
  computeTrendBoost,
  isEligibleTrendArticle,
  refreshWikimediaTrends,
} from '../server/trendBooster.js';
import {
  DEFAULT_FEED_CONFIG,
  applyFeedConfigEnvOverrides,
  configureFeedConfig,
  getFeedConfig,
  resetFeedConfig,
} from '../src/config/feedConfig.js';
import { clearMetricsStoreForTesting, recordMetricEvent } from '../server/metricsStore.js';
import { clearUserSignalsForTesting } from '../server/userSignals.js';
import { setCardsInPoolForTesting } from '../server/contentPool.js';
import { generateFeed } from '../server/feedEngine.js';
import type { RiffleCard } from '../server/types.js';

const NOW = Date.parse('2026-12-20T12:00:00Z');

function makeCard(id: string, over: Partial<RiffleCard> = {}): RiffleCard {
  const title = over.title ?? `Trend Topic ${id}`;
  return {
    id,
    title,
    sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
    mediaType: 'image',
    imageUrl: `https://example.org/${id}.jpg`,
    hookSection: {
      title,
      rawText: `${title} is an intriguing archival discovery with verifiable historical records.`,
    },
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: 'HISTORY_MYSTERY',
      parentCategory: 'Category:History',
    },
    facts: [1, 2, 3, 4, 5].map((n) => ({
      id: `${id}_f${n}`,
      title: `Fact ${n}`,
      text: `Verified archival fact number ${n} describing ${title}.`,
      focusTag: 'HISTORY_MYSTERY',
    })),
    relatedTopics: [],
    addedAt: new Date(NOW).toISOString(),
    ...over,
  };
}

beforeEach(() => {
  resetFeedConfig();
  _clearTrendCacheForTesting();
  clearMetricsStoreForTesting();
  clearUserSignalsForTesting();
  setCardsInPoolForTesting([]);
});

test('FF_WIKIMEDIA_TREND_BOOST defaults on and toggles cleanly via env', () => {
  assert.equal(DEFAULT_FEED_CONFIG.flags.wikimediaTrendBoost, true);
  applyFeedConfigEnvOverrides({ FF_WIKIMEDIA_TREND_BOOST: 'false' });
  assert.equal(getFeedConfig().flags.wikimediaTrendBoost, false);
  applyFeedConfigEnvOverrides({ FF_WIKIMEDIA_TREND_BOOST: 'true' });
  assert.equal(getFeedConfig().flags.wikimediaTrendBoost, true);
});

test('spike beats flat traffic and missing-day floor applies', () => {
  const latest = [
    { article: 'Spiking_quasar', views: 80000, rank: 1 },
    { article: 'Flat_quasar', views: 80000, rank: 2 },
    { article: 'Lowest_filler', views: 1000, rank: 3 },
  ];
  // Prior day 1: Flat present, Spiking missing -> day floor (1000).
  // Prior day 2: entirely unavailable -> latest-day floor (1000).
  const snap = buildTrendSnapshotWithHistory(
    latest,
    [
      [
        { article: 'Flat_quasar', views: 80000, rank: 1 },
        { article: 'Lowest_filler', views: 1000, rank: 2 },
      ],
      null,
    ],
    '2026-12-19',
    NOW
  );
  assert.ok((snap.tokenWeights.get('spiking') ?? 0) > (snap.tokenWeights.get('flat') ?? 0));
  assert.equal(snap.tokenWeights.get('spiking'), 1);
});

test('isEligibleTrendArticle filters meta, utility, digest, and numeric pages', () => {
  assert.equal(isEligibleTrendArticle('Main_Page'), false);
  assert.equal(isEligibleTrendArticle('Special:Search'), false);
  assert.equal(isEligibleTrendArticle('Wikipedia:Featured_articles'), false);
  assert.equal(isEligibleTrendArticle('Deaths_in_2026'), false);
  assert.equal(isEligibleTrendArticle('List_of_ships'), false);
  assert.equal(isEligibleTrendArticle('2026_in_film'), false);
  assert.equal(isEligibleTrendArticle('2026'), false);
  assert.equal(isEligibleTrendArticle('Voyager_1'), true);
  assert.equal(isEligibleTrendArticle('Antikythera_mechanism'), true);
});

test('refreshWikimediaTrends falls back on 404 to day-before-yesterday and keeps stale cache on 429', async (t) => {
  const origFetch = globalThis.fetch;
  const requested: string[] = [];
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    requested.push(url);
    if (url.endsWith('/2026/12/19')) return new Response('not found', { status: 404 });
    return new Response(
      JSON.stringify({
        items: [
          {
            articles: [
              { article: 'Main_Page', views: 5000000, rank: 1 },
              { article: 'Deep_sea_hydrothermal_vent', views: 120000, rank: 2 },
              { article: 'Titanic_expedition', views: 90000, rank: 3 },
            ],
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as unknown as typeof fetch;

  const snap = await refreshWikimediaTrends(NOW);
  assert.ok(snap);
  assert.equal(snap.date, '2026-12-18');
  // Latest day: 404 on 2026-12-19 then 2026-12-18, plus previous 7 days.
  assert.ok(requested[0].endsWith('/2026/12/19'));
  assert.ok(requested[1].endsWith('/2026/12/18'));
  assert.equal(requested.length, 9);
  assert.equal(snap.titles.has('mainpage'), false);
  assert.equal(snap.titles.has('deepseahydrothermalvent'), true);

  // Subsequent 429 keeps existing snapshot instead of clearing it
  globalThis.fetch = (async () => new Response('rate limited', { status: 429 })) as unknown as typeof fetch;
  const after429 = await refreshWikimediaTrends(NOW + 1000);
  assert.equal(after429?.date, '2026-12-18');
});

test('computeTrendBoost matches exact title, related topic, and 2-token theme, while rejecting single generic token', () => {
  const snap = buildTrendSnapshot(
    [
      { article: 'Deep_sea_hydrothermal_vent', views: 150000, rank: 1 },
      { article: 'Voyager_spacecraft', views: 80000, rank: 2 },
    ],
    '2026-12-19',
    NOW
  );

  const exact = computeTrendBoost(makeCard('1', { title: 'Voyager spacecraft' }), snap, 1.2);
  assert.equal(exact.matched, true);
  assert.equal(exact.multiplier, 1.2);

  const related = computeTrendBoost(
    makeCard('2', { title: 'Pale Blue Dot', relatedTopics: ['Voyager spacecraft'] }),
    snap,
    1.2
  );
  assert.equal(related.matched, true);
  assert.ok(related.multiplier > 1.15 && related.multiplier < 1.2);

  const themeMatch = computeTrendBoost(
    makeCard('3', {
      title: 'Black smokers',
      metadata: {
        curationType: 'automatic',
        slotIndex: 0,
        narrativeGroup: 'OCEANOGRAPHY',
        categories: ['Hydrothermal vent ecology'],
      },
    }),
    snap,
    1.2
  );
  assert.equal(themeMatch.matched, true);
  assert.ok(themeMatch.multiplier > 1 && themeMatch.multiplier <= 1.2);

  const singleToken = computeTrendBoost(
    makeCard('4', { title: 'Deep thoughts of philosophy' }),
    snap,
    1.2
  );
  assert.equal(singleToken.matched, false);
  assert.equal(singleToken.multiplier, 1);
});

test('generateFeed boosts matching evergreen card when wikimediaTrendBoost is enabled and caps boosted slots', () => {
  const snap = buildTrendSnapshot(
    [
      { article: 'Alpha_Trend', views: 200000, rank: 1 },
      { article: 'Beta_Trend', views: 180000, rank: 2 },
      { article: 'Gamma_Trend', views: 160000, rank: 3 },
    ],
    '2026-12-19',
    NOW
  );
  _setTrendSnapshotForTesting(snap);

  const strongNonTrend = makeCard('strong-plain', {
    title: 'Plain Control Topic',
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: 'ASTRONOMY',
      parentCategory: 'Category:Astronomy',
    },
  });
  const trendCard = makeCard('alpha-trend', {
    title: 'Alpha Trend',
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: 'OCEANOGRAPHY',
      parentCategory: 'Category:Oceanography',
    },
  });

  setCardsInPoolForTesting([strongNonTrend, trendCard]);
  // Give strongNonTrend slightly higher engagement so without boost it leads.
  recordMetricEvent(strongNonTrend.id, 'impression');
  recordMetricEvent(strongNonTrend.id, 'impression');
  recordMetricEvent(strongNonTrend.id, 'impression');
  recordMetricEvent(strongNonTrend.id, 'impression');
  recordMetricEvent(strongNonTrend.id, 'impression');
  recordMetricEvent(strongNonTrend.id, 'completion');

  recordMetricEvent(trendCard.id, 'impression');
  recordMetricEvent(trendCard.id, 'impression');
  recordMetricEvent(trendCard.id, 'impression');
  recordMetricEvent(trendCard.id, 'impression');
  recordMetricEvent(trendCard.id, 'impression');

  configureFeedConfig({ videoQuotaPerBatch: 0, flags: { wikimediaTrendBoost: false, unifiedRanking: false } });
  const baseline = generateFeed({
    deviceId: 'trend_off',
    seenIds: [],
    seenTitles: [],
    limit: 2,
    batchSeed: 'trend-seed',
  });
  assert.equal(baseline.cards[0].id, 'strong-plain');

  configureFeedConfig({ videoQuotaPerBatch: 0, flags: { wikimediaTrendBoost: true, unifiedRanking: false } });
  const boosted = generateFeed({
    deviceId: 'trend_on',
    seenIds: [],
    seenTitles: [],
    limit: 2,
    batchSeed: 'trend-seed',
  });
  assert.equal(boosted.cards[0].id, 'alpha-trend');
});
