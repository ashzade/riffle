/**
 * Work order: subcategory recursion in discovery harvest (kanban t_0723c823)
 * — ADR-0009 gap #1: one-level subcategory recursion in refreshContentPool.
 *
 * Pins the two new harvest seams:
 *   - selectSubcatsForWalk — pure selection: API order preserved, cap 2,
 *     exhausted tokens deleted + skipped, dedupe against every top-level
 *     DISCOVERY_CATEGORIES entry in any group.
 *   - walkSubcategoriesOf — discovery call shape (cmtype=subcat,
 *     cmlimit=500, exactly one call per top-level category, no pagination),
 *     warn-and-skip on discovery failure, subcat member pages through the
 *     shared gate chain (List-of / namespace / ADR-0011 gates / dedupe),
 *     caps honored before any fetch.
 *
 * Isolation: same pattern as contentPoolSeams.test.ts — throwaway DATA_DIR
 * before contentPool resolves its paths, LIVE_UPGRADE_DRAIN=0 — plus the
 * v1GapF03.test.ts globalThis.fetch stub with URL recording. No network, no
 * dev server.
 *
 * Subcat titles are disjoint between tests: the module-private
 * serverCategoryContinue token map persists across tests in one process, so
 * a subcat walked by one test must never reappear in another.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-contentpool-subcats-'));
process.env.DATA_DIR = dataDir;
process.env.LIVE_UPGRADE_DRAIN = '0';

const {
  SUBCATS_PER_CATEGORY_PER_REFRESH,
  selectSubcatsForWalk,
  walkSubcategoriesOf,
  resetSubcatCacheForTesting,
} = await import('../server/contentPool.js');
const { resetWikiRateLimitForTesting } = await import('../server/wikimediaShared.js');
const { defaultSensitivityConfig } = await import('../server/sensitivityFilter.js');
const { normalizeTopicKey } = await import('../server/textUtils.js');
import type { HarvestRunState } from '../server/contentPool.js';
import type { RiffleCard } from '../server/types.js';

function makeState(overrides: Partial<HarvestRunState> = {}): HarvestRunState {
  return {
    newCards: [],
    existingIds: new Set<string>(),
    existingTitles: new Set<string>(),
    sensitivityConfig: defaultSensitivityConfig(),
    currentYear: 2026,
    targetNewCards: 36,
    perGroupCap: 9,
    groupAdded: 0,
    ...overrides,
  };
}

function minimalCard(id: string): RiffleCard {
  return {
    id,
    title: `Card ${id}`,
    sourceUrl: `https://en.wikipedia.org/wiki/Card_${id}`,
    mediaType: 'image',
    hookSection: { title: `Card ${id}`, rawText: `Card ${id} is a verified archived record.` },
    metadata: {
      curationType: 'automatic',
      slotIndex: 1,
      narrativeGroup: 'CELESTIAL_ODDITIES',
      parentCategory: 'Category:Comets',
    },
    facts: [],
  };
}

interface StubReply {
  status?: number;
  body: unknown;
}

/** Records every URL and replies from handler — the v1GapF03 stub pattern. */
function installStubFetch(handler: (url: string) => StubReply): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (url: unknown) => {
    const u = String(url);
    urls.push(u);
    const { status = 200, body } = handler(u);
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  return urls;
}

function titlesFromUrl(u: string): string[] {
  const titles = new URL(u).searchParams.get('titles');
  return titles ? titles.split('|') : [];
}

/**
 * Metadata/categories/summary branches shared by the walk-phase stubs. The
 * summary extract is deliberately too short: fetchWikipediaCard fails at its
 * extract-length gate, so the summary request itself is the evidence that a
 * member page reached the END of the shared gate chain — without fabricating
 * cards the stub cannot honestly produce.
 */
