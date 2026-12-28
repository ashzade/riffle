import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../server/paths.js';

import {
  ArchiveStore,
  initArchiveStore,
  setArchiveStoreForTesting,
  pickDeterministicTopic,
  cardToArchiveRow,
  cardToDeckSlides,
  staleSlideTailIndices,
  currentUtcDateStr,
  DAILY_RECENT_FEATURED_DAYS,
  type ArchiveTopicRow,
} from '../server/archiveStore.js';
import type { RiffleCard } from '../server/types.js';

/** Synthetic card factory (in-memory mode — never touches Postgres). */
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
    ...over,
  };
}

/** `n` distinct cards with quality scores and media, published at `baseMs`. */
function makeBatch(prefix: string, n: number, baseMs: number): RiffleCard[] {
  return Array.from({ length: n }, (_, i) =>
    makeCard(`${prefix}-${i}`, {
      topicQualityScore: 10 + i,
      addedAt: new Date(baseMs + i * 1000).toISOString(),
    })
  );
}

function topicWith(over: Partial<ArchiveTopicRow>): ArchiveTopicRow {
  return {
    id: over.id ?? 't',
    title: over.title ?? 'T',
    category: 'HISTORICAL_MYSTERY',
    tags: [],
    sourceName: 'Wikipedia',
    sourceLabel: 'Wiki',
    sourceUrl: null,
    disputeLabel: null,
    relatedTopicIds: [],
    publishedAt: 0,
    retiredAt: null,
    qualityScore: 0,
    hasMedia: true,
    ...over,
  };
}

test('archive: topics beyond 200+ entries are never evicted', async () => {
  const store = new ArchiveStore(false);
  const first = makeBatch('A', 200, 1_700_000_000_000);
  await store.upsertCards(first);
  assert.equal(store.size, 200);

  // A "refresh" adds more topics — nothing is rotated out to make room.
  const more = makeBatch('B', 100, 1_700_010_000_000);
  await store.upsertCards(more);
  assert.equal(store.size, 300);
  assert.equal(store.getActiveTopics().length, 300);

  const ids = new Set(store.getActiveTopics().map((t) => t.id));
  for (const c of first) assert.ok(ids.has(c.id), 'original topic must survive');
  for (const c of more) assert.ok(ids.has(c.id), 'new topic must be present');

  // Re-ingesting the same cards is idempotent — still no eviction/dupes.
  await store.upsertCards(first);
  assert.equal(store.size, 300);
});

test('archive: publishedAt > since returns only newer ACTIVE topics', async () => {
  const store = new ArchiveStore(false);
  const base = 1_700_000_000_000;
  const oldBatch = makeBatch('OLD', 5, base);
  const newBatch = makeBatch('NEW', 5, base + 100_000);
  await store.upsertCards([...oldBatch, ...newBatch]);

  const since = base + 50_000;
  const fresh = store.getTopicsPublishedAfter(since);
  assert.equal(fresh.length, 5);
  assert.ok(fresh.every((t) => t.id.startsWith('NEW')));
  assert.ok(fresh.every((t) => t.publishedAt > since));

  // Retiring a "new" topic removes it from new-since results.
  await store.retireTopic('NEW-2');
  const afterRetire = store.getTopicsPublishedAfter(since);
  assert.equal(afterRetire.length, 4);
  assert.ok(!afterRetire.some((t) => t.id === 'NEW-2'));
});

test('archive: retired topic lookup returns a structured payload, not a 404', async () => {
  const store = new ArchiveStore(false);
  await store.upsertCards([makeCard('keep'), makeCard('gone')]);

  assert.equal((await store.retireTopic('gone')), true);
  assert.equal(await store.retireTopic('gone'), false); // already retired

  const result = store.getTopic('gone');
  assert.ok(result, 'retired topic must still resolve (shared links never 404)');
  assert.equal(result!.status, 'retired');
  assert.equal(result!.topic.id, 'gone');
  assert.ok(result!.topic.retiredAt !== null);

  // Active topic is unaffected; unknown id is still undefined.
  assert.equal(store.getTopic('keep')!.status, 'active');
  assert.equal(store.getTopic('never-existed'), undefined);

  // Retired topics drop out of the active list.
  assert.ok(!store.getActiveTopics().some((t) => t.id === 'gone'));
});

