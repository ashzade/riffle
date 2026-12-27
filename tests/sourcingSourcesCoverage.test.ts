import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  htmlToText,
  fetchWikiCandidates,
  fetchWikiCategories,
  fetchClevelandCandidates,
  sourceFetchers,
} from '../server/sourcing/sources.js';
import { DEFAULT_SOURCING_CONFIG, SourcingConfig } from '../server/sourcing/config.js';
import { SourcedCandidate } from '../server/sourcing/types.js';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

type Handler = (url: string) => unknown | Promise<unknown>;
function stubFetch(handler: Handler, opts?: { ok?: boolean; throws?: boolean }) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    if (opts?.throws) throw new Error('network down');
    const body = await handler(url);
    return {
      ok: opts?.ok ?? true,
      json: async () => body,
    } as unknown as Response;
  }) as typeof fetch;
  return calls;
}
function cfg(overrides?: Partial<SourcingConfig['sources']>): SourcingConfig {
  return {
    ...structuredClone(DEFAULT_SOURCING_CONFIG),
    batchSize: 10, // perSource = max(10, ceil(10/2)) = 10
    sources: {
      'simple-wiki': { enabled: true, mode: 'review', useRandom: true, categories: [] },
      'en-wiki': { enabled: true, mode: 'publish', useRandom: false, useFeatured: true, useGood: true, categories: [] },
      cleveland: { enabled: true, mode: 'review', fields: ['didYouKnow', 'funFact', 'description'] },
      ...overrides,
    },
  };
}
const para = (s: string) => s;
function extractsFor(titles: string[]) {
  return { query: { pages: titles.map((t, i) => ({ pageid: 100 + i, title: t, extract: para(`${t} first paragraph text here.\n\nSecond paragraph ignored.`) })) } };
}
function routeWiki(sampling: (params: URLSearchParams) => unknown, extracts: unknown = extractsFor([])) {
  return (url: string) => {
    const p = new URL(url).searchParams;
    if (p.get('prop') === 'extracts') return extracts;
    if (p.get('prop') === 'categories') return { query: { pages: [{ pageid: 1, title: 'X', categories: [{ title: 'Category:A' }] }] } };
    return sampling(p);
  };
}

// htmlToText
test('htmlToText strips tags (script/style tags too) and decodes entities', () => {
  assert.equal(htmlToText('<script>alert(1)</script>Hi<style>.x{}</style>'), 'alert(1) Hi .x{}');
  assert.equal(htmlToText('<p>A &amp; B &lt;x&gt; &quot;q&quot; &#39;s&#39; &apos;t&apos; &nbsp; end</p>'), 'A & B <x> "q" \'s\' \'t\' end');
  assert.equal(htmlToText('&#65;&#8364;'), 'A€');
  assert.equal(htmlToText('&#999999999;'), ''); // out of range -> space, trimmed
});
test('htmlToText collapses whitespace and handles empty input', () => {
  assert.equal(htmlToText('  a \n\t  b   c  '), 'a b c');
  assert.equal(htmlToText(''), '');
  assert.equal(htmlToText('   '), '');
  assert.equal(htmlToText('<p></p>'), '');
});