function articleBranch(u: string): StubReply | null {
  if (u.includes('prop=info|langlinks|pageviews')) {
    return {
      body: {
        query: {
          pages: titlesFromUrl(u).map((title) => ({
            title,
            length: 50000,
            langlinks: Array.from({ length: 40 }, (_, i) => ({ lang: `lang${i}` })),
            pageviews: { '2026-12-01': 15000, '2026-12-02': 15000 },
          })),
        },
      },
    };
  }
  if (u.includes('prop=categories')) {
    return {
      body: {
        query: {
          pages: titlesFromUrl(u).map((title) => ({
            title,
            categories: [{ title: 'Category:Comets' }, { title: 'Category:Period comets' }],
          })),
        },
      },
    };
  }
  if (u.includes('/rest_v1/page/summary/')) {
    const title = decodeURIComponent(u.split('/summary/')[1]);
    return { body: { title, extract: 'One short sentence.' } };
  }
  return null;
}

test('load: harvest subcat seams are exported', () => {
  assert.equal(typeof selectSubcatsForWalk, 'function');
  assert.equal(typeof walkSubcategoriesOf, 'function');
  assert.equal(SUBCATS_PER_CATEGORY_PER_REFRESH, 2);
});

test('selectSubcatsForWalk: API order preserved, capped at 2, exhausted tokens deleted and skipped', () => {
  const tokens = new Map<string, string | null>([
    ['Category:Exhausted', null],
    ['Category:Fresh A', 'tok-a'],
    ['Category:Fresh B', 'tok-b'],
    ['Category:Fresh C', 'tok-c'],
  ]);
  const selected = selectSubcatsForWalk(
    ['Category:Exhausted', 'Category:Fresh A', 'Category:Fresh B', 'Category:Fresh C'],
    tokens
  );
  assert.deepEqual(selected, ['Category:Fresh A', 'Category:Fresh B']);
  // The exhausted entry is deleted (its walk is done); untouched tokens stay.
  assert.equal(tokens.has('Category:Exhausted'), false);
  assert.equal(tokens.get('Category:Fresh A'), 'tok-a');
  assert.equal(tokens.get('Category:Fresh C'), 'tok-c');
});

test('selectSubcatsForWalk: an exhausted subcat past the cap position is still deleted', () => {
  const tokens = new Map<string, string | null>([['Category:Exhausted Late', null]]);
  const selected = selectSubcatsForWalk(
    ['Category:Fresh A', 'Category:Fresh B', 'Category:Exhausted Late', 'Category:Fresh C'],
    tokens
  );
  assert.deepEqual(selected, ['Category:Fresh A', 'Category:Fresh B']);
  assert.equal(tokens.has('Category:Exhausted Late'), false);
});

test('selectSubcatsForWalk: skips subcats duplicating a top-level entry in any group', () => {
  // Category:Comets is a CELESTIAL_ODDITIES top-level entry and
  // Category:Urban legends a CULTURAL_LORE one — the dedupe set spans all
  // groups, because the direct phase walks every group's top-level cats.
  const tokens = new Map<string, string | null>();
  const selected = selectSubcatsForWalk(
    ['Category:Comets', 'Category:Urban legends', 'Category:Fresh A', 'Category:Fresh B'],
    tokens
  );
  assert.deepEqual(selected, ['Category:Fresh A', 'Category:Fresh B']);
});

test('selectSubcatsForWalk: empty discovery yields an empty selection', () => {
  assert.deepEqual(selectSubcatsForWalk([], new Map()), []);
});

