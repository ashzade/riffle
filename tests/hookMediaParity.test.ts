/**
 * Story e10.1 — Hook media parity (specs/epics/e10-hook-media-parity/).
 *
 * The hook (first) card must source media through the SAME pipeline every
 * other card uses: the scored candidate pool (article gallery seeds +
 * adapter candidates), video-first when a relevant video clears the
 * preference floor, and the deliberate text-only fallback when nothing is
 * found — never the raw, unscored Wikipedia lead image.
 *
 * Pinned here (task 1 of e10s01-hook-media-parity-tasks.yaml):
 *   (a) resolver cascade empty + article lead image -> hook imageUrl
 *       undefined and mediaType text_dominant (RED at HEAD: the
 *       candidateSafeImage shortcut stamps the lead image instead);
 *   (b) a scored video candidate clearing MEDIA_VIDEO_PREFER_THRESHOLD ->
 *       the hook carries videoUrl + poster (video beats the lead image);
 *   (c) a gallery seed image wins over the raw lead image with
 *       tier/source/attribution stamped.
 *
 * All network is stubbed — no Wikimedia/Wikidata/adapter traffic in tests
 * (stubFetch pattern from tests/v1GapF03.test.ts).
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { fetchWikipediaCard, isStrictlyBetter, isUpgradeCandidate, upgradeWeakMedia, setCardsInPoolForTesting } from '../server/contentPool.js';

// Hermetic AI env: a developer .env with ENABLE_AI_SNIPPET_CURATION + a
// local-LLM URL flips fetchWikipediaCard onto the LLM-error deterministic
// fallback, which rejects this fixture on the 3-act arc. The fixture was
// validated against the deterministic pipeline, so pin that pipeline here
// (restored after the file) instead of depending on ambient env.
const AI_ENV_KEYS = ['ENABLE_AI_SNIPPET_CURATION', 'GEMINI_API_KEY', 'AI_CURATION_LOCAL_URL', 'AI_CURATION_SKIP_ON_FAILURE'] as const;
const savedAiEnv = new Map<string, string | undefined>(AI_ENV_KEYS.map((k) => [k, process.env[k]]));
for (const k of AI_ENV_KEYS) delete process.env[k];
after(() => { for (const [k, v] of savedAiEnv) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
import { transformCardToTopic } from '../src/services/feedService.js';
import type { RiffleCard } from '../server/types.js';
import type { ResolvedMedia } from '../server/mediaResolver.js';

// ---------------------------------------------------------------------------
// Fixture article — text validated (fixture probe, 2026-12-08) to clear the
// deterministic pipeline (>= MIN_FACTS facts) and the topic-quality gate.
// ---------------------------------------------------------------------------

const SUMMARY =
  'Mauveine was the first chemically synthesised organic dye, isolated by the English chemist William Henry Perkin in 1856. ' +
  'The unexpected purple colour emerged while Perkin was attempting to synthesise quinine from coal tar derivatives. ' +
  'Perkin patented the dye in August 1856 and built the first synthetic dye works at Green Street in London. ' +
  'At its height the synthetic purple captured much of the European fabric market within a decade. ' +
  'The discovery opened the industry of aniline dyes that transformed Victorian fashion.';

const ARTICLE_HTML = `<div class="mw-parser-output">
<h2 id="Discovery">Discovery</h2>
<p>In 1856 the eighteen-year-old William Henry Perkin sought a way to synthesise quinine from allyl toluidine. A residue in his flask turned into a sludgy purple that dissolved in alcohol to give a vivid colour.</p>
<p>Perkin washed the residue with alcohol and found the solution stained cloth a fast purple that survived washing. He recorded the process in a patent filed on 26 August 1856 covering mauve and the other aniline colours.</p>
<h2 id="Industry">Industry</h2>
<p>By 1859 Perkin had leased a site at Green Street, London, where the first synthetic dye factory in the world produced mauveine for the fashion market.</p>
<p>The dye works employed local workers and the purple spread through Paris and Vienna within five years of the patent.</p>
<p>Later chemists such as William Perkin's contemporaries extended the aniline family into more than sixty shades by 1868.</p>
</div>`;

/** Batch metadata supplied to fetchWikipediaCard so no metadata fetch fires. */
function metaFor(title: string) {
  return {
    title,
    lengthBytes: 50000,
    langLinksCount: 40,
    recentPageviews: 500,
    isFeatured: true,
    isGood: false,
    categories: [
      'category:1856 introductions',
      'category:coal tar dyes',
      'category:organic compounds',
    ],
    categoriesComplete: true,
    livingPersonConfirmed: false,
  };
}

