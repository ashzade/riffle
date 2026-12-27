import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// DATA_DIR must be set BEFORE any import of server modules (paths.ts resolves
// it at module load and CACHE_FILE is computed from it at import time).
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trend-agg-cov-'));
process.env.DATA_DIR = path.join(tmpDir, 'data');
process.env.LOG_DIR = path.join(tmpDir, 'logs');
fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.LOG_DIR, { recursive: true });
process.env.NODE_TEST_CONTEXT ??= '1';

const agg = await import('../server/trendAggregator.js');
const { buildTrendSnapshot } = await import('../server/trendBooster.js');
const { buildLiveEditSnapshot } = await import('../server/liveEditBooster.js');

const NOW = Date.parse('2026-02-15T12:00:00Z'); // mid-February: no seasonal window
const CACHE_FILE = path.join(process.env.DATA_DIR, 'trendAggregator.json');
const originalFetch = globalThis.fetch;

function approx(actual: number, expected: number, eps = 1e-9, msg?: string) {
  assert.ok(Math.abs(actual - expected) <= eps, msg ?? `expected ${actual} ≈ ${expected}`);
}

function card(title: string, over: Record<string, unknown> = {}) {
  return { title, ...over } as Parameters<typeof agg.computeUnifiedTrendScore>[0];
}

type AggSnapshot = ReturnType<typeof agg.loadTrendAggregatorFromDisk>;

function emptyAgg(over: Partial<AggSnapshot> = {}): AggSnapshot {
  return {
    pageviews: new Map(),
    pageviewsFetchedAt: 0,
    featured: null,
    hackerNews: null,
    googleTrends: null,
    redditTil: null,
    seasonal: agg.buildSeasonalSnapshot(NOW),
    ...over,
  };
}

beforeEach(() => {
  agg._clearTrendAggregatorForTesting();
  if (fs.existsSync(CACHE_FILE)) fs.rmSync(CACHE_FILE);
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  delete process.env.REDDIT_TIL_ENABLED;
  delete process.env.REDDIT_TIL_FEED_URL;
});

// ---------------------------------------------------------------------------
// buildCatalogPageviewsMap
// ---------------------------------------------------------------------------

test('buildCatalogPageviewsMap: empty / all-invalid input returns empty map', () => {
  assert.equal(agg.buildCatalogPageviewsMap([]).size, 0);
  assert.equal(
    agg.buildCatalogPageviewsMap([
      { title: '', mean30d: 1, mean7d: 1 },
      { title: 'Bad', mean30d: -1, mean7d: 1 },
      { title: 'NaN', mean30d: NaN, mean7d: 1 },
      { title: 'Inf', mean30d: 1, mean7d: Infinity },
    ]).size,
    0,
  );
});

test('buildCatalogPageviewsMap: single entry is neutral percentile 0.5', () => {
  const m = agg.buildCatalogPageviewsMap([{ title: 'Titanic', mean30d: 100, mean7d: 100 }]);
  const e = m.get('titanic')!;
  assert.equal(e.volumePercentile, 0.5);
  // ratio 1.0 -> log2(1)=0 -> spikeNorm = (0+1)/3
  approx(e.spikeNorm, 1 / 3);
  approx(e.baseScore, 0.6 * 0.5 + 0.4 * (1 / 3));
});

test('buildCatalogPageviewsMap: volume percentiles span 0..1 and spike grows with ratio', () => {
  const m = agg.buildCatalogPageviewsMap([
    { title: 'Low', mean30d: 10, mean7d: 10 },
    { title: 'Mid', mean30d: 100, mean7d: 100 },
    { title: 'High Flat', mean30d: 1000, mean7d: 1000 },
    { title: 'High Spike', mean30d: 1000, mean7d: 9000 },
  ]);
  approx(m.get('low')!.volumePercentile, 0);
  approx(m.get('mid')!.volumePercentile, 1 / 3);
  // Duplicate mean30d: last sorted wins the rank for that key.
  assert.ok(m.get('highspike')!.spikeNorm > m.get('highflat')!.spikeNorm);
  // >=4x ratio saturates spikeNorm at 1.
  approx(m.get('highspike')!.spikeNorm, 1);
  for (const e of m.values()) {
    assert.ok(e.baseScore >= 0 && e.baseScore <= 1);
    approx(e.baseScore, 0.6 * e.volumePercentile + 0.4 * e.spikeNorm);
  }
});

