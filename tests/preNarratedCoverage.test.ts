/**
 * Coverage for server/preNarrated.ts — pure card builder + fetchers.
 * All network is stubbed via globalThis.fetch (pattern: tests/v1GapF03.test.ts);
 * no real network. fetchWikimedia also routes through global fetch.
 */
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildPreNarratedCard,
  fetchApod,
  fetchDpla,
  fetchDyk,
  refetchPreNarratedMedia,
} from '../server/preNarrated.js';
import { resetWikiRateLimitForTesting } from '../server/wikimediaShared.js';
import type { CandidateExtraction } from '../src/utils/snippetPipeline.js';
import type { RiffleCard } from '../server/types.js';

const realFetch = globalThis.fetch;
const realDplaKey = process.env.DPLA_API_KEY;
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realDplaKey === undefined) delete process.env.DPLA_API_KEY;
  else process.env.DPLA_API_KEY = realDplaKey;
  resetWikiRateLimitForTesting();
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const PYRAMID_SENTENCES = [
  "The Great Pyramid of Giza was constructed as a tomb for the pharaoh Khufu during the Fourth Dynasty of ancient Egypt.",
  'Built over approximately twenty to thirty years, it originally rose to a height of 146.6 metres and was covered in polished white limestone.',
  'The pyramid is aligned almost perfectly with the cardinal directions, demonstrating remarkable surveying skill by the ancient Egyptians.',
  "Its interior contains three main chambers, including the King's Chamber, the Queen's Chamber, and the subterranean chamber.",
  "Archaeologists have discovered workers' tombs and bakeries nearby, revealing that the builders were paid professionals rather than slaves.",
  'The pyramid\'s massive limestone blocks weigh several tonnes each, and the precise method used to move them remains debated.',
  'After millennia as a dominant feature of the landscape, the Great Pyramid became the last surviving wonder of the ancient world.',
  'Today it stands as the oldest of the seven wonders and continues to draw millions of visitors from around the globe each year.',
  'Egyptian engineers quarried the stone from nearby Tura and Aswan, transporting it across the Nile to the Giza plateau.',
  'The pyramid\'s casing stones were removed over centuries, leaving the rougher core masonry visible to visitors today.',
  'Modern studies using radar and drones have revealed hidden chambers and passages inside the monument\'s structure.',
  'The Great Pyramid therefore remains both a masterpiece of ancient engineering and a source of enduring archaeological mystery.',
];
const PYRAMID_NARRATIVE = PYRAMID_SENTENCES.join(' ');

type SourceName = 'apod' | 'dpla' | 'wiki-dyk';

function baseInput(overrides: Record<string, unknown> = {}) {
  return {
    id: 'test-1',
    title: 'Great Pyramid of Giza',
    sourceUrl: 'https://example.com/x',
    narrative: PYRAMID_NARRATIVE,
    group: 'HISTORICAL_MYSTERY' as const,
    mediaUrl: 'https://example.com/pyramid.jpg',
    mediaWidth: 1600,
    mediaHeight: 1200,
    mediaSource: 'Test',
    attribution: 'Test',
    sourceName: 'dpla' as SourceName,
    sourceLabel: 'DPLA Archive',
    ...overrides,
  };
}

function pyramidExtraCandidates(sourceKind: 'apod' | 'dyk'): CandidateExtraction[] {
  return PYRAMID_SENTENCES.slice(2).map((text, i) => ({
    text,
    sectionTitle: 'Lead',
    paragraphIndex: 0,
    sourceKind,
    sourceOrder: i,
  }));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
function textResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'Content-Type': 'text/html' } });
}

function stubFetch(handler: (url: string) => Response | Promise<Response>): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (url: unknown) => {
    const u = String(url);
    urls.push(u);
    return handler(u);
  }) as typeof fetch;
  return urls;
}

// ---------------------------------------------------------------------------
// buildPreNarratedCard — valid cards, one per source
// ---------------------------------------------------------------------------

