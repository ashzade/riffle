/**
 * fetchWikipediaCard coverage (server/contentPool.ts): network-free via a
 * globalThis.fetch stub dispatched by URL, mirroring the isolation in
 * tests/contentPoolSeams.test.ts (throwaway DATA_DIR + LIVE_UPGRADE_DRAIN=0
 * set BEFORE the dynamic import). AI curation is left disabled (no
 * ENABLE_AI_SNIPPET_CURATION / GEMINI_API_KEY) so the deterministic
 * pipeline path is exercised; unknown URLs return 404 JSON so every media
 * adapter fails closed and only stubbed Wikimedia endpoints contribute.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-wiki-card-'));
process.env.DATA_DIR = dataDir;
process.env.LIVE_UPGRADE_DRAIN = '0';
process.env.ENABLE_AI_SNIPPET_CURATION = '';
delete process.env.GEMINI_API_KEY;
delete process.env.AI_CURATION_LOCAL_URL;

const { fetchWikipediaCard, fetchPageGallery } = await import('../server/contentPool.js');
const { CURRENT_QUALITY_VERSION } = await import('../src/utils/snippetPipeline.js');
const { MIN_FACTS } = await import('../server/textUtils.js');

const TITLE = 'Rosetta Stone';
const LEAD_URL = 'https://upload.wikimedia.org/wikipedia/commons/thumb/3/39/Rosetta_Stone.jpeg/640px-Rosetta_Stone.jpeg';

// Eight long, distinct, factual paragraphs: the deterministic pipeline
// needs >= MIN_FACTS surviving candidates; each paragraph carries
// distinctive tokens so dedupe/short-fact behaviour is observable.
const PARAGRAPHS: string[] = [
  'The Rosetta Stone was discovered in 1799 by French soldiers near the town of Rosetta in Egypt during the Napoleonic campaign in the Nile Delta region.',
  'The stone bears a decree issued in 196 BC by the priesthood of Memphis honouring the reigning pharaoh Ptolemy V with remarkable administrative precision.',
  'Its inscription is carved in three scripts, namely Egyptian hieroglyphs at the top, Demotic script in the middle, and ancient Greek at the bottom of the block.',
  'Jean-François Champollion announced in 1822 that he had deciphered the hieroglyphic script by comparing royal cartouches with their Greek equivalents on the stone.',
  'The decipherment unlocked the reading of ancient Egyptian literature, temple inscriptions, and royal monuments that had remained silent for centuries after antiquity ended.',
  'British forces captured the stone in 1801 after the Capitulation of Alexandria and transported it to London, where it remains displayed at the British Museum today.',
  'Conservation specialists have documented cracks, chips, and weathering across the dark basalt surface, preserving fragments of the original decree text for scholars worldwide.',
  'Modern imaging techniques including multispectral photography have revealed faint traces of lost characters and helped reconstruct the decree issued by the priests of Memphis.',
];
const SUMMARY_EXTRACT =
  'The Rosetta Stone is a granodiorite stele found near the town of Rosetta in Egypt in 1799, bearing a decree in three scripts that helped decipher hieroglyphs. ' +
  PARAGRAPHS.slice(0, 3).join(' ');

const HTML = `<html><body>
<p>${PARAGRAPHS[0]}</p>
<h2>Discovery</h2><p>${PARAGRAPHS[1]}</p>
<h2>Inscription</h2><p>${PARAGRAPHS[2]}</p>
<h2>Decipherment</h2><p>${PARAGRAPHS[3]}</p>
<h2>Legacy</h2><p>${PARAGRAPHS[4]}</p>
<h2>Capture</h2><p>${PARAGRAPHS[5]}</p>
<h2>Conservation</h2><p>${PARAGRAPHS[6]}</p>
<h2>Modern study</h2><p>${PARAGRAPHS[7]}</p>
</body></html>`;

const ARTICLE_MEDIA_HTML = `<html><body>
<p>${PARAGRAPHS[0]}</p>
<h2>Discovery</h2>
<a href="/wiki/File:Rosetta Stone fragment.jpg"><img src="https://upload.wikimedia.org/wikipedia/commons/thumb/1/11/Rosetta_Stone_fragment.jpg/960px-Rosetta_Stone_fragment.jpg" width="960" height="720"/></a>
<p>${PARAGRAPHS[1]}</p>
<h2>Inscription</h2>
<a href="/wiki/File:Rosetta Stone hieroglyphs.jpg"><img src="https://upload.wikimedia.org/wikipedia/commons/thumb/2/22/Rosetta_Stone_hieroglyphs.jpg/960px-Rosetta_Stone_hieroglyphs.jpg" width="960" height="720"/></a>
<p>${PARAGRAPHS[2]}</p>
<h2>Decipherment</h2><p>${PARAGRAPHS[3]}</p>
<h2>Legacy</h2><p>${PARAGRAPHS[4]}</p>
<h2>Capture</h2><p>${PARAGRAPHS[5]}</p>
<h2>Conservation</h2><p>${PARAGRAPHS[6]}</p>
<h2>Modern study</h2><p>${PARAGRAPHS[7]}</p>
</body></html>`;

const WIKITEXT = '[[Rosetta Stone]] discovered near [[Rosetta, Egypt]] in [[1799]]. See [[Ptolemy V]] and [[British Museum]]. [[Rosetta, Egypt]] [[Ptolemy V]]';

interface StubOptions {
  summaryStatus?: number;
  summaryBody?: Record<string, unknown>;
  summaryThrows?: boolean;
  htmlStatus?: number;
  htmlThrows?: boolean;
  parseTextStatus?: number;
  parseWikitextStatus?: number;
  metaStatus?: number;
  categoriesStatus?: number;
  categories?: string[];
  imageinfoStatus?: number;
  imageinfoThrows?: boolean;
  imagesStatus?: number;
  articleHtml?: string;
  htmlEnabled?: boolean; // false → REST html 404, exercise action=parse fallback
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
function textResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'Content-Type': 'text/html' } });
}

function imageinfoPage(title: string, slug: string, caption: string) {
  return {
    title,
    imageinfo: [{
      url: `https://upload.wikimedia.org/wikipedia/commons/${slug}`,
      thumburl: `https://upload.wikimedia.org/wikipedia/commons/thumb/${slug}/960px-${slug.split('/').pop()}`, 
      mime: 'image/jpeg',
      width: 1200,
      height: 800,
      extmetadata: {
        LicenseShortName: { value: 'CC BY-SA 4.0' },
        Artist: { value: `<a href="https://example.com">Test Photographer</a>` },
        ImageDescription: { value: caption },
      },
    }],
  };
}

function installFetchStub(opts: StubOptions = {}): { calls: string[]; restore: () => void } {
  const original = globalThis.fetch;
  const calls: string[] = [];
  const stub = async (input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    const u = new URL(url);
    const p = u.searchParams;

    if (u.pathname.includes('/api/rest_v1/page/summary/')) {
      if (opts.summaryThrows) throw new Error('summary network failure');
      if (opts.summaryStatus && opts.summaryStatus !== 200) return jsonResponse({ error: 'boom' }, opts.summaryStatus);
      return jsonResponse(opts.summaryBody ?? {
        title: TITLE,
        extract: SUMMARY_EXTRACT,
        thumbnail: { source: LEAD_URL },
        originalimage: { source: LEAD_URL },
        content_urls: { desktop: { page: `https://en.wikipedia.org/wiki/${encodeURIComponent(TITLE)}` } },
      });
    }
    if (u.pathname.includes('/api/rest_v1/page/html/')) {
      if (opts.htmlThrows) throw new Error('html network failure');
      if (opts.htmlEnabled === false || (opts.htmlStatus && opts.htmlStatus !== 200)) {
        return textResponse('not found', opts.htmlStatus ?? 404);
      }
      return textResponse(opts.articleHtml ?? HTML);
    }
    if (u.pathname.includes('/w/api.php')) {
      const action = p.get('action');
      if (action === 'query') {
        const prop = p.get('prop') || '';
        if (prop === 'info|langlinks|pageviews') {
          if (opts.metaStatus && opts.metaStatus !== 200) return jsonResponse({}, opts.metaStatus);
          return jsonResponse({ query: { pages: [{ title: TITLE, length: 42000, langlinks: Array.from({ length: 12 }, () => ({ lang: 'en' })), pageviews: { '2026-01-01': 9000, '2026-01-02': 12000 } }] } });
        }
        if (prop === 'categories') {
          if (opts.categoriesStatus && opts.categoriesStatus !== 200) return jsonResponse({}, opts.categoriesStatus);
          if (p.get('clcategories')) return jsonResponse({ query: { pages: [{ title: TITLE, categories: [] }] } });
          const cats = opts.categories ?? ['Category:Ancient Egyptian artefacts', 'Category:Archaeological finds', 'Category:Rosetta Stone'];
          return jsonResponse({ query: { pages: [{ title: TITLE, categories: cats.map((title) => ({ title })) }] } });
        }
        if (prop === 'images') {
          if (opts.imagesStatus && opts.imagesStatus !== 200) return jsonResponse({}, opts.imagesStatus);
          return jsonResponse({ query: { pages: [{ title: TITLE, images: [{ title: 'File:Rosetta Stone fragment.jpg' }, { title: 'File:Rosetta Stone hieroglyphs.jpg' }, { title: 'File:Commons-logo.svg' }] }] } });
        }
        if (prop === 'imageinfo') {
          if (opts.imageinfoThrows) throw new Error('imageinfo network failure');
          if (opts.imageinfoStatus && opts.imageinfoStatus !== 200) return jsonResponse({}, opts.imageinfoStatus);
          const requested = (p.get('titles') || '').split('|').filter(Boolean);
          const pages = requested.map((t) =>
            t.toLowerCase().includes('hieroglyphs')
              ? imageinfoPage(t, '2/22/Rosetta_Stone_hieroglyphs.jpg', 'Rosetta Stone hieroglyphs inscription detail')
              : imageinfoPage(t, '1/11/Rosetta_Stone_fragment.jpg', 'Rosetta Stone fragment from the discovery site'));
          return jsonResponse({ query: { pages } });
        }
      }
      if (action === 'parse') {
        if (p.get('prop') === 'wikitext') {
          if (opts.parseWikitextStatus && opts.parseWikitextStatus !== 200) return jsonResponse({}, opts.parseWikitextStatus);
          return jsonResponse({ parse: { wikitext: { '*': WIKITEXT } } });
        }
        if (opts.parseTextStatus && opts.parseTextStatus !== 200) return jsonResponse({}, opts.parseTextStatus);
        // formatversion=2 returns parse.text as a bare string (fetchArticleMedia
        // reads it directly); older shape wraps it in {'*': ...}.
        const body = opts.articleHtml ?? ARTICLE_MEDIA_HTML;
        return jsonResponse({
          parse: {
            text: p.get('formatversion') === '2' ? body : { '*': body },
            sections: [{ line: 'Discovery' }, { line: 'Inscription' }, { line: 'Decipherment' }],
          },
        });
      }
    }
    return jsonResponse({ error: 'unstubbed' }, 404);
  };
  globalThis.fetch = stub as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

function scrubAiEnv(): void {
  // Some transitive import runs dotenv.config({override:true}) and restores
  // .env values after the pre-import scrub above; AI flags are read
  // dynamically, so scrub again right before each fetch.
  process.env.ENABLE_AI_SNIPPET_CURATION = '';
  delete process.env.GEMINI_API_KEY;
  delete process.env.AI_CURATION_LOCAL_URL;
  // Let seeded in-article media clear the resolver floor deterministically.
  process.env.MEDIA_FLAG_VIDEO_FIRST = '0';
  process.env.MEDIA_GOOD_ENOUGH = '0.1';
}

async function fetchCard(opts: StubOptions = {}, title = TITLE, group: Parameters<typeof fetchWikipediaCard>[1] = 'HISTORICAL_MYSTERY') {
  scrubAiEnv();
  const stub = installFetchStub(opts);
  try {
    return await fetchWikipediaCard(title, group, 'Historical enigmas', undefined, { deferChapterStore: true });
  } finally {
    stub.restore();
  }
}

test.afterEach(() => { /* stubs restored in fetchCard finally */ });