test('archive: deterministic Today’s Topic — same date + candidates ⇒ same pick', async () => {
  const storeA = new ArchiveStore(false);
  const storeB = new ArchiveStore(false);
  const cards = makeBatch('D', 30, 1_700_000_000_000);
  await storeA.upsertCards(cards);
  await storeB.upsertCards(cards);

  const date = '2026-11-17';
  const pickA = await storeA.getOrAssignDailyFeature(date);
  const pickB = await storeB.getOrAssignDailyFeature(date);
  assert.ok(pickA && pickB);
  assert.equal(pickA!.id, pickB!.id, 'selection must be deterministic');

  // Re-asking for the same date returns the persisted assignment.
  const again = await storeA.getOrAssignDailyFeature(date);
  assert.equal(again!.id, pickA!.id);
  assert.equal(storeA.getDailyFeature(date)!.id, pickA!.id);
});

test('archive: daily feature excludes topics featured in the recent window', async () => {
  const store = new ArchiveStore(false);
  // Exactly 2 illustrated candidates — after day one, only one is eligible.
  const cards = [makeCard('solo-1'), makeCard('solo-2')];
  await store.upsertCards(cards);

  const day1 = await store.getOrAssignDailyFeature('2026-11-16');
  const day2 = await store.getOrAssignDailyFeature('2026-11-17');
  assert.ok(day1 && day2);
  assert.notEqual(day2!.id, day1!.id, 'recently featured topic must be skipped');
  assert.ok(
    ['solo-1', 'solo-2'].includes(day1!.id) && ['solo-1', 'solo-2'].includes(day2!.id)
  );
});

test('archive: chapter pagination (afterIndex, limit) is ordered and bounded', async () => {
  const store = new ArchiveStore(false);
  await store.upsertCards([makeCard('ch')]);
  await store.insertChapters(
    [1, 2, 3, 4, 5].map((i) => ({
      topicId: 'ch',
      chapterIndex: i,
      sectionTitle: `Section ${i}`,
      passages: [`Passage ${i}`],
      mediaUrl: null,
      mediaType: null,
      mediaAttribution: null,
    }))
  );

  assert.deepEqual(
    store.getTopicChapters('ch').map((c) => c.chapterIndex),
    [1, 2, 3, 4, 5]
  );
  assert.deepEqual(
    store.getTopicChapters('ch', 1, 2).map((c) => c.chapterIndex),
    [2, 3]
  );
  assert.deepEqual(
    store.getTopicChapters('ch', 3).map((c) => c.chapterIndex),
    [4, 5]
  );
  assert.deepEqual(store.getTopicChapters('unknown-topic'), []);

  // Re-inserting a chapter index replaces (idempotent), not duplicates.
  await store.insertChapters([
    {
      topicId: 'ch',
      chapterIndex: 2,
      sectionTitle: 'Section 2 (updated)',
      passages: ['v2'],
      mediaUrl: null,
      mediaType: null,
      mediaAttribution: null,
    },
  ]);
  const updated = store.getTopicChapters('ch').find((c) => c.chapterIndex === 2);
  assert.equal(updated!.sectionTitle, 'Section 2 (updated)');
  assert.equal(store.getTopicChapters('ch').length, 5);
});

test('archive: pickDeterministicTopic ranks by quality and is stable', () => {
  const candidates = [
    topicWith({ id: 'low', qualityScore: 1, hasMedia: true }),
    topicWith({ id: 'high', qualityScore: 99, hasMedia: true }),
    topicWith({ id: 'mid', qualityScore: 50, hasMedia: true }),
  ];
  const date = '2026-11-17';
  const p1 = pickDeterministicTopic(candidates, date);
  const p2 = pickDeterministicTopic([...candidates].reverse(), date);
  assert.ok(p1 && p2);
  assert.equal(p1.id, p2.id, 'candidate ordering must not affect the pick');

  // Empty candidate set → null (no crash, no default).
  assert.equal(pickDeterministicTopic([], date), null);
});

