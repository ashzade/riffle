/**
 * Media-slot invariants — a topic's FIRST card must never strand on "Media
 * unavailable".
 *
 * The report: the hook card of a topic shows the failure panel, and the very
 * next card in the same topic shows a relevant image. Two producer bugs make
 * that deterministic, and one viewer gap turns it into a dead end:
 *
 *   1. YouTube assets are indexed by their thumbnail, so `asset.url` (copied
 *      into the card's `videoUrl`) is `i.ytimg.com/vi/<id>/hqdefault.jpg` —
 *      a still. `<video>` cannot decode a JPEG, raw or proxied.
 *   2. A deck slide stores ONE media column (`videoUrl || yt:<id>`), so an
 *      archived YouTube/webm hook loses its poster on the round trip when
 *      `deckExtras` predates the poster capture.
 *   3. A failed clip with no poster had nothing left to render: the viewer
 *      painted the "Media unavailable" panel and never told the card, which
 *      does have a documented fallback to the topic's own image.
 *
 * 1 + 2 are fixed at the producers (`normalizeMediaSlots` in the resolver,
 * archive hydration, the serving index and the served feed mapping); 3 is the
 * client's last line of defence.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { isImageUrl, isVideoFileUrl, extractYouTubeVideoId } from '../src/utils/mediaIdentity.js';
import { normalizeMediaSlots, hasPlayableVideo } from '../src/utils/mediaSlots.js';
import { archiveDeckToCard, mapSlideMedia, type DeckSlideLike } from '../server/archiveDeck.js';
import { cardToDeckSlides } from '../server/archiveStore.js';
import { normalizeCardMediaSlots } from '../server/contentPool.js';
import type { RiffleCard, RiffleFact } from '../server/types.js';

const YT_STILL = 'https://i.ytimg.com/vi/DFsluDJMDwE/hqdefault.jpg';
const WEBM = 'https://upload.wikimedia.org/wikipedia/commons/5/5c/Clip.webm?utm_source=commons';
const MP4 = 'https://cdn.pixabay.com/video/2024-02-03/199127-909835479_medium.mp4';

test('a video slot only ever claims playable files', () => {
  assert.equal(isVideoFileUrl(WEBM), true, 'a .webm with tracking params is a clip');
  assert.equal(isVideoFileUrl(MP4), true);
  assert.equal(isVideoFileUrl(YT_STILL), false);
  assert.equal(isVideoFileUrl('https://example.com/clip'), false, 'unknown stays unknown-ish, not a file');
  assert.equal(isImageUrl(YT_STILL), true);
  assert.equal(isImageUrl(WEBM), false);
  // A Commons video thumbnail is a still even though the filename says .webm
  assert.equal(
    isImageUrl('https://upload.wikimedia.org/wikipedia/commons/thumb/8/87/Moon.webm/960px-Moon.webm.jpg'),
    true
  );
  assert.equal(extractYouTubeVideoId(YT_STILL), 'DFsluDJMDwE');
});

test('a still in the video slot becomes a poster plus the embed it implies', () => {
  const fixed = normalizeMediaSlots({
    mediaType: 'video' as const,
    videoUrl: YT_STILL,
    youtubeVideoId: undefined,
    videoThumbnailUrl: undefined,
    mediaUrl: undefined,
  });
  assert.equal(fixed.videoUrl, undefined, 'a JPEG is never handed to <video>');
  assert.equal(fixed.youtubeVideoId, 'DFsluDJMDwE', 'the poster names the clip; recover it');
  assert.equal(fixed.videoThumbnailUrl, YT_STILL);
  assert.equal(fixed.mediaUrl, YT_STILL);
  assert.equal(fixed.mediaType, 'video', 'it is still the video the deck asked for');
  assert.equal(hasPlayableVideo(fixed), true);
});

test('a card with nothing playable is retyped to what it can show', () => {
  const imageOnly = normalizeMediaSlots({
    mediaType: 'video' as const,
    mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/1e/Perkin.jpg',
    videoUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/1e/Perkin.jpg',
  });
  assert.equal(imageOnly.mediaType, 'image');
  assert.equal(imageOnly.videoUrl, undefined);

  // A YouTube still in the video slot is a CLIP with a poster, not an image
  // card — recovering the embed id keeps the intent of the deck.
  const embed = normalizeMediaSlots({
    mediaType: 'video' as const,
    videoUrl: YT_STILL,
    mediaUrl: YT_STILL,
    youtubeVideoId: undefined,
    videoThumbnailUrl: undefined,
  });
  assert.equal(embed.mediaType, 'video');
  assert.equal(embed.youtubeVideoId, 'DFsluDJMDwE');
  assert.equal(embed.videoUrl, undefined);

  const plainStill = normalizeMediaSlots({
    mediaType: 'video' as const,
    videoUrl: 'https://example.com/a.jpg',
    mediaUrl: 'https://example.com/a.jpg',
  });
  assert.equal(plainStill.mediaType, 'image');
  assert.equal(plainStill.videoUrl, undefined);

  assert.equal(
    normalizeMediaSlots({ mediaType: 'video' as const, mediaUrl: undefined }).mediaType,
    'text_dominant'
  );
});

test('a playable clip is left alone', () => {
  const clip = normalizeMediaSlots({ mediaType: 'video' as const, videoUrl: WEBM });
  assert.equal(clip.videoUrl, WEBM);
  assert.equal(clip.mediaType, 'video');

  // An extension-less CDN clip is not guessed away.
  const opaque = normalizeMediaSlots({ mediaType: 'video' as const, videoUrl: 'https://cdn.example.com/v/918273' });
  assert.equal(opaque.videoUrl, 'https://cdn.example.com/v/918273');
  assert.equal(opaque.mediaType, 'video');
});

// --- archive round trip -----------------------------------------------------

function fact(i: number, over: Partial<RiffleFact> = {}): RiffleFact {
  return {
    id: `f${i}`,
    title: `Fact ${i}`,
    text: `Fact number ${i}, long enough to survive every length gate in the pipeline.`,
    focusTag: 'FACT',
    mediaType: 'text_dominant',
    ...over,
  };
}

function deckLike(over: Partial<RiffleCard> = {}): RiffleCard {
  return {
    id: 'somerton-topic-id',
    title: 'Somerton Man',
    sourceUrl: 'https://en.wikipedia.org/wiki/Somerton_Man',
    mediaType: 'video',
    imageUrl: YT_STILL,
    videoUrl: YT_STILL,
    youtubeVideoId: 'DFsluDJMDwE',
    videoThumbnailUrl: YT_STILL,
    hookSection: { title: 'Somerton Man', rawText: 'A man was found dead on a beach in Adelaide in 1948.' },
    metadata: { curationType: 'automatic', slotIndex: 0 },
    facts: [
      fact(1, { mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/5/5c/SomertonMan2.jpg', mediaType: 'image' }),
      fact(2),
      fact(3),
      fact(4),
      fact(5),
    ],
    ...over,
  };
}

function slidesFor(card: RiffleCard): DeckSlideLike[] {
  return cardToDeckSlides(card).map((s) => ({
    ...s,
    sourceLabel: s.sourceLabel ?? null,
  })) as unknown as DeckSlideLike[];
}

test('mapSlideMedia never returns a still as a playable clip', () => {
  const legacy = mapSlideMedia({
    slideIndex: 0,
    cardType: 'hook',
    headline: 'Somerton Man',
    body: 'A man was found dead on a beach in Adelaide in 1948.',
    mediaType: 'video',
    mediaUrl: YT_STILL,
    mediaAttribution: null,
    quote: null,
    sourceLabel: null,
    sourceUrl: null,
  } as DeckSlideLike);
  assert.equal(legacy.videoUrl, undefined);
  assert.equal(legacy.youtubeVideoId, 'DFsluDJMDwE');
  assert.equal(legacy.mediaType, 'video');
  assert.equal(legacy.poster, YT_STILL, 'the still is kept as the poster');

  const plainStill = mapSlideMedia({
    slideIndex: 0,
    cardType: 'hook',
    mediaType: 'video',
    mediaUrl: 'https://example.com/a.jpg',
  } as unknown as DeckSlideLike);
  assert.equal(plainStill.mediaType, 'image');
  assert.equal(plainStill.mediaUrl, 'https://example.com/a.jpg');
  assert.equal(plainStill.videoUrl, undefined);
});

test('hydrating an archived deck rebuilds a playable hook with a poster', () => {
  const card = deckLike();
  const rebuilt = archiveDeckToCard({
    topic: { id: card.id, title: card.title, category: 'History', tags: [], sourceName: null, sourceLabel: null, sourceUrl: card.sourceUrl },
    slides: slidesFor(card),
    // The row was archived before deckExtras captured the poster: the slide's
    // single media column holds a JPEG and nothing else survives.
    metadata: {},
  });
  assert.ok(rebuilt, 'the deck meets the fact floor');
  assert.ok(!rebuilt!.videoUrl || isVideoFileUrl(rebuilt!.videoUrl), 'videoUrl is playable or absent');
  assert.equal(rebuilt!.youtubeVideoId, 'DFsluDJMDwE', 'the clip is still reachable');
  assert.equal(rebuilt!.videoThumbnailUrl, YT_STILL, 'the hook has a poster to fall back on');
  assert.equal(rebuilt!.imageUrl, YT_STILL);
});

test('a webm hook with no stored poster stays a clip (the client falls back)', () => {
  const rebuilt = archiveDeckToCard({
    topic: { id: 't', title: 'Somerton Man', category: 'History', tags: [], sourceName: null, sourceLabel: null, sourceUrl: '' },
    slides: slidesFor(deckLike({ videoUrl: WEBM, youtubeVideoId: undefined })).map((s, i) =>
      i === 0 ? { ...s, mediaUrl: WEBM } : s
    ),
    metadata: {},
  });
  assert.ok(rebuilt);
  assert.equal(rebuilt!.mediaType, 'video');
  assert.equal(rebuilt!.videoUrl, WEBM);
});

test('a hook whose only still lives in imageUrl keeps its media', () => {
  // `RiffleCard` has no `mediaUrl`: the topic lead image is `imageUrl`. A card
  // typed 'image' with that one field must not be retyped away from its visual.
  const leadOnly = normalizeMediaSlots({
    mediaType: 'image' as const,
    imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/1e/Perkin.jpg',
  });
  assert.equal(leadOnly.mediaType, 'image');
  assert.equal(leadOnly.imageUrl, 'https://upload.wikimedia.org/wikipedia/commons/1/1e/Perkin.jpg');

  // The stored hook shape that stranded the Somerton Man topic: video type,
  // a thumbnail JPEG in the clip slot, no poster.
  const brokenHook = normalizeMediaSlots({
    mediaType: 'video' as const,
    imageUrl: YT_STILL,
    videoUrl: YT_STILL,
    mediaUrl: undefined,
    youtubeVideoId: undefined,
    videoThumbnailUrl: undefined,
  });
  assert.equal(brokenHook.videoUrl, undefined);
  assert.equal(brokenHook.youtubeVideoId, 'DFsluDJMDwE');
  assert.equal(brokenHook.videoThumbnailUrl, YT_STILL, 'the still becomes the poster');
  assert.equal(brokenHook.mediaType, 'video');
});

test('the pool boundary cleans a stored card and its fact slides (when videos enabled)', () => {
  const prev = process.env.MEDIA_FLAG_VIDEOS;
  process.env.MEDIA_FLAG_VIDEOS = 'true';
  try {
    const stored: RiffleCard = {
      id: 'still-in-video-slot',
      title: 'Somerton Man',
      sourceUrl: 'https://en.wikipedia.org/wiki/Somerton_Man',
      mediaType: 'video',
      imageUrl: YT_STILL,
      videoUrl: YT_STILL,
      hookSection: { title: 'Somerton Man', rawText: 'A body was found on Somerton Beach in 1948.' },
      metadata: { curationType: 'automatic', slotIndex: 0 },
      facts: [
        {
          id: 'f1',
          title: 'The cipher',
          text: 'A scrap of paper carried five unbroken words.',
          focusTag: 'FACT',
          mediaType: 'video',
          videoUrl: YT_STILL,
        },
      ],
    };

    const served = normalizeCardMediaSlots(stored);
    assert.ok(!served.videoUrl || isVideoFileUrl(served.videoUrl), 'no still in the clip slot');
    assert.equal(served.youtubeVideoId, 'DFsluDJMDwE');
    assert.equal(served.videoThumbnailUrl, YT_STILL);
    assert.equal(served.facts[0].videoUrl, undefined, 'fact slides are cleaned too');
    assert.equal(served.facts[0].youtubeVideoId, 'DFsluDJMDwE');
  } finally {
    if (prev === undefined) delete process.env.MEDIA_FLAG_VIDEOS;
    else process.env.MEDIA_FLAG_VIDEOS = prev;
  }
});

test('the pool boundary strips videos to stills by default (MEDIA_FLAG_VIDEOS off)', () => {
  const prev = process.env.MEDIA_FLAG_VIDEOS;
  delete process.env.MEDIA_FLAG_VIDEOS;
  try {
    const stored: RiffleCard = {
      id: 'video-disabled-default',
      title: 'Antikythera Mechanism',
      sourceUrl: 'https://en.wikipedia.org/wiki/Antikythera_mechanism',
      mediaType: 'video',
      imageUrl: YT_STILL,
      videoUrl: WEBM,
      videoThumbnailUrl: YT_STILL,
      youtubeVideoId: 'DFsluDJMDwE',
      hookSection: { title: 'Antikythera Mechanism', rawText: 'An ancient Greek analogue computer.' },
      metadata: { curationType: 'automatic', slotIndex: 0 },
      facts: [
        {
          id: 'f1',
          title: 'Gears',
          text: 'It contained over thirty bronze gears.',
          focusTag: 'FACT',
          mediaType: 'video',
          videoUrl: WEBM,
        },
      ],
    };

    const served = normalizeCardMediaSlots(stored);
    assert.equal(served.mediaType, 'image');
    assert.equal(served.videoUrl, undefined);
    assert.equal(served.youtubeVideoId, undefined);
    assert.equal(served.imageUrl, YT_STILL);
    assert.equal(served.facts[0].mediaType, 'text_dominant');
    assert.equal(served.facts[0].videoUrl, undefined);
  } finally {
    if (prev === undefined) delete process.env.MEDIA_FLAG_VIDEOS;
    else process.env.MEDIA_FLAG_VIDEOS = prev;
  }
});

test('a clip URL is never a poster', () => {
  const c = normalizeMediaSlots({
    mediaType: 'video' as const,
    videoUrl: WEBM,
    youtubeVideoId: undefined,
    videoThumbnailUrl: WEBM,
    mediaUrl: undefined,
  });
  assert.equal(c.videoThumbnailUrl, undefined);
  assert.equal(c.videoUrl, WEBM, 'the clip itself is untouched');
  assert.equal(c.mediaType, 'video');
});
