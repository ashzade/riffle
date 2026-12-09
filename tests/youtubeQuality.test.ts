/**
 * e11s03 — YouTube quality heuristics + Gemini video judge (R8-R10).
 * specs/epics/e11-media-video-policy/e11s03-youtube-quality.md
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { youtubeAdapter } from '../server/mediaSources/youtube.js';
import type { TopicProfile } from '../server/types.js';

process.env.YOUTUBE_API_KEY = ['e11s03', 'test', 'fixture', '0123456789'].join('-');
// No license-mode fallback second search in tests: one search.list per test.
process.env.YOUTUBE_LICENSE_MODE = 'embeddable';
// Deterministic judge no-op for adapter-level tests (pinned behavior in task 6).
process.env.MEDIA_FLAG_VIDEO_JUDGE = 'false';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

/** One YouTube search result, as the fixtures feed it to both API calls. */
interface V {
  id: string;
  title: string;
  desc?: string;
  channel?: string;
  views?: number;
  /** ISO-8601 duration on contentDetails; default 4 minutes (passes R1 + minDur). */
  duration?: string;
  /** defaultAudioLanguage — ONLY on the videos.list snippet (critic B2: the field
   *  is documented on the videos.list Snippet resource, not search.list). */
  audioLang?: string;
  /** topicDetails.topicCategories on the videos.list snippet (R9). */
  topicCategories?: string[];
  /** channelId on the videos.list snippet (R9 channel floor). */
  channelId?: string;
}

type ChannelResponse = { status?: number; body?: unknown } | { items: unknown[] };