test('archive: card → row mapping carries source provenance + publishedAt', () => {
  const row = cardToArchiveRow(
    makeCard('x', {
      metadata: { curationType: 'automatic', slotIndex: 0, sourceName: 'apod', narrativeGroup: 'HISTORICAL_MYSTERY' },
      addedAt: '2026-01-02T03:04:05.000Z',
      topicQualityScore: 42,
    })
  );
  assert.equal(row.sourceName, 'NASA APOD');
  assert.equal(row.sourceLabel, 'APOD');
  assert.equal(row.publishedAt, Date.parse('2026-01-02T03:04:05.000Z'));
  assert.equal(row.qualityScore, 42);
  assert.equal(row.retiredAt, null);
  assert.equal(row.hasMedia, true);
  assert.ok(row.tags.includes('HISTORICAL_MYSTERY'));

  const cma = cardToArchiveRow(
    makeCard('y', {
      metadata: { curationType: 'automatic', slotIndex: 0, sourceName: 'cleveland' },
    })
  );
  assert.equal(cma.sourceName, 'Cleveland Museum of Art');
  assert.equal(cma.sourceLabel, 'CMA');

  const wiki = cardToArchiveRow(makeCard('z'));
  assert.equal(wiki.sourceName, 'Wikipedia');
  assert.equal(wiki.sourceLabel, 'Wiki');
});

test('archive: deck slides — hook, facts, and summary in order', () => {
  const card = makeCard('deck', {
    facts: [
      {
        id: 'f1',
        title: 'Fact One',
        text: 'A fact about the topic.',
        mediaUrl: 'https://example.com/f1.jpg',
        mediaType: 'image',
        mediaAttribution: 'Attribution 1',
      },
      {
        id: 'f2',
        title: 'Fact Two',
        text: 'Another fact.',
        mediaType: 'text_dominant',
      },
    ],
    takeaways: ['Takeaway A', 'Takeaway B'],
  });
  const slides = cardToDeckSlides(card);
  assert.deepEqual(
    slides.map((s) => s.cardType),
    ['hook', 'fact', 'fact', 'summary']
  );
  assert.equal(slides[0].headline, 'Hook deck');
  assert.equal(slides[1].body, 'A fact about the topic.');
  assert.equal(slides[1].mediaType, 'image');
  assert.equal(slides[1].mediaAttribution, 'Attribution 1');
  assert.equal(slides[2].mediaType, 'none');
  assert.equal(slides[3].headline, 'Key Takeaways');
  assert.equal(slides[3].body, 'Takeaway A\nTakeaway B');
  assert.deepEqual(slides.map((s) => s.slideIndex), [0, 1, 2, 3]);
});

test('archive: re-sync prune — shorter deck marks exactly the stale tail', () => {
  // Jersey Devil shape: 12 slides stored, a 9-slide deck re-synced over it
  // (hook + 7 facts + summary). Indices 9-11 are the stale tail.
  assert.deepEqual(staleSlideTailIndices(9, 12), [9, 10, 11]);
});

test('archive: re-sync prune — equal or longer deck deletes nothing', () => {
  assert.deepEqual(staleSlideTailIndices(12, 12), []);
  assert.deepEqual(staleSlideTailIndices(14, 12), []);
});

test('archive: re-sync prune — preserveDeck skip deletes nothing', () => {
  // null incoming = the preserveDeck skip path: nothing written,
  // so nothing may be deleted.
  assert.deepEqual(staleSlideTailIndices(null, 12), []);
});