test('buildCatalogPageviewsMap: zero views (ratio 1) and invalid rows are dropped', () => {
  const m = agg.buildCatalogPageviewsMap([
    { title: 'Zero', mean30d: 0, mean7d: 0 },
    { title: 'Neg', mean30d: -5, mean7d: 10 },
  ]);
  assert.equal(m.size, 1);
  approx(m.get('zero')!.spikeNorm, 1 / 3);
});

// ---------------------------------------------------------------------------
// buildFeaturedSnapshot
// ---------------------------------------------------------------------------

test('buildFeaturedSnapshot: null / non-object payload returns null', () => {
  assert.equal(agg.buildFeaturedSnapshot(null), null);
  assert.equal(agg.buildFeaturedSnapshot(undefined), null);
  // @ts-expect-error runtime guard
  assert.equal(agg.buildFeaturedSnapshot('nope'), null);
});

test('buildFeaturedSnapshot: tfa weight 1.0, news 0.92, onthisday pages 0.78, text tokens 0.45', () => {
  const snap = agg.buildFeaturedSnapshot(
    {
      tfa: { title: 'Titanic' },
      news: [{ links: [{ normalizedtitle: 'Apollo 11' }] }],
      onthisday: [{ text: 'A famous shipwreck happened today', pages: [{ title: 'RMS_Titanic' }] }],
    },
    NOW,
  )!;
  assert.equal(snap.fetchedAt, NOW);
  approx(snap.titleWeights.get('titanic')!, 1.0); // tfa beats onthisday page (0.78)
  approx(snap.titleWeights.get('apollo11')!, 0.92);
  assert.ok(snap.tokenWeights.get('shipwreck')! > 0 && snap.tokenWeights.get('shipwreck')! <= 0.45);
});

test('buildFeaturedSnapshot: ineligible titles (numeric) excluded; empty payload -> null', () => {
  assert.equal(agg.buildFeaturedSnapshot({ tfa: { title: '123' } }), null);
  assert.equal(agg.buildFeaturedSnapshot({}), null);
  assert.equal(agg.buildFeaturedSnapshot({ news: [{ links: [] }] }), null);
});

// ---------------------------------------------------------------------------
// buildHackerNewsSnapshot
// ---------------------------------------------------------------------------

test('buildHackerNewsSnapshot: score < 25 and non-story items skipped', () => {
  assert.equal(agg.buildHackerNewsSnapshot([]), null);
  assert.equal(agg.buildHackerNewsSnapshot([{ title: 'Quiet', score: 24 }]), null);
  assert.equal(
    agg.buildHackerNewsSnapshot([{ title: 'Comment', score: 500, type: 'comment' }]),
    null,
  );
});

test('buildHackerNewsSnapshot: Wikipedia URL becomes title weight, non-wiki adds tokens only', () => {
  const snap = agg.buildHackerNewsSnapshot([
    { title: 'Titanic facts', url: 'https://en.wikipedia.org/wiki/Titanic', score: 500, type: 'story' },
    { title: 'Random blog post', url: 'https://example.com/x', score: 100, type: 'story' },
  ], NOW)!;
  approx(snap.titleWeights.get('titanic')!, agg.BONUS_CAPS.hackerNews * 0 + clampLog(500), 1e-9);
  assert.ok(!snap.titleWeights.has('randomblogpost'));
  assert.ok(snap.tokenWeights.size > 0);
  function clampLog(s: number) { return Math.max(0, Math.min(1, (Math.log10(s) - 0.8) / 1.9)); }
});

test('buildHackerNewsSnapshot: noise titles suppressed, wiki title still tokenized', () => {
  const snap = agg.buildHackerNewsSnapshot([
    { title: 'NFL playoffs odds betting', url: 'https://en.wikipedia.org/wiki/Titanic', score: 200 },
  ], NOW)!;
  assert.ok(snap.titleWeights.has('titanic'));
  assert.ok(![...snap.tokenWeights.keys()].includes('playoffs'));
});

// ---------------------------------------------------------------------------
// parseGoogleTrendsRss / buildGoogleTrendsSnapshot
// ---------------------------------------------------------------------------

test('parseGoogleTrendsRss: extracts, decodes entities, strips CDATA, filters noise', () => {
  const xml = `<?xml version="1.0"?><rss><channel>
    <item><title><![CDATA[Titanic &amp; the iceberg]]></title></item>
    <item><title>Apollo 11 &lt;moon&gt; &quot;landing&quot;</title></item>
    <item><title>NFL playoffs standings</title></item>
    <item><title></title></item>
    <item><description>no title here</description></item>
  </channel></rss>`;
  assert.deepEqual(agg.parseGoogleTrendsRss(xml), ['Titanic & the iceberg', 'Apollo 11 <moon> "landing"']);
  assert.deepEqual(agg.parseGoogleTrendsRss(''), []);
  assert.deepEqual(agg.parseGoogleTrendsRss('<rss></rss>'), []);
});

