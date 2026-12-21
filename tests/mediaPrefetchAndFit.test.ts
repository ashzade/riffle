import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import type { FeedCard, TopicDirectoryItem } from '../src/types';
import {
  clearPrefetchCache,
  collectUpcomingMediaUrls,
  prefetchMediaUrls,
  resolveCardPrefetchUrl,
} from '../src/utils/mediaPrefetch';
import {
  isDenseVisualMedia,
  isSvgMediaUrl,
  MAX_COVER_CROP_FACTOR,
  resolveMediaFitPolicy,
} from '../src/utils/mediaFit';

function makeCard(overrides: Partial<FeedCard> & { id: string }): FeedCard {
  return {
    topicId: 'topic_1',
    topicSlug: 'test-topic',
    topicDisplayName: 'Test Topic',
    cardType: 'statement',
    title: 'Test Card',
    focusTag: 'FACT',
    extractText: 'Some interesting fact.',
    sourceUrl: 'https://en.wikipedia.org/wiki/Test',
    citationsCount: 1,
    historicalRevisions: 1,
    globalDailyReaders: 100,
    wikipediaClicks: 0,
    citationClicks: 0,
    dwellTimeSeconds: 0,
    attentionVelocity: 0,
    articleWordCount: 500,
    internalLinksDegree: 10,
    ...overrides,
  };
}

function makeTopic(overrides: Partial<TopicDirectoryItem> = {}): TopicDirectoryItem {
  return {
    id: 'topic_next',
    slug: 'next-topic',
    displayName: 'Next Topic',
    category: 'SCIENCE',
    searchQueries: [],
    articleWordCount: 500,
    internalLinksDegree: 5,
    isBiography: false,
    rollingAttentionVelocity: 0,
    featuredQuote: '',
    leadImage: 'https://upload.wikimedia.org/wikipedia/commons/next-lead.jpg',
    leadAttribution: 'CC BY-SA',
    wikipediaSlug: 'Next_Topic',
    cards: [
      makeCard({
        id: 'next_0',
        cardType: 'narrative',
        mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/next-hook.jpg',
      }),
    ],
    ...overrides,
  };
}

test('collectUpcomingMediaUrls collects the next 2 proxied image/poster URLs', () => {
  const slides = [
    makeCard({ id: 'c0', cardType: 'narrative', mediaUrl: 'https://example.com/0.jpg' }),
    makeCard({
      id: 'c1',
      videoUrl: 'https://example.com/1.mp4',
      videoThumbnailUrl: 'https://example.com/1-poster.jpg',
    }),
    makeCard({ id: 'c2', mediaUrl: 'https://example.com/2.jpg' }),
    makeCard({ id: 'c3', mediaUrl: 'https://example.com/3.jpg' }),
  ];

  const urls = collectUpcomingMediaUrls(slides, 0);
  assert.deepEqual(urls, [
    '/api/proxy-image?url=https%3A%2F%2Fexample.com%2F1-poster.jpg',
    '/api/proxy-image?url=https%3A%2F%2Fexample.com%2F2.jpg',
  ]);
});

test('collectUpcomingMediaUrls skips summary, text_dominant, failed, and consecutive duplicate media', () => {
  const sharedUrl = 'https://example.com/shared.jpg';
  const slides = [
    makeCard({ id: 'c0', cardType: 'narrative', mediaUrl: sharedUrl }),
    makeCard({ id: 'c1', mediaUrl: sharedUrl }), // duplicate of c0 → suppressed
    makeCard({ id: 'c2', mediaType: 'text_dominant', mediaUrl: 'https://example.com/ignored.jpg' }),
    makeCard({ id: 'c3', mediaUrl: 'https://example.com/failed.jpg' }),
    makeCard({ id: 'c4', cardType: 'summary', mediaUrl: 'https://example.com/summary.jpg' }),
  ];

  // With count=4, none of c1..c4 should qualify.
  const urls = collectUpcomingMediaUrls(slides, 0, {
    count: 4,
    failedIds: new Set(['c3']),
  });
  assert.deepEqual(urls, []);
});

test('collectUpcomingMediaUrls spills over into nextTopic hook card at deck end', () => {
  const slides = [
    makeCard({ id: 'c0', cardType: 'narrative', mediaUrl: 'https://example.com/0.jpg' }),
    makeCard({ id: 'c1', mediaUrl: 'https://example.com/1.jpg' }),
    makeCard({ id: 'c2', cardType: 'summary' }),
  ];

  const urls = collectUpcomingMediaUrls(slides, 0, {
    count: 2,
    nextTopic: makeTopic(),
  });
  assert.deepEqual(urls, [
    '/api/proxy-image?url=https%3A%2F%2Fexample.com%2F1.jpg',
    '/api/proxy-image?url=https%3A%2F%2Fupload.wikimedia.org%2Fwikipedia%2Fcommons%2Fnext-hook.jpg',
  ]);
});

test('resolveCardPrefetchUrl never prefetches raw video files as images', () => {
  const videoOnlyCard = makeCard({
    id: 'vid',
    videoUrl: 'https://example.com/clip.mp4',
  });
  assert.equal(resolveCardPrefetchUrl(videoOnlyCard), null);
  assert.equal(
    resolveCardPrefetchUrl(videoOnlyCard, 'https://example.com/lead.jpg'),
    '/api/proxy-image?url=https%3A%2F%2Fexample.com%2Flead.jpg',
  );
});