test('buildPreNarratedCard: valid DPLA card shape', () => {
  const card = buildPreNarratedCard(baseInput());
  assert.ok(card, 'expected a card');
  assert.equal(card.id, 'test-1');
  assert.equal(card.title, 'Great Pyramid of Giza');
  assert.equal(card.sourceUrl, 'https://example.com/x');
  assert.equal(card.imageUrl, 'https://example.com/pyramid.jpg');
  assert.equal(card.mediaType, 'image');
  assert.ok(card.facts.length >= 5, `expected >=5 facts, got ${card.facts.length}`);
  assert.ok(card.hookSection.rawText.length > 0);
  assert.equal(card.metadata.sourceName, 'dpla');
  assert.equal(card.metadata.sourceOrigin, 'pre_narrated');
  assert.equal(card.metadata.parentCategory, 'DPLA Archive');
  assert.equal(card.metadata.narrativeGroup, 'HISTORICAL_MYSTERY');
  assert.equal(card.metadata.curationType, 'automatic');
  assert.ok(Array.isArray(card.takeaways));
  assert.ok(card.estimatedReadSeconds !== undefined && card.estimatedReadSeconds > 0);
  assert.ok(card.facts.every((f) => f.mediaType === 'text_dominant'));
  assert.ok(card.facts.every((f) => f.text.length > 30));
});

test('buildPreNarratedCard: valid wiki-dyk card honours hookOverride', () => {
  const card = buildPreNarratedCard(
    baseInput({
      sourceName: 'wiki-dyk',
      sourceLabel: 'Wikipedia DYK',
      hookOverride: 'Did you know — the Great Pyramid was the tallest human-made structure for over 3800 years.',
    })
  );
  assert.ok(card);
  assert.equal(card.hookSection.rawText, 'Did you know — the Great Pyramid was the tallest human-made structure for over 3800 years.');
  assert.equal(card.metadata.sourceName, 'wiki-dyk');
  assert.ok(card.facts.length >= 5);
});

test('buildPreNarratedCard: valid APOD card with extraCandidates and 15-word hook cap', () => {
  const card = buildPreNarratedCard(
    baseInput({
      id: 'apod-2026-11-10',
      sourceName: 'apod',
      sourceLabel: 'NASA APOD',
      hookMaxWords: 15,
      narrative:
        'Explanation: Saturn rises behind the Moon in this striking image captured by amateur astronomers last night. The ringed planet appears small beside the bright lunar disc.',
      extraCandidates: pyramidExtraCandidates('apod'),
    })
  );
  assert.ok(card);
  assert.equal(card.metadata.sourceName, 'apod');
  assert.ok(card.facts.length >= 5);
  assert.ok(card.hookSection.rawText.split(/\s+/).length <= 15);
});

// ---------------------------------------------------------------------------
// buildPreNarratedCard — rejection paths
// ---------------------------------------------------------------------------

test('buildPreNarratedCard: rejects narrative shorter than 50 chars', () => {
  assert.equal(buildPreNarratedCard(baseInput({ narrative: 'Too short.' })), null);
});

test('buildPreNarratedCard: rejects a single-sentence narrative', () => {
  assert.equal(buildPreNarratedCard(baseInput({ narrative: PYRAMID_SENTENCES[0] })), null);
});

test('buildPreNarratedCard: rejects eligibility failure (extreme text)', () => {
  const narrative =
    'This account describes gore and graphic dismemberment in vivid detail for readers. ' +
    PYRAMID_SENTENCES.slice(1).join(' ');
  assert.equal(buildPreNarratedCard(baseInput({ narrative })), null);
});

test('buildPreNarratedCard: rejects missing media', () => {
  assert.equal(buildPreNarratedCard(baseInput({ mediaUrl: undefined })), null);
});

test('buildPreNarratedCard: rejects unsafe media for a non-sensitive subject', () => {
  assert.equal(
    buildPreNarratedCard(baseInput({ mediaUrl: 'https://example.com/corpse-photo.jpg' })),
    null
  );
});

