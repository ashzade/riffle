import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { dedupeRichnessComparator, chooseDedupeKeep, dedupeActiveTopics, type DedupeCandidate } from '../server/archiveDedupe.ts';
import { europeanaAdapter, esaAdapter, inaturalistAdapter, pexelsAdapter } from '../server/mediaSources/optional.ts';
import { buildShareUrl as serverBuildShareUrl, injectOgTags, sharePreviewMiddleware } from '../server/share.ts';
import { buildShareUrl as clientBuildShareUrl } from '../src/utils/shareUrl.ts';
import { wikipediaAdapter } from '../server/mediaSources/wikipedia.ts';
import { fetchServingGroups, fetchRankedCatalog } from '../src/services/topicCatalog.ts';
import { locAdapter } from '../server/mediaSources/loc.ts';
import { smithsonianAdapter } from '../server/mediaSources/smithsonian.ts';
import { clampForShare } from '../src/utils/share.ts';
import { setCardsInPoolForTesting } from '../server/contentPool.ts';
import { NARRATIVE_GROUPS } from '../src/data/curationConfig.ts';

// ---------- helpers ----------
const ctx = { signal: new AbortController().signal, rungsLeft: 1 } as any;
function topic(over: Record<string, unknown> = {}): any {
  return { title: 'Mars', category: 'space', clean: 'Mars', tokens: ['mars'], aliases: [], ...over };
}
function cand(over: Partial<DedupeCandidate> & { id: string }): DedupeCandidate {
  return { nCards: 0, nChap: 0, quality: 0, publishedAt: 0, ...over };
}
const realFetch = globalThis.fetch;
let handler: (url: string, init?: any) => any = () => { throw new Error('no fetch handler'); };
(globalThis as any).fetch = async (url: any, init?: any) => handler(String(url), init);
after(() => { (globalThis as any).fetch = realFetch; });
function jsonRes(body: unknown, ok = true, status = ok ? 200 : 500) {
  return { ok, status, json: async () => body };
}
const savedEnv: Record<string, string | undefined> = {};
function setEnv(k: string, v: string | undefined) { if (!(k in savedEnv)) savedEnv[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
beforeEach(() => { for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } handler = () => { throw new Error('no fetch handler'); }; });

// ---------- archiveDedupe ----------
test('dedupeRichnessComparator: nCards, chapters, quality, oldest, canonical, id', () => {
  const cmp = dedupeRichnessComparator(new Set(['canon']));
  assert.ok(cmp(cand({ id: 'a', nCards: 5 }), cand({ id: 'b', nCards: 3 })) < 0);
  assert.ok(cmp(cand({ id: 'a', nCards: 3, nChap: 2 }), cand({ id: 'b', nCards: 3 })) < 0);
  assert.ok(cmp(cand({ id: 'a', nCards: 3, nChap: 1, quality: 9 }), cand({ id: 'b', nCards: 3, nChap: 1, quality: 2 })) < 0);
  assert.ok(cmp(cand({ id: 'a', nCards: 1, publishedAt: 1 }), cand({ id: 'b', nCards: 1, publishedAt: 2 })) < 0);
  assert.ok(cmp(cand({ id: 'zz', nCards: 1 }), cand({ id: 'canon', nCards: 1 })) > 0, 'canonical wins tie');
  assert.ok(cmp(cand({ id: 'a', nCards: 1 }), cand({ id: 'b', nCards: 1 })) < 0);
  assert.equal(cmp(cand({ id: 'a', nCards: 1 }), cand({ id: 'a', nCards: 1 })), 0);
});

test('chooseDedupeKeep: richest kept, deck-bearing never retired for 0-card row', () => {
  const rich = cand({ id: 'rich', nCards: 4, publishedAt: 9 });
  const poor = cand({ id: 'poor', nCards: 0, quality: 100, publishedAt: 1 });
  const { keep, retired } = chooseDedupeKeep([poor, rich]);
  assert.equal(keep.id, 'rich'); assert.deepEqual(retired.map((r) => r.id), ['poor']);
  // single candidate
  assert.deepEqual(chooseDedupeKeep([rich]), { keep: rich, retired: [] });
  // canonical tie-break
  assert.equal(chooseDedupeKeep([cand({ id: 'alias' }), cand({ id: 'canon' })], new Set(['canon'])).keep.id, 'canon');
});

test('dedupeActiveTopics: no-op DB returns empty result', async () => {
  assert.deepEqual(await dedupeActiveTopics(), { groups: 0, retired: [] });
  assert.deepEqual(await dedupeActiveTopics({ by: 'test' }), { groups: 0, retired: [] });
});

// ---------- server/share: buildShareUrl + injectOgTags ----------
test('server buildShareUrl: default origin, encoding, c only when >0', () => {
  assert.equal(serverBuildShareUrl('abc'), 'https://riffle.app/?t=abc');
  assert.equal(serverBuildShareUrl('a b&c', 0), 'https://riffle.app/?t=a%20b%26c');
  assert.equal(serverBuildShareUrl('a b&c', -1), 'https://riffle.app/?t=a%20b%26c');
  assert.equal(serverBuildShareUrl('id', 3, 'https://example.test'), 'https://example.test/?t=id&c=3');
  assert.equal(serverBuildShareUrl('id', 1, ''), 'https://riffle.app/?t=id&c=1');
});

const baseHtml = `<!doctype html><html><head><title>Old</title>
<meta name="description" content="old" />
<meta property="og:title" content="old" />
<meta property="og:description" content="old" />
<meta property="og:type" content="website" />
<meta property="og:url" content="https://old/" />
<meta name="twitter:card" content="summary" />
</head><body></body></html>`;
const card: any = { title: 'A & "B" <C>', hookSection: { rawText: 'Hook   with\n  whitespace & <tags>' }, imageUrl: 'https://img.test/x.jpg?a=1&b=2' };

test('injectOgTags: replaces existing tags, escapes, strips hook whitespace', () => {
  const out = injectOgTags(baseHtml, card, 'https://x/?t=1&a=2');
  assert.match(out, /<title>A &amp; &quot;B&quot; &lt;C&gt;<\/title>/);
  assert.match(out, /og:description" content="Hook with whitespace &amp; &lt;tags&gt;"/);
  assert.match(out, /og:type" content="article"/);
  assert.match(out, /og:url" content="https:\/\/x\/\?t=1&amp;a=2"/);
  assert.match(out, /twitter:card" content="summary_large_image"/);
  assert.match(out, /og:image" content="https:\/\/img\.test\/x\.jpg\?a=1&amp;b=2"/);
  assert.match(out, /twitter:image" content="https:\/\/img\.test\/x\.jpg\?a=1&amp;b=2"/);
  assert.doesNotMatch(out, />old</);
});

test('injectOgTags: inserts missing tags before </head>, no image => summary + fallback to title hook', () => {
  const bare = '<html><head><title>T</title></head></html>';
  const out = injectOgTags(bare, { title: 'Plain Title' } as any, 'https://x/');
  assert.match(out, /og:title" content="Plain Title"/);
  assert.match(out, /twitter:card" content="summary"/);
  assert.doesNotMatch(out, /og:image/);
  // videoThumbnailUrl fallback
  const out2 = injectOgTags(bare, { title: 'T', videoThumbnailUrl: 'https://v.test/p.jpg' } as any, 'https://x/');
  assert.match(out2, /og:image" content="https:\/\/v\.test\/p\.jpg"/);
});

test('injectOgTags: long hook clamps on word boundary (and hard-cuts when no boundary >50%)', () => {
  const long = 'word '.repeat(60).trim();
  const out = injectOgTags('<head><title>T</title></head>', { title: 'T', hookSection: { rawText: long } } as any, 'u');
  assert.match(out, /og:description" content="[^"]*…"/);
  const unbroken = 'a'.repeat(300);
  const out2 = injectOgTags('<head><title>T</title></head>', { title: 'T', hookSection: { rawText: unbroken } } as any, 'u');
  assert.ok(out2.includes('a'.repeat(200) + '…'));
});

// ---------- server/share: middleware ----------
function mockExchange(query: Record<string, unknown>, method = 'GET', headers: Record<string, string> = { accept: 'text/html' }) {
  const state: any = { next: 0, type: '', body: '' };
  const req: any = { method, query, headers, protocol: 'http', get: (n: string) => (n === 'host' ? 'test.local' : undefined) };
  const res: any = { type(t: string) { state.type = t; return this; }, send(b: string) { state.body = b; return this; } };
  const next = () => { state.next++; };
  return { req, res, next, state };
}
const factyCard: any = { id: 'good-1', title: 'Good Story', hookSection: { rawText: 'A hook.' }, facts: Array.from({ length: 5 }, (_, i) => ({ id: `f${i}` })) };

test('sharePreviewMiddleware: dev / non-GET / no t / non-html all pass through', async () => {
  setCardsInPoolForTesting([factyCard]);
  try {
    let m = mockExchange({ t: 'good-1' }); await sharePreviewMiddleware('/nonexistent', false)(m.req, m.res, m.next); assert.equal(m.state.next, 1);
    m = mockExchange({ t: 'good-1' }, 'POST'); await sharePreviewMiddleware('/nonexistent', true)(m.req, m.res, m.next); assert.equal(m.state.next, 1);
    m = mockExchange({}); await sharePreviewMiddleware('/nonexistent', true)(m.req, m.res, m.next); assert.equal(m.state.next, 1);
    m = mockExchange({ t: 42 }); await sharePreviewMiddleware('/nonexistent', true)(m.req, m.res, m.next); assert.equal(m.state.next, 1);
    m = mockExchange({ t: 'good-1' }, 'GET', { accept: 'application/json' }); await sharePreviewMiddleware('/nonexistent', true)(m.req, m.res, m.next); assert.equal(m.state.next, 1);
    m = mockExchange({ t: 'unknown-id' }); await sharePreviewMiddleware('/nonexistent', true)(m.req, m.res, m.next); assert.equal(m.state.next, 1, 'unknown id falls through');
  } finally { setCardsInPoolForTesting([]); }
});

test('sharePreviewMiddleware: known card serves OG html; missing file and sub-5-fact fall through', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'riffle-share-'));
  const indexPath = join(dir, 'index.html'); writeFileSync(indexPath, baseHtml);
  setCardsInPoolForTesting([factyCard, { ...factyCard, id: 'thin', facts: [] }]);
  try {
    const m = mockExchange({ t: 'good-1', c: '2' }, 'GET', { accept: 'text/html', 'x-forwarded-proto': 'https, http' });
    await sharePreviewMiddleware(indexPath, true)(m.req, m.res, m.next);
    assert.equal(m.state.next, 0); assert.equal(m.state.type, 'html');
    assert.match(m.state.body, /<title>Good Story<\/title>/);
    assert.match(m.state.body, /og:url" content="https:\/\/test\.local\/\?t=good-1&amp;c=2"/);
    const m2 = mockExchange({ t: 'good-1' }); await sharePreviewMiddleware(join(dir, 'missing.html'), true)(m2.req, m2.res, m2.next);
    assert.equal(m2.state.next, 1, 'unreadable base passes through');
    const m3 = mockExchange({ t: 'thin' }); await sharePreviewMiddleware(indexPath, true)(m3.req, m3.res, m3.next);
    assert.equal(m3.state.next, 1, 'sub-5-fact falls through to archive (empty here)');
  } finally { setCardsInPoolForTesting([]); }
});

// ---------- src/utils/shareUrl + share clamp ----------
test('client buildShareUrl: no window origin, no cardId, index rules, encoding', () => {
  assert.equal(clientBuildShareUrl({} as any), '');
  assert.equal(clientBuildShareUrl({ cardId: 'a b' } as any), '/?t=a%20b');
  assert.equal(clientBuildShareUrl({ cardId: 'id' } as any, 0), '/?t=id');
  assert.equal(clientBuildShareUrl({ cardId: 'id' } as any, -2), '/?t=id');
  assert.equal(clientBuildShareUrl({ cardId: 'id' } as any, 4), '/?t=id&c=4');
});
test('clampForShare: trim, word-boundary, hard cut, custom max', () => {
  assert.equal(clampForShare('  hi  '), 'hi');
  assert.equal(clampForShare('x'.repeat(120), 50), 'x'.repeat(50) + '…');
  const out = clampForShare('word '.repeat(30).trim(), 60);
  assert.ok(out.endsWith('…') && out.slice(0, -1).length <= 60 && !out.slice(0, -1).endsWith(' '));
});

// ---------- topicCatalog ----------
test('fetchServingGroups: catalog order, dedupe, drops unknown; failures fail-open', async () => {
  handler = () => jsonRes({ groupsWithCards: ['SCIENTIFIC_PHENOMENON', 'HISTORICAL_MYSTERY', 'HISTORICAL_MYSTERY', 'NOPE', 42] });
  assert.deepEqual(await fetchServingGroups(), ['HISTORICAL_MYSTERY', 'SCIENTIFIC_PHENOMENON']);
  handler = () => jsonRes({ groupsWithCards: [] }); assert.equal(await fetchServingGroups(), null);
  handler = () => jsonRes({ groupsWithCards: 'x' }); assert.equal(await fetchServingGroups(), null);
  handler = () => jsonRes(null); assert.equal(await fetchServingGroups(), null);
  handler = () => jsonRes({}, false); assert.equal(await fetchServingGroups(), null);
  handler = () => { throw new Error('down'); }; assert.equal(await fetchServingGroups(), null);
});

test('fetchRankedCatalog: preserves server order, filters groups/categories, dedupes', async () => {
  let seenInit: any;
  handler = (_u, init) => { seenInit = init; return jsonRes({ groups: ['CULTURAL_LORE', 'HISTORICAL_MYSTERY', 'CULTURAL_LORE', 'BAD'], categories: { CULTURAL_LORE: ['Category:Urban legends', 'Category:Nope', 'Category:Urban legends'], HISTORICAL_MYSTERY: 'nope' } }); };
  const r = await fetchRankedCatalog();
  assert.deepEqual(r?.groups, ['CULTURAL_LORE', 'HISTORICAL_MYSTERY']);
  assert.deepEqual(r?.categories, { CULTURAL_LORE: ['Category:Urban legends'] });
  assert.equal(seenInit?.headers, undefined, 'no token without localStorage');
});

test('fetchRankedCatalog: empty groups / non-object / !ok / throw fail-open', async () => {
  handler = () => jsonRes({ groups: [], categories: {} }); assert.equal(await fetchRankedCatalog(), null);
  handler = () => jsonRes('str'); assert.equal(await fetchRankedCatalog(), null);
  handler = () => jsonRes({ groups: ['BAD'] }); assert.equal(await fetchRankedCatalog(), null);
  handler = () => jsonRes({ groups: ['HISTORICAL_MYSTERY'] }, false); assert.equal(await fetchRankedCatalog(), null);
  handler = () => { throw new Error('x'); }; assert.equal(await fetchRankedCatalog(), null);
});

// ---------- optional adapters ----------
test('europeana: applies, manifest + file fallback, license/coverage/url gates', async () => {
  assert.equal(europeanaAdapter.applies(topic({ title: 'Roman Empire' })), true);
  assert.equal(europeanaAdapter.applies(topic({ title: 'Quantum Physics', category: 'science' })), false);
  setEnv('EUROPEANA_API_KEY', 'k');
  handler = (url) => { assert.match(url, /europeana\.eu/); return jsonRes({ results: [
    { title: ['Mars rover'], dc_description: [''], rights: 'Public Domain Mark 1.0', aggregations: { iiif_manifest: [{ '@id': 'https://e.test/m.jpg' }] } },
    { title: ['Mars'], rights: 'CC BY', aggregations: { file: [{ '@id': 'https://e.test/f.jpg' }] } },
    { title: ['Mars'], rights: 'All Rights Reserved', aggregations: { file: [{ '@id': 'https://e.test/bad.jpg' }] } },
    { title: ['Mars'], rights: 'CC0', aggregations: { file: [{ '@id': 'ftp://x' }] } },
    { title: ['Unrelated'], rights: 'CC0', aggregations: { file: [{ '@id': 'https://e.test/low.jpg' }] } },
    { title: ['Mars'], rights: 'CC0', aggregations: {} },
  ] }); };
  const out = await europeanaAdapter.search(topic(), ctx);
  assert.deepEqual(out.map((c) => c.url), ['https://e.test/m.jpg', 'https://e.test/f.jpg']);
  assert.equal(out[0].attribution, 'Mars rover · Public Domain Mark 1.0 · via Europeana');
});

test('esa: applies by qid/keyword, results + hits fallback, gates', async () => {
  assert.equal(esaAdapter.applies(topic({ instanceOf: ['Q11425'] })), true);
  assert.equal(esaAdapter.applies(topic({ title: 'History', category: 'science' })), false);
  handler = () => jsonRes({ hits: [
    { thumbnail: 'https://esa.test/mars.jpg', title: 'Mars orbit', description: '' },
    { preview: 'https://esa.test/mars2.jpg', title: 'Mars', description: '' },
    { url: 'not-a-url', title: 'Mars', description: '' },
    { thumbnail: 'https://esa.test/low.jpg', title: 'Unrelated', description: '' },
  ] });
  const out = await esaAdapter.search(topic(), ctx);
  assert.deepEqual(out.map((c) => c.url), ['https://esa.test/mars.jpg', 'https://esa.test/mars2.jpg']);
  handler = () => jsonRes({ results: [] }); assert.deepEqual(await esaAdapter.search(topic(), ctx), []);
});

test('inaturalist: GBIF media fetch, license preference, cap 3, error/skip branches', async () => {
  assert.equal(inaturalistAdapter.applies(topic({ instanceOf: ['Q16621'] })), true);
  assert.equal(inaturalistAdapter.applies(topic({ title: 'Mars' })), false);
  handler = (url) => {
    if (url.includes('/media')) {
      const id = decodeURIComponent(url.split('/occurrence/')[1].split('/media')[0]);
      if (id === 'boom') throw new Error('media down');
      return jsonRes({ results: [
        { type: 'STILLIMAGE', license: 'CC BY', '@id': 'https://gbif.test/' + id + '.jpg' },
        { type: 'AUDIO', license: 'CC0', '@id': 'https://gbif.test/audio.ogg' },
      ] });
    }
    return jsonRes({ results: [
      { identifier: '1', scientificName: 'Mars plantus', species: 'Mars' },
      { identifier: '2', scientificName: 'Mars fishus', species: 'Mars' },
      { identifier: '3', scientificName: 'Mars birdus', species: 'Mars' },
      { identifier: '4', scientificName: 'Mars insectus', species: 'Mars' },
      { identifier: 'boom', scientificName: 'Mars boom', species: 'Mars' },
      { scientificName: 'Mars no-id', species: 'Mars' },
    ] });
  };
  const out = await inaturalistAdapter.search(topic(), ctx);
  assert.equal(out.length, 3, 'capped at 3, media-error and id-less skipped');
  assert.equal(out[0].title, 'Mars plantus');
});

test('inaturalist: bad-license-only media skipped, CC0-less fallback picks first media', async () => {
  handler = (url) => url.includes('/media')
    ? jsonRes({ results: [{ type: 'STILLIMAGE', license: 'All Rights Reserved', '@id': 'https://gbif.test/x.jpg' }] })
    : jsonRes({ results: [{ identifier: '9', scientificName: 'Mars thing', species: 'Mars' }] });
  assert.deepEqual(await inaturalistAdapter.search(topic(), ctx), []);
  handler = (url) => url.includes('/media')
    ? jsonRes({ results: [{ type: 'STILLIMAGE', '@id': 'https://gbif.test/y.jpg' }] })
    : jsonRes({ results: [{ identifier: '9', scientificName: 'Mars thing', species: 'Mars' }] });
  const out = await inaturalistAdapter.search(topic(), ctx);
  assert.equal(out.length, 1); assert.equal(out[0].license, 'CC0');
});

test('pexels: no key => [], applies false, sd/medium preference and first fallback', async () => {
  setEnv('PEXELS_API_KEY', undefined);
  assert.equal(pexelsAdapter.applies(topic()), false);
  assert.deepEqual(await pexelsAdapter.search(topic(), ctx), []);
  setEnv('PEXELS_API_KEY', 'pk');
  handler = (url, init) => { assert.equal(init.headers.Authorization, 'pk'); return jsonRes({ videos: [
    { url: 'https://pexels.test/mars', image: 'https://pexels.test/poster.jpg', duration: 30, user: { name: 'Ada' }, video_files: [{ quality: 'hd', link: 'https://pexels.test/hd.mp4' }, { quality: 'sd', link: 'https://pexels.test/sd.mp4' }] },
    { url: 'https://pexels.test/other', image: 'https://pexels.test/p2.jpg', duration: 10, video_files: [{ quality: 'hd', link: 'https://pexels.test/only.mp4' }] },
    { url: 'https://pexels.test/nolink', video_files: [{ quality: 'hd' }] },
  ] }); };
  const out = await pexelsAdapter.search(topic(), ctx);
  assert.deepEqual(out.map((c) => c.url), ['https://pexels.test/sd.mp4', 'https://pexels.test/only.mp4']);
  assert.equal(out[0].attribution, 'Ada · Pexels License · decorative background');
  assert.equal(out[1].durationSec, 10);
});

// ---------- loc ----------
test('loc: applies, PD-only, format vs extension file pick, relative url, empty', async () => {
  assert.equal(locAdapter.applies(topic({ title: 'Civil War 1863' })), true);
  assert.equal(locAdapter.applies(topic({ title: 'Quantum Physics' })), false);
  handler = () => jsonRes({ items: [
    { '@rights': 'No Known Restrictions', '@title': 'Mars history', '@description': '', '@files': [{ file: [{ '@format': 'image/jpeg', '@id': '/service/mars.jpg' }] }] },
    { '@rights': 'All Rights Reserved', '@title': 'Mars', '@files': [{ file: [{ '@format': 'image/jpeg', '@id': 'https://loc.test/x.jpg' }] }] },
    { '@title': 'Mars', files: [{ file: [{ '@id': 'https://loc.test/mars.tiff' }] }] },
    { '@title': 'Unrelated', '@files': [{ file: [{ '@format': 'image/jpeg', '@id': 'https://loc.test/low.jpg' }] }] },
    { '@title': 'Mars', '@files': [{ file: [{ '@format': 'video/mp4', '@id': 'https://loc.test/v.mp4' }] }] },
    { '@title': 'Mars' },
  ] });
  const out = await locAdapter.search(topic(), ctx);
  assert.deepEqual(out.map((c) => c.url), ['https://www.loc.gov/service/mars.jpg', 'https://loc.test/mars.tiff']);
  handler = () => jsonRes({ items: [] }); assert.deepEqual(await locAdapter.search(topic(), ctx), []);
  handler = () => jsonRes({}); assert.deepEqual(await locAdapter.search(topic(), ctx), []);
});

// ---------- smithsonian ----------
const siRow = (over: Record<string, unknown> = {}) => ({ title: 'Mars artifact', content: { descriptiveNonRepeating: { title: { content: 'Mars artifact' }, description: { content: 'A Mars thing' }, data_source: 'Smithsonian', online_media: { media: [{ type: 'Images', content: 'https://si.test/mars.jpg' }] } } }, ...over });
test('smithsonian: no key => [], empty rows, Images preference + first fallback', async () => {
  setEnv('SMITHSONIAN_API_KEY', undefined); setEnv('VITE_SMITHSONIAN_API_KEY', undefined);
  assert.equal(smithsonianAdapter.applies(topic()), true);
  assert.deepEqual(await smithsonianAdapter.search(topic(), ctx), []);
  setEnv('SMITHSONIAN_API_KEY', 'si-key');
  handler = () => jsonRes({ response: { rows: [] } }); assert.deepEqual(await smithsonianAdapter.search(topic(), ctx), []);
  const fallbackRow = siRow(); (fallbackRow.content.descriptiveNonRepeating.online_media.media as any[])[0].type = 'Other';
  handler = () => jsonRes({ response: { rows: [fallbackRow] } });
  const out = await smithsonianAdapter.search(topic(), ctx);
  assert.equal(out.length, 1); assert.equal(out[0].attribution, 'Smithsonian · CC0 · via Smithsonian Open Access');
});

test('smithsonian: bad url skipped; multi-row low coverage dropped; single-row token floor kept', async () => {
  setEnv('SMITHSONIAN_API_KEY', 'k');
  handler = () => jsonRes({ response: { rows: [siRow({ title: 'Mars', content: { descriptiveNonRepeating: { online_media: { media: [{ type: 'Images', content: 'ftp://x' }] } } } })] } });
  assert.deepEqual(await smithsonianAdapter.search(topic(), ctx), []);
  const low = siRow({ title: 'Unrelated thing', content: { descriptiveNonRepeating: { title: { content: 'Unrelated thing' }, description: { content: 'Nothing relevant' }, data_source: 'Smithsonian', online_media: { media: [{ type: 'Images', content: 'https://si.test/low.jpg' }] } } } });
  handler = () => jsonRes({ response: { rows: [low, siRow()] } });
  assert.equal((await smithsonianAdapter.search(topic(), ctx)).length, 1, 'low-coverage row dropped when rows>1');
  handler = () => jsonRes({ response: { rows: [low] } });
  assert.deepEqual(await smithsonianAdapter.search(topic(), ctx), [], 'single row without any token dropped');
  const tokenInTitle = siRow({ title: 'Mars unrelated' }); // coverage 1 via tokens? title contains mars
  handler = () => jsonRes({ response: { rows: [tokenInTitle] } });
  assert.equal((await smithsonianAdapter.search(topic(), ctx)).length, 1);
});

// ---------- wikipedia ----------
test('wikipedia: lead image accepted (artist stripped, license ok), article media image + audio skip', async () => {
  const seen: string[] = [];
  handler = (url) => {
    seen.push(url);
    if (url.includes('action=query') && url.includes('prop=pageimages')) return jsonRes({ query: { pages: [{ title: 'Mars', imageinfo: [{ url: 'https://up.test/Mars.jpg', thumburl: 'https://up.test/thumb.jpg', width: 1600, height: 900, extmetadata: { LicenseShortName: { value: 'CC BY-SA 4.0' }, Artist: { value: '<a href="#">Ada</a>' }, ImageDescription: { value: '<p>A <b>Mars</b> view</p>' } } }] }] } });
    if (url.includes('action=parse')) return jsonRes({ parse: { text: '<p><a href="/wiki/File:Mars_photo.jpg"><img src="x"/></a></p>' } });
    if (url.includes('prop=imageinfo')) return jsonRes({ query: { pages: [{ title: 'File:Mars photo.jpg', imageinfo: [{ url: 'https://up.test/Mars_photo.jpg', thumburl: 'https://up.test/Mars_photo_thumb.jpg', width: 1200, height: 800, mime: 'image/jpeg', extmetadata: { LicenseShortName: { value: 'CC BY' }, Artist: { value: 'Bob' }, ImageDescription: { value: 'Mars photo' } } }] }] } });
    throw new Error('unexpected ' + url);
  };
  const out = await wikipediaAdapter.search(topic(), ctx);
  assert.ok(seen[0].includes('titles=Mars'));
  assert.ok(out.some((c) => c.url === 'https://up.test/Mars.jpg' && c.attribution.startsWith('Ada ·')), 'lead accepted');
  assert.ok(out.some((c) => c.url === 'https://up.test/Mars_photo.jpg' && c.features.relevance === 0.85), 'article image included');
});

test('wikipedia: bad-license lead excluded, logo lead excluded, lead fetch failure still returns article media', async () => {
  handler = (url) => {
    if (url.includes('prop=pageimages')) return jsonRes({ query: { pages: [{ title: 'Mars', imageinfo: [{ url: 'https://up.test/x.jpg', width: 1600, height: 900, extmetadata: { LicenseShortName: { value: 'All Rights Reserved' } } }] }] } });
    if (url.includes('action=parse')) return jsonRes({ parse: { text: '' } });
    throw new Error('unexpected ' + url);
  };
  assert.deepEqual(await wikipediaAdapter.search(topic(), ctx), []);
  handler = (url) => {
    if (url.includes('prop=pageimages')) return jsonRes({ query: { pages: [{ title: 'Mars logo', imageinfo: [{ url: 'https://up.test/logo.png', width: 100, height: 100, extmetadata: { LicenseShortName: { value: 'CC BY' } } }] }] } });
    if (url.includes('action=parse')) return jsonRes({ parse: { text: '' } });
    throw new Error('unexpected ' + url);
  };
  assert.deepEqual(await wikipediaAdapter.search(topic(), ctx), [], 'unsafe/visual-failing lead dropped');
  handler = (url) => { if (url.includes('action=parse')) return jsonRes({ parse: { text: '' } }); return jsonRes({}, false); };
  assert.deepEqual(await wikipediaAdapter.search(topic(), ctx), [], 'lead !ok swallowed, empty article');
});

test('wikipedia: disambiguator uses topic.title for the lead query', async () => {
  let first = '';
  handler = (url) => { if (!first) first = url; if (url.includes('action=parse')) return jsonRes({ parse: { text: '' } }); return jsonRes({ query: { pages: [] } }); };
  await wikipediaAdapter.search(topic({ title: 'Mars (planet)', clean: 'Mars', disambiguator: '(planet)' }), ctx);
  assert.ok(first.includes('titles=Mars%20(planet)'), first);
});
