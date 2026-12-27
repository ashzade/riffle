/**
 * Fetch-seam coverage for server/contentPool.ts: fetchPageGallery
 * (lines ~205-315), fetchBatchTopicMetadata and fetchArticleHtml
 * (lines ~1004-1098).
 *
 * Isolation: a throwaway DATA_DIR is set before contentPool resolves its
 * paths (same pattern as contentPoolSeams.test.ts) and LIVE_UPGRADE_DRAIN=0
 * keeps the queue from ever fetching. All network is stubbed by replacing
 * global fetch with canned MediaWiki JSON/HTML keyed by URL — fetchWiki goes
 * through fetchWikimedia, which calls global fetch. No real network.
 */
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-contentpool-fetch-'));
process.env.DATA_DIR = dataDir;
process.env.LIVE_UPGRADE_DRAIN = '0';

const { fetchPageGallery, fetchBatchTopicMetadata, fetchArticleHtml } =
  await import('../server/contentPool.js');
const { resetWikiRateLimitForTesting } = await import('../server/wikimediaShared.js');

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  resetWikiRateLimitForTesting();
});

type Handler = (url: string) => string | object | { status?: number; body: string | object };

function stubFetch(handler: Handler): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (url: unknown) => {
    const u = String(url);
    urls.push(u);
    const raw = handler(u) as { status?: number; body?: unknown };
    const status = typeof raw?.status === 'number' ? raw.status : 200;
    const body =
      typeof raw === 'object' && raw !== null && 'body' in raw && raw.body !== undefined ? raw.body : raw;
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  return urls;
}

function throwFetch(): void {
  globalThis.fetch = (async () => {
    throw new Error('simulated network failure');
  }) as typeof fetch;
}

function imagesResponse(titles: string[]): object {
  return { query: { pages: [{ title: 'Topic', images: titles.map((title) => ({ title })) }] } };
}

function infoResponse(pages: Array<Record<string, unknown>>): object {
  return { query: { pages } };
}

function infoPage(
  title: string,
  info: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    title,
    imageinfo: [
      {
        url: `https://upload.wikimedia.org/wikipedia/commons/${encodeURIComponent(title.replace(/^File:/, ''))}`,
        thumburl: `https://upload.wikimedia.org/wikipedia/commons/thumb/${encodeURIComponent(title.replace(/^File:/, ''))}/960px-${encodeURIComponent(title.replace(/^File:/, ''))}`,
        mime: 'image/jpeg',
        width: 1200,
        height: 900,
        extmetadata: {
          LicenseShortName: { value: 'CC BY-SA 4.0' },
          Artist: { value: '<a href="/wiki/A">Jane Artist</a>' },
          ImageDescription: { value: 'A <b>fine</b> photograph' },
        },
        ...info,
      },
    ],
  };
}

function categoriesResponse(pages: Array<{ title: string; categories: string[] }>): object {
  return {
    query: {
      pages: pages.map((p) => ({
        title: p.title,
        categories: p.categories.map((c) => ({ title: c.startsWith('Category:') ? c : `Category:${c}` })),
      })),
    },
  };
}

// ---------------------------------------------------------------------------
// fetchPageGallery
// ---------------------------------------------------------------------------

test('fetchPageGallery returns a well-shaped image for a permissive, large file', async () => {
  stubFetch((u) =>
    u.includes('prop=images')
      ? imagesResponse(['File:Harbor at Dawn.jpg'])
      : infoResponse([infoPage('File:Harbor at Dawn.jpg')])
  );
  const results = await fetchPageGallery('Harbor Topic');
  assert.equal(results.length, 1);
  assert.equal(results[0].url, 'https://upload.wikimedia.org/wikipedia/commons/thumb/Harbor%20at%20Dawn.jpg/960px-Harbor%20at%20Dawn.jpg');
  assert.equal(results[0].filename, 'Harbor at Dawn');
  assert.equal(results[0].caption, 'A fine photograph');
  assert.equal(results[0].attribution, 'Jane Artist · CC BY-SA 4.0 · via Wikimedia Commons');
});