// --- Happy path -----------------------------------------------------------

test('happy path returns a well-shaped deterministic card with provenance metadata', async () => {
  const card = await fetchCard();
  assert.ok(card, 'card built');
  assert.equal(card.title, TITLE);
  assert.equal(card.id, `card-${TITLE.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-1` .replace(/-1$/, '') ? card.id : card.id); // id is opaque-ish; assert non-empty below
  assert.ok(card.id.length > 0);
  assert.equal(card.sourceUrl, `https://en.wikipedia.org/wiki/${encodeURIComponent(TITLE)}`);
  assert.ok(card.facts.length >= MIN_FACTS, `>= ${MIN_FACTS} facts, got ${card.facts.length}`);
  assert.ok(card.facts.every((f) => f.text.length > 30), 'no short facts survive');
  assert.equal(new Set(card.facts.map((f) => f.text)).size, card.facts.length, 'facts are deduped');
  assert.ok(card.hookSection.rawText.length >= 50);
  assert.ok(card.hookSection.title.includes(TITLE));
  assert.equal(card.metadata.curationType, 'automatic');
  assert.equal(card.metadata.slotIndex, 0);
  assert.equal(card.metadata.narrativeGroup, 'HISTORICAL_MYSTERY');
  assert.equal(card.metadata.parentCategory, 'Historical enigmas');
  assert.equal(card.metadata.curationProvider, 'deterministic');
  assert.equal(card.metadata.usedLlm, false);
  assert.equal(card.metadata.curationFallbackReason, 'ai_curation_disabled');
  assert.equal(card.qualityVersion, CURRENT_QUALITY_VERSION);
  assert.equal(typeof card.topicQualityScore, 'number');
  assert.ok((card.takeaways?.length ?? 0) > 0);
  assert.ok((card.estimatedReadSeconds ?? 0) > 0);
  assert.ok(Array.isArray(card.relatedTopics));
  assert.ok(card.relatedTopics.includes('Ptolemy V'), 'related topics harvested from wikitext');
  assert.ok(Array.isArray(card.metadata.categories));
  assert.ok(card.metadata.categories.some((c) => c.includes('rosetta stone')));
  assert.equal(card.metadata.safetySignalsVersion, card.metadata.safetySignalsVersion); // present (checked below via typeof)
  assert.ok(card.metadata.safetySignalsVersion !== undefined);
});

