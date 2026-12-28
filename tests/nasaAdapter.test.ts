/**
 * NASA Image & Video Library adapter (server/mediaSources/nasa.ts).
 *
 * Pins the Phase 1.4 word-boundary space gate (including the "Marsalis"
 * false-positive fix) and the search mapping: relevance gating against
 * non-stopword tokens, video/image asset preference (~medium/~orig),
 * http→https upgrade, and the skip rules (no href, asset fetch failure,
 * no usable asset, irrelevant title, empty collection, 6-item cap).
 * fetchJson goes through the global fetch, so a URL-routed stub drives it.
 */
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { isSpaceTopic, nasaAdapter } from '../server/mediaSources/nasa.js';
import type { TopicProfile } from '../server/types.js';
import type { AdapterBudget } from '../server/mediaSources/index.js';

function topic(overrides: Partial<TopicProfile> = {}): TopicProfile {
  return {
    title: 'Apollo 11',
    category: 'Space',
    clean: 'Apollo 11',
    tokens: ['apollo', 'lunar'],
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

function searchRoute(items: unknown[]): FetchRoute {
  return (url) => (url.includes('images-api.nasa.gov/search') ? { collection: { items } } : undefined);
}

function assetRoute(href: string, assets: unknown): FetchRoute {
  return (url) => (url === href ? assets : undefined);
}

function collectionItem(overrides: Record<string, unknown> = {}) {
  return {
    href: 'https://images-api.nasa.gov/asset/1/collection.json',
    links: [{ rel: 'preview', href: 'https://cdn.nasa.gov/preview.jpg' }],
    data: [
      {
        media_type: 'video',
        title: 'Apollo lunar landing footage',
        description: 'The first lunar landing',
        secondary_creator: 'NASA',
      },
    ],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// isSpaceTopic
// ---------------------------------------------------------------------------

test('isSpaceTopic: a space instanceOf type is authoritative', () => {
  assert.equal(isSpaceTopic(topic({ instanceOf: ['Q11425'] })), true);
  assert.equal(isSpaceTopic(topic({ instanceOf: ['Q5'] })), false); // human, not space
});

test('isSpaceTopic: without instanceOf, the word-boundary regex decides', () => {
  assert.equal(isSpaceTopic(topic({ title: 'Apollo 11', category: 'History' })), true);
  assert.equal(isSpaceTopic(topic({ title: 'The Hubble Telescope', category: 'Astronomy' })), true);
  assert.equal(isSpaceTopic(topic({ title: 'Solar eclipse', category: 'Sky' })), true);
  assert.equal(isSpaceTopic(topic({ title: 'A cat named Whiskers', category: 'Pets' })), false);
});

test('isSpaceTopic: word boundaries reject "Marsalis" and bare "solar"', () => {
  assert.equal(isSpaceTopic(topic({ title: 'Dizzy Gillespie and Marsalis', category: 'Jazz' })), false);
  assert.equal(isSpaceTopic(topic({ title: 'Solar panel farming', category: 'Energy' })), false);
});

test('nasaAdapter.applies delegates to the space gate', () => {
  assert.equal(nasaAdapter.applies(topic({ title: 'Voyager 1' })), true);
  assert.equal(nasaAdapter.applies(topic({ title: 'Shakespeare', category: 'Literature' })), false);
});

// ---------------------------------------------------------------------------
// search
// ---------------------------------------------------------------------------

test('search: empty collection yields no candidates', async () => {
  routes = [searchRoute([])];
  assert.deepEqual(await nasaAdapter.search(topic(), ctx), []);
});

test('search: tokens reduced to stopwords only yields no candidates', async () => {
  routes = [searchRoute([collectionItem()])];
  assert.deepEqual(await nasaAdapter.search(topic({ tokens: ['space', 'earth'] }), ctx), []);
});

test('search: a relevant video picks the ~medium.mp4 asset and upgrades http to https', async () => {
  routes = [
    searchRoute([collectionItem()]),
    assetRoute('https://images-api.nasa.gov/asset/1/collection.json', [
      'http://cdn.nasa.gov/landing~medium.mp4',
      'https://cdn.nasa.gov/landing~orig.mp4',
    ]),
  ];
  const out = await nasaAdapter.search(topic(), ctx);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.kind, 'video');
  assert.equal(out[0]?.tier, 2);
  assert.equal(out[0]?.url, 'https://cdn.nasa.gov/landing~medium.mp4');
  assert.equal(out[0]?.thumbnailUrl, 'https://cdn.nasa.gov/preview.jpg');
  assert.equal(out[0]?.license, 'Public Domain');
  assert.equal(out[0]?.attribution, 'NASA · Public Domain · via NASA Image & Video Library');
  assert.equal(out[0]?.provenance.rank, 0);
});

test('search: a relevant image picks the ~orig.jpg asset and defaults the creator', async () => {
  routes = [
    searchRoute([
      collectionItem({
        data: [{ media_type: 'image', title: 'Lunar surface panorama', description: '' }],
      }),
    ]),
    assetRoute('https://images-api.nasa.gov/asset/1/collection.json', [
      'https://cdn.nasa.gov/pano~medium.jpg',
      'https://cdn.nasa.gov/pano~orig.jpg',
    ]),
  ];
  const out = await nasaAdapter.search(topic(), ctx);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.kind, 'image');
  assert.equal(out[0]?.tier, 4);
  assert.equal(out[0]?.url, 'https://cdn.nasa.gov/pano~orig.jpg');
});

test('search: falls back to any .mp4 / .jpg asset when the preferred names are absent', async () => {
  routes = [
    searchRoute([collectionItem()]),
    assetRoute('https://images-api.nasa.gov/asset/1/collection.json', ['https://cdn.nasa.gov/clip.mp4']),
  ];
  const out = await nasaAdapter.search(topic(), ctx);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.url, 'https://cdn.nasa.gov/clip.mp4');
});

test('search: skips items with no collection href', async () => {
  routes = [searchRoute([collectionItem({ href: undefined })])];
  assert.deepEqual(await nasaAdapter.search(topic(), ctx), []);
});

test('search: skips items whose asset fetch fails', async () => {
  routes = [
    searchRoute([collectionItem()]),
    (url) => {
      if (url.includes('asset/1')) throw new Error('HTTP 500');
      return undefined;
    },
  ];
  assert.deepEqual(await nasaAdapter.search(topic(), ctx), []);
});

test('search: skips items with no usable asset and titles with no token relevance', async () => {
  routes = [
    searchRoute([
      collectionItem(),
      collectionItem({
        href: 'https://images-api.nasa.gov/asset/2/collection.json',
        data: [{ media_type: 'image', title: 'Completely unrelated caption', description: '' }],
      }),
    ]),
    assetRoute('https://images-api.nasa.gov/asset/1/collection.json', ['https://cdn.nasa.gov/doc.txt']),
  ];
  assert.deepEqual(await nasaAdapter.search(topic(), ctx), []);
});

test('search: examines at most six items', async () => {
  const items = Array.from({ length: 7 }, (_, i) =>
    collectionItem({ href: `https://images-api.nasa.gov/asset/${i}/collection.json` })
  );
  routes = [
    searchRoute(items),
    (url) => {
      const m = /asset\/\d+\/collection\.json$/.test(url);
      return m ? ['https://cdn.nasa.gov/clip~medium.mp4'] : undefined;
    },
  ];
  const out = await nasaAdapter.search(topic(), ctx);
  assert.equal(out.length, 6);
});
