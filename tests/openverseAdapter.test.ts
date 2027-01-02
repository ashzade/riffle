/**
 * Openverse adapter (server/mediaSources/openverse.ts), anonymous/registered
 * fetch path. Pins the relevance_name gate (coverage >= 0.5), the license
 * filter, tag normalization, the 10-result cap, and the rate-limit getter's
 * auth-tier switch. The OAuth client path is credential-gated and exercised
 * only when OPENVERSE_CLIENT_ID/SECRET are set, so it is out of scope here.
 * fetchJson goes through the global fetch, so a stub drives the anon path.
 */
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { openverseAdapter } from '../server/mediaSources/openverse.js';
import type { TopicProfile } from '../server/types.js';
import type { AdapterBudget } from '../server/mediaSources/index.js';

function topic(overrides: Partial<TopicProfile> = {}): TopicProfile {
  return {
    title: 'Van Gogh',
    category: 'Art',
    clean: 'Van Gogh',
    tokens: ['van', 'gogh'],
    aliases: [],
    ...overrides,
  };
}

const ctx: AdapterBudget = { signal: new AbortController().signal, rungsLeft: 1 } as AdapterBudget;

let lastUrl: string | null = null;
let nextBody: unknown = { results: [] };
let originalFetch: typeof globalThis.fetch;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  originalFetch = globalThis.fetch;
  lastUrl = null;
  nextBody = { results: [] };
  for (const key of ['OPENVERSE_CLIENT_ID', 'OPENVERSE_CLIENT_SECRET', 'OPENVERSE_API_KEY', 'VITE_OPENVERSE_API_KEY']) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  Object.defineProperty(globalThis, 'fetch', {
    value: async (url: unknown) => {
      lastUrl = String(url);
      return { ok: true, status: 200, json: async () => nextBody };
    },
    writable: true,
    configurable: true,
  });
});

afterEach(() => {
  Object.defineProperty(globalThis, 'fetch', {
    value: originalFetch,
    writable: true,
    configurable: true,
  });
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function result(overrides: Record<string, unknown> = {}) {
  return {
    url: 'https://cdn.openverse.org/gogh.jpg',
    thumbnail: 'https://cdn.openverse.org/gogh-thumb.jpg',
    license: 'cc0',
    title: 'Van Gogh self portrait',
    description: 'Vincent van Gogh',
    creator: 'Vincent van Gogh',
    width: 800,
    height: 600,
    tags: [{ name: 'portrait' }, 'sunflower'],
    ...overrides,
  };
}

test('openverseAdapter applies to every topic and reports the anonymous rate limit', () => {
  assert.equal(openverseAdapter.applies(topic({ title: 'Apollo 11' })), true);
  assert.deepEqual(openverseAdapter.rateLimit, { qps: 0.3, dailyBudget: 200 });
});

test('openverseAdapter reports the authenticated rate limit when credentials are set', () => {
  process.env.OPENVERSE_CLIENT_ID = 'id';
  process.env.OPENVERSE_CLIENT_SECRET = 'secret';
  assert.deepEqual(openverseAdapter.rateLimit, { qps: 1.5, dailyBudget: 10000 });
});

// Authenticated path, driven deterministically: the client fetches a
// client-credentials token, then images with the Bearer token. Previously
// this only ran when a developer's .env carried real credentials (a boot
// test loading dotenv), so CI — no .env — measured the vendor client at
// 6.5% and the coverage gate swung with the checkout, not the code.
function stubAuthedFetch(imagesBody: unknown, imagesStatus = 200): string[] {
  const calls: string[] = [];
  Object.defineProperty(globalThis, 'fetch', {
    value: async (url: unknown, init?: { method?: string }) => {
      const u = String(url);
      calls.push(u);
      if (u.includes('/v1/auth_tokens/token/')) {
        assert.equal(init?.method, 'POST');
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ access_token: 'tok', expires_in: 3600 }) };
      }
      return { ok: imagesStatus < 400, status: imagesStatus, headers: new Headers(), json: async () => imagesBody };
    },
    writable: true,
    configurable: true,
  });
  return calls;
}

test('search: authenticated client fetches a token then images with Bearer auth', async () => {
  process.env.OPENVERSE_CLIENT_ID = 'id';
  process.env.OPENVERSE_CLIENT_SECRET = 'secret';
  const calls = stubAuthedFetch({ results: [result()] });
  const out = await openverseAdapter.search(topic(), ctx);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.source, 'openverse');
  assert.ok(calls.some((u) => u.includes('/v1/auth_tokens/token/')), `token call missing: ${calls}`);
  assert.ok(calls.some((u) => u.startsWith('https://api.openverse.org/v1/images/')), `images call missing: ${calls}`);
  assert.ok(!calls.some((u) => u.includes('api_key=')), 'authed path must not send api_key');
});

test('search: authenticated client throws on an HTTP error from the images endpoint', async () => {
  process.env.OPENVERSE_CLIENT_ID = 'id';
  process.env.OPENVERSE_CLIENT_SECRET = 'secret';
  stubAuthedFetch({ results: [] }, 500);
  await assert.rejects(openverseAdapter.search(topic(), ctx), /HTTP 500/);
});

test('search: empty results yield no candidates', async () => {
  nextBody = { results: [] };
  assert.deepEqual(await openverseAdapter.search(topic(), ctx), []);
});

test('search: a relevant CC0 result maps to a candidate with normalized tags', async () => {
  nextBody = { results: [result()] };
  const out = await openverseAdapter.search(topic(), ctx);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.source, 'openverse');
  assert.equal(out[0]?.tier, 4);
  assert.equal(out[0]?.url, 'https://cdn.openverse.org/gogh.jpg');
  assert.equal(out[0]?.thumbnailUrl, 'https://cdn.openverse.org/gogh-thumb.jpg');
  assert.equal(out[0]?.license, 'CC0');
  assert.deepEqual(out[0]?.categories, ['portrait', 'sunflower']);
  assert.equal(out[0]?.provenance.rank, 0);
});

test('search: the anonymous request carries no api_key; a registered key does', async () => {
  nextBody = { results: [result()] };
  await openverseAdapter.search(topic(), ctx);
  assert.ok(lastUrl?.startsWith('https://api.openverse.org/v1/images/?q=Van%20Gogh'));
  assert.ok(!lastUrl?.includes('api_key='));

  process.env.OPENVERSE_API_KEY = 'reg-key';
  await openverseAdapter.search(topic(), ctx);
  assert.ok(lastUrl?.includes('&api_key=reg-key'));
});

test('search: results below the coverage gate or with a bad license are skipped', async () => {
  nextBody = {
    results: [
      result({ title: 'Quiet harbor', description: 'A boat at rest', tags: [] }),
      result({ url: 'https://cdn.openverse.org/nd.jpg', license: 'nd' }),
    ],
  };
  assert.deepEqual(await openverseAdapter.search(topic(), ctx), []);
});

test('search: a missing thumbnail falls back to the url, and a missing url skips', async () => {
  nextBody = {
    results: [
      result({ thumbnail: undefined }),
      result({ url: undefined, title: 'Van Gogh other' }),
    ],
  };
  const out = await openverseAdapter.search(topic(), ctx);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.thumbnailUrl, 'https://cdn.openverse.org/gogh.jpg');
});

test('search: examines at most ten results', async () => {
  nextBody = { results: Array.from({ length: 11 }, (_, i) => result({ url: `https://cdn.openverse.org/${i}.jpg` })) };
  const out = await openverseAdapter.search(topic(), ctx);
  assert.equal(out.length, 10);
  assert.equal(out[9]?.provenance.rank, 9);
});
