/**
 * BUG-2026-12-10T19-30-00Z — per-gate rejection counters in the YouTube adapter.
 *
 * Every candidate the adapter's search drops must be counted by gate, and the
 * counts must surface in the media-resolution trace step's `rejected` array
 * (see runAdapter in server/mediaSources/index.ts). Before this ticket an
 * all-dropped search produced `youtube:empty, candidates: 0` with NO reason
 * detail, so operators could not tell which gate to tune.
 *
 * Pattern follows tests/youtubeQuality.test.ts (globalThis.fetch stub).
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { runAdapter } from '../server/mediaSources/index.js';
import { youtubeAdapter } from '../server/mediaSources/youtube.js';
import { _setVideoJudgeAdapter } from '../server/videoJudge.js';
import type { TopicProfile } from '../server/types.js';

process.env.YOUTUBE_API_KEY = ['yt-gate', 'test', 'fixture', '0123456789'].join('-');
// No license-mode fallback second search in tests: one search.list per test.
process.env.YOUTUBE_LICENSE_MODE = 'embeddable';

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
  /** channelId on the videos.list snippet (R9 channel floor). */
  channelId?: string;
}

function stubYouTube(videos: V[], subscriberCount = '50000') {
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.includes('/youtube/v3/search')) {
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
          },
        })),
      });
    }
    if (url.includes('/youtube/v3/channels')) {
      return json({
        items: [{ statistics: { subscriberCount }, snippet: { publishedAt: '2015-01-01T00:00:00Z' } }],
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
  return { restore: () => { globalThis.fetch = origFetch; } };
}

/** A 3-token topic; fixtures include all three tokens so name coverage is 1.0.
 *  `clean` carries the test name: the adapter's per-topic result cache keys on
 *  it, and every test must get its own cache entry. */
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

/** Run one adapter search THROUGH runAdapter and return its trace step. */
async function runStep(title: string, videos: V[], subscriberCount?: string) {
  const stub = stubYouTube(videos, subscriberCount);
  try {
    const { step } = await runAdapter(youtubeAdapter, topic(title), ctx(), 15_000);
    return step;
  } finally {
    stub.restore();
  }
}

/** rejected entries keyed by gate id (the counter entries use id = gate name). */
function byGate(step: { rejected: { reason: string; id: string; count?: number }[] }) {
  return Object.fromEntries(step.rejected.map((r) => [r.id, r]));
}

// --- The all-dropped case: every gate must be attributable -------------------

test('trace step: each per-item gate reports its own count (the all-dropped diagnosis case)', async () => {
  const step = await runStep('gate attribution topic', [
    // Distinct channels: same-channel results sharing a 3-word title prefix
    // would trip the D2 farm gate before the per-item gates are reached.
    { id: 'lowview', title: 'zephyrmine quartzport lanternhill deep dive', channel: 'Chan A', views: 9_999 },
    { id: 'shorts', title: 'zephyrmine quartzport lanternhill #shorts', channel: 'Chan B' },
    { id: 'tiny', title: 'zephyrmine quartzport lanternhill micro clip', channel: 'Chan C', duration: 'PT20S' },
    { id: 'good', title: 'zephyrmine quartzport lanternhill lecture', channel: 'Chan D' },
  ]);
  assert.equal(step.candidates, 1);
  const gates = byGate(step);
  assert.equal(gates.min_views?.count, 1, 'min_views count');
  assert.equal(gates.min_views?.reason, 'min_views');
  assert.equal(gates.slop?.count, 1, 'slop count');
  assert.equal(gates.min_duration?.count, 1, 'min_duration count');
  assert.equal(gates.min_duration?.reason, 'duration');
});

test('trace step: blocked ids are counted under blocked_id', async () => {
  const prev = process.env.YOUTUBE_BLOCKED_IDS;
  process.env.YOUTUBE_BLOCKED_IDS = 'blockedvid1,blockedvid2';
  try {
    const step = await runStep('blocked ids topic', [
      { id: 'blockedvid1', title: 'zephyrmine quartzport lanternhill one', channel: 'Chan A' },
      { id: 'blockedvid2', title: 'zephyrmine quartzport lanternhill two', channel: 'Chan B' },
      { id: 'keeper', title: 'zephyrmine quartzport lanternhill three', channel: 'Chan C' },
    ]);
    const gates = byGate(step);
    assert.equal(gates.blocked_id?.count, 2, 'both blocked ids counted');
    assert.equal(gates.blocked_id?.reason, 'blocked');
    assert.equal(step.candidates, 1);
  } finally {
    if (prev === undefined) delete process.env.YOUTUBE_BLOCKED_IDS;
    else process.env.YOUTUBE_BLOCKED_IDS = prev;
  }
});

test('trace step: a content farm drops all three of its results, counted together', async () => {
  const step = await runStep('farm counted topic', [
    { id: 'f1', title: 'Daily Facts Roundup Part 1 zephyrmine quartzport lanternhill', channel: 'Daily Farm' },
    { id: 'f2', title: 'Daily Facts Roundup Part 2 zephyrmine quartzport lanternhill', channel: 'Daily Farm' },
    { id: 'f3', title: 'Daily Facts Roundup Part 3 zephyrmine quartzport lanternhill', channel: 'Daily Farm' },
    { id: 'kept', title: 'zephyrmine quartzport lanternhill weekly digest', channel: 'Uni Lectures' },
  ]);
  const gates = byGate(step);
  assert.equal(gates.farm_channel?.count, 3);
  assert.equal(step.candidates, 1);
});

test('trace step: channel-floor drops are counted (R9)', async () => {
  // Two same-channel results (below the farm threshold), channel below the
  // subscriber floor → the floor drops both; the counter must say so.
  const step = await runStep(
    'channel floor counted',
    [
      { id: 'c1', title: 'zephyrmine quartzport lanternhill one', channel: 'Small' },
      { id: 'c2', title: 'quartzport lanternhill zephyrmine two', channel: 'Small' },
    ],
    '500'
  );
  const gates = byGate(step);
  assert.equal(gates.channel_floor?.count, 2);
  assert.equal(gates.channel_floor?.reason, 'channel_floor');
  assert.equal(step.candidates, 0);
  assert.equal(step.status, 'empty');
});

test('trace step: judge drops are counted (R10)', async () => withGeminiKey(async () => {
  _setVideoJudgeAdapter({
    async generateJson() {
      return JSON.stringify({ verdicts: [{ index: 0, relevant: false, rejectReason: 'off-topic' }] });
    },
  });
  try {
    const step = await runStep('judge counted', [
      { id: 'j1', title: 'zephyrmine quartzport lanternhill one', channel: 'J' },
      { id: 'j2', title: 'zephyrmine quartzport lanternhill two', channel: 'J' },
    ]);
    const gates = byGate(step);
    assert.equal(gates.judge?.count, 1);
    assert.equal(gates.judge?.reason, 'judge');
    assert.equal(step.candidates, 1);
  } finally {
    _setVideoJudgeAdapter(null);
  }
}));

// --- The hit path must not invent rejections ---------------------------------

test('trace step: a clean hit reports no rejections; search() still returns a plain array', async () => {
  const step = await runStep('clean hit topic', [
    { id: 'ok1', title: 'zephyrmine quartzport lanternhill lecture' },
  ]);
  assert.equal(step.status, 'hit');
  assert.equal(step.candidates, 1);
  assert.deepEqual(step.rejected, [], 'no gate fired — no rejection entries');

  // Back-compat: the plain search() entry point keeps returning MediaCandidate[].
  const stub = stubYouTube([{ id: 'ok2', title: 'zephyrmine quartzport lanternhill talk' }]);
  try {
    const out = await youtubeAdapter.search(topic('plain array topic'), ctx());
    assert.ok(Array.isArray(out), 'search() must keep returning an array');
    assert.equal(out.length, 1);
  } finally {
    stub.restore();
  }
});

// --- Judge seam (same pattern as tests/youtubeQuality.test.ts) ---------------

function withGeminiKey<T>(fn: () => Promise<T>): Promise<T> {
  const prev = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'yt-gate…test';
  return fn().finally(() => {
    if (prev === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prev;
  });
}