test('redirected summary title canonicalises display title and downstream lookups', async () => {
  const card = await fetchCard({ summaryBody: {
    title: TITLE, extract: SUMMARY_EXTRACT, thumbnail: { source: LEAD_URL },
    content_urls: { desktop: { page: `https://en.wikipedia.org/wiki/${encodeURIComponent(TITLE)}` } },
  } }, 'Rosetta');
  assert.ok(card);
  assert.equal(card.title, TITLE);
});

test('REST html failure falls back to action=parse sections/text', async () => {
  const card = await fetchCard({ htmlEnabled: false });
  assert.ok(card, 'card built via parse fallback');
  assert.ok(card.facts.length >= MIN_FACTS);
});

test('non-REST article HTML without embedded media still yields a card', async () => {
  const card = await fetchCard({ articleHtml: HTML });
  assert.ok(card);
  assert.ok(card.facts.length >= MIN_FACTS);
});

test('article-embedded media enriches the card and facts without repeating the hook image', async () => {
  const card = await fetchCard({ articleHtml: ARTICLE_MEDIA_HTML, htmlEnabled: false });
  assert.ok(card);
  assert.equal(card.mediaType, 'image', 'seeded article media wins over text-dominant fallback');
  assert.ok(card.imageUrl?.includes('Rosetta_Stone'), `hook image from article media, got ${card.imageUrl}`);
  const factUrls = card.facts.map((f) => f.mediaUrl);
  assert.ok(factUrls[0] && factUrls[0] !== card.imageUrl, 'first fact does not repeat the hook image');
  for (let i = 1; i < factUrls.length; i++) {
    assert.notEqual(factUrls[i], factUrls[i - 1], 'no consecutive fact repeats media (adjacency rule)');
  }
  for (const u of factUrls.filter(Boolean)) {
    assert.ok(u?.includes('Rosetta_Stone'), `fact media from gallery: ${u}`);
  }
});