test('walkSubcategoriesOf: one discovery call, two subcats walked in order, shared gate chain', async () => {
  const state = makeState();
  const urls = installStubFetch((u) => {
    if (u.includes('cmtype=subcat')) {
      return {
        body: {
          query: {
            categorymembers: [
              { title: 'Category:Halley-type comets' },
              { title: 'Category:Period comets' },
              // Duplicates the top-level entry — the direct phase owns it.
              { title: 'Category:Comets' },
            ],
          },
        },
      };
    }
    if (u.includes('cmtype=page')) {
      if (u.includes(encodeURIComponent('Category:Halley-type comets'))) {
        return {
          body: {
            query: {
              categorymembers: [
                { title: "Halley's Comet" }, // passes every gate → summary stage
                { title: 'List of comets' }, // List-of filter
                { title: 'Template:Infobox comet' }, // namespace filter
                { title: '2024 kidnapping incident' }, // ADR-0011 gate A
              ],
            },
          },
        };
      }
      if (u.includes(encodeURIComponent('Category:Period comets'))) {
        return {
          body: { query: { categorymembers: [{ title: "Encke's Comet" }] } },
        };
      }
      throw new Error(`unexpected page walk: ${u}`);
    }
    const article = articleBranch(u);
    if (article) return article;
    throw new Error(`unexpected stub URL: ${u}`);
  });

  await walkSubcategoriesOf('Category:Comets', 'CELESTIAL_ODDITIES', state);

  // Discovery: exactly one call per top-level category, one level only,
  // cmlimit=500 — and it is the first request of the phase.
  const discovery = urls.filter((u) => u.includes('cmtype=subcat'));
  assert.equal(discovery.length, 1);
  assert.equal(urls[0], discovery[0]);
  assert.ok(discovery[0].includes(`cmtitle=${encodeURIComponent('Category:Comets')}`));
  assert.ok(discovery[0].includes('cmlimit=500'));

  // Page walks: exactly the two selected subcats, in API order; the
  // top-level duplicate is never walked as a subcat.
  const pageWalks = urls.filter((u) => u.includes('cmtype=page'));
  assert.equal(pageWalks.length, 2);
  assert.ok(pageWalks[0].includes(encodeURIComponent('Category:Halley-type comets')));
  assert.ok(pageWalks[1].includes(encodeURIComponent('Category:Period comets')));
  assert.ok(
    !urls.some(
      (u) => u.includes('cmtype=page') && u.includes(`cmtitle=${encodeURIComponent('Category:Comets')}&cmlimit=50`)
    )
  );

  // Shared gate chain: filtered members never reach batch metadata…
  const requested = urls
    .filter((u) => u.includes('prop=info|langlinks|pageviews'))
    .flatMap(titlesFromUrl);
  assert.ok(!requested.includes('List of comets'));
  assert.ok(!requested.includes('Template:Infobox comet'));
  assert.ok(!requested.includes('2024 kidnapping incident'));
  // …while gated members reach the card pipeline (summary stage); parentCategory
  // is stamped with the canonical top-level discovery category (`Category:Comets`).
  assert.ok(requested.includes("Halley's Comet"));
  assert.ok(requested.includes("Encke's Comet"));
  // fetchWikipediaCard builds the summary URL with encodeURIComponent, which
  // leaves the apostrophe raw — match via the same encoding.
  assert.ok(
    urls.some((u) => u.includes('/rest_v1/page/summary/') && u.includes(encodeURIComponent("Halley's Comet")))
  );
  assert.ok(
    urls.some((u) => u.includes('/rest_v1/page/summary/') && u.includes(encodeURIComponent("Encke's Comet")))
  );

  // The stub extracts are too short to fabricate cards — state stays clean.
  assert.equal(state.newCards.length, 0);
});

test('walkSubcategoriesOf: skips the subcat phase entirely when global caps are already met', async () => {
  const urls = installStubFetch(() => {
    throw new Error('no fetch expected when caps are met');
  });

  // Per-group cap already reached.
  await walkSubcategoriesOf('Category:Comets', 'CELESTIAL_ODDITIES', makeState({ groupAdded: 9, perGroupCap: 9 }));
  // Global target already reached.
  await walkSubcategoriesOf('Category:Comets', 'CELESTIAL_ODDITIES', makeState({ targetNewCards: 1, newCards: [minimalCard('cap-fill')] }));

  assert.deepEqual(urls, []);
});