// ---------------------------------------------------------------------------
// Stub fetch — URL router over the seams fetchWikipediaCard touches.
// ---------------------------------------------------------------------------

interface FileFixture {
  /** Canonical File: title as the article HTML links it (with extension). */
  file: string;
  url: string;
  thumburl: string;
  mime: string;
  width: number;
  height: number;
  license: string;
  description: string;
  artist?: string;
  /** extmetadata Length (ISO8601 or M:SS); required on videos — R1 strict. */
  length?: string;
}

interface CaseConfig {
  /** The summary's raw lead image — the URL the shortcut must NOT stamp. */
  leadImageUrl: string;
  /** In-article File: links present in the parsed HTML. */
  files: FileFixture[];
}

function articleHtmlWithFiles(files: FileFixture[]): string {
  if (files.length === 0) return ARTICLE_HTML;
  const links = files
    .map(
      (f) =>
        `<ul class="gallery"><li><a href="/wiki/${encodeURI(
          f.file.replace(/^File:/, 'File:')
        )}" title="${f.file}"><img src="${f.thumburl}" alt="${f.description}"/></a></li></ul>`
    )
    .join('');
  return ARTICLE_HTML.replace('<h2 id="Industry">', `${links}<h2 id="Industry">`);
}

type Handler = (url: string) => { status?: number; body: string };

