import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchWikimedia,
  isWikiRateLimited,
  parseRetryAfterMs,
  resetWikiRateLimitForTesting,
  setWikiMinIntervalForTesting,
} from '../server/wikimediaShared.js';

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  resetWikiRateLimitForTesting();
});

test('parseRetryAfterMs handles seconds, HTTP dates, fallback, and capping', () => {
  assert.equal(parseRetryAfterMs(null, 60_000), 60_000);
  assert.equal(parseRetryAfterMs('invalid', 60_000), 60_000);
  assert.equal(parseRetryAfterMs('12', 60_000), 12_000);
  assert.equal(parseRetryAfterMs('0', 60_000), 1_000);
  assert.equal(parseRetryAfterMs('99999', 60_000), 10 * 60_000);

  const futureDate = new Date(Date.now() + 30_000).toUTCString();
  const parsedDate = parseRetryAfterMs(futureDate, 60_000);
  assert.ok(parsedDate > 20_000 && parsedDate <= 31_000);
});

test('fetchWikimedia enters cooldown on HTTP 429 and short-circuits follow-up calls', async () => {
  let calls = 0;
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response('rate limited', {
        status: 429,
        headers: { 'Retry-After': '120' },
      });
    }) as typeof fetch;

    const first = await fetchWikimedia('https://en.wikipedia.org/w/api.php?action=query');
    assert.equal(first.status, 429);
    assert.equal(calls, 1);
    assert.equal(isWikiRateLimited(), true);

    const second = await fetchWikimedia('https://en.wikipedia.org/w/api.php?action=query&other=1');
    assert.equal(second.status, 429);
    assert.equal(calls, 1); // short-circuited locally without hitting upstream
  } finally {
    console.warn = originalWarn;
  }
});

test('fetchWikimedia spaces sequential requests when minIntervalMs is set', async () => {
  setWikiMinIntervalForTesting(40);
  const timestamps: number[] = [];
  globalThis.fetch = (async () => {
    timestamps.push(Date.now());
    return new Response('{}', { status: 200 });
  }) as typeof fetch;

  await fetchWikimedia('https://en.wikipedia.org/w/api.php?n=1');
  await fetchWikimedia('https://en.wikipedia.org/w/api.php?n=2');

  assert.equal(timestamps.length, 2);
  assert.ok(timestamps[1] - timestamps[0] >= 30, `expected spacing >= 30ms, got ${timestamps[1] - timestamps[0]}ms`);
});
