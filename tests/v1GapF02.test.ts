/**
 * V1 vision gap F-02 — shared / retired / archive deep links must not lose
 * images, labels or credit (docs/v2/v1-gap-audit-and-plan.md F-02).
 *
 * The archive stores a deck as rows; the feed serves `RiffleCard`s. Parity
 * means: the SAME topic, taken through the pool path (`cardToDeckSlides` +
 * `cardToArchiveRow`, what ingest writes) and back through the archive path
 * (`archiveDeckToCard`, what /api/share/topic + the retired landing + the JSON
 * snapshot serve), arrives with the same media, the same dispute label, the
 * same source credit, the same takeaways and the same full slide list.
 *
 * Pure round trip — no Postgres (the store's memory-mode index is used).
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ArchiveStore,
  cardToArchiveRow,
  cardToDeckSlides,
} from '../server/archiveStore.js';
import { archiveDeckToCard } from '../server/archiveDeck.js';
import { meetsMinFacts, MIN_FACTS } from '../server/textUtils.js';
import type { RiffleCard, RiffleFact } from '../server/types.js';

function fact(i: number, over: Partial<RiffleFact> = {}): RiffleFact {
  return {
    id: `f${i}`,
    title: `Fact ${i}`,
    text: `Fact number ${i}, long enough to survive every length gate in the pipeline.`,
    focusTag: 'FACT',
    labelSource: 'content',
    score: 70 + i,
    arcStage: 'event',
    mediaType: 'text_dominant',
    ...over,
  };
}

/** A deck in the shape the pool actually holds: images, a video, credit. */
function richCard(over: Partial<RiffleCard> = {}): RiffleCard {
  return {
    id: '025570b5d1c84f4a9a2b0f5b8f6a1e11',
    title: 'William Henry Perkin',
    sourceUrl: 'https://en.wikipedia.org/wiki/William_Henry_Perkin',
    mediaType: 'image',
    imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/1e/Perkin.jpg',
    mediaTier: 4,
    mediaSource: 'Wikimedia Commons',
    leadAttribution: 'Wikimedia Commons · Public Domain',
    hookSection: {
      title: 'William Henry Perkin: The Accidental Mauve',
      rawText:
        'An eighteen-year-old student trying to synthesise quinine instead produced the first synthetic dye, and the world suddenly had a colour that had never existed before.',
    },
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: 'SCIENTIFIC_PHENOMENON',
      parentCategory: 'Category:Chemists from London',
      disputeLabel: 'Disputed',
      contentNote: null,
    },
    facts: [
      fact(1, {
        mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/2/2a/Mauveine.jpg',
        mediaType: 'image',
        mediaAttribution: 'Wikimedia Commons · CC BY-SA',
        mediaTier: 4,
        mediaSource: 'Wikimedia Commons',
      }),
      fact(2, {
        mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/3/3b/Dye_works.jpg',
        mediaType: 'image',
        mediaAttribution: 'Wikimedia Commons · Public Domain',
      }),
      fact(3, {
        videoUrl: 'https://upload.wikimedia.org/wikipedia/commons/4/4c/Perkin_clip.webm',
        mediaType: 'video',
        videoThumbnailUrl: 'https://upload.wikimedia.org/wikipedia/commons/4/4c/Perkin_clip.jpg',
        mediaAttribution: 'Wikimedia Commons · CC0',
        mediaTier: 1,
        mediaSource: 'Wikimedia',
      }),
      fact(4, {
        youtubeVideoId: 'dQw4w9WgXcQ',
        mediaType: 'video',
        mediaAttribution: 'YouTube · Creative Commons',
        mediaTier: 3,
        mediaSource: 'YouTube (Creative Commons)',
      }),
      fact(5),
      fact(6, {
        mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/6/6f/Tar_colours.jpg',
        mediaType: 'image',
      }),
      fact(7, {
        mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/7/70/Perkin_statue.jpg',
        mediaType: 'image',
      }),
      fact(8, {
        mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/8/81/Mauve_dress.jpg',
        mediaType: 'image',
      }),
    ],
    takeaways: [
      'A quinine experiment gone wrong created the first synthetic dye.',
      'The dye made Perkin rich before he was thirty.',
      'Industrial chemistry grew out of his green-house lab.',
    ],
    estimatedReadSeconds: 96,
    declaredCardCount: 10,
    relatedTopics: ['Mauveine', 'Benzene'],
    contentNote: null,
    qualityVersion: 5,
    topicQualityScore: 82,
    ...over,
  };
}