function stubFetch(handler: Handler): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const u = String(input);
    urls.push(u);
    const { status = 200, body } = handler(u);
    return new Response(body, {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  return urls;
}

function wikiHandler(cfg: CaseConfig, title: string): Handler {
  const html = articleHtmlWithFiles(cfg.files);
  return (u) => {
    const url = new URL(u);
    const params = url.searchParams;

    // 1. REST summary — carries the (unscored) lead image.
    if (url.pathname === `/api/rest_v1/page/summary/${encodeURIComponent(title)}`) {
      return {
        body: JSON.stringify({
          title,
          extract: SUMMARY,
          thumbnail: { source: cfg.leadImageUrl },
          content_urls: { desktop: { page: `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}` } },
        }),
      };
    }

    // 2. REST article HTML.
    if (url.pathname === `/api/rest_v1/page/html/${encodeURIComponent(title)}`) {
      return { body: html };
    }

    if (url.hostname === 'en.wikipedia.org' && params.get('action') === 'parse') {
      const prop = params.get('prop') || '';
      // fetchArticleMedia gallery parse (prop=text, no sections).
      if (prop === 'text') {
        return { body: JSON.stringify({ parse: { text: html } }) };
      }
      // fetchRelatedTopics wikitext parse — empty keeps related topics [].
      if (prop === 'wikitext') {
        return { body: JSON.stringify({ parse: { wikitext: { '*': '' } } }) };
      }
    }

    if (url.hostname === 'en.wikipedia.org' && params.get('action') === 'query') {
      const prop = params.get('prop') || '';
      // Living-people membership probe (wikiSafety) — no matches.
      if (prop === 'categories') {
        return {
          body: JSON.stringify({ query: { pages: [{ title, categories: [] }] } }),
        };
      }
      // Alias lookup (mediaQuery) — no redirects.
      if (prop === 'redirects') {
        return { body: JSON.stringify({ query: { pages: [{ title }] } }) };
      }
      // In-article file metadata (articleMedia imageinfo).
      if (prop === 'imageinfo') {
        const requested = (params.get('titles') || '').split('|');
        const pages = requested.map((t) => {
          const decoded = decodeURIComponent(t).replace(/^File:/, '');
          const fixture = cfg.files.find((f) => f.file.replace(/^File:/, '') === decoded);
          if (!fixture) return { title: t };
          return {
            title: t,
            imageinfo: [
              {
                url: fixture.url,
                thumburl: fixture.thumburl,
                mime: fixture.mime,
                width: fixture.width,
                height: fixture.height,
                extmetadata: {
                  LicenseShortName: { value: fixture.license },
                  ImageDescription: { value: fixture.description },
                  ...(fixture.length ? { Length: { value: fixture.length } } : {}),
                  ...(fixture.artist ? { Artist: { value: fixture.artist } } : {}),
                },
              },
            ],
          };
        });
        return { body: JSON.stringify({ query: { pages } }) };
      }
    }

    // Everything else (adapters: Commons, NASA, YouTube, Pixabay, …, and
    // Wikidata entity resolution) is a hard miss -> empty cascade.
    return { status: 404, body: '' };
  };
}

// ---------------------------------------------------------------------------
// (a) Empty cascade + lead image -> honest text-dominant fallback
// ---------------------------------------------------------------------------

test('hook: with no scored candidate the hook is text-dominant, never the raw lead image', async () => {
  const title = 'Mauveine';
  stubFetch(wikiHandler({ leadImageUrl: 'https://upload.wikimedia.org/lead/mauveine-lead-a.jpg', files: [] }, title));

  const card = await fetchWikipediaCard(title, 'SCIENTIFIC_PHENOMENON', 'Science', metaFor(title));

  assert.ok(card, 'the fixture article must clear the pipeline and produce a card');
  assert.equal(card.mediaType, 'text_dominant', 'a genuinely empty cascade ends text-dominant, not on the lead image');
  assert.equal(card.imageUrl, undefined, 'the unscored lead image must never be stamped onto the hook');
  assert.equal(card.videoUrl, undefined);
});

// ---------------------------------------------------------------------------
// (b) Scored video clears the preference floor -> video-first hook
// ---------------------------------------------------------------------------

test('hook: a video candidate clearing the preference floor wins over the lead image', async () => {
  const title = 'Mauveine';
  const video: FileFixture = {
    file: 'File:Perkin mauveine dye process.webm',
    url: 'https://upload.wikimedia.org/wikipedia/commons/e/e1/Perkin_mauveine_dye_process.webm',
    thumburl:
      'https://upload.wikimedia.org/wikipedia/commons/thumb/e/e1/Perkin_mauveine_dye_process.webm/960px-Perkin_mauveine_dye_process.webm.jpg',
    mime: 'video/webm',
    width: 1280,
    height: 720,
    license: 'CC0',
    description: 'Mauveine dye process: Perkin mauveine synthesis demonstration',
    // R1 (media-video-policy.md): the strict gate rejects videos without a
    // known duration, so the fixture declares one like real Commons data does.
    length: '0:45',
  };
  const image: FileFixture = {
    file: 'File:Mauveine dye flask.jpg',
    url: 'https://upload.wikimedia.org/wikipedia/commons/7/70/Mauveine_dye_flask.jpg',
    thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/70/Mauveine_dye_flask.jpg/960px-Mauveine_dye_flask.jpg',
    mime: 'image/jpeg',
    width: 1600,
    height: 1200,
    license: 'CC BY-SA 4.0',
    description: 'Mauveine dye flask in the Perkin laboratory',
  };
  stubFetch(
    wikiHandler(
      { leadImageUrl: 'https://upload.wikimedia.org/lead/mauveine-lead-b.jpg', files: [video, image] },
      title
    )
  );

  const prevVideos = process.env.MEDIA_FLAG_VIDEOS;
  process.env.MEDIA_FLAG_VIDEOS = 'true';
  try {
    const card = await fetchWikipediaCard(title, 'SCIENTIFIC_PHENOMENON', 'Science', metaFor(title));

    assert.ok(card, 'the fixture article must clear the pipeline and produce a card');
    assert.equal(card.mediaType, 'video', 'a floor-clearing video beats every image (video-first)');
    assert.equal(card.videoUrl, video.url);
    assert.equal(card.videoThumbnailUrl, video.thumburl, 'the poster travels with the video');
    assert.equal(card.imageUrl, video.thumburl, 'the hook image slot holds the poster, not the lead image');
    assert.notEqual(card.imageUrl, 'https://upload.wikimedia.org/lead/mauveine-lead-b.jpg');
  } finally {
    if (prevVideos === undefined) delete process.env.MEDIA_FLAG_VIDEOS;
    else process.env.MEDIA_FLAG_VIDEOS = prevVideos;
  }
});

// ---------------------------------------------------------------------------
// (c) Gallery seed image wins over the raw lead image, fully stamped
// ---------------------------------------------------------------------------

test('hook: a scored gallery seed image outranks the lead image with tier/source/attribution', async () => {
  const title = 'Mauveine';
  const image: FileFixture = {
    file: 'File:Mauveine dye flask.jpg',
    url: 'https://upload.wikimedia.org/wikipedia/commons/7/70/Mauveine_dye_flask.jpg',
    thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/70/Mauveine_dye_flask.jpg/960px-Mauveine_dye_flask.jpg',
    mime: 'image/jpeg',
    width: 1600,
    height: 1200,
    license: 'CC BY-SA 4.0',
    description: 'Mauveine dye flask in the Perkin laboratory',
    artist: 'Test Photographer',
  };
  stubFetch(
    wikiHandler(
      { leadImageUrl: 'https://upload.wikimedia.org/lead/mauveine-lead-c.jpg', files: [image] },
      title
    )
  );

  const card = await fetchWikipediaCard(title, 'SCIENTIFIC_PHENOMENON', 'Science', metaFor(title));

  assert.ok(card, 'the fixture article must clear the pipeline and produce a card');
  assert.equal(card.imageUrl, image.thumburl, 'the scored gallery seed wins over the raw lead image');
  assert.notEqual(card.imageUrl, 'https://upload.wikimedia.org/lead/mauveine-lead-c.jpg');
  assert.equal(card.mediaType, 'image');
  assert.equal(card.mediaTier, 4, 'gallery seeds stamp tier 4');
  assert.equal(card.mediaSource, 'wikipedia', 'gallery seeds stamp their source');
  assert.ok(
    (card.leadAttribution || '').includes('Test Photographer'),
    `the seed attribution must survive onto the hook (got: ${card.leadAttribution})`
  );
});

// ---------------------------------------------------------------------------
// (d) Legacy migration characterization (task 4): the pool already holds
// hooks stamped with the old tier-4 chapter-0 lead image. Those rows must
// NOT be rewritten by hand — they must stay upgrade-eligible so the normal
// bounded upgrade pass migrates them, and replacement must apply only when
// the new resolution is strictly better.
// ---------------------------------------------------------------------------

test('migration: a legacy tier-4 deck-imported hook stays an upgrade candidate', () => {
  // The exact shape the pre-parity deckCardFromDocument stamped onto hooks:
  // mediaType 'image', tier 4, imageUrl = the document's chapter-0 lead image.
  const legacyHook = {
    id: 'deck-legacy-1',
    title: 'Mauveine',
    mediaType: 'image',
    mediaTier: 4,
    mediaSource: 'Wikimedia Commons',
    imageUrl: 'https://upload.wikimedia.org/lead/mauveine-lead-a.jpg',
  } as RiffleCard;

  const now = Date.now();
  assert.ok(
    isUpgradeCandidate(legacyHook, now),
    'a tier-4 stamped hook is exactly what the upgrade pass exists to fix'
  );
  // A backoff clock in the future holds it back, as for every other candidate.
  const cooling = { ...legacyHook, nextUpgradeAt: now + 60_000 };
  assert.ok(!isUpgradeCandidate(cooling, now), 'a cooling-back card is skipped until its clock expires');

  // Replacement applies only via isStrictlyBetter.
  const empty: ResolvedMedia = { mediaType: 'text_dominant', mediaTier: 4, mediaSource: 'Wikipedia' };
  assert.ok(!isStrictlyBetter(legacyHook, empty), 'an empty resolution never replaces a stamped hook');

  const sameTierImage: ResolvedMedia = {
    mediaType: 'image',
    mediaTier: 4,
    mediaSource: 'wikipedia',
    mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/7/70/Mauveine_dye_flask.jpg',
  };
  assert.ok(
    !isStrictlyBetter(legacyHook, sameTierImage),
    'a same-tier image does not replace a same-tier image (no churn)'
  );

  const videoWin: ResolvedMedia = {
    mediaType: 'video',
    mediaTier: 2,
    mediaSource: 'commons',
    videoUrl: 'https://upload.wikimedia.org/wikipedia/commons/e/e1/Perkin_mauveine_dye_process.webm',
    videoThumbnailUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/e/e1/Perkin_mauveine_dye_process.webm/960px.jpg',
  };
  assert.ok(isStrictlyBetter(legacyHook, videoWin), 'a stronger-tier video replaces the legacy stamp');
});

// ---------------------------------------------------------------------------
// (d2) Budget absorption (task 6b): the upgrade pass is the safety net that
// converges legacy tier-4 hooks, but it must stay inside its own budget —
// one bounded batch per pass, capped by MEDIA_UPGRADE_BUDGET.
// ---------------------------------------------------------------------------

test('budget: the upgrade pass attempts no more than MEDIA_UPGRADE_BUDGET cards', async () => {
  const previousBudget = process.env.MEDIA_UPGRADE_BUDGET;
  process.env.MEDIA_UPGRADE_BUDGET = '1';
  try {
    // Two weak hooks (both upgrade candidates) — the budget admits only one.
    setCardsInPoolForTesting([
      {
        id: 'budget-weak-1',
        title: 'Mauveine',
        mediaType: 'image',
        mediaTier: 4,
        mediaSource: 'Wikimedia Commons',
        imageUrl: 'https://upload.wikimedia.org/lead/budget-1.jpg',
        addedAt: '2026-12-01T00:00:00.000Z',
      },
      {
        id: 'budget-weak-2',
        title: 'Aniline dyes',
        mediaType: 'image',
        mediaTier: 4,
        mediaSource: 'Wikimedia Commons',
        imageUrl: 'https://upload.wikimedia.org/lead/budget-2.jpg',
        addedAt: '2026-12-02T00:00:00.000Z',
      },
    ] as unknown as RiffleCard[]);

    // Empty cascade everywhere: nothing upgrades; the assertion is about the cap.
    stubFetch(() => ({ status: 404, body: '' }));

    const result = await upgradeWeakMedia();
    assert.equal(result.attempted, 1, 'the batch is sliced to getMediaUpgradeBudget()');
  } finally {
    if (previousBudget === undefined) delete process.env.MEDIA_UPGRADE_BUDGET;
    else process.env.MEDIA_UPGRADE_BUDGET = previousBudget;
    setCardsInPoolForTesting([]);
  }
});

// ---------------------------------------------------------------------------
// (e) Serving characterization (task 5): a media-less hook survives the feed
// transform as an honest text-dominant card — no phantom lead image — so
// RiffleMediaViewer receives an empty topic.leadImage and renders the gradient
// plate instead of a broken image.
// ---------------------------------------------------------------------------

test('serving: a media-less hook transforms to text-dominant with an empty lead image', () => {
  // The exact card shape the parity fix produces when the cascade is empty:
  // text_dominant, no imageUrl, no videoUrl, no poster.
  const hookless = {
    id: 'riffle-hookless-1',
    title: 'Mauveine',
    sourceUrl: 'https://en.wikipedia.org/wiki/Mauveine',
    hookSection: { title: 'Overview', rawText: SUMMARY.split('. ')[0] + '.' },
    mediaType: 'text_dominant',
    mediaTier: 4,
    mediaSource: 'Wikipedia',
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: 'SCIENTIFIC_PHENOMENON',
    },
    facts: [],
  } as unknown as RiffleCard;

  const topic = transformCardToTopic(hookless);

  assert.equal(topic.leadImage, '', 'a media-less hook must leave topic.leadImage empty (gradient plate)');
  const hook = topic.cards[0];
  assert.equal(hook.mediaType, 'text_dominant', 'applyTextOnlyFallback keeps a truly media-less hook text-dominant');
  assert.equal(hook.mediaUrl, undefined, 'no phantom image URL may appear on the hook card');
  assert.equal(hook.videoUrl, undefined);
});