function stubYouTube(
  videos: V[],
  channelResponse?: ChannelResponse,
  opts?: { ccEmpty?: boolean }
) {
  const origFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('/youtube/v3/search')) {
      if (opts?.ccEmpty && url.includes('creativeCommon')) return json({ items: [] });
      // search.list snippet: title/description/channel only — NO audio language (B2).
      return json({
        items: videos.map((v) => ({
          id: { videoId: v.id },
          snippet: {
            title: v.title,
            description: v.desc ?? '',
            channelTitle: v.channel ?? 'Edu Channel',
            thumbnails: { high: { url: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg` } },
          },
        })),
      });
    }
    if (url.includes('/youtube/v3/videos')) {
      return json({
        items: videos.map((v) => ({
          id: v.id,
          contentDetails: { duration: v.duration ?? 'PT4M' },
          statistics: { viewCount: String(v.views ?? 50_000), likeCount: '500' },
          snippet: {
            title: v.title,
            description: v.desc ?? '',
            channelTitle: v.channel ?? 'Edu Channel',
            channelId: v.channelId ?? 'chan-1',
            ...(v.audioLang !== undefined ? { defaultAudioLanguage: v.audioLang } : {}),
          },
          // topicDetails is an ITEM-level sibling of snippet on videos.list.
          ...(v.topicCategories ? { topicDetails: { topicCategories: v.topicCategories } } : {}),
        })),
      });
    }
    if (url.includes('/youtube/v3/channels')) {
      if (!channelResponse) return json({ items: [{ statistics: { subscriberCount: '50000' }, snippet: { publishedAt: '2015-01-01T00:00:00Z' } }] });
      const status = 'status' in channelResponse ? channelResponse.status ?? 200 : 200;
      const body = 'body' in channelResponse ? channelResponse.body : channelResponse;
      return new Response(JSON.stringify(body), { status });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = origFetch;
    },
  };
}

/** A 3-token topic; fixtures include all three tokens so name coverage is 1.0.
 *  `clean` carries the test name: the adapter's per-topic result cache keys on
 *  it, and every test must get its own cache entry (B1-adjacent trap). */
const TOKENS = ['zephyrmine', 'quartzport', 'lanternhill'];

function topic(title: string): TopicProfile {
  return {
    title,
    category: '',
    clean: `${TOKENS.join(' ')} (${title})`,
    tokens: TOKENS,
    aliases: [],
  };
}

function ctx() {
  return { signal: new AbortController().signal, rungsLeft: 1, mode: 'ingest' as const };
}

/** Run one adapter search over the given fixtures; returns candidate video ids. */
async function searchIds(title: string, videos: V[], channelResponse?: ChannelResponse, opts?: { ccEmpty?: boolean }) {
  const stub = stubYouTube(videos, channelResponse, opts);
  try {
    const out = await youtubeAdapter.search(topic(title), ctx());
    return { ids: out.map((c) => c.youtubeVideoId), channelCalls: stub.calls.filter((u) => u.includes('/youtube/v3/channels')).length };
  } finally {
    stub.restore();
  }
}

const goodChannel = { items: [{ statistics: { subscriberCount: '50000' }, snippet: { publishedAt: '2015-01-01T00:00:00Z' } }] };

// --- R8: the dead YOUTUBE_MIN_VIEWS knob now bites ---------------------------

test('R8: videos below YOUTUBE_MIN_VIEWS (9999) reject; the boundary (10000) passes', async () => {
  const { ids } = await searchIds('minviews boundary topic', [
    { id: 'lowview', title: 'zephyrmine quartzport lanternhill deep dive', views: 9_999 },
    { id: 'atfloor', title: 'zephyrmine quartzport lanternhill field guide', views: 10_000 },
  ]);
  assert.deepEqual(ids, ['atfloor']);
});

// --- R8: defaultAudioLanguage gate (D4 + critic B2) --------------------------

test('R8: non-en defaultAudioLanguage rejects; en passes; absent passes (read from videos.list snippet)', async () => {
  // Prefixes deliberately differ: three same-channel results sharing a 3-word
  // prefix would trip the D2 farm gate before the audio gate is reached.
  const { ids } = await searchIds('audio language topic', [
    { id: 'spanish', title: 'zephyrmine quartzport lanternhill documental', audioLang: 'es' },
    { id: 'english', title: 'lanternhill overview of zephyrmine quartzport', audioLang: 'en' },
    { id: 'unlabeled', title: 'quartzport lanternhill zephyrmine primer' },
  ]);
  assert.deepEqual(ids.sort(), ['english', 'unlabeled']);
});

// --- R8: AI-slop / clickbait regexes (one positive + one negative each) ------

test('R8: #shorts tag rejects; a #short-prefixed word does not', async () => {
  const { ids } = await searchIds('shorts tag topic', [
    { id: 'tagged', title: 'zephyrmine quartzport lanternhill #shorts' },
    { id: 'clean', title: 'zephyrmine quartzport lanternhill #shortwave radio' },
  ]);
  assert.deepEqual(ids, ['clean']);
});

test('R8: majority-ALL-CAPS title rejects; a couple of capitalized words does not', async () => {
  const { ids } = await searchIds('caps topic', [
    { id: 'caps', title: 'ZEPHYRMINE QUARTZPORT LANTERNHILL IS INSANE' },
    { id: 'normal', title: 'NASA Apollo 11 zephyrmine quartzport lanternhill' },
  ]);
  assert.deepEqual(ids, ['normal']);
});

test('R8: "you won\'t believe" clickbait rejects in title or description', async () => {
  const { ids } = await searchIds('believe topic', [
    { id: 'clickbait', title: 'zephyrmine quartzport lanternhill', desc: "you won't believe what we found" },
    { id: 'plain', title: 'zephyrmine quartzport lanternhill findings' },
  ]);
  assert.deepEqual(ids, ['plain']);
});

test('R8: "gone <word>" clickbait pattern rejects; plain prose does not', async () => {
  const { ids } = await searchIds('gone topic', [
    { id: 'clickbait', title: 'zephyrmine quartzport lanternhill', desc: 'the empire is gone forever' },
    { id: 'plain', title: 'zephyrmine quartzport lanternhill rise and fall' },
  ]);
  assert.deepEqual(ids, ['plain']);
});

test('R8: link-farm description (>= 5 URLs) rejects; two URLs pass', async () => {
  const farm = 'https://a.example https://b.example https://c.example https://d.example https://e.example';
  const { ids } = await searchIds('linkfarm topic', [
    { id: 'farm', title: 'zephyrmine quartzport lanternhill', desc: farm },
    { id: 'sane', title: 'zephyrmine quartzport lanternhill', desc: 'https://a.example https://b.example' },
  ]);
  assert.deepEqual(ids, ['sane']);
});

test('R8: repeated emoji burst rejects; two emoji pass', async () => {
  const { ids } = await searchIds('emoji topic', [
    { id: 'burst', title: 'zephyrmine quartzport lanternhill 🔥🔥🔥🔥' },
    { id: 'few', title: 'zephyrmine quartzport lanternhill 🔥🔥' },
  ]);
  assert.deepEqual(ids, ['few']);
});

// --- R8: content-farm channel signal (D2) ------------------------------------

test('R8 (D2): same channel in >= 3 results with a shared 3-word title prefix rejects the whole channel', async () => {
  const { ids } = await searchIds('farm channel topic', [
    { id: 'farm1', title: 'Daily Facts Roundup Part 1 zephyrmine quartzport lanternhill', channel: 'Daily Farm' },
    { id: 'farm2', title: 'Daily Facts Roundup Part 2 zephyrmine quartzport lanternhill', channel: 'Daily Farm' },
    { id: 'farm3', title: 'zephyrmine quartzport lanternhill weekly digest', channel: 'Daily Farm' },
    { id: 'kept', title: 'zephyrmine quartzport lanternhill lecture', channel: 'Uni Lectures' },
  ]);
  assert.deepEqual(ids, ['kept']);
});

test('R8 (D2): same channel twice (below threshold) is NOT a farm', async () => {
  const { ids } = await searchIds('two-video channel topic', [
    { id: 'a', title: 'Daily Facts Roundup Part 1 zephyrmine quartzport lanternhill', channel: 'Daily Farm' },
    { id: 'b', title: 'Daily Facts Roundup Part 2 zephyrmine quartzport lanternhill', channel: 'Daily Farm' },
  ]);
  assert.deepEqual(ids.sort(), ['a', 'b']);
});

test('R8 (D2): three results from one channel WITHOUT a shared prefix are NOT a farm', async () => {
  const { ids } = await searchIds('no-prefix channel topic', [
    { id: 'a', title: 'zephyrmine quartzport lanternhill one', channel: 'Trio' },
    { id: 'b', title: 'quartzport lanternhill zephyrmine two', channel: 'Trio' },
    { id: 'c', title: 'lanternhill zephyrmine quartzport three', channel: 'Trio' },
  ]);
  assert.deepEqual(ids.sort(), ['a', 'b', 'c']);
});
// --- R9: topicDetails overlap + channel identity floor ----------------------

test('R9: topicCategories zero overlap rejects; overlap keeps; absent passes', async () => {
  const { ids } = await searchIds('topic overlap', [
    { id: 'offtopic', title: 'zephyrmine quartzport lanternhill doc', channel: 'Chan A', topicCategories: ['Basketball'] },
    { id: 'ontopic', title: 'lanternhill doc about zephyrmine quartzport', channel: 'Chan B', topicCategories: ['Zephyrmine hobby'] },
    { id: 'notopic', title: 'quartzport lanternhill zephyrmine notes', channel: 'Chan C' },
  ]);
  assert.deepEqual(ids.sort(), ['notopic', 'ontopic']);
});

test('R9 (D1): below-floor subscriberCount rejects the channel; a good channel keeps', async () => {
  const bad = await searchIds(
    'low subs channel',
    [
      { id: 'a1', title: 'zephyrmine quartzport lanternhill one', channel: 'Low' },
      { id: 'a2', title: 'quartzport lanternhill zephyrmine two', channel: 'Low' },
    ],
    { items: [{ statistics: { subscriberCount: '500' }, snippet: { publishedAt: '2015-01-01T00:00:00Z' } }] }
  );
  assert.deepEqual(bad.ids, []);
  const good = await searchIds('good subs channel', [
    { id: 'g1', title: 'zephyrmine quartzport lanternhill one', channel: 'Big' },
    { id: 'g2', title: 'quartzport lanternhill zephyrmine two', channel: 'Big' },
  ], { items: [{ subscriberCount: '50000', publishedAt: '2015-01-01T00:00:00Z' }] });
  assert.deepEqual(good.ids.sort(), ['g1', 'g2']);
});

test('R9 (D1): channel younger than 90 days rejects; older keeps', async () => {
  const young = new Date(Date.now() - 30 * 864e5).toISOString();
  const youngRes = await searchIds(
    'young channel',
    [
      { id: 'y1', title: 'zephyrmine quartzport lanternhill one', channel: 'New' },
      { id: 'y2', title: 'zephyrmine quartzport lanternhill two extra', channel: 'New' },
    ],
    { items: [{ statistics: { subscriberCount: '9000' }, snippet: { publishedAt: young } }] }
  );
  assert.deepEqual(youngRes.ids, []);
  const oldRes = await searchIds(
    'old channel',
    [
      { id: 'o1', title: 'zephyrmine quartzport lanternhill one', channel: 'Old' },
      { id: 'o2', title: 'zephyrmine quartzport lanternhill two extra', channel: 'Old' },
    ],
    goodChannel
  );
  assert.deepEqual(oldRes.ids.sort(), ['o1', 'o2']);
});

test('R9: channel checks fail open — API error and hidden subscriber count keep candidates', async () => {
  const videos: V[] = [
    { id: 'f1', title: 'zephyrmine quartzport lanternhill one', channel: 'F' },
    { id: 'f2', title: 'quartzport lanternhill zephyrmine two', channel: 'F' },
  ];
  const err = await searchIds('channel api error', videos, { status: 403, body: { error: { message: 'quota' } } });
  assert.deepEqual(err.ids.sort(), ['f1', 'f2']);
  const hidden = await searchIds('hidden subs', videos, { items: [{}] });
  assert.deepEqual(hidden.ids.sort(), ['f1', 'f2']);
});

test('R9: exactly one channels.list call per search; the cc→embeddable fallback must not double it', async () => {
  const one = await searchIds('single call', [
    { id: 's1', title: 'zephyrmine quartzport lanternhill one', channel: 'S' },
  ]);
  assert.equal(one.channelCalls, 1);
  assert.deepEqual(one.ids, ['s1']);

  // cc search true-empty → embeddable fallback search runs; the channel
  // floor (below-floor channel) then rejects — still exactly ONE channels call.
  const prev = process.env.YOUTUBE_LICENSE_MODE;
  process.env.YOUTUBE_LICENSE_MODE = 'cc_only';
  try {
    const fb = await searchIds(
      'fallback single call',
      [{ id: 'fb1', title: 'zephyrmine quartzport lanternhill one', channel: 'S' }],
      { items: [{ statistics: { subscriberCount: '10' }, snippet: { publishedAt: '2015-01-01T00:00:00Z' } }] },
      { ccEmpty: true }
    );
    assert.equal(fb.channelCalls, 1);
    assert.deepEqual(fb.ids, []);
  } finally {
    process.env.YOUTUBE_LICENSE_MODE = prev;
  }
});