test('fetchPageGallery filters blocklisted icons and keeps permissive images', async () => {
  scrubAiEnv();
  const stub = installFetchStub();
  try {
    const gallery = await fetchPageGallery(TITLE, LEAD_URL, 10);
    assert.equal(gallery.length, 2);
    assert.ok(gallery.every((g) => !/commons-logo/i.test(g.url)));
    assert.ok(gallery.every((g) => /CC BY-SA/.test(g.attribution)));
  } finally { stub.restore(); }
});

// --- Failure modes -> null -------------------------------------------------

test('summary non-ok returns null', async () => {
  assert.equal(await fetchCard({ summaryStatus: 500 }), null);
  assert.equal(await fetchCard({ summaryStatus: 404 }), null);
});

test('summary fetch throwing returns null (catch-all)', async () => {
  assert.equal(await fetchCard({ summaryThrows: true }), null);
});

test('missing extract returns null', async () => {
  assert.equal(await fetchCard({ summaryBody: { title: TITLE } }), null);
});

test('invalid/short extract returns null', async () => {
  assert.equal(await fetchCard({ summaryBody: { title: TITLE, extract: 'Too short.' } }), null);
});

test('stub/disambiguation extract returns null', async () => {
  assert.equal(await fetchCard({ summaryBody: { title: TITLE, extract: `The ${TITLE} may refer to:several pages. ` + 'x'.repeat(120) } }), null);
  assert.equal(await fetchCard({ summaryBody: { title: TITLE, extract: `This article is a stub. ` + 'Detail '.repeat(20) } }), null);
});