/** Archive path: what ingest writes (rows) → what the archive serves (card). */
function throughArchive(card: RiffleCard): RiffleCard | null {
  const topic = cardToArchiveRow(card);
  topic.factCount = (card.facts || []).length;
  const slides = cardToDeckSlides(card);
  return archiveDeckToCard({
    topic,
    slides,
    metadata: {
      ...(card.metadata as unknown as Record<string, unknown>),
      deckExtras: topic.deckExtras,
    },
  });
}

test('F-02 parity: archived facts keep their own media type and URL', () => {
  const out = throughArchive(richCard());
  assert.ok(out, 'a fully decked topic must produce a payload');
  assert.equal(out!.facts.length, 8, 'no fact slide is dropped or capped');
  assert.ok(meetsMinFacts(out!), 'the payload passes the 5-fact floor');

  const imageFacts = out!.facts.filter((f) => f.mediaType === 'image');
  assert.equal(imageFacts.length, 5, 'every stored image fact stays an image card');
  for (const f of imageFacts) {
    assert.ok(f.mediaUrl, 'an image card keeps its media URL');
    assert.ok(
      !f.mediaUrl!.startsWith('yt:'),
      'the yt: slide identity is never leaked as an image URL'
    );
  }
  // The audit's live measurement: 8 of 9 facts had images, all served as
  // text_dominant. A rebuilt deck must never be text-only by construction.
  assert.notEqual(out!.facts[0].mediaType, 'text_dominant');
});

test('F-02 parity: video slides survive (direct stream and YouTube identity)', () => {
  const out = throughArchive(richCard())!;
  const videos = out.facts.filter((f) => f.mediaType === 'video');
  assert.equal(videos.length, 2, 'both archived video slides stay video cards');

  const webm = videos.find((f) => f.videoUrl);
  assert.ok(webm, 'a direct video URL round-trips');
  assert.equal(webm!.videoUrl, 'https://upload.wikimedia.org/wikipedia/commons/4/4c/Perkin_clip.webm');
  assert.equal(webm!.mediaTier, 1, 'video tier is preserved');

  const yt = videos.find((f) => f.youtubeVideoId);
  assert.ok(yt, 'the yt:<id> slide identity is rebuilt into youtubeVideoId');
  assert.equal(yt!.youtubeVideoId, 'dQw4w9WgXcQ');
  assert.equal(yt!.mediaUrl, undefined, 'yt: is never served as an image/media URL');
});

test('F-02 parity: text-only slides stay text-only (no invented media)', () => {
  const out = throughArchive(richCard())!;
  const plain = out.facts.find((f) => f.id === `${out.id}_fact_5`);
  assert.ok(plain);
  assert.equal(plain!.mediaType, 'text_dominant');
  assert.equal(plain!.mediaUrl, undefined);
});

test('F-02 parity: hook media, attribution and lead image survive the archive path', () => {
  const card = richCard();
  const out = throughArchive(card)!;
  assert.equal(out.mediaType, 'image');
  assert.equal(out.imageUrl, card.imageUrl, 'the hook image is not lost');
  assert.equal(out.leadAttribution, card.leadAttribution, 'credit line is preserved');
  assert.equal(out.mediaSource, 'Wikimedia Commons');
  assert.equal(out.sourceUrl, card.sourceUrl, 'source click-through is preserved');
  assert.equal(out.hookSection.rawText, card.hookSection.rawText);
});

test('F-02 parity: dispute label, content note and source name reach the client', () => {
  const out = throughArchive(richCard())!;
  assert.equal(out.metadata.disputeLabel, 'Disputed', 'myth/disputed labelling works on links');
  assert.equal(out.disputeLabel ?? out.metadata.disputeLabel, 'Disputed');
  assert.equal(out.metadata.narrativeGroup, 'SCIENTIFIC_PHENOMENON');
  assert.equal(out.metadata.parentCategory, 'Category:Chemists from London');
  assert.ok(out.metadata.sourceName === undefined || typeof out.metadata.sourceName === 'string');
});