test('prefetchMediaUrls dedupes in-flight/loaded URLs and clears failed URLs for retry', () => {
  clearPrefetchCache();
  const created: Array<{
    src: string;
    decoding?: string;
    referrerPolicy?: string;
    onload?: () => void;
    onerror?: () => void;
    decode?: () => Promise<void>;
  }> = [];

  const prevImage = globalThis.Image;
  class FakeImage {
    src = '';
    decoding = '';
    referrerPolicy = '';
    onload?: () => void;
    onerror?: () => void;
    decode = async () => {};
    constructor() {
      created.push(this);
    }
  }
  globalThis.Image = FakeImage as unknown as typeof Image;

  try {
    const first = prefetchMediaUrls(['/api/proxy-image?url=a', '/api/proxy-image?url=b']);
    assert.deepEqual(first, ['/api/proxy-image?url=a', '/api/proxy-image?url=b']);
    assert.equal(created[0].decoding, 'async');
    assert.equal(created[0].referrerPolicy, 'no-referrer');

    // Second call skips already cached/in-flight URLs.
    const second = prefetchMediaUrls(['/api/proxy-image?url=a', '/api/proxy-image?url=b']);
    assert.deepEqual(second, []);

    // A failed URL is removed so a subsequent call may retry it.
    created[1].onerror?.();
    const retry = prefetchMediaUrls(['/api/proxy-image?url=b']);
    assert.deepEqual(retry, ['/api/proxy-image?url=b']);
  } finally {
    globalThis.Image = prevImage;
    clearPrefetchCache();
  }
});

test('isDenseVisualMedia and isSvgMediaUrl identify maps, diagrams, charts, and proxied SVGs', () => {
  assert.equal(
    isSvgMediaUrl('/api/proxy-image?url=https%3A%2F%2Fupload.wikimedia.org%2Fwikipedia%2Fcommons%2Fa%2Fa1%2FEurope_1914.svg'),
    true,
  );
  assert.equal(
    isDenseVisualMedia('https://upload.wikimedia.org/wikipedia/commons/Map_of_Rome.png', null),
    true,
  );
  assert.equal(
    isDenseVisualMedia('https://example.com/photo.jpg', 'Cross-section diagram of the turbine'),
    true,
  );
  assert.equal(
    isDenseVisualMedia('https://example.com/maple_leaf_autumn.jpg', 'Maple trees in October'),
    false,
  );
  assert.equal(
    isDenseVisualMedia('https://example.com/portrait.jpg', 'Portrait taken in 1924'),
    false,
  );
});

test('resolveMediaFitPolicy enforces cover for moderate photos and contain for dense or extreme visuals', () => {
  const photo = resolveMediaFitPolicy({
    url: 'https://example.com/portrait.jpg',
    caption: 'Portrait taken in 1924',
    naturalWidth: 1200,
    naturalHeight: 900,
    containerWidth: 800,
    containerHeight: 700,
  });
  assert.equal(photo.fitMode, 'cover');
  assert.equal(photo.objectPosition, 'center_20%');
  assert.equal(photo.isDenseVisual, false);
  assert.equal(photo.showLightPlate, false);
  assert.equal(photo.zoomTrigger, 'hover');

  const diagram = resolveMediaFitPolicy({
    url: '/api/proxy-image?url=https%3A%2F%2Fupload.wikimedia.org%2Fwikipedia%2Fcommons%2FCell_diagram.svg',
    caption: 'Structure of a eukaryotic cell',
    naturalWidth: 1000,
    naturalHeight: 800,
    containerWidth: 800,
    containerHeight: 700,
  });
  assert.equal(diagram.fitMode, 'contain');
  assert.equal(diagram.objectPosition, 'center');
  assert.equal(diagram.isDenseVisual, true);
  assert.equal(diagram.isSvg, true);
  assert.equal(diagram.showLightPlate, true);
  assert.equal(diagram.zoomTrigger, 'labeled');

  const panorama = resolveMediaFitPolicy({
    url: 'https://example.com/skyline.jpg',
    caption: 'City skyline at dusk',
    naturalWidth: 3000,
    naturalHeight: 800,
    containerWidth: 600,
    containerHeight: 600,
  });
  assert.ok((panorama.cropFactor ?? 0) > MAX_COVER_CROP_FACTOR);
  assert.equal(panorama.fitMode, 'contain');
  assert.equal(panorama.isDenseVisual, false);
  assert.equal(panorama.showLightPlate, false);
  assert.equal(panorama.zoomTrigger, 'icon');
});

test('TopicRow and RiffleMediaViewer wire prefetching, fit policy, and lightbox zoom controls', () => {
  const topicRow = fs.readFileSync(new URL('../src/components/TopicRow.tsx', import.meta.url), 'utf8');
  assert.match(topicRow, /collectUpcomingMediaUrls/);
  assert.match(topicRow, /prefetchMediaUrls/);

  const viewer = fs.readFileSync(
    new URL('../src/components/media/RiffleMediaViewer.tsx', import.meta.url),
    'utf8',
  );
  assert.match(viewer, /resolveMediaFitPolicy/);
  assert.match(viewer, /aria-label="Zoom in"/);
  assert.match(viewer, /aria-label="Zoom out"/);
  assert.match(viewer, /Inspect/);
});
