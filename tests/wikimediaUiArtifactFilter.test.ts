import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isWikimediaUiArtifact,
  isWikimediaUiArtifactUrl,
} from '../src/utils/mediaIdentity.js';
import { stripSuppressedMedia } from '../src/services/mediaSuppression.js';
import {
  extractArticleFileLinks,
  stripNonContentMediaContainers,
} from '../server/articleMedia.js';
import { classifyUnsafeMedia, computeVisualScore } from '../server/mediaQualityFilters.js';
import { passHardGates } from '../server/mediaScoring.js';
import { mapSlideMedia } from '../server/archiveDeck.js';
import { galleryToSeedCandidates } from '../server/contentPool.js';
import type { FeedCard } from '../src/types/index.js';
import type { MediaCandidate } from '../server/types.js';

const QUESTION_BOOK_THUMB =
  'https://upload.wikimedia.org/wikipedia/commons/thumb/9/99/Question_book-new.svg/960px-Question_book-new.svg.png';
const QUESTION_BOOK_PROXIED = `/api/proxy-image?url=${encodeURIComponent(QUESTION_BOOK_THUMB)}`;
const REAL_BALL_LIGHTNING_IMG =
  'https://upload.wikimedia.org/wikipedia/commons/thumb/1/12/Ball_lightning_plasma.jpg/960px-Ball_lightning_plasma.jpg';

test('isWikimediaUiArtifact / isWikimediaUiArtifactUrl blocks maintenance icons and preserves real photos', () => {
  const blockedNames = [
    'File:Question_book-new.svg',
    'Question_book-new.svg',
    'Question_book-4.svg',
    'Ambox_important.svg',
    'Text_document_with_red_question_mark.svg',
    'Wiki_letter_w.svg',
    'Edit-clear.svg',
    'Merge-arrows.svg',
    'Commons-logo.svg',
    'Padlock-silver.svg',
    'OOjs_UI_icon_info_big.svg',
    'Semi-protection-shackle.svg',
    'Portal-puzzle.svg',
    'Loudspeaker.svg',
  ];
  for (const name of blockedNames) {
    assert.equal(isWikimediaUiArtifact(name), true, `expected UI artifact: ${name}`);
  }

  assert.equal(isWikimediaUiArtifactUrl(QUESTION_BOOK_THUMB), true);
  assert.equal(isWikimediaUiArtifactUrl(QUESTION_BOOK_PROXIED), true);

  const allowedNames = [
    'File:Ball_lightning_plasma.jpg',
    'Book_of_Kells.jpg',
    'Padlock_of_the_Tower_of_London.jpg',
    'Vintage_loudspeaker_cabinet.jpg',
    'Antique_question_mark_pendulum.jpg',
  ];
  for (const name of allowedNames) {
    assert.equal(isWikimediaUiArtifact(name), false, `should not block real photo: ${name}`);
  }
  assert.equal(isWikimediaUiArtifactUrl(REAL_BALL_LIGHTNING_IMG), false);
});

test('extractArticleFileLinks strips maintenance banners, noviewer, navboxes, and tiny inline icons', () => {
  const html = `
    <table class="box-More_citations_needed plainlinks metadata ambox ambox-content ambox-Refimprove">
      <tbody><tr>
        <td class="mbox-image">
          <span typeof="mw:File"><a href="/wiki/File:Question_book-new.svg" class="mw-file-description"><img src="//upload.wikimedia.org/question.png" width="50" height="39"></a></span>
        </td>
        <td class="mbox-text">This article needs additional citations.</td>
      </tr></tbody>
    </table>
    <div class="hatnote navigation-not-searchable">
      <a href="/wiki/File:Disambig_gray.svg"><img src="//upload.wikimedia.org/d.png" width="20" height="20"></a>
      For other uses, see Ball lightning (disambiguation).
    </div>
    <h2 id="Experiments">Experiments</h2>
    <figure class="mw-default-size" typeof="mw:File/Thumb">
      <a href="/wiki/File:Ball_lightning_plasma.jpg" class="mw-file-description">
        <img src="//upload.wikimedia.org/ball.jpg" width="320" height="240">
      </a>
      <figcaption>Microwave plasma ball created in a laboratory.</figcaption>
    </figure>
    <p>Inline badge: <a href="/wiki/File:Tiny_diagram.svg"><img src="//upload.wikimedia.org/t.png" width="24" height="24"></a></p>
    <span class="noviewer"><a href="/wiki/File:Some_random_ui_badge.png"><img src="//upload.wikimedia.org/b.png" width="120" height="120"></a></span>
    <table class="navbox"><tr><td><a href="/wiki/File:Commons-logo.svg"><img src="//upload.wikimedia.org/c.png" width="100" height="100"></a></td></tr></table>
  `;

  assert.equal(stripNonContentMediaContainers(html).includes('Question_book-new.svg'), false);
  const links = extractArticleFileLinks(html);
  assert.deepEqual(
    links.map((l) => ({ filename: l.filename, section: l.section })),
    [{ filename: 'Ball_lightning_plasma', section: 'Experiments' }]
  );
});

