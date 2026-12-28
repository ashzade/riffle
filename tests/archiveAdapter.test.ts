/**
 * Internet Archive adapter (server/mediaSources/archive.ts).
 *
 * Pins parseArchiveLength (R1/R3 unknown-length rejection), the license
 * gate, the 0.5 relevance gate, derivative picking (webm 720/480 > mp4
 * 720/480 > webm > mp4), durationSec from the picked file's length/original,
 * metadata-fetch failure skipping, and the 4-candidate cap. fetchJson goes
 * through the global fetch, so a URL-routed stub drives it.
 */
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { archiveAdapter, parseArchiveLength } from '../server/mediaSources/archive.js';
import type { TopicProfile } from '../server/types.js';
import type { AdapterBudget } from '../server/mediaSources/index.js';

function topic(overrides: Partial<TopicProfile> = {}): TopicProfile {
  return {
    title: 'Apollo moon landing',
    category: 'History',
    clean: 'Apollo moon landing',
    tokens: ['apollo', 'moon'],
    aliases: [],
    ...overrides,
  };
}

const ctx: AdapterBudget = { signal: new AbortController().signal, rungsLeft: 1 } as AdapterBudget;

type FetchRoute = (url: string) => unknown;

let routes: FetchRoute[] = [];
let originalFetch: typeof globalThis.fetch;

beforeEach(() => {
  originalFetch = globalThis.fetch;
  Object.defineProperty(globalThis, 'fetch', {
    value: async (url: unknown) => {
      const href = String(url);
      for (const route of routes) {
        try {
          const body = route(href);
          if (body !== undefined) {
            return { ok: true, status: 200, json: async () => body };
          }
        } catch {
          return { ok: false, status: 500, json: async () => ({}) };
        }
      }
      return { ok: false, status: 404, json: async () => ({}) };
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
  routes = [];
});

function searchRoute(docs: unknown[]): FetchRoute {
  return (url) => (url.includes('archive.org/advancedsearch.php') ? { docs } : undefined);
}

function metadataRoute(id: string, body: unknown): FetchRoute {
  return (url) => (url === `https://archive.org/metadata/${id}` ? body : undefined);
}

function failing(prefix: string): FetchRoute {
  return (url) => {
    if (url.startsWith(prefix)) throw new Error('HTTP 500');
    return undefined;
  };
}

function doc(overrides: Record<string, unknown> = {}) {
  return {
    identifier: 'apollo-moon',
    title: 'Apollo moon landing film',
    licenseurl: 'Public Domain',
    mediatype: 'images',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// parseArchiveLength
// ---------------------------------------------------------------------------

test('parseArchiveLength: parses whole and fractional seconds, flooring', () => {
  assert.equal(parseArchiveLength('120'), 120);
  assert.equal(parseArchiveLength('120.9'), 120);
  assert.equal(parseArchiveLength(45), 45);
  assert.equal(parseArchiveLength(' 30 '), 30);
  assert.equal(parseArchiveLength('0'), 0);
});

test('parseArchiveLength: rejects missing and malformed values', () => {
  assert.equal(parseArchiveLength(undefined), undefined);
  assert.equal(parseArchiveLength(null), undefined);
  assert.equal(parseArchiveLength(''), undefined);
  assert.equal(parseArchiveLength('abc'), undefined);
  assert.equal(parseArchiveLength('-5'), undefined);
  assert.equal(parseArchiveLength('12:34'), undefined);
  assert.equal(parseArchiveLength(NaN), undefined);
});

// ---------------------------------------------------------------------------
// applies
// ---------------------------------------------------------------------------

test('archiveAdapter.applies: historical / documentary topics only', () => {
  assert.equal(archiveAdapter.applies(topic()), true);
  assert.equal(archiveAdapter.applies(topic({ title: '1950s science documentary', category: 'Culture' })), true);
  assert.equal(archiveAdapter.applies(topic({ title: 'Modern pop charts', category: 'Music' })), false);
});

// ---------------------------------------------------------------------------
// search
// ---------------------------------------------------------------------------

test('search: empty docs yields no candidates', async () => {
  routes = [searchRoute([])];
  assert.deepEqual(await archiveAdapter.search(topic(), ctx), []);
});

test('search: an image doc becomes a tier-4 candidate without a metadata fetch', async () => {
  routes = [searchRoute([doc()])];
  const out = await archiveAdapter.search(topic(), ctx);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.kind, 'image');
  assert.equal(out[0]?.tier, 4);
  assert.equal(out[0]?.url, 'https://archive.org/download/apollo-moon');
  assert.equal(out[0]?.thumbnailUrl, 'https://archive.org/services/img/apollo-moon');
  assert.equal(out[0]?.durationSec, undefined);
  assert.deepEqual(out[0]?.keys[0], 'archive:apollo-moon');
});

test('search: non-PD licenses and title-less docs are skipped', async () => {
  routes = [
    searchRoute([
      doc({ identifier: 'bad-lic', licenseurl: 'https://example.org/licence/nd' }),
      doc({ identifier: 'no-title', title: '' }),
    ]),
  ];
  assert.deepEqual(await archiveAdapter.search(topic(), ctx), []);
});

test('search: array licenseurl/title are joined before gating', async () => {
  routes = [
    searchRoute([
      doc({ title: ['Apollo', 'moon'], licenseurl: ['Public Domain'] }),
    ]),
  ];
  const out = await archiveAdapter.search(topic(), ctx);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.title, 'Apollo moon');
});

test('search: titles below the 0.5 relevance gate are skipped', async () => {
  routes = [searchRoute([doc({ title: 'Unrelated cooking show' })])];
  assert.deepEqual(await archiveAdapter.search(topic(), ctx), []);
});

test('search: a video prefers a 720p webm derivative and reads its length', async () => {
  routes = [
    searchRoute([doc({ mediatype: 'movies' })]),
    metadataRoute('apollo-moon', {
      files: [
        { name: 'movie.mp4', format: 'MPEG4', length: '90' },
        { name: 'movie-720.webm', format: 'WebM', length: '121.7' },
      ],
    }),
  ];
  const out = await archiveAdapter.search(topic(), ctx);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.kind, 'video');
  assert.equal(out[0]?.tier, 2);
  assert.equal(out[0]?.url, 'https://archive.org/download/apollo-moon/movie-720.webm');
  assert.equal(out[0]?.durationSec, 121);
});

test('search: a video falls back to any webm, then any mp4, then the original field', async () => {
  routes = [
    searchRoute([doc({ mediatype: 'movies' })]),
    metadataRoute('apollo-moon', {
      files: [{ name: 'movie.mp4', format: 'MP4', original: '55' }],
    }),
  ];
  const out = await archiveAdapter.search(topic(), ctx);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.url, 'https://archive.org/download/apollo-moon/movie.mp4');
  assert.equal(out[0]?.durationSec, 55);
});

test('search: a video whose metadata fetch fails is skipped', async () => {
  routes = [searchRoute([doc({ mediatype: 'movies' })]), failing('https://archive.org/metadata/')];
  assert.deepEqual(await archiveAdapter.search(topic(), ctx), []);
});

test('search: caps at four candidates', async () => {
  routes = [
    searchRoute(Array.from({ length: 6 }, (_, i) => doc({ identifier: `apollo-moon-${i}` }))),
  ];
  const out = await archiveAdapter.search(topic(), ctx);
  assert.equal(out.length, 4);
  assert.equal(out[3]?.provenance.rank, 3);
});
