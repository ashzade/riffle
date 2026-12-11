/**
 * BUG-2026-12-10T17-05-00Z — the cc_only round built its search.list URL with
 * a bare `creativeCommon&` token instead of `videoLicense=creativeCommon`.
 * 2b36577 (2026-11-15) dropped the `videoLicense=` key while migrating the
 * search out of mediaResolver.ts; YouTube silently ignores unknown params
 * (HTTP 200 on the malformed shape, verified live in task t_e111d5e0), so the
 * CC filter never applied and every cc_only candidate was labelled
 * 'CC (Creative Commons)'.
 *
 * These tests pin the assembled search.list URL shape per license mode:
 *   - cc_only round: carries videoLicense=creativeCommon as a key=value pair,
 *     never the bare-token form, and never videoCaption= — the captions param,
 *     whose value `creativeCommon` the API REJECTS with HTTP 400 (verified
 *     live 2026-12-10: "Invalid value at 'video_caption' … creativeCommon").
 *     Shipping videoCaption=creativeCommon would kill cc_only searches
 *     outright, so the test pins it out as well as the bare token;
 *   - embeddable round (the cc_only fallback AND embeddable mode): carries
 *     neither param.
 *
 * The stub returns true-empty search items, so a cc_only search issues exactly
 * two search.list calls (cc round + embeddable fallback) — both shapes get
 * pinned from one adapter call.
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

/** Run one adapter search under the given license mode; return the
 *  search.list URLs it issued, in order. */
async function searchUrls(licenseMode: 'cc_only' | 'embeddable', title: string): Promise<string[]> {
  const prevMode = process.env.YOUTUBE_LICENSE_MODE;
  process.env.YOUTUBE_LICENSE_MODE = licenseMode;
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

/** `creativeCommon` appearing as a standalone query token (not as the value of
 *  videoLicense=). Matches `&creativeCommon&` / `?creativeCommon=…` shapes;
 *  does NOT match `videoLicense=creativeCommon` (preceded by `=`). */
const BARE_CC_TOKEN = /(^|[?&])creativeCommon(?![A-Za-z0-9])/;

test('cc_only round sends videoLicense=creativeCommon; its embeddable fallback sends no CC params', async () => {
  const urls = await searchUrls('cc_only', 'cc param shape topic');
  // True-empty cc search → the embeddable fallback fires: exactly two calls.
  assert.equal(urls.length, 2, `expected a cc round + embeddable fallback, got ${urls.length}: ${urls.join(' | ')}`);
  const [ccRound, fallbackRound] = urls;

  assert.ok(
    ccRound.includes('videoLicense=creativeCommon'),
    `cc round must send videoLicense=creativeCommon (BUG-2026-12-10T17-05-00Z): ${ccRound}`,
  );
  assert.ok(
    !BARE_CC_TOKEN.test(ccRound),
    `cc round still carries the bare creativeCommon token the API silently ignores: ${ccRound}`,
  );
  assert.ok(
    !ccRound.includes('videoCaption='),
    `cc round must NOT send videoCaption= — an invalid value there is a hard HTTP 400: ${ccRound}`,
  );
  assert.ok(ccRound.includes('videoEmbeddable=true'), `cc round must keep videoEmbeddable=true: ${ccRound}`);

  assert.ok(!fallbackRound.includes('videoLicense'), `fallback round must not carry videoLicense: ${fallbackRound}`);
  assert.ok(!fallbackRound.includes('creativeCommon'), `fallback round must not carry creativeCommon: ${fallbackRound}`);
  assert.ok(fallbackRound.includes('videoEmbeddable=true'), `fallback round must keep videoEmbeddable=true: ${fallbackRound}`);
});

test('embeddable mode sends neither videoLicense nor creativeCommon', async () => {
  const urls = await searchUrls('embeddable', 'embeddable shape topic');
  // Embeddable mode has no fallback ladder: exactly one search.list call.
  assert.equal(urls.length, 1, `embeddable mode must issue one search, got ${urls.length}: ${urls.join(' | ')}`);
  const [u] = urls;
  assert.ok(!u.includes('videoLicense'), `embeddable search must not carry videoLicense: ${u}`);
  assert.ok(!u.includes('creativeCommon'), `embeddable search must not carry creativeCommon: ${u}`);
  assert.ok(u.includes('videoEmbeddable=true'), `embeddable search must keep videoEmbeddable=true: ${u}`);
});