test('buildGoogleTrendsSnapshot: rank decay, cap at 50, noise filtered, empty -> null', () => {
  assert.equal(agg.buildGoogleTrendsSnapshot([]), null);
  assert.equal(agg.buildGoogleTrendsSnapshot(['NFL playoffs']), null);
  const many = Array.from({ length: 60 }, (_, i) => `Term ${i} Alpha`);
  const snap = agg.buildGoogleTrendsSnapshot(many, NOW)!;
  assert.equal(snap.titleWeights.size, 50);
  approx(snap.titleWeights.get('term0alpha')!, 1);
  assert.ok(snap.titleWeights.get('term49alpha')! < 1);
  assert.ok(snap.titleWeights.get('term49alpha')! > 0.3);
});

// ---------------------------------------------------------------------------
// buildRedditTilSnapshot
// ---------------------------------------------------------------------------

test('buildRedditTilSnapshot: empty / noise-only -> null; wiki URL + TIL prefix stripping', () => {
  assert.equal(agg.buildRedditTilSnapshot([]), null);
  assert.equal(agg.buildRedditTilSnapshot([{ title: 'TIL NFL playoffs', score: 900 }]), null);
  const snap = agg.buildRedditTilSnapshot([
    { title: 'TIL that the Titanic had a famous iceberg encounter', url: 'https://en.wikipedia.org/wiki/Titanic', score: 1000 },
    { title: 'Plain post about comets', score: undefined },
  ], NOW)!;
  assert.ok(snap.titleWeights.has('titanic'));
  assert.ok(snap.tokenWeights.has('iceberg'));
  assert.ok(!snap.tokenWeights.has('til'));
});

test('buildRedditTilSnapshot: low score uses max(10) floor and weight in (0,1]', () => {
  const snap = agg.buildRedditTilSnapshot([{ title: 'TIL about obscure asteroids', score: 11 }], NOW)!;
  for (const w of snap.tokenWeights.values()) assert.ok(w > 0 && w <= 1);
});

// ---------------------------------------------------------------------------
// buildSeasonalSnapshot
// ---------------------------------------------------------------------------

test('buildSeasonalSnapshot: off-season date has no weights; fetchedAt echoes now', () => {
  const snap = agg.buildSeasonalSnapshot(NOW); // 2026-02-15
  assert.equal(snap.fetchedAt, NOW);
  assert.equal(snap.tokenWeights.size, 0);
  assert.equal(snap.titleWeights.size, 0);
});

test('buildSeasonalSnapshot: Titanic window (Apr 15) yields title + tokens, decaying away', () => {
  const onDay = agg.buildSeasonalSnapshot(Date.parse('2026-04-15T12:00:00Z'));
  approx(onDay.titleWeights.get('titanic')!, 1 - (0.5 / 8), 1e-9); // midday -> 0.5d diff
  assert.ok(onDay.tokenWeights.get('iceberg')! > 0.9);
  const outside = agg.buildSeasonalSnapshot(Date.parse('2026-04-30T12:00:00Z'));
  assert.equal(outside.tokenWeights.size, 0);
});

test('buildSeasonalSnapshot: year-boundary lookahead catches next January Quadrantids', () => {
  const snap = agg.buildSeasonalSnapshot(Date.parse('2026-12-30T12:00:00Z'));
  assert.ok(snap.tokenWeights.get('quadrantid')! > 0);
});

// ---------------------------------------------------------------------------
// computeUnifiedTrendScore
// ---------------------------------------------------------------------------

test('computeUnifiedTrendScore: no agg -> neutral base, no bonuses', () => {
  const r = agg.computeUnifiedTrendScore(card('Unseen Topic'), null, { now: NOW, topviews: null, liveEdits: null });
  assert.equal(r.tBase, agg.NEUTRAL_BASE_TREND);
  assert.equal(r.hasPageviewData, false);
  assert.equal(r.cappedBonus, 0);
  assert.deepEqual(r.matchedSources, []);
  approx(r.trendScore, 0.75 * 0.5);
});

