/**
 * YouTube status gates (t_8005c6a8) — embeddable + region-restriction.
 *
 * The search request already sends `videoEmbeddable=true` in the primary
 * search, but the embeddable FALLBACK search runs without it and status can
 * change between search and detail. The detail pass must therefore gate on
 * `status` (videos.list part=status):
 *
 *   - `status.embeddable === false` -> gate `embeddable` (reason `embeddable`).
 *     Data API v3 has NO age-restricted flag; embeddable=false is the
 *     documented proxy for "cannot be shown". Fail-OPEN on absent status (D4).
 *   - `status.regionRestriction` present in ANY shape (allowed-region or
 *     blacklist) -> gate `region_restricted` (reason `region_restricted`).
 *     A region-blocked video is a dead embed for readers outside the region.
 *
 * Pattern mirrors tests/youtubeGateRejections.test.ts: same stubbed fetch,
 * same per-gate counter assertions on the trace step, plus the yt_search_round
 * funnel counters from tests/youtubeIntroVideoGate.test.ts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { runAdapter } from '../server/mediaSources/index.js';
import { youtubeAdapter } from '../server/mediaSources/youtube.js';
import type { TopicProfile } from '../server/types.js';

process.env.YOUTUBE_API_KEY = ['yt-status', 'gate', 'fixture', '0123456789'].join('-');
// No license-mode fallback second search: one search.list per test.
process.env.YOUTUBE_LICENSE_MODE = 'embeddable';

const { logger } = await import('../server/logger.js');

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

interface V {
  id: string;
  title: string;
  channel?: string;
  views?: number;
  duration?: string;
  /** videos.list status object; undefined is omitted from the fixture. */
  status?: unknown;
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
            channelTitle: v.channel ?? 'Edu Channel',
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
          status: v.status,
          snippet: {
            title: v.title,
            channelTitle: v.channel ?? 'Edu Channel',
            channelId: 'chan-1',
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
 *  The title carries the test name: the per-topic result cache keys on it. */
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

async function runStep(title: string, videos: V[], subscriberCount?: string) {
  const stub = stubYouTube(videos, subscriberCount);
  try {
    const { step } = await runAdapter(youtubeAdapter, topic(title), ctx(), 15_000);
    return step;
  } finally {
    stub.restore();
  }
}

function byGate(step: { rejected: { reason: string; id: string; count?: number }[] }) {
  return Object.fromEntries(step.rejected.map((r) => [r.id, r]));
}

// --- The gates ----------------------------------------------------------------

test('status.embeddable === false is rejected under gate `embeddable`', async () => {
  const step = await runStep('embeddable false topic', [
    { id: 'noembed1', title: 'zephyrmine quartzport lanternhill deep dive', channel: 'Chan A', status: { embeddable: false } },
    { id: 'fine00001', title: 'zephyrmine quartzport lanternhill lecture', channel: 'Chan B' },
  ]);
  assert.equal(step.candidates, 1);
  const gates = byGate(step);
  assert.equal(gates.embeddable?.count, 1);
  assert.equal(gates.embeddable?.reason, 'embeddable');
});

test('an allowed-region restriction is rejected under gate `region_restricted`', async () => {
  const step = await runStep('allowed region topic', [
    {
      id: 'regallow1', title: 'zephyrmine quartzport lanternhill deep dive', channel: 'Chan A',
      status: { embeddable: true, regionRestriction: { allowedRegion: ['US'] } },
    },
    { id: 'fine00002', title: 'zephyrmine quartzport lanternhill lecture', channel: 'Chan B' },
  ]);
  assert.equal(step.candidates, 1);
  const gates = byGate(step);
  assert.equal(gates.region_restricted?.count, 1);
  assert.equal(gates.region_restricted?.reason, 'region_restricted');
});

test('a blacklisted-region restriction is rejected under gate `region_restricted`', async () => {
  const step = await runStep('blocked region topic', [
    {
      id: 'regblock1', title: 'zephyrmine quartzport lanternhill deep dive', channel: 'Chan A',
      status: { embeddable: true, regionRestriction: { blockedRegion: ['CN', 'RU'] } },
    },
    { id: 'fine00003', title: 'zephyrmine quartzport lanternhill lecture', channel: 'Chan B' },
  ]);
  assert.equal(step.candidates, 1);
  const gates = byGate(step);
  assert.equal(gates.region_restricted?.count, 1);
  assert.equal(gates.region_restricted?.reason, 'region_restricted');
});

// --- No behaviour change for the healthy paths ---------------------------------

test('a clean status (embeddable, no restriction) passes untouched', async () => {
  const step = await runStep('clean status topic', [
    { id: 'clean0001', title: 'zephyrmine quartzport lanternhill lecture', channel: 'Chan A', status: { embeddable: true } },
  ]);
  assert.equal(step.candidates, 1);
  assert.deepEqual(step.rejected, []);
});

test('an absent status object passes (D4 posture — fixtures pre-date the gate)', async () => {
  const step = await runStep('absent status topic', [
    { id: 'nostat01', title: 'zephyrmine quartzport lanternhill lecture', channel: 'Chan A' },
  ]);
  assert.equal(step.candidates, 1);
  assert.deepEqual(step.rejected, []);
});

// --- Funnel counters -----------------------------------------------------------

test('yt_search_round counts embeddable and region_restricted rejections', async () => {
  const entries: Array<{ msg: string; obj: Record<string, unknown> }> = [];
  const record = (...args: unknown[]) => {
    const [a, b] = args;
    entries.push({ msg: typeof b === 'string' ? b : '', obj: (typeof a === 'object' ? a ?? {} : {}) as Record<string, unknown> });
  };
  const origInfo = logger.info;
  logger.info = record as typeof logger.info;
  try {
    await runStep('round counters topic', [
      { id: 'noembed2', title: 'zephyrmine quartzport lanternhill one', channel: 'Chan A', status: { embeddable: false } },
      {
        id: 'reglist01', title: 'zephyrmine quartzport lanternhill two', channel: 'Chan B',
        status: { embeddable: true, regionRestriction: { allowedRegion: ['US'] } },
      },
      { id: 'fine00004', title: 'zephyrmine quartzport lanternhill three', channel: 'Chan C' },
    ]);
  } finally {
    logger.info = origInfo;
  }

  const round = entries.find((e) => e.msg === 'yt_search_round');
  assert.ok(round, 'a yt_search_round summary line must be emitted');
  const rejected = round.obj.rejected as Record<string, number>;
  assert.equal(rejected.embeddable, 1);
  assert.equal(rejected.region_restricted, 1);
  assert.equal(round.obj.survivors, 1);
});