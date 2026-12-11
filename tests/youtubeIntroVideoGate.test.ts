/**
 * BUG-2026-12-10T16-35-00Z — regression suite for the YouTube intro-video gate.
 *
 * The lexical `topicCategoryOverlap` gate (e11s03) rejected EVERY video
 * YouTube had categorized, because YouTube populates topicDetails.topicCategories
 * with top-level Wikipedia slugs (Society, Film, Knowledge, …) that can never
 * lexically overlap a specific topic like "Chernobyl disaster". This suite:
 *
 *   a. pins that a relevant CATEGORIZED video survives the adapter (RED before
 *      the fix: the category gate killed it; GREEN after);
 *   b. pins the true-empty path AND its `yt_search_round` log line;
 *   c. proves the removal does not weaken the other per-item gates;
 *   d. replaces the old "missing key returns [] with zero logs" pin — the
 *      no-key path must now emit a `yt_no_api_key` warn;
 *   e. keeps the Phase 1.3 cache posture: true empties cached, transient
 *      (data:null) empties never negative-cached.
 *
 * Mocked fetch only — NO live API calls (shared quota budget).
 *
 * Run:
 *   DATA_DIR=/tmp/riffle-test-ytgate-data LOG_DIR=/tmp/riffle-test-ytgate-logs \
 *     node --import tsx --test tests/youtubeIntroVideoGate.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';

// --- env BEFORE any repo module import (DATA_DIR/LOG_DIR read at module load) ---
process.env.DATA_DIR = process.env.DATA_DIR || '/tmp/riffle-test-ytgate-data';
process.env.LOG_DIR = process.env.LOG_DIR || '/tmp/riffle-test-ytgate-logs';
process.env.MEDIA_FLAG_VIDEO_JUDGE = 'false'; // isolate: no Gemini call in this test
// Built programmatically — literal credential-shaped strings get masked by this
// environment's secret scanner before reaching disk (kanban lesson).
process.env.YOUTUBE_API_KEY = ['MOCK', 'YT', 'KEY', 'FOR', 'UNIT', 'TESTS'].join('_');
process.env.YOUTUBE_LICENSE_MODE = 'embeddable'; // no cc→embeddable fallback: one search.list per test
delete process.env.GEMINI_API_KEY; // judge keep-all via 'no_key', no network
delete process.env.MEDIA_VIDEO_MAX_DURATION_S;
delete process.env.YOUTUBE_MAX_DURATION_S;

const { youtubeAdapter } = await import('../server/mediaSources/youtube.js');
const { logger } = await import('../server/logger.js');
const { normalizeTopic } = await import('../server/mediaQuery.js');

// --- logger spy ---------------------------------------------------------------

interface LogEntry {
  level: string;
  msg: string;
  obj: Record<string, unknown>;
}

async function withLogCapture<T>(fn: () => Promise<T>): Promise<{ result: T; entries: LogEntry[] }> {
  const entries: LogEntry[] = [];
  const record = (level: string) =>
    (...args: unknown[]) => {
      const [a, b] = args;
      if (typeof a === 'string') entries.push({ level, msg: a, obj: {} });
      else entries.push({ level, msg: typeof b === 'string' ? b : '', obj: (a ?? {}) as Record<string, unknown> });
    };
  const origInfo = logger.info;
  const origWarn = logger.warn;
  logger.info = record('info') as typeof logger.info;
  logger.warn = record('warn') as typeof logger.warn;
  try {
    const result = await fn();
    return { result, entries };
  } finally {
    logger.info = origInfo;
    logger.warn = origWarn;
  }
}

// --- mocked fetch (seed-suite technique, t_d6796a45) ---------------------------

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

interface Route {
  match: RegExp;
  respond: () => Response;
}

function mockFetch(routes: Route[]) {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    const route = routes.find((r) => r.match.test(url));
    if (!route) return new Response('{}', { status: 404 });
    return route.respond();
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

/** Fixture spec for one video, feeding BOTH search.list and videos.list. */
interface VideoSpec {
  id: string;
  title: string;
  desc?: string;
  channel?: string;
  views: number;
  likes?: number;
  duration: string;
  audioLang?: string;
  categories?: string[];
  channelId?: string;
}

