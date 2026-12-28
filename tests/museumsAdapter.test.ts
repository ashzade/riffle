/**
 * Museum open-access adapter (server/mediaSources/museums.ts).
 *
 * Pins the art gate, the Met two-step flow (objectIDs → detail, public-domain
 * + primary-image only), the AIC row mapping, the Rijksmuseum API-key gate,
 * the 0.34 name-coverage matcher, and the one-museum-is-enough early exit.
 * fetchJson goes through the global fetch, so a URL-routed stub drives it.
 */
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { museumsAdapter } from '../server/mediaSources/museums.js';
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

type FetchRoute = (url: string) => unknown;

let routes: FetchRoute[] = [];
let originalFetch: typeof globalThis.fetch;
let originalRijksKey: string | undefined;

beforeEach(() => {
  originalFetch = globalThis.fetch;
  originalRijksKey = process.env.RIJKSMUSEUM_API_KEY;
  delete process.env.RIJKSMUSEUM_API_KEY;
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
  if (originalRijksKey === undefined) delete process.env.RIJKSMUSEUM_API_KEY;
  else process.env.RIJKSMUSEUM_API_KEY = originalRijksKey;
  routes = [];
});

function routeFor(prefix: string, body: unknown): FetchRoute {
  return (url) => (url.startsWith(prefix) ? body : undefined);
}

function failing(prefix: string): FetchRoute {
  return (url) => {
    if (url.startsWith(prefix)) throw new Error('HTTP 500');
    return undefined;
  };
}

const MET_SEARCH = 'https://collectionapi.metmuseum.org/public/collection/v1/search';
const MET_OBJECT = 'https://collectionapi.metmuseum.org/public/collection/v1/objects/';
const AIC_SEARCH = 'https://api.artinstituteofchicago.org/artworks/search';
const RIJK_SEARCH = 'https://www.rijksmuseum.nl/api/collection/search';

// ---------------------------------------------------------------------------
// applies
// ---------------------------------------------------------------------------

test('museumsAdapter.applies: art topics only', () => {
  assert.equal(museumsAdapter.applies(topic({ title: 'Van Gogh' })), true);
  assert.equal(museumsAdapter.applies(topic({ title: 'Renaissance masters', category: 'History' })), true);
  assert.equal(museumsAdapter.applies(topic({ title: 'Apollo 11', category: 'Space' })), false);
});

// ---------------------------------------------------------------------------
// Met
// ---------------------------------------------------------------------------

test('search: Met keeps only public-domain objects with a primary image', async () => {
  routes = [
    routeFor(MET_SEARCH, { total: 2, objectIDs: [11, 22] }),
    routeFor(`${MET_OBJECT}11`, {
      isPublicDomain: true,
      primaryImage: 'https://images.metmuseum.org/11.jpg',
      title: 'Van Gogh self portrait',
      artistDisplay: 'Vincent van Gogh',
    }),
    routeFor(`${MET_OBJECT}22`, {
      isPublicDomain: false,
      primaryImage: 'https://images.metmuseum.org/22.jpg',
      title: 'Van Gogh study',
      artistDisplay: 'Vincent van Gogh',
    }),
  ];
  const out = await museumsAdapter.search(topic(), ctx);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.source, 'museums');
  assert.equal(out[0]?.tier, 4);
  assert.equal(out[0]?.kind, 'image');
  assert.equal(out[0]?.url, 'https://images.metmuseum.org/11.jpg');
  assert.equal(out[0]?.license, 'CC0');
  assert.ok(out[0]?.attribution.includes('Metropolitan Museum of Art'));
});

test('search: a public-domain object without a primary image is skipped', async () => {
  routes = [
    routeFor(MET_SEARCH, { objectIDs: [11] }),
    routeFor(`${MET_OBJECT}11`, { isPublicDomain: true, primaryImage: '' }),
  ];
  assert.deepEqual(await museumsAdapter.search(topic(), ctx), []);
});

test('search: a Met failure falls through to the Art Institute of Chicago', async () => {
  routes = [
    failing(MET_SEARCH),
    routeFor(AIC_SEARCH, {
      results: [
        { image: 'https://cdn.aic.gov/gogh.jpg', title: 'Van Gogh study', artist: 'Vincent van Gogh' },
        { title: 'No image row', artist: 'Someone Else' },
      ],
    }),
  ];
  const out = await museumsAdapter.search(topic(), ctx);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.url, 'https://cdn.aic.gov/gogh.jpg');
  assert.ok(out[0]?.attribution.includes('Art Institute of Chicago'));
});

test('search: AIC rows below the name-coverage gate are skipped', async () => {
  routes = [
    routeFor(MET_SEARCH, { objectIDs: [] }),
    routeFor(AIC_SEARCH, {
      results: [{ image: 'https://cdn.aic.gov/other.jpg', title: 'Quiet harbor', artist: 'Unknown' }],
    }),
  ];
  assert.deepEqual(await museumsAdapter.search(topic(), ctx), []);
});

// ---------------------------------------------------------------------------
// Rijksmuseum key gate
// ---------------------------------------------------------------------------

test('search: Rijksmuseum is skipped silently without an API key', async () => {
  routes = [
    routeFor(MET_SEARCH, { objectIDs: [] }),
    routeFor(AIC_SEARCH, { results: [] }),
    routeFor(RIJK_SEARCH, {
      artObjects: [{ webImage: { url: 'https://iiif.rijksmuseum.nl/gogh.jpg' }, longTitle: 'Van Gogh canvas' }],
    }),
  ];
  assert.deepEqual(await museumsAdapter.search(topic(), ctx), []);
});

test('search: with an API key, Rijksmuseum rows map through webImage', async () => {
  process.env.RIJKSMUSEUM_API_KEY = 'test-key';
  routes = [
    routeFor(MET_SEARCH, { objectIDs: [] }),
    routeFor(AIC_SEARCH, { results: [] }),
    routeFor(RIJK_SEARCH, {
      artObjects: [
        {
          webImage: { url: 'https://iiif.rijksmuseum.nl/gogh.jpg' },
          longTitle: 'Van Gogh canvas',
          mainRepository: 'Rijksmuseum',
        },
      ],
    }),
  ];
  const out = await museumsAdapter.search(topic(), ctx);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.url, 'https://iiif.rijksmuseum.nl/gogh.jpg');
  assert.ok(out[0]?.attribution.includes('Rijksmuseum'));
});