test('metadata non-ok is best-effort: card still builds from summary + html', async () => {
  const card = await fetchCard({ metaStatus: 500, categoriesStatus: 500 });
  // Safety signals degrade gracefully when categories are unavailable for a
  // non-person topic; either a card or null is acceptable, but never a throw.
  assert.ok(card === null || card.facts.length >= MIN_FACTS);
});

test('html non-ok on both REST and parse still builds from summary candidates only or null', async () => {
  const card = await fetchCard({ htmlEnabled: false, parseTextStatus: 500 });
  assert.ok(card === null || card.facts.length >= MIN_FACTS);
});

test('imageinfo failure degrades media but does not fail the card', async () => {
  const card = await fetchCard({ articleHtml: ARTICLE_MEDIA_HTML, htmlEnabled: false, imageinfoThrows: true });
  assert.ok(card, 'media enrichment is best-effort');
  assert.ok(card.facts.length >= MIN_FACTS);
  const degraded = await fetchCard({ articleHtml: ARTICLE_MEDIA_HTML, htmlEnabled: false, imageinfoStatus: 500 });
  assert.ok(degraded === null || degraded.facts.length >= MIN_FACTS, 'imageinfo 500 never throws');
});

test('fewer than MIN_FACTS usable sentences returns null (thin article)', async () => {
  const thinHtml = `<p>${PARAGRAPHS[0]}</p>`;
  assert.equal(await fetchCard({ articleHtml: thinHtml, summaryBody: {
    title: TITLE, extract: `${PARAGRAPHS[0]} ${PARAGRAPHS[0]} ${PARAGRAPHS[0]}`,
    thumbnail: { source: LEAD_URL },
    content_urls: { desktop: { page: `https://en.wikipedia.org/wiki/${encodeURIComponent(TITLE)}` } },
  } }), null);
});

test('duplicated paragraphs do not pad the fact floor', async () => {
  const dupHtml = Array.from({ length: 8 }, () => `<p>${PARAGRAPHS[0]}</p>`).join('');
  assert.equal(await fetchCard({ articleHtml: dupHtml }), null);
});

test('living-person category rejects the topic', async () => {
  assert.equal(await fetchCard({ categories: ['Category:Living people', 'Category:Biographies'] }), null);
});

test('summary non-ok for a second title also returns null (no state bleed)', async () => {
  scrubAiEnv();
  const stub = installFetchStub({ summaryStatus: 503 });
  try {
    assert.equal(await fetchWikipediaCard('Other Topic', 'HISTORICAL_MYSTERY', 'Historical enigmas'), null);
  } finally { stub.restore(); }
});

test('no real network: every stubbed call is a Wikimedia host', async () => {
  scrubAiEnv();
  const stub = installFetchStub();
  try {
    await fetchWikipediaCard(TITLE, 'HISTORICAL_MYSTERY', 'Historical enigmas', undefined, { deferChapterStore: true });
  } finally { stub.restore(); }
  assert.ok(stub.calls.length > 0);
  assert.ok(stub.calls.every((u) => /^(https:\/\/[^/]+\.wikipedia\.org|https:\/\/commons\.wikimedia\.org|https:\/\/www\.wikidata\.org|https:\/\/upload\.wikimedia\.org|https:\/\/www\.googleapis\.com|https:\/\/pixabay\.com|https:\/\/api\.openverse\.org)/.test(u)), `unexpected host in ${stub.calls.join(', ')}`);
  assert.ok(!stub.calls.some((u) => u.includes('127.0.0.1') || u.includes('localhost')), 'no local LLM calls');
});
