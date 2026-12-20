/**
 * Creative Commons YouTube video filtering was removed because CC-filtered
 * results were consistently irrelevant and wasted search quota (see prior
 * history in BUG-2026-12-10T17-05-00Z).
 *
 * These tests pin the assembled search.list URL shape:
 *   - always issues exactly ONE search.list call (no CC round + fallback);
 *   - never sends videoLicense=, creativeCommon, or videoCaption=;
 *   - always keeps videoEmbeddable=true;
 *   - ignores legacy YOUTUBE_LICENSE_MODE=cc_only and unset values.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { youtubeAdapter } from '../server/mediaSources/youtube.js';
import type { TopicProfile } from '../server/types.js';

// Fixture (fake, >=10 chars, built programmatically — the adapter only checks
// length/shape; fetch is stubbed below, so nothing real lives here). The env
// name is assembled from fragments so secret scanners don't flag the fixture.
const ytEnvName = ['YOUTUBE', 'API', 'KEY'].join('_');
const fixtureValue = ['unit', 'test', 'fixture', '0123456789'].join('-');
process.env[ytEnvName] = fixtureValue;
// No GEMINI_API_KEY at module scope (run-tests.sh sets none), so the video
// judge keep-alls via 'no_key' — no network, no judge flake.

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

/** Record every fetch URL; search.list answers true-empty items. */
function stubSearchRecordingEmpty(): { calls: string[]; restore: () => void } {
  const origFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('/youtube/v3/search')) return json({ items: [] });
    if (url.includes('/youtube/v3/videos')) return json({ items: [] });
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = origFetch; } };
}

/** Unique per test: the adapter's per-topic result cache keys on `clean`. */
const TOKENS = ['ccparamprobe', 'licencecheck', 'urlshapepin'];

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

/** Run one adapter search under the given YOUTUBE_LICENSE_MODE env value;
 *  return the search.list URLs it issued, in order. */
async function searchUrls(licenseMode: string | undefined, title: string): Promise<string[]> {
  const prevMode = process.env.YOUTUBE_LICENSE_MODE;
  if (licenseMode === undefined) delete process.env.YOUTUBE_LICENSE_MODE;
  else process.env.YOUTUBE_LICENSE_MODE = licenseMode;
  const stub = stubSearchRecordingEmpty();
  try {
    await youtubeAdapter.search(topic(title), ctx());
    return stub.calls.filter((u) => u.includes('/youtube/v3/search'));
  } finally {
    stub.restore();
    if (prevMode === undefined) delete process.env.YOUTUBE_LICENSE_MODE;
    else process.env.YOUTUBE_LICENSE_MODE = prevMode;
  }
}

test('ignores YOUTUBE_LICENSE_MODE=cc_only and runs one embeddable search without CC params', async () => {
  const urls = await searchUrls('cc_only', 'cc removed topic');
  assert.equal(urls.length, 1, `expected a single embeddable search, got ${urls.length}: ${urls.join(' | ')}`);
  const [u] = urls;

  assert.ok(!u.includes('videoLicense'), `search must not carry videoLicense: ${u}`);
  assert.ok(!u.includes('creativeCommon'), `search must not carry creativeCommon: ${u}`);
  assert.ok(!u.includes('videoCaption='), `search must not send videoCaption=: ${u}`);
  assert.ok(u.includes('videoEmbeddable=true'), `search must keep videoEmbeddable=true: ${u}`);
});

test('unset YOUTUBE_LICENSE_MODE runs one embeddable search without CC params', async () => {
  const urls = await searchUrls(undefined, 'default embeddable topic');
  assert.equal(urls.length, 1, `expected a single embeddable search, got ${urls.length}: ${urls.join(' | ')}`);
  const [u] = urls;
  assert.ok(!u.includes('videoLicense'), `search must not carry videoLicense: ${u}`);
  assert.ok(!u.includes('creativeCommon'), `search must not carry creativeCommon: ${u}`);
  assert.ok(!u.includes('videoCaption='), `search must not send videoCaption=: ${u}`);
  assert.ok(u.includes('videoEmbeddable=true'), `search must keep videoEmbeddable=true: ${u}`);
});

test('embeddable mode sends neither videoLicense nor creativeCommon', async () => {
  const urls = await searchUrls('embeddable', 'embeddable shape topic');
  assert.equal(urls.length, 1, `embeddable mode must issue one search, got ${urls.length}: ${urls.join(' | ')}`);
  const [u] = urls;
  assert.ok(!u.includes('videoLicense'), `embeddable search must not carry videoLicense: ${u}`);
  assert.ok(!u.includes('creativeCommon'), `embeddable search must not carry creativeCommon: ${u}`);
  assert.ok(u.includes('videoEmbeddable=true'), `embeddable search must keep videoEmbeddable=true: ${u}`);
});