test('fetchPageGallery returns [] on a non-ok images response', async () => {
  stubFetch(() => ({ status: 500, body: 'server error' }));
  assert.deepEqual(await fetchPageGallery('Any Topic'), []);
});

test('fetchPageGallery returns [] on a non-ok imageinfo response', async () => {
  stubFetch((u) =>
    u.includes('prop=images') ? imagesResponse(['File:Good Photo.jpg']) : { status: 503, body: 'down' }
  );
  assert.deepEqual(await fetchPageGallery('Any Topic'), []);
});

test('fetchPageGallery returns [] when the page has no images', async () => {
  stubFetch(() => imagesResponse([]));
  assert.deepEqual(await fetchPageGallery('Any Topic'), []);
});

test('fetchPageGallery filters non-File titles before the imageinfo call', async () => {
  const urls = stubFetch((u) => (u.includes('prop=images') ? imagesResponse(['Category:Harbor', 'Harbor.jpg']) : infoResponse([])));
  assert.deepEqual(await fetchPageGallery('Harbor'), []);
  assert.ok(!urls.some((u) => u.includes('prop=imageinfo')), 'no imageinfo call when nothing survives the title filter');
});

test('fetchPageGallery filters blocklisted and UI-artifact filenames', async () => {
  const urls = stubFetch((u) =>
    u.includes('prop=images')
      ? imagesResponse([
          'File:Company Logo.png',
          'File:Flag of Exampleland.svg',
          'File:Map of the Region.png',
          'File:Ambox important.png',
          'File:Question_book-new.svg',
          'File:Real Photograph.jpg',
        ])
      : infoResponse([infoPage('File:Real Photograph.jpg')])
  );
  const results = await fetchPageGallery('Topic');
  assert.deepEqual(results.map((r) => r.filename), ['Real Photograph']);
  const infoUrl = urls.find((u) => u.includes('prop=imageinfo'))!;
  assert.ok(infoUrl.includes('File%3AReal%20Photograph.jpg') || infoUrl.includes('Real%20Photograph'));
  assert.ok(!infoUrl.includes('Logo') && !infoUrl.includes('Question_book'), 'filtered titles are never requested');
});

test('fetchPageGallery skips non-image mime, non-permissive license, and missing url', async () => {
  stubFetch((u) =>
    u.includes('prop=images')
      ? imagesResponse(['File:Video Clip.webm', 'File:Fair Use Photo.jpg', 'File:No Url Photo.jpg', 'File:Good Photo.jpg'])
      : infoResponse([
          infoPage('File:Video Clip.webm', { mime: 'video/webm' }),
          infoPage('File:Fair Use Photo.jpg', { extmetadata: { LicenseShortName: { value: 'Fair use' } } }),
          infoPage('File:No Url Photo.jpg', { thumburl: undefined, url: undefined }),
          infoPage('File:Good Photo.jpg'),
        ])
  );
  const results = await fetchPageGallery('Topic');
  assert.deepEqual(results.map((r) => r.filename), ['Good Photo']);
});

test('fetchPageGallery skips an image whose url matches excludeUrl', async () => {
  const thumb = 'https://upload.wikimedia.org/wikipedia/commons/thumb/Lead%20Photo.jpg/960px-Lead%20Photo.jpg';
  stubFetch((u) =>
    u.includes('prop=images')
      ? imagesResponse(['File:Lead Photo.jpg', 'File:Second Photo.jpg'])
      : infoResponse([
          { title: 'File:Lead Photo.jpg', imageinfo: [{ thumburl: thumb, url: thumb, mime: 'image/jpeg', width: 1200, height: 900, extmetadata: {} }] },
          infoPage('File:Second Photo.jpg'),
        ])
  );
  const results = await fetchPageGallery('Topic', thumb);
  assert.deepEqual(results.map((r) => r.filename), ['Second Photo']);
});

