/**
 * ArchiveStore in-memory mode (dbEnabled=false): DB-free paths for the
 * serving index — hydrateFromCards, chapter insert/pagination, daily-feature
 * pool + stale-assignment handling, retire/restore + duplicate_of redirect,
 * slides/metadata payloads, media writes, coverage gauge, and snapshot
 * export. Complements tests/archiveStore.test.ts (eviction, determinism).
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { ArchiveStore } from '../server/archiveStore.js';
import type { RiffleCard } from '../server/types.js';
import type { ArchiveTopicChapter } from '../server/archiveStore.js';

const BASE = 1_700_000_000_000;

function makeCard(id: string, over: Partial<RiffleCard> = {}): RiffleCard {
  return {
    id,
    title: `Topic ${id}`,
    sourceUrl: `https://en.wikipedia.org/wiki/T_${id}`,
    mediaType: 'image',
    imageUrl: `https://example.com/${id}.jpg`,
    hookSection: { title: `Hook ${id}`, rawText: 'A '.repeat(30).trim() },
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: 'HISTORICAL_MYSTERY',
    },
    facts: [],
    addedAt: new Date(BASE).toISOString(),
    ...over,
  };
}

function facts(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: `fact-${i + 1}`,
    title: `Fact ${i + 1}`,
    text: `Body ${i + 1}`,
  }));
}

function chapter(topicId: string, chapterIndex: number, over: Partial<ArchiveTopicChapter> = {}): ArchiveTopicChapter {
  return {
    topicId,
    chapterIndex,
    sectionTitle: `Section ${chapterIndex}`,
    passages: [`Passage ${chapterIndex}`],
    mediaUrl: null,
    mediaType: null,
    mediaAttribution: null,
    ...over,
  };
}

test('memory: hydrate/cardCounts/slideCountsFor/cardCount are DB-disabled no-ops', async () => {
  const store = new ArchiveStore(false);
  assert.equal(await store.hydrate(), 0);
  assert.equal((await store.cardCounts(['a', 'b'])).size, 0);
  assert.equal((await store.slideCountsFor(['a'])).size, 0);
  assert.equal(store.cardCount('a'), 0);
  assert.equal(store.size, 0);
});

test('memory: hydrateFromCards indexes, counts facts, and returns size', () => {
  const store = new ArchiveStore(false);
  assert.equal(store.hydrateFromCards([]), 0);
  const n = store.hydrateFromCards([
    makeCard('h1', { facts: facts(5) }),
    makeCard('h2', { facts: facts(2) }),
  ]);
  assert.equal(n, 2);
  assert.equal(store.size, 2);
  assert.equal(store.getTopic('h1')?.topic.factCount, 5);
  assert.equal(store.getTopic('h2')?.topic.factCount, 2);
});

test('memory: upsertCards empty returns 0 and re-sync preserves retirement', async () => {
  const store = new ArchiveStore(false);
  assert.equal(await store.upsertCards([]), 0);
  await store.upsertCards([makeCard('r1', { facts: facts(3) })]);
  assert.equal(store.getTopic('r1')?.topic.factCount, 3);
  await store.retireTopic('r1', 'safety');
  await store.upsertCards([makeCard('r1', { facts: facts(4) })]);
  const after = store.getTopic('r1');
  assert.equal(after?.status, 'retired');
  assert.equal(after?.topic.retiredReason, 'safety');
  assert.equal(after?.topic.factCount, 4);
});

test('memory: getTopic duplicate_of_ redirect resolves to an active twin', async () => {
  const store = new ArchiveStore(false);
  const dup = makeCard('dup');
  // retireReason rides the metadata blob (not RiffleCardMetadata) — see cardToArchiveRow.
  (dup.metadata as unknown as Record<string, unknown>).retireReason = 'duplicate_of_keep';
  await store.upsertCards([makeCard('keep'), dup]);
  await store.retireTopic('dup', 'duplicate_of_keep');
  const res = store.getTopic('dup');
  assert.equal(res?.status, 'active');
  assert.equal(res?.topic.id, 'keep');
  assert.equal(res?.redirectedFrom, 'dup');
});

test('memory: duplicate_of_ does not redirect to a retired or unknown twin', async () => {
  const store = new ArchiveStore(false);
  await store.upsertCards([makeCard('keep'), makeCard('dup'), makeCard('orphan')]);
  await store.retireTopic('keep', 'manual');
  await store.retireTopic('dup', 'duplicate_of_keep');
  await store.retireTopic('orphan', 'duplicate_of_missing');
  assert.equal(store.getTopic('dup')?.status, 'retired');
  assert.equal(store.getTopic('orphan')?.status, 'retired');
});

test('memory: chapter insert replaces same index and stays sorted; counts respect afterIndex', async () => {
  const store = new ArchiveStore(false);
  assert.equal(await store.insertChapters([]), 0);
  assert.deepEqual(store.getTopicChapters('nope'), []);
  assert.equal(store.getTopicChapterCount('nope'), 0);
  await store.insertChapters([chapter('c1', 2), chapter('c1', 0), chapter('c1', 1)]);
  await store.insertChapters([chapter('c1', 1, { sectionTitle: 'Replaced' })]);
  assert.deepEqual(store.getTopicChapters('c1').map((c) => c.chapterIndex), [0, 1, 2]);
  assert.equal(store.getTopicChapters('c1')[1]?.sectionTitle, 'Replaced');
  assert.equal(store.getTopicChapterCount('c1'), 3);
  assert.equal(store.getTopicChapterCount('c1', 1), 1);
});

test('memory: daily feature returns null with no media candidates, respects poolIds', async () => {
  const store = new ArchiveStore(false);
  await store.upsertCards([
    makeCard('bare', { imageUrl: undefined, mediaType: undefined }),
    makeCard('pictured'),
  ]);
  // A pool with no media candidate falls back to the whole archive.
  const pick = await store.getOrAssignDailyFeature('2026-11-17', new Set(['bare']));
  assert.equal(pick?.id, 'pictured');
  // No illustrated candidates at all ⇒ null.
  const barren = new ArchiveStore(false);
  await barren.upsertCards([makeCard('bare', { imageUrl: undefined, mediaType: undefined })]);
  assert.equal(await barren.getOrAssignDailyFeature('2026-11-17'), null);
});

test('memory: stale daily assignment (retired) re-picks deterministically', async () => {
  const store = new ArchiveStore(false);
  await store.upsertCards([makeCard('f1'), makeCard('f2')]);
  const first = await store.getOrAssignDailyFeature('2026-11-17');
  assert.ok(first);
  await store.retireTopic(first!.id);
  const second = await store.getOrAssignDailyFeature('2026-11-17');
  assert.ok(second);
  assert.notEqual(second!.id, first!.id);
  assert.equal(store.getDailyFeature('2026-11-17')?.id, second!.id);
  assert.equal(store.getDailyFeature('2030-01-01'), null);
});

test('memory: stampSafetySignals mirrors onto the in-memory row only', async () => {
  const store = new ArchiveStore(false);
  await store.upsertCards([makeCard('s1')]);
  await store.stampSafetySignals('s1', {
    categories: ['Living people'],
    safetyVerified: true,
    safetySignalsVersion: 2,
    birthYear: 1980,
  });
  const row = store.getTopic('s1')?.topic;
  assert.deepEqual(row?.categories, ['Living people']);
  assert.equal(row?.safetyVerified, true);
  assert.equal(row?.safetySignalsVersion, 2);
  assert.equal(row?.birthYear, 1980);
  await store.stampSafetySignals('unknown', { safetyVerified: true }); // no-op, no throw
});

test('memory: restoreTopic only restores retired topics', async () => {
  const store = new ArchiveStore(false);
  await store.upsertCards([makeCard('x1')]);
  assert.equal(await store.restoreTopic('x1'), false);
  assert.equal(await store.restoreTopic('missing'), false);
  await store.retireTopic('x1', 'safety');
  assert.equal(await store.restoreTopic('x1'), true);
  assert.equal(store.getTopic('x1')?.status, 'active');
  assert.equal(store.getTopic('x1')?.topic.retiredReason, undefined);
});

test('memory: getRetiredTopics filters by reason, newest first', async () => {
  const store = new ArchiveStore(false);
  await store.upsertCards([makeCard('g1'), makeCard('g2'), makeCard('g3')]);
  await store.retireTopic('g1', 'safety');
  await store.retireTopic('g2', 'manual');
  await store.retireTopic('g3', 'safety');
  // Distinct timestamps (retireTopic stamps Date.now(), which ties) to pin order.
  store.getTopic('g1')!.topic.retiredAt = 100;
  store.getTopic('g2')!.topic.retiredAt = 200;
  store.getTopic('g3')!.topic.retiredAt = 300;
  assert.deepEqual(store.getRetiredTopics().map((t) => t.id), ['g3', 'g2', 'g1']);
  assert.deepEqual(store.getRetiredTopics('safety').map((t) => t.id), ['g3', 'g1']);
});

test('memory: getTopicSlides and batch serve seeded decks, [] for missing', async () => {
  const store = new ArchiveStore(false);
  await store.upsertCards([makeCard('d1', { facts: facts(2), takeaways: ['Takeaway'] })]);
  const slides = await store.getTopicSlides('d1');
  assert.deepEqual(slides.map((s) => s.cardType), ['hook', 'fact', 'fact', 'summary']);
  assert.deepEqual(await store.getTopicSlides('missing'), []);
  const batch = await store.getTopicSlidesBatch(['d1', 'missing']);
  assert.equal(batch.get('d1')?.length, 4);
  assert.deepEqual(batch.get('missing'), []);
  assert.equal((await store.getTopicSlidesBatch([])).size, 0);
});

test('memory: getTopicMetadata serves seeded metadata, null for unknown', async () => {
  const store = new ArchiveStore(false);
  await store.upsertCards([makeCard('m1', { topicQualityScore: 42 })]);
  const meta = await store.getTopicMetadata('m1');
  assert.equal(meta?.topicQualityScore, 42);
  assert.equal(await store.getTopicMetadata('missing'), null);
});

test('memory: getTopicCardPayload rebuilds a card; null when empty or slideless', async () => {
  const store = new ArchiveStore(false);
  assert.equal(await store.getTopicCardPayload('anything'), null);
  await store.upsertCards([makeCard('p1', { facts: facts(2) })]);
  // archiveDeckToCard refuses decks below MIN_FACTS (5) fact slides.
  assert.equal(await store.getTopicCardPayload('p1'), null);
  await store.upsertCards([makeCard('p2', { facts: facts(5) })]);
  const card = await store.getTopicCardPayload('p2');
  assert.equal(card?.id, 'p2');
  assert.equal(card?.facts.length, 5);
  assert.equal(await store.getTopicCardPayload('missing'), null);
});

test('memory: setSlideMedia writes hook and fact media, rejects unknown targets', async () => {
  const store = new ArchiveStore(false);
  await store.upsertCards([makeCard('w1', { facts: facts(2), imageUrl: undefined })]);
  assert.equal(
    await store.setSlideMedia('missing', 0, { mediaType: 'image', mediaUrl: 'https://x/y.jpg' }),
    false
  );
  assert.equal(
    await store.setSlideMedia('w1', 99, { mediaType: 'image', mediaUrl: 'https://x/y.jpg' }),
    false
  );
  assert.equal(
    await store.setSlideMedia('w1', 0, {
      mediaType: 'image',
      mediaUrl: 'https://x/hook.jpg',
      mediaTier: 2,
      mediaSource: 'nasa',
      mediaAttribution: 'NASA',
    }),
    true
  );
  const row = store.getTopic('w1')?.topic;
  assert.equal(row?.hasMedia, true);
  assert.equal(row?.mediaUrl, 'https://x/hook.jpg');
  assert.equal(row?.mediaTier, 2);
  assert.equal((await store.getTopicSlides('w1'))[0]?.mediaUrl, 'https://x/hook.jpg');
  assert.equal(
    await store.setSlideMedia('w1', 1, {
      mediaType: 'video',
      mediaUrl: 'https://x/fact.mp4',
      mediaTier: 3,
    }),
    true
  );
  assert.equal((await store.getTopicSlides('w1'))[1]?.mediaType, 'video');
  assert.equal((await store.getTopicSlides('w1'))[1]?.mediaUrl, 'https://x/fact.mp4');
});

test('memory: setChapterMedia writes chapter media; none clears the type', async () => {
  const store = new ArchiveStore(false);
  await store.insertChapters([chapter('ch1', 0)]);
  assert.equal(
    await store.setChapterMedia('ch1', 5, { mediaType: 'image', mediaUrl: 'https://x/z.jpg' }),
    false
  );
  assert.equal(
    await store.setChapterMedia('ch1', 0, { mediaType: 'image', mediaUrl: 'https://x/z.jpg' }),
    true
  );
  assert.equal(store.getTopicChapters('ch1')[0]?.mediaUrl, 'https://x/z.jpg');
  assert.equal(store.getTopicChapters('ch1')[0]?.mediaType, 'image');
  await store.setChapterMedia('ch1', 0, { mediaType: 'none', mediaUrl: null });
  assert.equal(store.getTopicChapters('ch1')[0]?.mediaType, null);
});

test('memory: deckMediaCoverage aggregates slides, chapters, and hooks', async () => {
  const store = new ArchiveStore(false);
  await store.upsertCards([
    makeCard('cov1', { facts: facts(2) }),
    makeCard('cov2', { facts: facts(1), imageUrl: undefined }),
  ]);
  await store.insertChapters([chapter('cov1', 0, { mediaUrl: 'https://x/c.jpg' }), chapter('cov1', 1)]);
  const cov = await store.deckMediaCoverage();
  assert.equal(cov.slides.total, 5);
  assert.equal(cov.chapters.total, 2);
  assert.equal(cov.chapters.withMedia, 1);
  assert.equal(cov.hooks.total, 2);
  assert.equal(cov.hooks.withMedia, 1);
  assert.ok(cov.slides.byType.hook && cov.slides.byType.fact);
});

test('memory: exportSnapshot only exports active topics with >= MIN_FACTS', async () => {
  const store = new ArchiveStore(false);
  await store.upsertCards([
    makeCard('full', { facts: facts(5) }),
    makeCard('thin', { facts: facts(2) }),
    makeCard('retired', { facts: facts(6) }),
  ]);
  await store.retireTopic('retired');
  const snapshot = await store.exportSnapshot();
  assert.deepEqual(snapshot.map((c) => c.id), ['full']);
});

test('memory: recomputeGraphAndLabels fills dispute labels and is empty-safe', async () => {
  const store = new ArchiveStore(false);
  assert.deepEqual(await store.recomputeGraphAndLabels(), { graph: 0, labels: 0 });
  await store.upsertCards([
    makeCard('myth', { focusTag: 'Mythology' }),
    makeCard('plain'),
  ]);
  const result = await store.recomputeGraphAndLabels();
  assert.equal(result.labels, 1);
  assert.equal(store.getTopic('myth')?.topic.disputeLabel, 'Myth');
  assert.equal(store.getTopic('plain')?.topic.disputeLabel, null);
  // Idempotent: second pass changes nothing.
  assert.deepEqual(await store.recomputeGraphAndLabels(), { graph: 0, labels: 0 });
});