test('buildPreNarratedCard: sensitive subject falls back to text-only on unsafe media', () => {
  const narrative =
    'A massacre in 1066 followed the Norman conquest of England and reshaped the island kingdom forever. ' +
    PYRAMID_SENTENCES.slice(1).join(' ');
  const card = buildPreNarratedCard(
    baseInput({ title: 'Battle of Hastings', narrative, mediaUrl: 'https://example.com/grave-monument.jpg' })
  );
  assert.ok(card, 'expected a text-only fallback card');
  assert.equal(card.imageUrl, undefined);
  assert.equal(card.mediaType, 'text_dominant');
  assert.equal(card.contentNote, 'Content note: Historical violence or loss of life');
  assert.ok(card.facts.length >= 5);
});

test('buildPreNarratedCard: rejects media below 800x600', () => {
  assert.equal(
    buildPreNarratedCard(baseInput({ mediaWidth: 400, mediaHeight: 300 })),
    null
  );
});

test('buildPreNarratedCard: accepts unknown dimensions', () => {
  const card = buildPreNarratedCard(baseInput({ mediaWidth: undefined, mediaHeight: undefined }));
  assert.ok(card);
});

// ---------------------------------------------------------------------------
// fetchApod — stubbed science.nasa.gov section + page
// ---------------------------------------------------------------------------

const APOD_SECTION_HTML = `
  <a href="https://science.nasa.gov/image-article/apod/apod-2026-november-10-saturn-behind-the-moon">Saturn</a>
  <a href="https://science.nasa.gov/image-article/apod/apod-2026-november-10-saturn-behind-the-moon">dup</a>
  <a href="https://science.nasa.gov/image-article/apod/apod-2026-november-09-bad-slug">bad</a>`;

const APOD_PAGE_HTML = `
  <script type="application/ld+json">{"@type":"NewsArticle","headline":"APOD: 2026 November 10 – Saturn Behind the Moon","datePublished":"2026-11-10T05:00:00","image":{"url":"https://science.nasa.gov/wp-content/uploads/2026/11/saturn.jpg?w=1600&h=1200"}}</script>
  <p>Explanation: ${PYRAMID_SENTENCES[0]} ${PYRAMID_SENTENCES[1]} Tomorrow: another picture. Credit: NASA.</p>`;

function stubApod(sectionStatus = 200, pageStatus = 200): string[] {
  return stubFetch((url) => {
    if (url === 'https://science.nasa.gov/apod/') {
      return sectionStatus === 200 ? textResponse(APOD_SECTION_HTML) : textResponse('nope', sectionStatus);
    }
    if (url.includes('/image-article/apod/')) {
      return pageStatus === 200 ? textResponse(APOD_PAGE_HTML) : textResponse('nope', pageStatus);
    }
    return textResponse('not found', 404);
  });
}

test('fetchApod: returns [] when the section page is not ok', async () => {
  stubApod(503);
  assert.deepEqual(await fetchApod(), []);
});

test('fetchApod: returns [] when no parseable APOD links are listed', async () => {
  stubFetch(() => textResponse('<html><body>no links</body></html>'));
  assert.deepEqual(await fetchApod(), []);
});

test('fetchApod: parses section + page, then the card builder gates the item', async () => {
  // APOD explanations cap at 2 sentences, so without extraCandidates the
  // 5-fact floor rejects the item — the fetcher must degrade to [].
  const urls = stubApod();
  assert.deepEqual(await fetchApod(), []);
  assert.ok(urls.includes('https://science.nasa.gov/apod/'));
  assert.ok(urls.some((u) => u.includes('apod-2026-november-10-saturn-behind-the-moon')));
});

// ---------------------------------------------------------------------------
// fetchDpla — key-gated, stubbed v2 API
// ---------------------------------------------------------------------------

test('fetchDpla: returns [] without DPLA_API_KEY', async () => {
  delete process.env.DPLA_API_KEY;
  stubFetch(() => jsonResponse({ docs: [] }));
  assert.deepEqual(await fetchDpla(), []);
});