// Wiki: sampling modes
test('simple-wiki random sampling shapes candidates (first paragraph only)', async () => {
  stubFetch(routeWiki((p) => p.get('list') === 'random' ? { query: { random: [{ title: 'Lighthouse' }, { title: 'List: Things' }] } } : {}, extractsFor(['Lighthouse'])));
  const out = await sourceFetchers['simple-wiki'](cfg(), 0);
  assert.equal(out.length, 1);
  assert.deepEqual({ source: out[0].source, itemId: out[0].itemId, title: out[0].title, text: out[0].text, license: out[0].license }, { source: 'simple-wiki', itemId: '100', title: 'Lighthouse', text: 'Lighthouse first paragraph text here.', license: 'CC BY-SA 4.0' });
  assert.equal(out[0].url, 'https://simple.wikipedia.org/wiki/Lighthouse');
  assert.equal(out[0].wordCount, 5);
  assert.equal(out[0].attribution, 'Via Simple English Wikipedia (CC BY-SA 4.0)');
});
test('category sampling rotates by round and en-wiki domain/label', async () => {
  const seen: string[] = [];
  stubFetch(routeWiki((p) => { seen.push(p.get('cmtitle') ?? ''); return { query: { categorymembers: [{ title: 'Alpha' }] } }; }, extractsFor(['Alpha'])));
  const c = cfg({ 'en-wiki': { enabled: true, mode: 'publish', categories: ['Category:One', 'Category:Two'], useFeatured: false, useGood: false } });
  await sourceFetchers['en-wiki'](c, 0); await sourceFetchers['en-wiki'](c, 1); await sourceFetchers['en-wiki'](c, 2);
  assert.deepEqual(seen, ['Category:One', 'Category:Two', 'Category:One']);
});
test('en-wiki featured/good windowing advances by round, fallback to head', async () => {
  const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `Item${i}` }));
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => { const u = String(input); calls.push(u); const p = new URL(u).searchParams;
    if (p.get('prop') === 'extracts') return { ok: true, json: async () => extractsFor(p.get('titles')!.split('|')) } as unknown as Response;
    if (p.get('list') === 'featuredarticles') return { ok: true, json: async () => ({ query: { featuredarticles: mk(15) } }) } as unknown as Response;
    return { ok: true, json: async () => ({ query: { goodarticles: mk(25) } }) } as unknown as Response; }) as typeof fetch;
  const c = cfg();
  const r0 = await fetchWikiCandidates('en-wiki', c, 0);
  const r2 = await fetchWikiCandidates('en-wiki', c, 2); // featured window [20,30) empty -> head 10; good [20,30) -> 5
  assert.ok(r0.length > 0 && r2.length > 0);
  assert.ok(r2.some(x => x.title === 'Item0')); // featured fallback
  assert.ok(r2.some(x => x.title === 'Item20')); // good window
  assert.ok(calls.every(u => u.includes('en.wikipedia.org')));
});
test('wiki: missing/invalid/empty extracts omitted; empty sampling returns []', async () => {
  stubFetch(routeWiki(() => ({ query: { random: [{ title: 'Bad' }, { title: 'Empty' }] } }), { query: { pages: [{ pageid: 1, title: 'Bad', missing: '' }, { pageid: 2, title: 'Empty', extract: '   ' }, { pageid: 3, title: 'Ok', extract: 'Real text.' }] } }));
  assert.equal((await fetchWikiCandidates('simple-wiki', cfg(), 0)).length, 1);
  stubFetch(() => ({ query: { random: [] } }));
  assert.deepEqual(await fetchWikiCandidates('simple-wiki', cfg(), 0), []);
});
test('wiki: non-ok, throwing, and malformed sampling/extract payloads yield []', async () => {
  stubFetch(() => ({ query: { random: [{ title: 'X' }] } }), { ok: false });
  assert.deepEqual(await fetchWikiCandidates('simple-wiki', cfg(), 0), []);
  stubFetch(() => ({}), { throws: true });
  assert.deepEqual(await fetchWikiCandidates('simple-wiki', cfg(), 0), []);
  stubFetch(() => ({ nonsense: true }));
  assert.deepEqual(await fetchWikiCandidates('simple-wiki', cfg(), 0), []);
  // sampling ok but extracts malformed
  stubFetch((url) => new URL(url).searchParams.get('prop') === 'extracts' ? {} : { query: { random: [{ title: 'X' }] } });
  assert.deepEqual(await fetchWikiCandidates('simple-wiki', cfg(), 0), []);
});
test('fetchWikiCategories maps pageid to category titles, batches at 20', async () => {
  const calls: string[] = [];
  stubFetch((url) => { calls.push(url); const titles = new URL(url).searchParams.get('titles')!.split('|'); return { query: { pages: titles.map((t) => ({ pageid: 500 + Number(t.slice(1)), title: t, categories: [{ title: 'Category:' + t }] })) } }; });
  const cands: SourcedCandidate[] = Array.from({ length: 21 }, (_, i) => ({ source: 'en-wiki', itemId: String(i), title: `T${i}`, url: '', text: 'x', wordCount: 1, license: 'l', licenseUrl: '', attribution: '' }));
  const map = await fetchWikiCategories('en-wiki', cands);
  assert.equal(calls.length, 2);
  assert.equal(map.size, 21);
  assert.deepEqual(map.get('500'), ['Category:T0']);
  stubFetch(() => ({ query: {} }));
  assert.equal((await fetchWikiCategories('en-wiki', cands.slice(0, 1))).size, 0);
});