test('walkSubcategoriesOf: warns and skips when discovery fails (HTTP and network)', async () => {
  const warns: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warns.push(args.map((a) => String(a)).join(' '));
  };
  try {
    // HTTP failure: warn once, skip the phase, never walk anything.
    const httpUrls = installStubFetch(() => ({ status: 503, body: { error: 'unavailable' } }));
    await walkSubcategoriesOf('Category:Meteorites', 'CELESTIAL_ODDITIES', makeState());
    assert.equal(httpUrls.length, 1); // discovery only
    assert.equal(warns.length, 1);
    assert.ok(warns[0].includes('Category:Meteorites'));

    // Network-level failure must not escape silently either.
    const netUrls = installStubFetch(() => {
      throw new Error('socket hang up');
    });
    await walkSubcategoriesOf('Category:Impact events', 'CELESTIAL_ODDITIES', makeState());
    assert.equal(netUrls.length, 1);
    assert.equal(warns.length, 2);
    assert.ok(warns[1].includes('Category:Impact events'));
  } finally {
    console.warn = originalWarn;
  }
});

test('walkSubcategoriesOf: members already in the pool never reach the metadata stage', async () => {
  const state = makeState({
    existingTitles: new Set([normalizeTopicKey('Bolide of Example')]),
  });
  const urls = installStubFetch((u) => {
    if (u.includes('cmtype=subcat')) {
      return {
        body: { query: { categorymembers: [{ title: 'Category:Meteor showers' }] } },
      };
    }
    if (u.includes('cmtype=page')) {
      return {
        body: {
          query: {
            categorymembers: [
              { title: 'Bolide of Example' }, // already in the pool → deduped
              { title: 'Example Meteorite' }, // fresh → full chain
            ],
          },
        },
      };
    }
    const article = articleBranch(u);
    if (article) return article;
    throw new Error(`unexpected stub URL: ${u}`);
  });

  await walkSubcategoriesOf('Category:Meteorites', 'CELESTIAL_ODDITIES', state);

  const requested = urls
    .filter((u) => u.includes('prop=info|langlinks|pageviews'))
    .flatMap(titlesFromUrl);
  assert.ok(!requested.includes('Bolide of Example'));
  assert.ok(requested.includes('Example Meteorite'));
  assert.ok(urls.some((u) => u.includes('/rest_v1/page/summary/') && u.includes(encodeURIComponent('Example Meteorite'))));
});

test('walkSubcategoriesOf: caches discovered subcategories and skips re-discovery', async () => {
  resetSubcatCacheForTesting();
  resetWikiRateLimitForTesting();
  const urls = installStubFetch((u) => {
    if (u.includes('cmtype=subcat')) {
      return {
        body: { query: { categorymembers: [{ title: 'Category:Cached Subcat Alpha' }] } },
      };
    }
    if (u.includes('cmtype=page')) {
      return { body: { query: { categorymembers: [] } } };
    }
    throw new Error(`unexpected stub URL: ${u}`);
  });

  await walkSubcategoriesOf('Category:Prophecy', 'CULTURAL_LORE', makeState());
  await walkSubcategoriesOf('Category:Prophecy', 'CULTURAL_LORE', makeState());

  const discoveryCalls = urls.filter((u) => u.includes('cmtype=subcat'));
  assert.equal(discoveryCalls.length, 1);
});

test('walkSubcategoriesOf: 429 triggers cooldown without caching failure or re-fetching', async () => {
  resetSubcatCacheForTesting();
  resetWikiRateLimitForTesting();
  const warns: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warns.push(args.map((a) => String(a)).join(' '));
  };
  try {
    const urls = installStubFetch(() => ({
      status: 429,
      body: { error: 'rate limited' },
    }));

    await walkSubcategoriesOf('Category:Curses', 'CULTURAL_LORE', makeState());
    await walkSubcategoriesOf('Category:Curses', 'CULTURAL_LORE', makeState());

    assert.equal(urls.length, 1);
    assert.ok(warns.some((w) => w.includes('429')));
    assert.ok(!warns.some((w) => w.includes('Subcategory discovery failed for Category:Curses')));
  } finally {
    console.warn = originalWarn;
    resetWikiRateLimitForTesting();
    resetSubcatCacheForTesting();
  }
});