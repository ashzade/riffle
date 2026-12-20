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
// Judge posture for adapter-level tests: no GEMINI_API_KEY at module scope,
// so judgeVideoCandidates keep-alls via 'no_key' without any network call.
// Judge tests set the key themselves via withGeminiKey().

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
// --- R9: topicDetails (gate removed, BUG-2026-12-10T16-35-00Z) + channel identity floor ------

test('R9: topicCategories never reject (lexical overlap gate removed); absent passes', async () => {
  // BUG-2026-12-10T16-35-00Z: YouTube populates topicCategories with
  // top-level Wikipedia slugs that can never lexically match a specific
  // topic, so the overlap gate rejected 100% of categorized videos.
  // Categories are now ignored by the adapter — everything else still gates.
  const { ids } = await searchIds('topic overlap', [
    { id: 'offtopic', title: 'zephyrmine quartzport lanternhill doc', channel: 'Chan A', topicCategories: ['Basketball'] },
    { id: 'ontopic', title: 'lanternhill doc about zephyrmine quartzport', channel: 'Chan B', topicCategories: ['Zephyrmine hobby'] },
    { id: 'notopic', title: 'quartzport lanternhill zephyrmine notes', channel: 'Chan C' },
  ]);
  assert.deepEqual(ids.sort(), ['notopic', 'offtopic', 'ontopic']);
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

test('R9: exactly one channels.list call per search (including when YOUTUBE_LICENSE_MODE=cc_only is set)', async () => {
  const one = await searchIds('single call', [
    { id: 's1', title: 'zephyrmine quartzport lanternhill one', channel: 'S' },
  ]);
  assert.equal(one.channelCalls, 1);
  assert.deepEqual(one.ids, ['s1']);

  // Even with legacy YOUTUBE_LICENSE_MODE=cc_only set, CC filtering is
  // removed so one embeddable search runs and the channel floor rejects once.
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

// --- R10: Gemini video judge (task 5) ---------------------------------------
//
// The key gate applies even with an injected adapter, so verdict tests wrap
// their bodies in withGeminiKey(); adapter-level R8/R9 tests above run with
// NO key, which pins the judge's no-key keep-all fallback (verification §2).

function withGeminiKey<T>(fn: () => Promise<T>): Promise<T> {
  const prev = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'e11s0…key';
  return fn().finally(() => {
    if (prev === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prev;
  });
}

import {
  judgeVideoCandidates,
  _setVideoJudgeAdapter,
} from '../server/videoJudge.js';
const _setJudge = _setVideoJudgeAdapter;
import { _setAiCurationCooldownUntilMs, isAiCurationInCooldown } from '../server/aiCurator.js';

interface JC { title: string; description?: string; _ytScore: number }

function jc(n: number): JC {
  return { title: `video ${n}`, description: `desc ${n}`, _ytScore: 10 - n };
}

/** Adapter returning canned JSON; records the prompts it saw. */
function fakeAdapter(responses: Array<string | Error>) {
  const prompts: string[] = [];
  let i = 0;
  const adapter = {
    async generateJson(params: { prompt: string }) {
      prompts.push(params.prompt);
      const r = responses[Math.min(i, responses.length - 1)];
      i += 1;
      if (r instanceof Error) throw r;
      return r;
    },
  };
  return { adapter, prompts, calls: () => i };
}

const verdicts = (vs: unknown[]) => JSON.stringify({ verdicts: vs });

test('R10: relevant=false drops; relevant=true keeps; productionQuality never gates (D3)', () => withGeminiKey(async () => {
  const f = fakeAdapter([verdicts([
    { index: 0, relevant: false, rejectReason: 'off-topic' },
    { index: 1, relevant: true, likelyAiGenerated: false, productionQuality: 2 },
  ])]);
  const out = await judgeVideoCandidates([jc(1), jc(2)], { adapter: f.adapter });
  assert.equal(out.fallbackReason, undefined);
  assert.deepEqual(out.candidates.map((c) => c.title), ['video 2']);
}));

test('R10 (D3): likelyAiGenerated=true drops even when relevant', () => withGeminiKey(async () => {
  const f = fakeAdapter([verdicts([
    { index: 0, relevant: true, likelyAiGenerated: true },
    { index: 1, relevant: true, likelyAiGenerated: false },
  ])]);
  const out = await judgeVideoCandidates([jc(1), jc(2)], { adapter: f.adapter });
  assert.deepEqual(out.candidates.map((c) => c.title), ['video 2']);
}));

test('R10: missing or out-of-window verdicts keep the candidate', () => withGeminiKey(async () => {
  const f = fakeAdapter([verdicts([
    { index: 9, relevant: false }, // outside the judged window — ignored
  ])]);
  const out = await judgeVideoCandidates([jc(1), jc(2), jc(3)], { adapter: f.adapter });
  assert.deepEqual(out.candidates.map((c) => c.title), ['video 1', 'video 2', 'video 3']);
}));

test('R10: only the top-5 window is judged (K=5)', () => withGeminiKey(async () => {
  const cands = [1, 2, 3, 4, 5, 6, 7].map(jc);
  const f = fakeAdapter([verdicts([])]);
  const out = await judgeVideoCandidates(cands, { adapter: f.adapter });
  assert.equal(f.calls(), 1);
  assert.ok(f.prompts[0].includes('video 5'));
  assert.ok(!f.prompts[0].includes('video 6'));
  assert.deepEqual(out.candidates, cands); // empty verdicts keep all
}));

test('R10: fallback keep-all on invalid JSON, flag off, no key, cooldown', () => withGeminiKey(async () => {
  const cands = [jc(1), jc(2)];

  const bad = fakeAdapter(['this is not json']);
  const r1 = await judgeVideoCandidates(cands, { adapter: bad.adapter });
  assert.equal(r1.fallbackReason, 'invalid_json');
  assert.deepEqual(r1.candidates, cands);

  const off = fakeAdapter([verdicts([])]);
  process.env.MEDIA_FLAG_VIDEO_JUDGE = 'false';
  try {
    const r2 = await judgeVideoCandidates(cands, { adapter: off.adapter });
    assert.equal(r2.fallbackReason, 'flag_off');
    assert.equal(off.calls(), 0);
  } finally {
    delete process.env.MEDIA_FLAG_VIDEO_JUDGE;
  }

  // The no-key and cooldown postures are Gemini-path behaviors: a configured
  // local LLM (AI_CURATION_LOCAL_URL) takes precedence and would skip both
  // early returns. Clear it for this block (and restore it after) so the
  // assertions are deterministic regardless of the host's AI-curation config.
  const prevLocalUrl = process.env.AI_CURATION_LOCAL_URL;
  delete process.env.AI_CURATION_LOCAL_URL;
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const nokey = fakeAdapter([verdicts([])]);
    const r3 = await judgeVideoCandidates(cands, { adapter: nokey.adapter });
    assert.equal(r3.fallbackReason, 'no_key');
    assert.equal(nokey.calls(), 0);
  } finally {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
  }

  _setAiCurationCooldownUntilMs(Date.now() + 60_000);
  try {
    const cool = fakeAdapter([verdicts([])]);
    const r4 = await judgeVideoCandidates(cands, { adapter: cool.adapter });
    assert.equal(r4.fallbackReason, 'cooldown');
    assert.equal(cool.calls(), 0);
    assert.ok(isAiCurationInCooldown());
  } finally {
    _setAiCurationCooldownUntilMs(0);
    if (prevLocalUrl !== undefined) process.env.AI_CURATION_LOCAL_URL = prevLocalUrl;
  }
}));

test('R10: bounded retries on retryable errors, then keep-all; success after retry wins', () => withGeminiKey(async () => {
  const cands = [jc(1)];
  const always = fakeAdapter([new Error('503 service unavailable')]);
  const r1 = await judgeVideoCandidates(cands, { adapter: always.adapter, maxRetries: 2, backoffMs: 1 });
  assert.equal(always.calls(), 3); // 1 + 2 retries
  assert.deepEqual(r1.candidates, cands);

  const flaky = fakeAdapter([new Error('503 service unavailable'), verdicts([{ index: 0, relevant: false }])]);
  const r2 = await judgeVideoCandidates([jc(1), jc(2)], { adapter: flaky.adapter, maxRetries: 2, backoffMs: 1 });
  assert.equal(flaky.calls(), 2);
  assert.deepEqual(r2.candidates.map((c) => c.title), ['video 2']);
}));

test('R10 (D5): a 429 opens the SHARED aiCurator cooldown and keeps all', () => withGeminiKey(async () => {
  // D5's shared cooldown is a Gemini-path behavior: a configured local LLM
  // (AI_CURATION_LOCAL_URL) takes precedence and would skip opening it. Clear
  // it for this test (and restore it after) so the assertion is deterministic
  // regardless of the host's AI-curation config.
  const prevLocalUrl = process.env.AI_CURATION_LOCAL_URL;
  delete process.env.AI_CURATION_LOCAL_URL;
  try {
    const f = fakeAdapter([new Error('429 rate limit exhausted')]);
    const out = await judgeVideoCandidates([jc(1)], { adapter: f.adapter, maxRetries: 0 });
    assert.equal(out.fallbackReason, 'quota');
    assert.deepEqual(out.candidates.map((c) => c.title), ['video 1']);
    assert.ok(isAiCurationInCooldown(), 'shared cooldown must be open');
  } finally {
    _setAiCurationCooldownUntilMs(0);
    if (prevLocalUrl !== undefined) process.env.AI_CURATION_LOCAL_URL = prevLocalUrl;
  }
}));

test('R10: judge never throws — adapter that rejects synchronously still keeps all', () => withGeminiKey(async () => {
  const adapter = {
    async generateJson() {
      throw new Error('boom');
    },
  };
  const out = await judgeVideoCandidates([jc(1)], { adapter, maxRetries: 0 });
  assert.deepEqual(out.candidates.map((c) => c.title), ['video 1']);
  assert.ok(out.fallbackReason);
}));

// --- R10 wiring + D6 cache hygiene (task 6) ----------------------------------

test('wiring: judge drops run through youtubeAdapter.search (injected adapter, one call per search)', () =>
  withGeminiKey(async () => {
    let calls = 0;
    _setJudge({
      async generateJson() {
        calls += 1;
        return verdicts([{ index: 0, relevant: false, rejectReason: 'off-topic' }]);
      },
    });
    try {
      const { ids } = await searchIds('judge wiring', [
        { id: 'w1', title: 'zephyrmine quartzport lanternhill one', channel: 'W' },
        { id: 'w2', title: 'quartzport lanternhill zephyrmine two', channel: 'W' },
      ]);
      assert.deepEqual(ids, ['w2']);
      assert.equal(calls, 1); // D6: one judge call per search
    } finally {
      _setJudge(null);
    }
  }));

test('wiring: no GEMINI_API_KEY — the hunt still returns candidates (judge keep-all)', async () => {
  const prev = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const { ids } = await searchIds('no key wiring', [
      { id: 'nk1', title: 'zephyrmine quartzport lanternhill one', channel: 'W' },
    ]);
    assert.deepEqual(ids, ['nk1']);
  } finally {
    if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
  }
});

test('D6: a transient search failure is NOT cached — the next search retries', async () => {
  const orig = globalThis.fetch;
  let searches = 0;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.includes('/youtube/v3/search')) {
      searches += 1;
      if (searches === 1) throw new Error('network down'); // transient, not a true empty
      return json({
        items: [{
          id: { videoId: 'tc1' },
          snippet: {
            title: 'zephyrmine quartzport lanternhill one',
            description: '',
            channelTitle: 'W',
            thumbnails: { high: { url: 'https://i.ytimg.com/vi/tc1/hqdefault.jpg' } },
          },
        }],
      });
    }
    if (url.includes('/youtube/v3/videos')) {
      return json({
        items: [{
          id: 'tc1',
          contentDetails: { duration: 'PT4M' },
          statistics: { viewCount: '50000', likeCount: '500' },
          snippet: { title: 'zephyrmine quartzport lanternhill one', description: '', channelTitle: 'W', channelId: 'c1' },
        }],
      });
    }
    if (url.includes('/youtube/v3/channels')) {
      return json({ items: [{ statistics: { subscriberCount: '50000' }, snippet: { publishedAt: '2015-01-01T00:00:00Z' } }] });
    }
    throw new Error('unexpected fetch: ' + url);
  }) as typeof fetch;
  try {
    const t = topic('transient cache topic');
    const c = ctx();
    const first = await youtubeAdapter.search(t, c);
    assert.equal(first.length, 0);
    const second = await youtubeAdapter.search(t, c);
    assert.equal(searches, 2, 'cache bypass: the transient empty must not be served from cache');
    assert.equal(second.length, 1);
  } finally {
    globalThis.fetch = orig;
  }
});