// Cleveland
const cmaArt = (over: Record<string, unknown> = {}) => ({ id: 42, title: 'Vase', didYouKnow: '<p>Fun &amp; <i>facts</i> here.</p>', description: 'Should not win.', image: { url: 'https://img/x.jpg' }, ...over });
test('cleveland: data.data envelope, first configured field, nested image', async () => {
  const calls = stubFetch(() => ({ data: [cmaArt()] }));
  const out = await sourceFetchers.cleveland(cfg(), 0);
  assert.equal(out.length, 1);
  assert.deepEqual({ source: out[0].source, itemId: out[0].itemId, title: out[0].title, text: out[0].text, imageUrl: out[0].imageUrl, license: out[0].license }, { source: 'cleveland', itemId: '42', title: 'Vase', text: 'Fun & facts here.', imageUrl: 'https://img/x.jpg', license: 'CC0 1.0' });
  assert.equal(out[0].url, 'https://clevelandart.org/collection/object/42');
  assert.equal(out[0].wordCount, 4);
  assert.match(calls[0], /limit=100&offset=0$/);
});
test('cleveland: artworks + bare-array envelopes, nested fields, field priority & fallback', async () => {
  stubFetch(() => ({ artworks: [cmaArt({ id: 1, didYouKnow: '', funFact: { text: 'Nested fact.' }, image: 'https://img/direct.jpg' }), cmaArt({ id: 2, didYouKnow: null, funFact: '', description: 'Desc only.' })] }));
  const out = await fetchClevelandCandidates(cfg(), 1);
  assert.deepEqual(out.map(o => [o.itemId, o.text]), [['1', 'Nested fact.'], ['2', 'Desc only.']]);
  stubFetch(() => [cmaArt({ id: 9 })]);
  assert.equal((await fetchClevelandCandidates(cfg(), 0)).length, 1);
});
test('cleveland: default fields when unconfigured; custom fields respected', async () => {
  stubFetch(() => ({ data: [{ id: 3, name: 'Named', funFact: 'Default field works.' }] }));
  const noFields = cfg({ cleveland: { enabled: true, mode: 'review' } });
  assert.equal((await fetchClevelandCandidates(noFields, 0))[0].title, 'Named');
  stubFetch(() => ({ data: [{ id: 4, didYouKnow: 'Ignored', customNote: 'Chosen.' }] }));
  const custom = cfg({ cleveland: { enabled: true, mode: 'review', fields: ['customNote'] } });
  assert.equal((await fetchClevelandCandidates(custom, 0))[0].text, 'Chosen.');
});
test('cleveland: skips missing id, disallowed license, no usable text; allows CC0/absent', async () => {
  stubFetch(() => ({ data: [
    { title: 'NoId', didYouKnow: 'x' },
    { id: 5, license: 'All Rights Reserved', didYouKnow: 'Blocked.' },
    { id: 6, license: 'CC0 1.0', didYouKnow: '   ' },
    { id: 7, didYouKnow: 'Kept.' },
    { id: 8, imageLicense: 'public domain', didYouKnow: 'Also kept.' },
  ] }));
  assert.deepEqual((await fetchClevelandCandidates(cfg(), 0)).map(o => o.itemId), ['7', '8']);
});
test('cleveland: non-ok, throwing, malformed payloads return []; offset varies by round', async () => {
  stubFetch(() => ({ data: [cmaArt()] }), { ok: false });
  assert.deepEqual(await fetchClevelandCandidates(cfg(), 0), []);
  stubFetch(() => ({}), { throws: true });
  assert.deepEqual(await fetchClevelandCandidates(cfg(), 0), []);
  stubFetch(() => ({ data: 'not-an-array' }));
  assert.deepEqual(await fetchClevelandCandidates(cfg(), 0), []);
  const calls = stubFetch(() => ({ data: [] }));
  await fetchClevelandCandidates(cfg(), 3);
  assert.match(calls[0], /offset=\d+$/); assert.notEqual(calls[0], 'https://api.clevelandart.org/api/v1/artworks?limit=100&offset=0');
});
