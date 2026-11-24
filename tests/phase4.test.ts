/**
 * Phase 4 (strict) — reader experience: first-visit-only intro, retired
 * landing, unboxed metadata, and "Keep reading" chapter extension.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { chaptersToFeedCards } from '../src/utils/chapterCards.js';
import type { TopicChapterDTO } from '../src/services/feedService.js';
import { getDeckContentCards, MAX_FACT_CARDS } from '../src/utils/topicDeck.js';
import { getArchiveStore } from '../server/archiveStore.js';
import { buildArticleChapters, resolveArchiveTopicId } from '../server/chapterExtraction.js';
import type { FeedCard } from '../src/types/index.js';

// ============================================================================
// 4.4 Keep reading — chapter → slide conversion
// ============================================================================

const CHAPTERS: TopicChapterDTO[] = [
  {
    chapterIndex: 0,
    sectionTitle: 'Aftermath',
    passages: [
      'The discovery reshaped how historians understand the era entirely.',
      'New evidence surfaced decades later in a forgotten attic.',
      '', // empty passage must be skipped
      'Archives confirm the account with three independent sources.',
    ],
    mediaUrl: 'https://example.org/ch0.mp4',
    mediaType: 'video',
    mediaAttribution: 'NASA',
  },
  {
    chapterIndex: 1,
    sectionTitle: 'Legacy',
    passages: [
      'Its legacy persists in modern research and public memory today.',
      'Museums now display the original artifacts from the site.',
    ],
  },
];

test('chaptersToFeedCards: one passage = one slide, stable ids, empty skipped', () => {
  const cards = chaptersToFeedCards(CHAPTERS, 'topic_a', 'Topic A', 'https://en.wikipedia.org/wiki/Topic_A');
  // 3 non-empty + 2 non-empty
  assert.equal(cards.length, 5);
  assert.equal(cards[0].id, 'topic_a::chapter-0-0');
  assert.equal(cards[2].id, 'topic_a::chapter-0-3'); // empty passage 1 skipped; ids track the passage slot
  assert.equal(cards[3].id, 'topic_a::chapter-1-0');
  assert.ok(cards.every((c) => c.topicId === 'topic_a'));
  assert.ok(cards.every((c) => c.cardType === 'statement'));
  assert.ok(cards.every((c) => c.sourceUrl === 'https://en.wikipedia.org/wiki/Topic_A'));
});

test('chaptersToFeedCards: chapter media rides on the first slide only', () => {
  const cards = chaptersToFeedCards(CHAPTERS, 'topic_a', 'Topic A', 'https://x');
  assert.equal(cards[0].mediaUrl, 'https://example.org/ch0.mp4');
  assert.equal(cards[0].videoUrl, 'https://example.org/ch0.mp4');
  assert.equal(cards[0].mediaType, 'video');
  assert.equal(cards[0].mediaAttribution, 'NASA');
  assert.equal(cards[0].focusTag, 'Aftermath');
  // Second slide of the same chapter: no duplicate media
  assert.equal(cards[1].mediaUrl, undefined);
  assert.equal(cards[1].videoUrl, undefined);
  assert.equal(cards[1].focusTag, 'Aftermath');
  // Chapter 1 has no media
  assert.equal(cards[3].mediaUrl, undefined);
  assert.equal(cards[3].focusTag, 'Legacy');
});

test('chaptersToFeedCards: stable across calls (append-only identity)', () => {
  const a = chaptersToFeedCards(CHAPTERS, 't', 'T', 'u');
  const b = chaptersToFeedCards(CHAPTERS, 't', 'T', 'u');
  assert.deepEqual(a.map((c) => c.id), b.map((c) => c.id));
});

// ============================================================================
// 4.4 Keep reading — static base deck + explicit chapter extension
// ============================================================================

function makeContentCard(id: string): FeedCard {
  return {
    id,
    topicId: 'big',
    topicSlug: '',
    topicDisplayName: 'Big',
    cardType: 'statement',
    title: id,
    focusTag: 'CHAPTER',
    extractText: `Passage body for ${id} with enough words to stand alone as a slide.`,
    sourceUrl: 'https://x',
    citationsCount: 0,
    historicalRevisions: 0,
    globalDailyReaders: 0,
    wikipediaClicks: 0,
    citationClicks: 0,
    dwellTimeSeconds: 0,
    attentionVelocity: 0,
    articleWordCount: 12,
    internalLinksDegree: 0,
  };
}

test('getDeckContentCards: base deck is capped at MAX_FACT_CARDS (no auto-growth)', () => {
  const cards = Array.from({ length: 16 }, (_, i) => makeContentCard(`c${i}`));
  const content = getDeckContentCards({ cards, sourceOrigin: 'pre_narrated' as const });
  assert.equal(content.length, MAX_FACT_CARDS);
});

test('getDeckContentCards: Keep-reading chapter cards extend the capped deck, uncapped', () => {
  const base = Array.from({ length: 16 }, (_, i) => makeContentCard(`c${i}`));
  const extension = [
    makeContentCard('big::chapter-3-0'),
    makeContentCard('big::chapter-3-1'),
    makeContentCard('big::chapter-4-0'),
  ];
  const content = getDeckContentCards({ cards: [...base, ...extension], sourceOrigin: 'pre_narrated' as const });
  assert.equal(content.length, MAX_FACT_CARDS + extension.length);
  // Extensions keep their identity and come after the capped base
  assert.deepEqual(
    content.slice(MAX_FACT_CARDS).map((c) => c.id),
    extension.map((c) => c.id)
  );
});

test('getDeckContentCards: verbatim-flagged decks follow the uniform MAX_FACT_CARDS base cap', () => {
  const cards = Array.from({ length: 15 }, (_, i) => makeContentCard(`v${i}`));
  const content = getDeckContentCards({ cards, sourceOrigin: 'verbatim' as const });
  assert.equal(content.length, MAX_FACT_CARDS);
});

// ============================================================================
// 4.4 Keep reading — chapter pagination + hasMore (archive store, in-memory)
// ============================================================================

test('archive: chapter pagination is ordered and hasMore reflects the remainder', async () => {
  const archive = getArchiveStore();
  const topicId = 'phase4_chapters';
  const rows = Array.from({ length: 7 }, (_, i) => ({
    topicId,
    chapterIndex: i,
    sectionTitle: `Section ${i}`,
    passages: [`Passage for section ${i}.`],
    mediaUrl: null,
    mediaType: null,
    mediaAttribution: null,
  }));
  archive.seedChaptersForTesting(rows);

  const first = archive.getTopicChapters(topicId, -1, 3);
  assert.deepEqual(first.map((c) => c.chapterIndex), [0, 1, 2]);
  assert.equal(archive.getTopicChapterCount(topicId, 2), 4); // hasMore

  const second = archive.getTopicChapters(topicId, 2, 3);
  assert.deepEqual(second.map((c) => c.chapterIndex), [3, 4, 5]);
  assert.equal(archive.getTopicChapterCount(topicId, 5), 1); // hasMore

  const last = archive.getTopicChapters(topicId, 5, 3);
  assert.deepEqual(last.map((c) => c.chapterIndex), [6]);
  assert.equal(archive.getTopicChapterCount(topicId, 6), 0); // deck finished
});

test('archive: re-inserting a chapter index replaces it (idempotent ingestion)', async () => {
  const archive = getArchiveStore();
  const topicId = 'phase4_chapters_idem';
  archive.seedChaptersForTesting([
    {
      topicId,
      chapterIndex: 0,
      sectionTitle: 'Original',
      passages: ['v1'],
      mediaUrl: null,
      mediaType: null,
      mediaAttribution: null,
    },
  ]);
  archive.seedChaptersForTesting([
    {
      topicId,
      chapterIndex: 0,
      sectionTitle: 'Revised',
      passages: ['v2'],
      mediaUrl: 'https://example.org/x.jpg',
      mediaType: 'image',
      mediaAttribution: 'DPLA',
    },
  ]);
  const all = archive.getTopicChapters(topicId, -1, 10);
  assert.equal(all.length, 1);
  assert.equal(all[0].sectionTitle, 'Revised');
  assert.equal(all[0].mediaAttribution, 'DPLA');
});

test('resolveArchiveTopicId: normalizes client topic_ prefix while preserving direct matches', () => {
  const known = new Set(['abc123', 'topic_custom']);
  const hasEntry = (id: string) => known.has(id);

  assert.equal(resolveArchiveTopicId('abc123', hasEntry), 'abc123');
  assert.equal(resolveArchiveTopicId('topic_abc123', hasEntry), 'abc123');
  assert.equal(resolveArchiveTopicId('topic_custom', hasEntry), 'topic_custom');
  assert.equal(resolveArchiveTopicId('topic_unknown', hasEntry), 'unknown');
});

test('buildArticleChapters: groups post-deck sentences cleanly across flush boundaries', () => {
  const candidates = [
    {
      text: 'The earliest fragments of the geared assembly were recovered by sponge divers off Crete in 1901.',
      sectionTitle: 'Discovery',
      paragraphIndex: 0,
      sourceKind: 'wikipedia_html' as const,
      sourceOrder: 1,
    },
    {
      text: 'Archaeologists initially mistook the corroded bronze mass for a decorative statue plinth rather than an astronomical dial.',
      sectionTitle: 'Discovery',
      paragraphIndex: 1,
      sourceKind: 'wikipedia_html' as const,
      sourceOrder: 2,
    },
    {
      text: 'Later radiographic scans revealed more than thirty interlocking bronze gears housed in a timber frame.',
      sectionTitle: 'Discovery',
      paragraphIndex: 2,
      sourceKind: 'wikipedia_html' as const,
      sourceOrder: 3,
    },
    {
      text: 'Modern X-ray tomography uncovered faint Greek inscriptions explaining how pointers tracked lunar anomalies and eclipses across decades.',
      sectionTitle: 'Discovery',
      paragraphIndex: 3,
      sourceKind: 'wikipedia_html' as const,
      sourceOrder: 4,
    },
  ];

  const chapters = buildArticleChapters(candidates, [], { articleTitle: 'Antikythera mechanism' });
  assert.equal(chapters.length, 1);
  assert.equal(chapters[0].sectionTitle, 'Discovery');
  assert.ok(chapters[0].passages.length >= 2);
  assert.ok(chapters[0].passages.every((p) => p.length <= 260));
});