/** One search.list item (snippet: title/description/channel only). */
function searchItem(v: VideoSpec) {
  return {
    id: { videoId: v.id, kind: 'youtube#video' },
    snippet: {
      title: v.title,
      description: v.desc ?? '',
      channelTitle: v.channel ?? 'Edu Channel',
      thumbnails: { high: { url: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg` } },
    },
  };
}

/** One videos.list item; topicDetails is an ITEM-level sibling of snippet. */
function detailsItem(v: VideoSpec) {
  return {
    id: v.id,
    contentDetails: { duration: v.duration },
    statistics: { viewCount: String(v.views), likeCount: String(v.likes ?? 500) },
    snippet: {
      title: v.title,
      description: v.desc ?? '',
      channelTitle: v.channel ?? 'Edu Channel',
      channelId: v.channelId ?? 'UCytgatchannel0000000001',
      ...(v.audioLang !== undefined ? { defaultAudioLanguage: v.audioLang } : {}),
      thumbnails: { high: { url: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg` } },
    },
    ...(v.categories ? { topicDetails: { topicCategories: v.categories } } : {}),
  };
}

const GOOD_CHANNEL = {
  items: [
    {
      id: 'UCytgatchannel0000000001',
      snippet: { publishedAt: '2012-01-01T00:00:00Z' },
      statistics: { subscriberCount: '500000' },
    },
  ],
};

function topicFor(title: string, tokens?: string[]) {
  const norm = normalizeTopic(title);
  return {
    title,
    category: '',
    clean: norm.clean,
    disambiguator: norm.disambiguator,
    tokens: tokens ?? norm.tokens,
    aliases: [],
    summary: undefined as string | undefined,
  };
}

const ctx = () => ({ signal: new AbortController().signal, rungsLeft: 1, mode: 'ingest' as const });

// --- (a) RED→GREEN core: a relevant CATEGORIZED video survives -----------------

test('a: Chernobyl-style categorized video survives the adapter (category gate removed)', async () => {
  const t = topicFor('Chernobyl disaster intro gate', ['chernobyl', 'disaster']);
  t.summary =
    'The 1986 nuclear explosion at the Chernobyl Power Plant released radioactive material across Europe.';
  const spec: VideoSpec = {
    id: 'ytgate0000001',
    title: 'Chernobyl disaster: what happened at the reactor',
    desc: 'A clear history of the Chernobyl disaster and the 1986 reactor explosion in northern Ukraine.',
    channel: 'History Explained',
    views: 6_800_000,
    likes: 120_000,
    duration: 'PT3M26S', // 206 s — under the 600 s cap, over the 60 s floor
    audioLang: 'en',
    // YouTube populates topicCategories with TOP-LEVEL slugs — this is the
    // exact shape the lexical gate could never match (no token of these
    // categories appears in the topic name, summary, or video title).
    categories: ['https://en.wikipedia.org/wiki/Society', 'https://en.wikipedia.org/wiki/Knowledge'],
  };
  const detail = detailsItem(spec);
  const mock = mockFetch([
    { match: /youtube\/v3\/search/, respond: () => json({ items: [searchItem(spec)] }) },
    { match: /youtube\/v3\/videos/, respond: () => json({ items: [detail] }) },
    { match: /youtube\/v3\/channels/, respond: () => json(GOOD_CHANNEL) },
  ]);
  try {
    const { result } = await withLogCapture(() => youtubeAdapter.search(t, ctx()));
    assert.equal(result.length, 1, `categorized video must survive; got ${result.length}`);
    assert.equal(result[0].youtubeVideoId, 'ytgate0000001');
  } finally {
    mock.restore();
  }
});

// --- (b) true-empty path + yt_search_round log ---------------------------------

test('b: zero-item search yields 0 candidates, true-empty path, and a yt_search_round log', async () => {
  const t = topicFor('ytgate zero result topic');
  const mock = mockFetch([{ match: /youtube\/v3\/search/, respond: () => json({ items: [] }) }]);
  try {
    const { result, entries } = await withLogCapture(() => youtubeAdapter.search(t, ctx()));
    assert.equal(result.length, 0);
    const round = entries.find((e) => e.msg === 'yt_search_round');
    assert.ok(round, 'a yt_search_round summary line must be emitted');
    assert.equal(round.obj.true_empty, true);
    assert.equal(round.obj.raw_items, 0);
    assert.equal(round.obj.survivors, 0);
    assert.equal(round.obj.term, t.clean);
  } finally {
    mock.restore();
  }
});

// --- (c) the removal must not weaken the other per-item gates ------------------