test('computeUnifiedTrendScore: pageview entry sets tBase and wiki_pageviews source', () => {
  const pv = agg.buildCatalogPageviewsMap([
    { title: 'Titanic', mean30d: 1000, mean7d: 1000 },
    { title: 'Obscure', mean30d: 10, mean7d: 10 },
  ]);
  const r = agg.computeUnifiedTrendScore(card('Titanic'), emptyAgg({ pageviews: pv }), { now: NOW, topviews: null, liveEdits: null });
  assert.equal(r.hasPageviewData, true);
  approx(r.tBase, pv.get('titanic')!.baseScore);
  assert.deepEqual(r.matchedSources, ['wiki_pageviews']);
  approx(r.trendScore, 0.75 * r.tBase);
});

test('computeUnifiedTrendScore: featured exact-title match adds featured cap bonus', () => {
  const featured = agg.buildFeaturedSnapshot({ tfa: { title: 'Titanic' } }, NOW);
  const r = agg.computeUnifiedTrendScore(card('Titanic'), emptyAgg({ featured }), { now: NOW, topviews: null, liveEdits: null });
  assert.ok(r.matchedSources.includes('wiki_featured'));
  approx(r.rawBonusSum, agg.BONUS_CAPS.featured, 1e-9);
  approx(r.trendScore, 0.75 * 0.5 + agg.BONUS_CAPS.featured);
});

test('computeUnifiedTrendScore: related-topic match scores 0.85x; single token hit does not match', () => {
  const featured = agg.buildFeaturedSnapshot({ tfa: { title: 'Apollo 11' } }, NOW);
  const viaRelated = agg.computeUnifiedTrendScore(card('Moon Landing', { relatedTopics: ['Apollo 11'] }), emptyAgg({ featured }), { now: NOW, topviews: null, liveEdits: null });
  approx(viaRelated.rawBonusSum, 0.85 * agg.BONUS_CAPS.featured, 1e-9);
  const singleToken = agg.computeUnifiedTrendScore(card('Apollo missions overview'), emptyAgg({ featured }), { now: NOW, topviews: null, liveEdits: null });
  assert.ok(!singleToken.matchedSources.includes('wiki_featured'));
});

test('computeUnifiedTrendScore: bonus cap clamps combined bonuses; trendScore clamps at 1', () => {
  const featured = agg.buildFeaturedSnapshot({ tfa: { title: 'Titanic' } }, NOW);
  const gt = agg.buildGoogleTrendsSnapshot(['Titanic'], NOW);
  const hn = agg.buildHackerNewsSnapshot([{ title: 'Titanic', url: 'https://en.wikipedia.org/wiki/Titanic', score: 10000 }], NOW);
  const pv = agg.buildCatalogPageviewsMap([{ title: 'Titanic', mean30d: 100, mean7d: 4000 }]); // baseScore high
  const topviews = buildTrendSnapshot([{ article: 'Titanic', views: 5000, rank: 1 }], '2026-02-15');
  const live = buildLiveEditSnapshot(
    [1, 2, 3, 4].map((u) => ({ event: { wiki: 'enwiki', namespace: 0, type: 'edit', title: 'Titanic', user: `user${u}`, timestamp: NOW / 1000 }, at: NOW })),
    NOW,
  );
  const r = agg.computeUnifiedTrendScore(card('Titanic'), emptyAgg({ pageviews: pv, featured, googleTrends: gt, hackerNews: hn }), {
    now: NOW, topviews, liveEdits: live, trendBonusCap: 0.1,
  });
  assert.ok(r.rawBonusSum > 0.1, `raw ${r.rawBonusSum} should exceed custom cap`);
  approx(r.cappedBonus, 0.1);
  assert.ok(r.trendScore <= 1);
  for (const s of ['wiki_pageviews', 'wiki_featured', 'hacker_news', 'google_trends', 'wiki_topviews', 'wiki_live_edits']) {
    assert.ok(r.matchedSources.includes(s), `missing ${s} in ${r.matchedSources}`);
  }
});

test('computeUnifiedTrendScore: custom trendBaseWeight honored; null sources contribute 0', () => {
  const r = agg.computeUnifiedTrendScore(card('X Topic'), emptyAgg(), { now: NOW, topviews: null, liveEdits: null, trendBaseWeight: 0.5 });
  approx(r.trendScore, 0.25);
});