test('F-02 parity: takeaways, read time and declared total are rebuilt', () => {
  const card = richCard();
  const out = throughArchive(card)!;
  assert.deepEqual(out.takeaways, card.takeaways, 'the summary slide carries the takeaways');
  assert.equal(out.estimatedReadSeconds, card.estimatedReadSeconds);
  assert.equal(out.declaredCardCount, 1 + 8 + 1, 'declared total = hook + facts + summary');
  assert.deepEqual(out.relatedTopics, card.relatedTopics);
});

test('F-02 parity: a deck longer than the old 20-slide cap is served whole', () => {
  const facts = Array.from({ length: 12 }, (_, i) =>
    fact(i + 1, {
      mediaUrl: `https://upload.wikimedia.org/wikipedia/commons/9/9x/img_${i}.jpg`,
      mediaType: 'image',
    })
  );
  const out = throughArchive(
    richCard({ facts, declaredCardCount: facts.length + 2, takeaways: ['a', 'b', 'c'] })
  )!;
  assert.equal(out.facts.length, 12, 'no slide is silently truncated');
  assert.equal(out.facts.filter((f) => f.mediaType === 'image').length, 12);
});

test('F-02 parity: the same card through both paths renders identically', () => {
  const card = richCard();
  const out = throughArchive(card)!;
  // Rendered media identity per slide (what the reader actually sees):
  const mediaKey = (f: { mediaType?: string; mediaUrl?: string; videoUrl?: string; youtubeVideoId?: string }) =>
    f.videoUrl || (f.youtubeVideoId ? `yt:${f.youtubeVideoId}` : '') || (f.mediaType === 'image' ? f.mediaUrl : '') || 'text';
  const poolKeys = card.facts.map(mediaKey);
  const archiveKeys = out.facts.map(mediaKey);
  assert.deepEqual(archiveKeys, poolKeys, 'pool path and archive path render the same media');
  assert.deepEqual(
    out.facts.map((f) => f.text),
    card.facts.map((f) => f.text)
  );
});

test('F-02: an archive row whose deck cannot meet the 5-fact floor is never served', () => {
  const card = richCard({ facts: [fact(1), fact(2), fact(3)] });
  const topic = cardToArchiveRow(card);
  topic.factCount = card.facts.length;
  const payload = archiveDeckToCard({ topic, slides: cardToDeckSlides(card) });
  assert.equal(payload, null, 'a short deck returns no payload instead of a degraded stub');
  assert.ok(!meetsMinFacts({ facts: card.facts }), 'sanity: the input really is below the floor');
  assert.ok(MIN_FACTS === 5);
});

test('F-02: memory-mode archive payloads rebuild faithfully from seeded decks', async () => {
  const store = new ArchiveStore(false);
  store.seedArchiveForTesting([richCard()]);
  const payload = await store.getTopicCardPayload('025570b5d1c84f4a9a2b0f5b8f6a1e11');
  assert.ok(payload, 'the archive path returns a payload without Postgres');
  assert.equal(payload!.facts.length, 8);
  assert.equal(payload!.facts.filter((f) => f.mediaType !== 'text_dominant').length, 7);
  assert.equal(payload!.metadata.disputeLabel, 'Disputed');
});

test('F-02: exportSnapshot yields faithful, servable cards (fresh environments hydrate whole decks)', async () => {
  const store = new ArchiveStore(false);
  const deck = richCard();
  const bare = cardToArchiveRow(deck);
  store.seedArchiveForTesting([deck]);
  assert.ok(bare.deckExtras, 'ingest captures the deck fidelity extras');
  const snapshot = await store.exportSnapshot();
  assert.equal(snapshot.length, 1);
  assert.equal(snapshot[0].facts.filter((f) => f.mediaType === 'image').length, 5);
  assert.equal(snapshot[0].facts.filter((f) => f.mediaType === 'video').length, 2);
  assert.deepEqual(snapshot[0].takeaways, deck.takeaways);
});