test('fetchPageGallery rejects sub-800x600 dims but passes through unknown dims', async () => {
  stubFetch((u) =>
    u.includes('prop=images')
      ? imagesResponse(['File:Too Narrow.jpg', 'File:Too Short.jpg', 'File:Unknown Dims.jpg'])
      : infoResponse([
          infoPage('File:Too Narrow.jpg', { width: 799, height: 900 }),
          infoPage('File:Too Short.jpg', { width: 1200, height: 599 }),
          infoPage('File:Unknown Dims.jpg', { width: undefined, height: undefined }),
        ])
  );
  const results = await fetchPageGallery('Topic');
  assert.deepEqual(results.map((r) => r.filename), ['Unknown Dims']);
});

test('fetchPageGallery skips unsafe (graphic) media', async () => {
  stubFetch((u) =>
    u.includes('prop=images')
      ? imagesResponse(['File:Corpse Photo.jpg', 'File:Safe Scene.jpg'])
      : infoResponse([
          infoPage('File:Corpse Photo.jpg', {
            extmetadata: { LicenseShortName: { value: 'CC BY 4.0' }, ImageDescription: { value: 'A corpse on display' } },
          }),
          infoPage('File:Safe Scene.jpg'),
        ])
  );
  const results = await fetchPageGallery('Topic');
  assert.deepEqual(results.map((r) => r.filename), ['Safe Scene']);
});

test('fetchPageGallery truncates results to the requested limit', async () => {
  stubFetch((u) =>
    u.includes('prop=images')
      ? imagesResponse(['File:One.jpg', 'File:Two.jpg', 'File:Three.jpg'])
      : infoResponse([infoPage('File:One.jpg'), infoPage('File:Two.jpg'), infoPage('File:Three.jpg')])
  );
  assert.equal((await fetchPageGallery('Topic', undefined, 2)).length, 2);
});

test('fetchPageGallery returns [] when fetch throws', async () => {
  throwFetch();
  assert.deepEqual(await fetchPageGallery('Topic'), []);
});

test('fetchPageGallery falls back to url when thumburl is absent and defaults attribution without artist', async () => {
  stubFetch((u) =>
    u.includes('prop=images')
      ? imagesResponse(['File:Plain Photo.jpg'])
      : infoResponse([infoPage('File:Plain Photo.jpg', { thumburl: undefined, extmetadata: {} })])
  );
  const results = await fetchPageGallery('Topic');
  assert.equal(results.length, 1);
  assert.ok(results[0].url.endsWith('Plain%20Photo.jpg'));
  assert.equal(results[0].attribution, 'Wikimedia Commons / Public Domain');
  assert.equal(results[0].caption, 'Plain Photo');
});

// ---------------------------------------------------------------------------
// fetchBatchTopicMetadata
// ---------------------------------------------------------------------------

test('fetchBatchTopicMetadata returns an empty map for empty titles without fetching', async () => {
  const urls = stubFetch(() => ({ query: { pages: [] } }));
  assert.deepEqual(await fetchBatchTopicMetadata([]), new Map());
  assert.equal(urls.length, 0);
});

test('fetchBatchTopicMetadata returns an empty map on non-ok response', async () => {
  stubFetch(() => ({ status: 500, body: 'nope' }));
  assert.deepEqual(await fetchBatchTopicMetadata(['Topic A']), new Map());
});

test('fetchBatchTopicMetadata returns an empty map when fetch throws', async () => {
  throwFetch();
  assert.deepEqual(await fetchBatchTopicMetadata(['Topic A']), new Map());
});