test('fetchDpla: builds cards from v2 docs (image type, object URL, description)', async () => {
  process.env.DPLA_API_KEY = 'test-key';
  stubFetch((url) => {
    assert.ok(url.includes('api_key=test-key'), `unexpected key in ${url}`);
    if (url.includes('q=civil%20war')) {
      return jsonResponse({
        docs: [
          {
            id: 'abc123',
            object: 'https://example.com/pyramid-full.jpg',
            isShownAt: 'https://www.dp.la/record/abc123',
            dataProvider: { name: 'Test Provider' },
            sourceResource: {
              title: ['Great Pyramid of Giza'],
              description: [PYRAMID_NARRATIVE],
              type: ['Still Image'],
            },
          },
          // Non-image and thumbnail items must be skipped.
          {
            id: 'skip1',
            object: 'https://example.com/audio.mp3',
            sourceResource: { title: 'Recording', description: PYRAMID_NARRATIVE, type: ['Audio'] },
          },
          {
            id: 'skip2',
            object: 'https://example.com/clip/150x150/pyramid.jpg',
            sourceResource: { title: 'Great Pyramid of Giza', description: PYRAMID_NARRATIVE, type: 'image' },
          },
        ],
      });
    }
    return jsonResponse({ docs: [] });
  });
  const cards = await fetchDpla();
  assert.equal(cards.length, 1);
  assert.equal(cards[0].id, 'dpla-abc123');
  assert.equal(cards[0].imageUrl, 'https://example.com/pyramid-full.jpg');
  assert.equal(cards[0].metadata.sourceName, 'dpla');
  assert.ok(cards[0].facts.length >= 5);
});

test('fetchDpla: skips a failed query and continues with the next', async () => {
  process.env.DPLA_API_KEY = 'test-key';
  stubFetch((url) => {
    if (url.includes('q=civil%20war')) return textResponse('down', 503);
    if (url.includes('q=moon')) {
      return jsonResponse({
        docs: [
          {
            id: 'moon1',
            object: 'https://example.com/moon.jpg',
            sourceResource: { title: 'Lunar Surface', description: PYRAMID_NARRATIVE, type: 'Image' },
          },
        ],
      });
    }
    return jsonResponse({ docs: [] });
  });
  const cards = await fetchDpla();
  assert.deepEqual(cards.map((c) => c.id), ['dpla-moon1']);
});

// ---------------------------------------------------------------------------
// fetchDyk — stubbed main page, REST summary, and action=parse
// ---------------------------------------------------------------------------

const DYK_MAIN_HTML = `
  <div id="mp-dyk"><ul>
    <li><a href="https://en.wikipedia.org/wiki/Great_Pyramid_of_Giza" title="Great Pyramid of Giza">… that the Great Pyramid of Giza was the tallest human-made structure for over 3,800 years?</a></li>
  </ul></div><h2>Next section</h2>`;

const DYK_SUMMARY = {
  title: 'Great Pyramid of Giza',
  extract: PYRAMID_NARRATIVE,
  originalimage: { source: 'https://upload.wikimedia.org/pyramid-full.jpg' },
  content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Great_Pyramid_of_Giza' } },
};

function dykArticleHtml(): string {
  return PYRAMID_SENTENCES.map((s) => `<p>${s}</p>`).join('');
}

function stubDyk(overrides: Partial<Record<'main' | 'summary' | 'parse', Response>> = {}): string[] {
  return stubFetch((url) => {
    if (url === 'https://en.wikipedia.org/wiki/Main_Page') {
      return overrides.main ?? textResponse(DYK_MAIN_HTML);
    }
    if (url.includes('/api/rest_v1/page/summary/')) {
      return overrides.summary ?? jsonResponse(DYK_SUMMARY);
    }
    if (url.includes('action=parse')) {
      return overrides.parse ?? jsonResponse({ parse: { text: { '*': dykArticleHtml() } } });
    }
    return textResponse('not found', 404);
  });
}