test('archive: re-sync prune — pruned deck satisfies the arch invariants', () => {
  // A shorter re-sync (hook + 7 facts + summary = 9 slides) over 12 stored
  // slides. After applying the helper's deletions, the remaining slide set
  // must be arch-clean: hook at 0, summary last, no summary mid-deck.
  const shortCard = makeCard('jersey', {
    title: 'Jersey Devil',
    facts: Array.from({ length: 7 }, (_, i) => ({
      id: `f${i}`,
      title: `Fact ${i + 1}`,
      text: `Fact body ${i + 1}.`,
      mediaType: 'text_dominant' as const,
    })),
    takeaways: ['Takeaway A', 'Takeaway B'],
  });
  const incoming = cardToDeckSlides(shortCard);
  assert.equal(incoming.length, 9); // hook + 7 facts + summary

  const storedSlideCount = 12;
  const stale = staleSlideTailIndices(incoming.length, storedSlideCount);
  assert.deepEqual(stale, [9, 10, 11]);

  // Simulate the stored set right after the upsert overwrote slides 0-8:
  // the old tail (two stale facts + a stale summary) survived underneath.
  const storedAfterUpsert: { slideIndex: number; cardType: string }[] = [
    ...incoming.map((s) => ({ slideIndex: s.slideIndex, cardType: s.cardType })),
    { slideIndex: 9, cardType: 'fact' },
    { slideIndex: 10, cardType: 'fact' },
    { slideIndex: 11, cardType: 'summary' },
  ];
  assert.equal(storedAfterUpsert.length, storedSlideCount);

  const surviving = storedAfterUpsert.filter((s) => !stale.includes(s.slideIndex));
  assert.equal(surviving.length, incoming.length);
  const types = surviving.map((s) => s.cardType);
  assert.equal(types[0], 'hook');
  assert.equal(types[types.length - 1], 'summary');
  assert.deepEqual(
    types.filter((t) => t === 'summary'),
    ['summary'],
    'exactly one summary, at the final position'
  );
});

/**
 * Boot-seed seam (t_77add89b): a dbEnabled store whose Postgres calls are
 * stubbed — hydrate reports an empty topics table, upsertCards records the
 * call and indexes in memory only. Never touches a live DB.
 */
class FakeDbArchiveStore extends ArchiveStore {
  upsertCalls = 0;
  constructor() {
    super(true);
  }
  override async hydrate(): Promise<number> {
    return 0;
  }
  override async upsertCards(list: RiffleCard[]): Promise<number> {
    this.upsertCalls++;
    return this.hydrateFromCards(list);
  }
  override async recomputeGraphAndLabels(): Promise<{ graph: number; labels: number }> {
    return { graph: 0, labels: 0 };
  }
}

async function withCapturedLogs<T>(fn: () => Promise<T>): Promise<{ result: T; logs: string[] }> {
  const logs: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => logs.push(args.join(' '));
  try {
    return { result: await fn(), logs };
  } finally {
    console.log = original;
  }
}

test('archive: boot seed hydrate is skipped when AI_CURATION_SKIP_ON_FAILURE=true and topics table is empty', async () => {
  const prevFlag = process.env.AI_CURATION_SKIP_ON_FAILURE;
  process.env.AI_CURATION_SKIP_ON_FAILURE = 'true';
  const store = new FakeDbArchiveStore();
  setArchiveStoreForTesting(store);
  try {
    const { result, logs } = await withCapturedLogs(() => initArchiveStore([makeCard('seed-1')]));
    assert.equal(store.upsertCalls, 0, 'seed must not be upserted into Postgres in LLM-only mode');
    assert.equal(result, 0, 'index stays empty until the harvester populates it');
    assert.equal(store.size, 0);
    assert.ok(
      logs.some((l) => l.includes('Skipping') && l.includes('AI_CURATION_SKIP_ON_FAILURE=true')),
      `skip must be logged, got: ${logs.join(' | ')}`
    );
  } finally {
    setArchiveStoreForTesting(undefined);
    if (prevFlag === undefined) delete process.env.AI_CURATION_SKIP_ON_FAILURE;
    else process.env.AI_CURATION_SKIP_ON_FAILURE = prevFlag;
  }
});