test('computeUnifiedTrendScore: seasonal token match (>=2 tokens) adds seasonal bonus', () => {
  const seasonal = agg.buildSeasonalSnapshot(Date.parse('2026-04-15T12:00:00Z'));
  const r = agg.computeUnifiedTrendScore(card('Titanic iceberg shipwreck'), emptyAgg({ seasonal }), {
    now: Date.parse('2026-04-15T12:00:00Z'), topviews: null, liveEdits: null,
  });
  assert.ok(r.matchedSources.includes('seasonal'));
  assert.ok(r.rawBonusSum > 0 && r.rawBonusSum <= agg.BONUS_CAPS.seasonal);
});

test('computeUnifiedTrendScore: Reddit exact match adds reddit_til bonus', () => {
  const reddit = agg.buildRedditTilSnapshot([{ title: 'TIL about Titanic', url: 'https://en.wikipedia.org/wiki/Titanic', score: 1000 }], NOW);
  const r = agg.computeUnifiedTrendScore(card('Titanic'), emptyAgg({ redditTil: reddit }), { now: NOW, topviews: null, liveEdits: null });
  assert.ok(r.matchedSources.includes('reddit_til'));
  approx(r.rawBonusSum, (Math.log10(1000) - 1) / 3 * agg.BONUS_CAPS.redditTil, 1e-9);
});

// ---------------------------------------------------------------------------
// Disk persistence / cache access
// ---------------------------------------------------------------------------

test('loadTrendAggregatorFromDisk: missing file -> empty snapshot with fresh seasonal', () => {
  const snap = agg.loadTrendAggregatorFromDisk(NOW);
  assert.equal(snap.pageviews.size, 0);
  assert.equal(snap.pageviewsFetchedAt, 0);
  assert.equal(snap.featured, null);
  assert.equal(snap.seasonal.fetchedAt, NOW);
});

test('loadTrendAggregatorFromDisk: round-trips a serialized cache, malformed sections -> null', () => {
  fs.writeFileSync(CACHE_FILE, JSON.stringify({
    pageviews: [{ key: 'titanic', title: 'Titanic', mean30d: 100, mean7d: 200, volumePercentile: 0.8, spikeNorm: 0.5, baseScore: 0.68 }],
    pageviewsFetchedAt: 12345,
    featured: { fetchedAt: 999, titles: [['titanic', 1]], tokens: [['iceberg', 0.7]] },
    hackerNews: { fetchedAt: 888, titles: [], tokens: [['apollo', 0.4]] },
    googleTrends: null,
    redditTil: 'corrupt',
  }));
  const snap = agg.loadTrendAggregatorFromDisk(NOW);
  assert.equal(snap.pageviewsFetchedAt, 12345);
  approx(snap.pageviews.get('titanic')!.baseScore, 0.68);
  approx(snap.featured!.titleWeights.get('titanic')!, 1);
  approx(snap.hackerNews!.tokenWeights.get('apollo')!, 0.4);
  assert.equal(snap.googleTrends, null);
  assert.equal(snap.redditTil, null);
});

test('loadTrendAggregatorFromDisk: corrupt JSON falls back to empty snapshot', () => {
  fs.writeFileSync(CACHE_FILE, '{not json');
  const snap = agg.loadTrendAggregatorFromDisk(NOW);
  assert.equal(snap.pageviews.size, 0);
  assert.equal(snap.featured, null);
});

test('getCachedTrendAggregatorSnapshot: loads once, reuses, refreshes stale seasonal', () => {
  const first = agg.getCachedTrendAggregatorSnapshot(NOW);
  assert.equal(agg.getCachedTrendAggregatorSnapshot(NOW + 1000), first);
  const muchLater = NOW + 7 * 60 * 60 * 1000;
  const refreshed = agg.getCachedTrendAggregatorSnapshot(muchLater);
  assert.equal(refreshed, first); // same object, seasonal swapped in place
  assert.equal(refreshed.seasonal.fetchedAt, muchLater);
});

test('_setTrendAggregatorSnapshotForTesting / _clearTrendAggregatorForTesting round-trip', () => {
  const snap = emptyAgg();
  agg._setTrendAggregatorSnapshotForTesting(snap);
  assert.equal(agg.getCachedTrendAggregatorSnapshot(NOW), snap);
  agg._setTrendAggregatorSnapshotForTesting(null);
  agg._clearTrendAggregatorForTesting();
  const reloaded = agg.getCachedTrendAggregatorSnapshot(NOW);
  assert.notEqual(reloaded, snap);
  assert.equal(reloaded.pageviews.size, 0);
});

// ---------------------------------------------------------------------------
// refreshTrendAggregator with stubbed global fetch (no real network)
// ---------------------------------------------------------------------------