test('fetchBatchTopicMetadata maps pageviews, langlinks, and category flags', async () => {
  stubFetch((u) =>
    u.includes('prop=info|langlinks|pageviews')
      ? {
          query: {
            pages: [
              {
                title: 'Featured Person',
                length: 4242,
                langlinks: [{ lang: 'de' }, { lang: 'fr' }],
                pageviews: { '2024-01-01': 100, '2024-01-02': 250, bad: 'nope' },
              },
              { title: 'Missing Page', missing: true },
              { title: 'Plain Page' },
            ],
          },
        }
      : categoriesResponse([
          { title: 'Featured Person', categories: ['Featured articles', 'Good articles', 'Living people'] },
          { title: 'Plain Page', categories: ['Geography'] },
        ])
  );
  const meta = await fetchBatchTopicMetadata(['Featured Person', 'Missing Page', 'Plain Page']);
  assert.equal(meta.size, 2, 'missing page is skipped');
  const person = meta.get('Featured Person')!;
  assert.equal(person.lengthBytes, 4242);
  assert.equal(person.langLinksCount, 2);
  assert.equal(person.recentPageviews, 350, 'non-numeric pageview values do not count');
  assert.equal(person.isFeatured, true);
  assert.equal(person.isGood, true);
  assert.equal(person.livingPersonConfirmed, true);
  assert.equal(person.categoriesComplete, true);
  assert.deepEqual(meta.get('Plain Page')!.categories, ['category:geography']);
});

test('fetchBatchTopicMetadata tolerates a failed categories call (partial failure)', async () => {
  stubFetch((u) =>
    u.includes('prop=info|langlinks|pageviews')
      ? { query: { pages: [{ title: 'Lone Topic', length: 10, langlinks: [], pageviews: {} }] } }
      : { status: 500, body: 'categories down' }
  );
  const meta = await fetchBatchTopicMetadata(['Lone Topic']);
  const entry = meta.get('Lone Topic');
  assert.ok(entry, 'metadata survives a categories failure');
  assert.equal(entry!.categoriesComplete, false);
  assert.deepEqual(entry!.categories, []);
  assert.equal(entry!.isFeatured, false);
});

// ---------------------------------------------------------------------------
// fetchArticleHtml
// ---------------------------------------------------------------------------

test('fetchArticleHtml extracts h2-h4 headings from the REST HTML', async () => {
  stubFetch((u) =>
    u.includes('/api/rest_v1/page/html/')
      ? '<h1>Top Level</h1><h2>Early <em>History</em></h2><h3>Details</h3><h4>Fine print</h4><h5>Too deep</h5>'
      : { status: 500, body: 'should not be reached' }
  );
  const { html, sectionTitles } = await fetchArticleHtml('Some Article');
  assert.ok(html.includes('<h2>'));
  assert.deepEqual(sectionTitles, ['Early History', 'Details', 'Fine print']);
});

test('fetchArticleHtml falls back to the Action API when REST is non-ok', async () => {
  stubFetch((u) =>
    u.includes('/api/rest_v1/page/html/')
      ? { status: 404, body: 'not found' }
      : {
          parse: {
            text: { '*': '<p>Fallback body</p><h2>From Parse</h2>' },
            sections: [{ level: '2', line: 'From Parse' }, { level: '2', line: 'Second Section' }, { level: '2', line: '' }],
          },
        }
  );
  const { html, sectionTitles } = await fetchArticleHtml('Some Article');
  assert.equal(html, '<p>Fallback body</p><h2>From Parse</h2>');
  assert.deepEqual(sectionTitles, ['From Parse', 'Second Section']);
});

test('fetchArticleHtml falls back to the Action API when REST throws', async () => {
  const realFetchLocal = globalThis.fetch;
  globalThis.fetch = (async (url: unknown) => {
    if (String(url).includes('/api/rest_v1/page/html/')) throw new Error('rest boom');
    return new Response(
      JSON.stringify({ parse: { text: { '*': '<p>After throw</p>' }, sections: [{ line: 'Recovered' }] } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;
  try {
    const { html, sectionTitles } = await fetchArticleHtml('Some Article');
    assert.equal(html, '<p>After throw</p>');
    assert.deepEqual(sectionTitles, ['Recovered']);
  } finally {
    globalThis.fetch = realFetchLocal;
  }
});

test('fetchArticleHtml returns empty html and sections when both endpoints fail', async () => {
  stubFetch(() => ({ status: 500, body: 'down' }));
  assert.deepEqual(await fetchArticleHtml('Some Article'), { html: '', sectionTitles: [] });
});

test('fetchArticleHtml returns empty when both endpoints throw', async () => {
  throwFetch();
  assert.deepEqual(await fetchArticleHtml('Some Article'), { html: '', sectionTitles: [] });
});
