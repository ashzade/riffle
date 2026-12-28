/**
 * Coverage-focused unit tests for the small pure helpers in src/utils.
 *
 * Each helper owns one named rule (swipe mapping, text-only media fallback,
 * insert-below navigation, share URLs, YouTube embed windows, image proxying,
 * source-revision permalinks, media-slot invariants). The tests pin the
 * documented behavior — including the fallback/edge branches — so the
 * coverage gate measures real behavior, not import side effects.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  NEXT_TOPIC_SWIPE,
  PREV_TOPIC_SWIPE,
  NEXT_TOPIC_SWIPE_LABEL,
} from '../src/utils/gestureConfig.js';
import {
  hasNoMedia,
  applyTextOnlyFallback,
  type MediaCadenceTarget,
} from '../src/utils/mediaCadence.js';
import { insertTopicBelowCurrent } from '../src/utils/trailNav.js';
import { buildShareUrl } from '../src/utils/shareUrl.js';
import { buildYouTubeEmbedUrl } from '../src/utils/youtubeEmbed.js';
import { getProxiedImageUrl } from '../src/utils/imageProxy.js';
import { sourceRevisionUrl } from '../src/utils/sourceRevision.js';
import {
  hasPlayableVideo,
  normalizeMediaSlots,
  type MediaSlotFields,
} from '../src/utils/mediaSlots.js';
import { clampForShare } from '../src/utils/share.js';
import type { TopicDirectoryItem } from '../src/types/index.js';

function topic(id: string, overrides: Partial<TopicDirectoryItem> = {}): TopicDirectoryItem {
  return {
    id,
    slug: id.toLowerCase(),
    displayName: `Topic ${id}`,
    category: 'Science',
    searchQueries: [],
    articleWordCount: 1000,
    internalLinksDegree: 10,
    isBiography: false,
    rollingAttentionVelocity: 1,
    featuredQuote: '',
    leadImage: '',
    leadAttribution: '',
    wikipediaSlug: id.toLowerCase(),
    cards: [],
    ...overrides,
  };
}

function withWindowOrigin(origin: string, fn: () => void): void {
  const g = globalThis as unknown as { window?: { location: { origin: string } } };
  const prev = g.window;
  g.window = { location: { origin } };
  try {
    fn();
  } finally {
    if (prev === undefined) delete g.window;
    else g.window = prev;
  }
}

// ---------------------------------------------------------------------------
// gestureConfig
// ---------------------------------------------------------------------------

test('gestureConfig: swipe up advances, swipe down goes back, label capitalizes', () => {
  assert.equal(NEXT_TOPIC_SWIPE, 'up');
  assert.equal(PREV_TOPIC_SWIPE, 'down');
  assert.equal(NEXT_TOPIC_SWIPE_LABEL, 'Up');
  assert.notEqual(PREV_TOPIC_SWIPE, NEXT_TOPIC_SWIPE);
});

// ---------------------------------------------------------------------------
// mediaCadence
// ---------------------------------------------------------------------------

test('hasNoMedia: only cards with no image, video, or YouTube id count as media-less', () => {
  assert.equal(hasNoMedia({}), true);
  assert.equal(hasNoMedia({ mediaUrl: undefined, videoUrl: '', youtubeVideoId: '' }), true);
  assert.equal(hasNoMedia({ mediaUrl: 'https://x.test/a.jpg' }), false);
  assert.equal(hasNoMedia({ videoUrl: 'https://x.test/a.mp4' }), false);
  assert.equal(hasNoMedia({ youtubeVideoId: 'abc123XYZ' }), false);
});

test('applyTextOnlyFallback: media-less cards become text_dominant', () => {
  const out = applyTextOnlyFallback<MediaCadenceTarget>([{}]);
  assert.equal(out[0].mediaType, 'text_dominant');
});

test('applyTextOnlyFallback: cards with any media keep their media type', () => {
  const cards = [
    { mediaType: 'image' as const, mediaUrl: 'https://x.test/a.jpg', mediaTier: 4 },
    { mediaType: 'video' as const, videoUrl: 'https://x.test/a.mp4' },
    { mediaType: 'video' as const, youtubeVideoId: 'abc123XYZ' },
  ];
  const out = applyTextOnlyFallback(cards);
  assert.deepEqual(out.map((c) => c.mediaType), ['image', 'video', 'video']);
  // Untouched cards are returned by reference, not copied.
  assert.equal(out[0], cards[0]);
});

test('applyTextOnlyFallback: legacy text_dominant cards that kept an image are promoted back', () => {
  const out = applyTextOnlyFallback([
    { mediaType: 'text_dominant' as const, mediaUrl: 'https://x.test/wash.jpg' },
    { mediaType: 'text_dominant' as const, videoUrl: 'https://x.test/ambient.mp4' },
  ]);
  assert.equal(out[0].mediaType, 'image');
  // Ambient-video-only text_dominant stays text_dominant.
  assert.equal(out[1].mediaType, 'text_dominant');
});

test('applyTextOnlyFallback: does not mutate the input array or cards', () => {
  const input = [{ mediaType: undefined as 'image' | undefined }];
  const out = applyTextOnlyFallback(input);
  assert.equal(input[0].mediaType, undefined);
  assert.notEqual(out[0], input[0]);
});

// ---------------------------------------------------------------------------
// trailNav
// ---------------------------------------------------------------------------

test('insertTopicBelowCurrent: inserts immediately below the origin row', () => {
  const a = topic('a');
  const b = topic('b');
  const c = topic('c');
  const result = insertTopicBelowCurrent([a, b], 'a', c);
  assert.deepEqual(result.topics, [a, c, b]);
  assert.equal(result.targetIndex, 1);
  assert.equal(result.alreadyPresent, false);
});

test('insertTopicBelowCurrent: falls back to appending after the last row when origin is unknown', () => {
  const a = topic('a');
  const b = topic('b');
  const result = insertTopicBelowCurrent([a], 'missing', b);
  assert.deepEqual(result.topics, [a, b]);
  assert.equal(result.targetIndex, 1);
  assert.equal(result.alreadyPresent, false);
});

test('insertTopicBelowCurrent: null origin appends to the end', () => {
  const result = insertTopicBelowCurrent([topic('a')], null, topic('b'));
  assert.deepEqual(result.topics.map((t) => t.id), ['a', 'b']);
  assert.equal(result.targetIndex, 1);
});

test('insertTopicBelowCurrent: inserts below the last row when origin is last', () => {
  const result = insertTopicBelowCurrent([topic('a'), topic('b')], 'b', topic('c'));
  assert.deepEqual(result.topics.map((t) => t.id), ['a', 'b', 'c']);
  assert.equal(result.targetIndex, 2);
});

test('insertTopicBelowCurrent: already-present topic (by id) leaves the feed untouched', () => {
  const input = [topic('a'), topic('b')];
  const result = insertTopicBelowCurrent(input, 'a', topic('b'));
  assert.equal(result.topics, input);
  assert.equal(result.targetIndex, 1);
  assert.equal(result.alreadyPresent, true);
});

test('insertTopicBelowCurrent: already-present topic (by cardId) leaves the feed untouched', () => {
  const input = [topic('a', { cardId: 'card-1' })];
  const result = insertTopicBelowCurrent(input, 'a', topic('other', { cardId: 'card-1' }));
  assert.equal(result.topics, input);
  assert.equal(result.targetIndex, 0);
  assert.equal(result.alreadyPresent, true);
});

test('insertTopicBelowCurrent: does not mutate the input array', () => {
  const input = [topic('a')];
  insertTopicBelowCurrent(input, 'a', topic('b'));
  assert.equal(input.length, 1);
});

// ---------------------------------------------------------------------------
// shareUrl
// ---------------------------------------------------------------------------

test('buildShareUrl: topic-level deep link without a card index', () => {
  withWindowOrigin('https://riffle.example', () => {
    assert.equal(buildShareUrl(topic('a', { cardId: 'card 1/x' })), 'https://riffle.example/?t=card%201%2Fx');
  });
});

test('buildShareUrl: card-level deep link appends &c= for a positive index', () => {
  withWindowOrigin('https://riffle.example', () => {
    assert.equal(buildShareUrl(topic('a', { cardId: 'card-1' }), 3), 'https://riffle.example/?t=card-1&c=3');
  });
});

test('buildShareUrl: index 0 and negative indices are treated as topic-level', () => {
  withWindowOrigin('https://riffle.example', () => {
    assert.equal(buildShareUrl(topic('a', { cardId: 'card-1' }), 0), 'https://riffle.example/?t=card-1');
    assert.equal(buildShareUrl(topic('a', { cardId: 'card-1' }), -2), 'https://riffle.example/?t=card-1');
  });
});

test('buildShareUrl: topics without a cardId fall back to the origin', () => {
  withWindowOrigin('https://riffle.example', () => {
    assert.equal(buildShareUrl(topic('a')), 'https://riffle.example');
  });
});

test('buildShareUrl: no window (Node) yields a relative deep link', () => {
  assert.equal(buildShareUrl(topic('a', { cardId: 'card-1' })), '/?t=card-1');
  assert.equal(buildShareUrl(topic('a')), '');
});

// ---------------------------------------------------------------------------
// youtubeEmbed
// ---------------------------------------------------------------------------

test('buildYouTubeEmbedUrl: base embed URL carries the fixed autoplay params', () => {
  const url = new URL(buildYouTubeEmbedUrl('dQw4w9WgXcQ'));
  assert.equal(url.origin, 'https://www.youtube-nocookie.com');
  assert.equal(url.pathname, '/embed/dQw4w9WgXcQ');
  assert.equal(url.searchParams.get('autoplay'), '1');
  assert.equal(url.searchParams.get('mute'), '1');
  assert.equal(url.searchParams.get('loop'), '1');
  assert.equal(url.searchParams.get('playlist'), 'dQw4w9WgXcQ');
  assert.equal(url.searchParams.get('controls'), '1');
  assert.equal(url.searchParams.get('modestbranding'), '1');
  assert.equal(url.searchParams.get('rel'), '0');
  assert.equal(url.searchParams.get('playsinline'), '1');
  assert.equal(url.searchParams.get('enablejsapi'), '1');
  assert.equal(url.searchParams.has('start'), false);
  assert.equal(url.searchParams.has('origin'), false);
});

test('buildYouTubeEmbedUrl: positive startSec is floored and emitted', () => {
  const url = new URL(buildYouTubeEmbedUrl('abc123', { startSec: 42.9 }));
  assert.equal(url.searchParams.get('start'), '42');
});

test('buildYouTubeEmbedUrl: zero, negative, and non-finite startSec mean "from the top"', () => {
  for (const startSec of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(
      new URL(buildYouTubeEmbedUrl('abc123', { startSec })).searchParams.has('start'),
      false,
      `startSec=${startSec} should be omitted`
    );
  }
});

test('buildYouTubeEmbedUrl: origin option is encoded into the embed origin param', () => {
  const url = new URL(buildYouTubeEmbedUrl('abc123', { origin: 'https://riffle.example' }));
  assert.equal(url.searchParams.get('origin'), 'https://riffle.example');
});

// ---------------------------------------------------------------------------
// imageProxy
// ---------------------------------------------------------------------------

test('getProxiedImageUrl: missing or blank URLs stay empty', () => {
  assert.equal(getProxiedImageUrl(), '');
  assert.equal(getProxiedImageUrl(''), '');
  assert.equal(getProxiedImageUrl('   '), '');
});

test('getProxiedImageUrl: local, data, and already-proxied URLs pass through', () => {
  assert.equal(getProxiedImageUrl('/images/a.jpg'), '/images/a.jpg');
  assert.equal(getProxiedImageUrl('data:image/png;base64,abc'), 'data:image/png;base64,abc');
  assert.equal(
    getProxiedImageUrl('/api/proxy-image?url=https%3A%2F%2Fx.test%2Fa.jpg'),
    '/api/proxy-image?url=https%3A%2F%2Fx.test%2Fa.jpg'
  );
});

test('getProxiedImageUrl: external http(s) URLs are wrapped in the same-origin proxy', () => {
  assert.equal(
    getProxiedImageUrl('https://upload.wikimedia.org/x.jpg?a=1&b=2'),
    '/api/proxy-image?url=https%3A%2F%2Fupload.wikimedia.org%2Fx.jpg%3Fa%3D1%26b%3D2'
  );
  assert.equal(
    getProxiedImageUrl('  http://example.com/a.jpg  '),
    '/api/proxy-image?url=http%3A%2F%2Fexample.com%2Fa.jpg'
  );
});

test('getProxiedImageUrl: other schemes pass through unchanged', () => {
  assert.equal(getProxiedImageUrl('blob:1234'), 'blob:1234');
});

// ---------------------------------------------------------------------------
// sourceRevision
// ---------------------------------------------------------------------------

test('sourceRevisionUrl: builds the oldid permalink, preserving the subdomain origin', () => {
  assert.equal(
    sourceRevisionUrl('https://en.wikipedia.org/wiki/Chernobyl_disaster', '1385265076'),
    'https://en.wikipedia.org/w/index.php?oldid=1385265076'
  );
  assert.equal(
    sourceRevisionUrl('https://fr.wikipedia.org/wiki/Exemple', '42'),
    'https://fr.wikipedia.org/w/index.php?oldid=42'
  );
});

test('sourceRevisionUrl: empty revision or source URL yields null', () => {
  assert.equal(sourceRevisionUrl('https://en.wikipedia.org/wiki/X', ''), null);
  assert.equal(sourceRevisionUrl('https://en.wikipedia.org/wiki/X', undefined), null);
  assert.equal(sourceRevisionUrl('', '42'), null);
  assert.equal(sourceRevisionUrl(undefined, '42'), null);
});

test('sourceRevisionUrl: unparseable URLs yield null', () => {
  assert.equal(sourceRevisionUrl('not a url', '42'), null);
  assert.equal(sourceRevisionUrl('/wiki/Relative', '42'), null);
});

test('sourceRevisionUrl: non-Wikipedia hosts yield null, including lookalikes', () => {
  assert.equal(sourceRevisionUrl('https://www.britannica.com/topic/example', '42'), null);
  assert.equal(sourceRevisionUrl('https://en.wikipedia.org.evil.test/wiki/X', '42'), null);
  assert.equal(sourceRevisionUrl('https://wikipedia.org.attacker.test/wiki/X', '42'), null);
});

test('sourceRevisionUrl: revision id is URL-encoded', () => {
  assert.equal(
    sourceRevisionUrl('https://en.wikipedia.org/wiki/X', '42&x=1'),
    'https://en.wikipedia.org/w/index.php?oldid=42%26x%3D1'
  );
});

// ---------------------------------------------------------------------------
// mediaSlots
// ---------------------------------------------------------------------------

test('hasPlayableVideo: true only with a clip URL or YouTube id', () => {
  assert.equal(hasPlayableVideo({}), false);
  assert.equal(hasPlayableVideo({ videoUrl: '' }), false);
  assert.equal(hasPlayableVideo({ videoUrl: 'https://x.test/a.mp4' }), true);
  assert.equal(hasPlayableVideo({ youtubeVideoId: 'abc123XYZ' }), true);
});

test('normalizeMediaSlots: a still in the video slot becomes the poster and drops the slot', () => {
  const out = normalizeMediaSlots<MediaSlotFields>({
    mediaType: 'video',
    videoUrl: 'https://x.test/still.jpg',
  });
  assert.equal(out.videoUrl, undefined);
  assert.equal(out.videoThumbnailUrl, 'https://x.test/still.jpg');
  assert.equal(out.mediaUrl, 'https://x.test/still.jpg');
  // Nothing playable left, but a still exists → image.
  assert.equal(out.mediaType, 'image');
});

test('normalizeMediaSlots: a YouTube thumbnail in the video slot extracts the embed id', () => {
  const out = normalizeMediaSlots<MediaSlotFields>({
    mediaType: 'video',
    videoUrl: 'https://i.ytimg.com/vi/abc123XYZ/hqdefault.jpg',
  });
  assert.equal(out.videoUrl, undefined);
  assert.equal(out.youtubeVideoId, 'abc123XYZ');
  assert.equal(out.mediaType, 'video');
});

test('normalizeMediaSlots: an existing poster wins over the demoted still', () => {
  const out = normalizeMediaSlots({
    mediaType: 'video',
    videoUrl: 'https://x.test/still.jpg',
    videoThumbnailUrl: 'https://x.test/poster.jpg',
  });
  assert.equal(out.videoThumbnailUrl, 'https://x.test/poster.jpg');
});

test('normalizeMediaSlots: extension-less CDN video URLs are left alone', () => {
  const card = { mediaType: 'video' as const, videoUrl: 'https://cdn.example.com/stream/42' };
  assert.equal(normalizeMediaSlots(card), card);
});

test('normalizeMediaSlots: a clip URL in the poster slot is not a poster', () => {
  const out = normalizeMediaSlots({
    mediaType: 'video',
    videoUrl: 'https://x.test/a.mp4',
    videoThumbnailUrl: 'https://x.test/a.mp4',
  });
  assert.equal(out.videoThumbnailUrl, undefined);
  assert.equal(out.mediaType, 'video');
});

test('normalizeMediaSlots: video card with nothing at all becomes text_dominant', () => {
  const out = normalizeMediaSlots({ mediaType: 'video' });
  assert.equal(out.mediaType, 'text_dominant');
});

test('normalizeMediaSlots: video card with only a still becomes image', () => {
  const out = normalizeMediaSlots({ mediaType: 'video', mediaUrl: 'https://x.test/a.jpg' });
  assert.equal(out.mediaType, 'image');
});

test('normalizeMediaSlots: image card with no still but a playable video becomes video', () => {
  const out = normalizeMediaSlots({
    mediaType: 'image',
    youtubeVideoId: 'abc123XYZ',
  });
  assert.equal(out.mediaType, 'video');
});

test('normalizeMediaSlots: image card with no media at all becomes text_dominant', () => {
  const out = normalizeMediaSlots({ mediaType: 'image' });
  assert.equal(out.mediaType, 'text_dominant');
});

test('normalizeMediaSlots: image card with a lead imageUrl is left alone', () => {
  const card = { mediaType: 'image' as const, imageUrl: 'https://x.test/lead.jpg' };
  assert.equal(normalizeMediaSlots(card), card);
});

test('normalizeMediaSlots: text_dominant cards are untouched', () => {
  const card = { mediaType: 'text_dominant' as const };
  assert.equal(normalizeMediaSlots(card), card);
});

test('normalizeMediaSlots: real video file URLs are untouched', () => {
  const card = {
    mediaType: 'video' as const,
    videoUrl: 'https://x.test/clip.webm',
    videoThumbnailUrl: 'https://x.test/poster.jpg',
  };
  assert.equal(normalizeMediaSlots(card), card);
});

// ---------------------------------------------------------------------------
// share.clampForShare
// ---------------------------------------------------------------------------

test('clampForShare: short text is trimmed and returned as-is', () => {
  assert.equal(clampForShare('  Hello world  '), 'Hello world');
  assert.equal(clampForShare(''), '');
  assert.equal(clampForShare('x'.repeat(110)), 'x'.repeat(110));
});

test('clampForShare: long text cuts at the last word boundary and ellipsizes', () => {
  const text = `${'word '.repeat(30)}end`;
  const out = clampForShare(text);
  assert.ok(out.endsWith('…'));
  assert.ok(out.length <= 111);
  assert.ok(!out.slice(0, -1).endsWith(' '));
});

test('clampForShare: when no usable word boundary exists, hard-cuts at maxChars', () => {
  assert.equal(clampForShare('x'.repeat(200)), `${'x'.repeat(110)}…`);
});

test('clampForShare: a word boundary too early hard-cuts instead', () => {
  // Only space within the first 40 chars → cut would be too short.
  assert.equal(clampForShare(`a ${'x'.repeat(200)}`), `a ${'x'.repeat(108)}…`);
});

test('clampForShare: honors a custom maxChars', () => {
  // Word boundary at index 7 is <= 40, so the cut is a hard maxChars cut.
  assert.equal(clampForShare('one two three four', 10), 'one two th…');
  assert.equal(clampForShare('short', 10), 'short');
});