test('fetchDyk: returns [] when the main page is not ok', async () => {
  stubDyk({ main: textResponse('down', 503) });
  assert.deepEqual(await fetchDyk(), []);
});

test('fetchDyk: returns [] when no DYK entries parse', async () => {
  stubFetch(() => textResponse('<html><body>no mp-dyk</body></html>'));
  assert.deepEqual(await fetchDyk(), []);
});

test('fetchDyk: skips entries whose summary is too short', async () => {
  stubDyk({ summary: jsonResponse({ ...DYK_SUMMARY, extract: 'Too short.' }) });
  assert.deepEqual(await fetchDyk(), []);
});

test('fetchDyk: builds a wiki-dyk card from summary + article HTML', async () => {
  stubDyk();
  const cards = await fetchDyk();
  assert.equal(cards.length, 1);
  const card = cards[0];
  assert.ok(card.id.startsWith('wiki-dyk-'));
  assert.equal(card.imageUrl, 'https://upload.wikimedia.org/pyramid-full.jpg');
  assert.equal(card.metadata.sourceName, 'wiki-dyk');
  assert.equal(card.metadata.parentCategory, 'Wikipedia DYK');
  assert.ok(card.hookSection.rawText.startsWith('Did you know — '));
  assert.ok(card.facts.length >= 5);
});

// ---------------------------------------------------------------------------
// refetchPreNarratedMedia — purely fetch-based, so stubbed
// ---------------------------------------------------------------------------

function fakeCard(overrides: Record<string, unknown> = {}): RiffleCard {
  return {
    id: 'apod-2026-11-10',
    metadata: { sourceName: 'apod' },
    ...overrides,
  } as unknown as RiffleCard;
}

test('refetchPreNarratedMedia: apod re-locates the page and returns its image', async () => {
  stubFetch((url) => {
    if (url === 'https://science.nasa.gov/apod/') return textResponse(APOD_SECTION_HTML);
    if (url.includes('/image-article/apod/')) return textResponse(APOD_PAGE_HTML);
    return textResponse('not found', 404);
  });
  assert.deepEqual(await refetchPreNarratedMedia(fakeCard()), {
    mediaUrl: 'https://science.nasa.gov/wp-content/uploads/2026/11/saturn.jpg?w=1600&h=1200',
    attribution: 'NASA APOD (Public Domain)',
  });
});

test('refetchPreNarratedMedia: apod returns null for a malformed id or unlisted date', async () => {
  stubFetch(() => textResponse(APOD_SECTION_HTML));
  assert.equal(await refetchPreNarratedMedia(fakeCard({ id: 'apod-not-a-date' })), null);
  assert.equal(await refetchPreNarratedMedia(fakeCard({ id: 'apod-2020-01-01' })), null);
});

test('refetchPreNarratedMedia: dpla returns the object URL when keyed, null without a key', async () => {
  process.env.DPLA_API_KEY = 'test-key';
  stubFetch((url) => {
    assert.ok(url.includes('id=xyz9'), url);
    return jsonResponse({
      docs: [{ id: 'xyz9', object: 'https://example.com/full.jpg', dataProvider: { name: 'Prov' } }],
    });
  });
  assert.deepEqual(
    await refetchPreNarratedMedia(fakeCard({ id: 'dpla-xyz9', metadata: { sourceName: 'dpla' } })),
    { mediaUrl: 'https://example.com/full.jpg', attribution: 'DPLA / Prov' }
  );
  delete process.env.DPLA_API_KEY;
  assert.equal(
    await refetchPreNarratedMedia(fakeCard({ id: 'dpla-xyz9', metadata: { sourceName: 'dpla' } })),
    null
  );
});

test('refetchPreNarratedMedia: wiki-dyk is not re-queryable', async () => {
  stubFetch(() => {
    throw new Error('fetch must not be called for wiki-dyk');
  });
  assert.equal(
    await refetchPreNarratedMedia(fakeCard({ id: 'wiki-dyk-abc', metadata: { sourceName: 'wiki-dyk' } })),
    null
  );
});