function jsonRes(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body, text: async () => JSON.stringify(body) };
}

test('refreshTrendAggregator: stubs fetch for all collectors; fills featured/HN/GT/pageviews, reddit disabled', async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    calls.push(String(url));
    if (url.includes('featured/')) return jsonRes({ tfa: { title: 'Titanic' } });
    if (url.endsWith('topstories.json')) return jsonRes([42]);
    if (url.includes('/item/42')) return jsonRes({ title: 'Titanic', url: 'https://en.wikipedia.org/wiki/Titanic', score: 300, type: 'story' });
    if (url.includes('trends.google.com')) return jsonRes(null); // text() used below
    if (url.includes('wikimedia.org/api/rest_v1/metrics')) {
      return { ok: true, status: 200, json: async () => ({ items: Array.from({ length: 30 }, (_, i) => ({ views: 100 + i })) }), text: async () => '' };
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  // trends.google.com branch needs text(): patch that one response
  const orig = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    if (String(url).includes('trends.google.com')) {
      return { ok: true, status: 200, json: async () => ({}), text: async () => '<rss><channel><item><title>Titanic</title></item></channel></rss>' };
    }
    return orig(url as never);
  }) as typeof fetch;

  const snap = await agg.refreshTrendAggregator(() => ['Titanic'], NOW);
  assert.ok(snap.featured?.titleWeights.has('titanic'));
  assert.ok(snap.hackerNews?.titleWeights.has('titanic'));
  assert.ok(snap.googleTrends?.titleWeights.has('titanic'));
  assert.ok(snap.pageviews.has('titanic'));
  assert.equal(snap.pageviewsFetchedAt, NOW);
  assert.equal(snap.redditTil, null);
  assert.equal(calls.filter((c) => c.includes('reddit')).length, 0);
});

test('refreshTrendAggregator: upstream failures fail open and keep last-good snapshot', async () => {
  globalThis.fetch = (async () => { throw new Error('offline'); }) as typeof fetch;
  const snap = await agg.refreshTrendAggregator(() => ['Titanic'], NOW);
  assert.equal(snap.featured, null);
  assert.equal(snap.pageviews.size, 0);
  assert.equal(snap.seasonal.fetchedAt, NOW); // seasonal always rebuilt
});

test('refreshTrendAggregator: fresh snapshots are not refetched (TTL guard)', async () => {
  const fresh = emptyAgg({
    featured: agg.buildFeaturedSnapshot({ tfa: { title: 'Titanic' } }, NOW),
    hackerNews: agg.buildHackerNewsSnapshot([{ title: 'Titanic', score: 100 }], NOW),
    googleTrends: agg.buildGoogleTrendsSnapshot(['Titanic'], NOW),
  });
  fresh.pageviews = agg.buildCatalogPageviewsMap([{ title: 'Titanic', mean30d: 1, mean7d: 1 }]);
  fresh.pageviewsFetchedAt = NOW;
  agg._setTrendAggregatorSnapshotForTesting(fresh);
  globalThis.fetch = (async () => { throw new Error('should not be called'); }) as typeof fetch;
  const snap = await agg.refreshTrendAggregator(() => ['Titanic'], NOW + 1000);
  assert.equal(snap, fresh);
});

test('refreshTrendAggregator: concurrent calls dedupe to one inflight refresh', async () => {
  let featuredCalls = 0;
  globalThis.fetch = (async (url: string) => {
    if (String(url).includes('featured/')) featuredCalls++;
    return { ok: false, status: 500, json: async () => ({}), text: async () => '' };
  }) as typeof fetch;
  const [a, b] = await Promise.all([
    agg.refreshTrendAggregator(() => [], NOW),
    agg.refreshTrendAggregator(() => [], NOW),
  ]);
  assert.equal(a, b);
  assert.ok(featuredCalls <= 1, `featured fetched ${featuredCalls} times`);
});

test('startTrendAggregatorRefresh: loads disk and schedules without throwing on offline fetch', async () => {
  globalThis.fetch = (async () => { throw new Error('offline'); }) as typeof fetch;
  agg.startTrendAggregatorRefresh(() => ['Titanic']);
  // Give the background refresh a tick to settle; interval is unref'd.
  await new Promise((r) => setTimeout(r, 50));
  const snap = agg.getCachedTrendAggregatorSnapshot(NOW);
  assert.ok(snap);
  agg._clearTrendAggregatorForTesting(); // clears the interval
});