test('archive: boot seed hydrate upserts when AI_CURATION_SKIP_ON_FAILURE is off and topics table is empty', async () => {
  const prevFlag = process.env.AI_CURATION_SKIP_ON_FAILURE;
  delete process.env.AI_CURATION_SKIP_ON_FAILURE;
  // server/paths.ts seeds the committed data/ snapshot (incl.
  // contentPool.json) into the isolated DATA_DIR on import, and
  // loadArchiveSnapshot falls back to it. Clear both snapshot files so
  // this test measures hydrate-from-poolCards, not the seeded snapshot.
  fs.rmSync(path.join(DATA_DIR, 'contentPool.json'), { force: true });
  fs.rmSync(path.join(DATA_DIR, 'archive-snapshot.json'), { force: true });
  const store = new FakeDbArchiveStore();
  setArchiveStoreForTesting(store);
  try {
    const { result, logs } = await withCapturedLogs(() => initArchiveStore([makeCard('seed-1')]));
    assert.equal(store.upsertCalls, 1, 'historical behaviour: seed is persisted on empty table');
    assert.equal(result, 1);
    assert.ok(logs.some((l) => l.includes('hydrated permanent archive from JSON seed')));
  } finally {
    setArchiveStoreForTesting(undefined);
    if (prevFlag !== undefined) process.env.AI_CURATION_SKIP_ON_FAILURE = prevFlag;
  }
});

test('archive: upsertCards writes only LLM-curated cards when AI_CURATION_SKIP_ON_FAILURE=true', async () => {
  const prevFlag = process.env.AI_CURATION_SKIP_ON_FAILURE;
  process.env.AI_CURATION_SKIP_ON_FAILURE = 'true';
  try {
    const store = new ArchiveStore(false);
    const seed = makeCard('seed-1'); // no curationProvider
    const pipeline = makeCard('pipe-1', {
      metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup: 'HISTORICAL_MYSTERY', deckProvenance: 'riffle-pipeline' },
    });
    const local = makeCard('local-1', {
      metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup: 'HISTORICAL_MYSTERY', curationProvider: 'local' },
    });
    const written = await store.upsertCards([seed, pipeline, local]);
    assert.equal(written, 1);
    assert.equal(store.size, 1);
    assert.ok(store.getTopic('local-1'));
    assert.equal(store.getTopic('seed-1'), undefined);
    assert.equal(store.getTopic('pipe-1'), undefined);

    // Nothing eligible → 0 without touching the store.
    assert.equal(await store.upsertCards([makeCard('seed-2')]), 0);
    assert.equal(store.size, 1);
  } finally {
    if (prevFlag === undefined) delete process.env.AI_CURATION_SKIP_ON_FAILURE;
    else process.env.AI_CURATION_SKIP_ON_FAILURE = prevFlag;
  }
});

test('archive: upsertCards writes all cards when AI_CURATION_SKIP_ON_FAILURE is off', async () => {
  const prevFlag = process.env.AI_CURATION_SKIP_ON_FAILURE;
  delete process.env.AI_CURATION_SKIP_ON_FAILURE;
  try {
    const store = new ArchiveStore(false);
    const seed = makeCard('seed-1');
    const pipeline = makeCard('pipe-1', {
      metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup: 'HISTORICAL_MYSTERY', deckProvenance: 'riffle-pipeline' },
    });
    const local = makeCard('local-1', {
      metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup: 'HISTORICAL_MYSTERY', curationProvider: 'local' },
    });
    assert.equal(await store.upsertCards([seed, pipeline, local]), 3);
    assert.equal(store.size, 3);
  } finally {
    if (prevFlag !== undefined) process.env.AI_CURATION_SKIP_ON_FAILURE = prevFlag;
  }
});

test('archive: currentUtcDateStr returns YYYY-MM-DD UTC', () => {
  const s = currentUtcDateStr(new Date('2026-11-17T23:59:59Z'));
  assert.equal(s, '2026-11-17');
  const next = currentUtcDateStr(new Date('2026-11-18T00:00:01Z'));
  assert.equal(next, '2026-11-18');
  assert.ok(DAILY_RECENT_FEATURED_DAYS >= 1);
});