test('classifyUnsafeMedia, computeVisualScore, and passHardGates reject Question_book-new.svg', () => {
  assert.equal(
    classifyUnsafeMedia({
      url: QUESTION_BOOK_THUMB,
      title: 'Question_book-new',
      topicTitle: 'Ball lightning',
    }),
    'non_subject'
  );
  assert.equal(
    classifyUnsafeMedia({
      url: QUESTION_BOOK_PROXIED,
      topicTitle: 'Ball lightning',
    }),
    'non_subject'
  );

  const visual = computeVisualScore({
    url: QUESTION_BOOK_THUMB,
    filename: 'Question_book-new.svg',
    width: 960,
    height: 749,
    topicTitle: 'Ball lightning',
  });
  assert.equal(visual.passed, false);
  assert.ok(visual.reasons.includes('non_subject_icon'));

  const candidate: MediaCandidate = {
    source: 'wikipedia',
    tier: 4,
    kind: 'image',
    url: QUESTION_BOOK_THUMB,
    thumbnailUrl: QUESTION_BOOK_THUMB,
    width: 960,
    height: 749,
    title: 'Question book-new',
    license: 'CC BY-SA 4.0',
    attribution: 'Wikimedia',
    features: { relevance: 0.9, quality: 0.6, visual: 0 },
    provenance: { query: 'article-gallery', rung: 0, rank: 0 },
    keys: [QUESTION_BOOK_THUMB],
  };
  const gate = passHardGates(candidate, { topicTitle: 'Ball lightning' });
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, 'visual');
});

test('mapSlideMedia, stripSuppressedMedia, and galleryToSeedCandidates strip UI artifact icons', () => {
  assert.deepEqual(
    mapSlideMedia({
      slideIndex: 1,
      cardType: 'fact',
      headline: 'Ball lightning',
      body: 'Microwave plasma balls.',
      mediaType: 'image',
      mediaUrl: QUESTION_BOOK_THUMB,
      mediaAttribution: null,
      quote: null,
      sourceLabel: null,
      sourceUrl: null,
    }),
    { mediaType: 'text_dominant' }
  );

  assert.deepEqual(
    mapSlideMedia({
      slideIndex: 1,
      cardType: 'fact',
      headline: 'Ball lightning',
      body: 'Microwave plasma balls.',
      mediaType: 'image',
      mediaUrl: REAL_BALL_LIGHTNING_IMG,
      mediaAttribution: null,
      quote: null,
      sourceLabel: null,
      sourceUrl: null,
    }),
    { mediaType: 'image', mediaUrl: REAL_BALL_LIGHTNING_IMG }
  );

  const card: FeedCard = {
    id: 'c1',
    topicId: 'ball-lightning',
    topicSlug: 'ball-lightning',
    topicDisplayName: 'Ball lightning',
    cardType: 'statement',
    title: 'Ball lightning',
    focusTag: 'Science Oddities',
    extractText: 'Experiments revealed microwave plasma balls.',
    sourceUrl: 'https://en.wikipedia.org/wiki/Ball_lightning',
    mediaType: 'image',
    mediaUrl: QUESTION_BOOK_PROXIED,
    citationsCount: 0,
    historicalRevisions: 0,
    globalDailyReaders: 0,
    wikipediaClicks: 0,
    citationClicks: 0,
    dwellTimeSeconds: 0,
    attentionVelocity: 0,
    articleWordCount: 0,
    internalLinksDegree: 0,
  };
  const cleaned = stripSuppressedMedia(card);
  assert.equal(cleaned.mediaType, 'text_dominant');
  assert.equal(cleaned.mediaUrl, undefined);

  const seeds = galleryToSeedCandidates([
    {
      filename: 'Question_book-new',
      url: QUESTION_BOOK_THUMB,
      thumbUrl: QUESTION_BOOK_THUMB,
      width: 960,
      height: 749,
      mime: 'image/png',
      type: 'image',
      section: '',
      license: 'CC BY-SA 4.0',
      showInGallery: true,
    },
    {
      filename: 'Ball_lightning_plasma',
      url: REAL_BALL_LIGHTNING_IMG,
      thumbUrl: REAL_BALL_LIGHTNING_IMG,
      width: 1024,
      height: 768,
      mime: 'image/jpeg',
      type: 'image',
      section: 'Experiments',
      license: 'CC BY-SA 4.0',
      showInGallery: true,
    },
  ]);
  assert.equal(seeds.length, 1);
  assert.equal(seeds[0].url, REAL_BALL_LIGHTNING_IMG);
});