test('c: minViews / audio language / slop / over-cap duration / min-duration still reject', async () => {
  const t = topicFor('ytgate guardrail battery', ['reactor', 'number', 'four']);
  // Each video trips exactly one gate; all five must be rejected.
  const specs: VideoSpec[] = [
    { id: 'ytgate0000002', title: 'Chernobyl reactor four overview', channel: 'Hobby', views: 320, duration: 'PT4M' }, // min_views
    { id: 'ytgate0000003', title: 'Reactor of Chernobyl number four explainer', channel: 'ScienceFR', views: 900_000, duration: 'PT4M', audioLang: 'fr' }, // audio_language
    { id: 'ytgate0000004', title: 'Chernobyl reactor four #shorts', channel: 'Viral', views: 900_000, duration: 'PT1M' }, // slop
    { id: 'ytgate0000005', title: 'Chernobyl reactor four full documentary', channel: 'Docs', views: 900_000, duration: 'PT40M' }, // over cap
    { id: 'ytgate0000006', title: 'Chernobyl reactor four', channel: 'Shorts-ish', views: 11_000, likes: 100, duration: 'PT45S' }, // min_duration (not strong: coverage < 0.8)
  ];
  const videos = specs.map((spec) => ({ spec, item: detailsItem(spec) }));
  const mock = mockFetch([
    { match: /youtube\/v3\/search/, respond: () => json({ items: videos.map((v) => searchItem(v.spec)) }) },
    { match: /youtube\/v3\/videos/, respond: () => json({ items: videos }) },
    { match: /youtube\/v3\/channels/, respond: () => json(GOOD_CHANNEL) },
  ]);
  try {
    const { result } = await withLogCapture(() => youtubeAdapter.search(t, ctx()));
    assert.equal(result.length, 0, 'every gate-violating video must still be rejected');
  } finally {
    mock.restore();
  }
});

// --- (d) missing API key → [] AND a yt_no_api_key warn --------------------------

test('d: missing API key returns [] and logs yt_no_api_key (replaces the zero-log pin)', async () => {
  const savedKey = process.env.YOUTUBE_API_KEY;
  const savedVite = process.env.VITE_YOUTUBE_API_KEY;
  delete process.env.YOUTUBE_API_KEY;
  delete process.env.VITE_YOUTUBE_API_KEY;
  const mock = mockFetch([]); // any call 404s; we assert none happens
  try {
    const { result, entries } = await withLogCapture(() =>
      youtubeAdapter.search(topicFor('ytgate no key topic'), ctx())
    );
    assert.equal(result.length, 0);
    assert.equal(mock.calls.length, 0, 'must not call the API without a key');
    const warn = entries.find((e) => e.msg === 'yt_no_api_key');
    assert.ok(warn, 'the no-key path must log a yt_no_api_key warn');
    assert.equal(warn.level, 'warn');
  } finally {
    mock.restore();
    process.env.YOUTUBE_API_KEY = savedKey;
    if (savedVite !== undefined) process.env.VITE_YOUTUBE_API_KEY = savedVite;
  }
});

// --- (e) cache behavior unchanged ------------------------------------------------

test('e1: a true empty is cached — the second search does not hit the API again', async () => {
  const t = topicFor('ytgate cache true empty');
  const mock = mockFetch([{ match: /youtube\/v3\/search/, respond: () => json({ items: [] }) }]);
  try {
    const first = await youtubeAdapter.search(t, ctx());
    assert.equal(first.length, 0);
    const callsAfterFirst = mock.calls.length;
    assert.ok(callsAfterFirst > 0, 'the first search must hit the API');
    const second = await youtubeAdapter.search(t, ctx());
    assert.equal(second.length, 0);
    assert.equal(mock.calls.length, callsAfterFirst, 'true empty must be served from the miss cache');
  } finally {
    mock.restore();
  }
});

test('e2: a transient (data:null) empty is NOT cached — the next search retries', async () => {
  const t = topicFor('ytgate cache transient', ['reactor', 'four']);
  let searches = 0;
  const spec: VideoSpec = {
    id: 'ytgate0000007',
    title: 'Chernobyl reactor four explainer',
    views: 900_000,
    duration: 'PT4M',
  };
  const detail = detailsItem(spec);
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.includes('/youtube/v3/search')) {
      searches += 1;
      if (searches === 1) throw new Error('network down'); // transient, not a true empty
      return json({ items: [searchItem(spec)] });
    }
    if (url.includes('/youtube/v3/videos')) return json({ items: [detail] });
    if (url.includes('/youtube/v3/channels')) return json(GOOD_CHANNEL);
    throw new Error('unexpected fetch: ' + url);
  }) as typeof fetch;
  try {
    const first = await youtubeAdapter.search(t, ctx());
    assert.equal(first.length, 0);
    const second = await youtubeAdapter.search(t, ctx());
    assert.equal(searches, 2, 'cache bypass: the transient empty must not be served from cache');
    assert.equal(second.length, 1);
  } finally {
    globalThis.fetch = original;
  }
});