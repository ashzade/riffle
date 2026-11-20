/**
 * V1 vision gap F-01 — the archive must be a SERVABLE corpus, not a search
 * index (docs/v2/v1-gap-audit-and-plan.md F-01, vision §6.2 "the archive IS
 * the product").
 *
 * F-01 measured: 0 of 340 archive topics could be served, because
 * `server.ts:163` fed the feed nothing but the ~78 curated JSON pool cards and
 * archive rows carried 300-character extracts with no facts. The fix is a
 * serving index that turns a DECKED archive row into a ranking stub, hydrates
 * the stored deck on the way out, and keeps the client's "the archive is
 * searchable" promise true by dropping anything it cannot actually riffle.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-f01-'));
process.env.LOG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-f01-logs-'));

const { getArchiveStore } = await import('../server/archiveStore.ts');
const {
  getServingCandidates,
  archiveStubCard,
  hydrateServingCards,
  evaluateArchiveServability,
  getServingStats,
  invalidateServingIndex,
} = await import('../server/servingIndex.ts');
const { MIN_FACTS } = await import('../server/textUtils.ts');
const { cardDisplayCategory } = await import('../src/utils/categoryCadence.ts');

const dir = process.env.DATA_DIR!;
after(() => fs.rmSync(dir, { recursive: true, force: true }));

function deckCard(title: string, n = MIN_FACTS + 2) {
  return {
    id: `deck-${title.toLowerCase().replace(/\W+/g, '-')}`,
    title,
    sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
    mediaType: 'image' as const,
    imageUrl: `https://upload.wikimedia.org/wikipedia/commons/1/1d/${encodeURIComponent(title)}.jpg`,
    hookSection: {
      title,
      rawText: `${title} was a thing of the past, and it is still told about today.`,
    },
    factSections: Array.from({ length: n }, (_, i) => ({
      title: `Fact ${i}`,
      rawText: `Fact number ${i} about ${title}, long enough to pass every length gate in the pipeline.`,
    })),
    facts: Array.from({ length: n }, (_, i) => ({
      id: `f${i}`,
      title: `Fact ${i}`,
      text: `Fact number ${i} about ${title}, long enough to pass every length gate in the pipeline.`,
      mediaType: 'text_dominant' as const,
    })),
    metadata: {
      curationType: 'automatic' as const,
      slotIndex: 0,
      narrativeGroup: 'HISTORICAL_MYSTERY',
      categories: ['category:history'],
      safetyVerified: true,
      safetySignalsVersion: 2,
      hasImages: true,
      topicQualityScore: 82,
    },
    takeaways: ['One', 'Two', 'Three'],
  } as any;
}

/** A pre-F-03 row: stored, searchable, but with no deck at all. */
function stubOnlyCard(title: string) {
  const c = deckCard(title, 0);
  c.factSections = [];
  c.metadata = { ...c.metadata, hasImages: false, topicQualityScore: undefined };
  return c;
}

function reset() {
  invalidateServingIndex();
  fs.rmSync(path.join(dir, 'content-pool.json'), { force: true });
  const store = getArchiveStore();
  (store as any).byId.clear();
  (store as any).memorySlides.clear();
  (store as any).metadataById.clear();
  return store;
}

// ---------------------------------------------------------------------------

test('archive rows are servable ONLY when decked and safety-verified', () => {
  const store = reset();
  store.seedArchiveForTesting([deckCard('Deckable Mystery'), stubOnlyCard('Stub Only Lore')]);

  const decked = store.getActiveTopics().find((t) => t.title === 'Deckable Mystery')!;
  const stub = store.getActiveTopics().find((t) => t.title === 'Stub Only Lore')!;
  assert.equal(decked.factCount, MIN_FACTS + 2, 'the stored deck size is recorded (F-02)');
  assert.equal(evaluateArchiveServability(decked).servable, true);
  assert.equal(evaluateArchiveServability(stub).servable, false);
  assert.equal(evaluateArchiveServability(stub).reason, 'no_deck');
});

test('an undocked row is NOT a serving candidate (the client would drop it)', () => {
  const store = reset();
  store.seedArchiveForTesting([deckCard('Deckable Mystery'), stubOnlyCard('Stub Only Lore')]);
  const titles = getServingCandidates([]).map((c) => c.title);
  assert.ok(titles.includes('Deckable Mystery'), 'decked archive topic reaches the feed');
  assert.ok(!titles.includes('Stub Only Lore'), 'a 300-char extract is not served as a topic');
});

test('archive-only candidates carry the ranking signals the pool cards had', () => {
  const store = reset();
  store.seedArchiveForTesting([deckCard('Deckable Mystery')]);
  const [stub] = getServingCandidates([]);
  assert.equal(stub.metadata.deckServing, 'archive', 'marked as archive-served, not curated');
  assert.equal(stub.mediaType, 'image', 'the stored hook media carries onto the stub');
  assert.equal(stub.topicQualityScore, 82, 'quality score survives for ranking');
  assert.equal((stub.metadata as any).archiveFactCount, MIN_FACTS + 2);
  assert.ok(stub.imageUrl, 'hook image is on the stub so the batch can show it pre-hydration');
  assert.ok(
    cardDisplayCategory(stub.metadata.parentCategory, stub.metadata.narrativeGroup),
    'the variety guard has a category to count'
  );
  // The stub carries NO deck — content is attached on the way out, never here.
  assert.equal(stub.facts.length, 0);
});

test('pool cards win over duplicate archive rows (one topic, one slot)', () => {
  const store = reset();
  const poolCards = [deckCard('Shared Topic')];
  store.seedArchiveForTesting([deckCard('Shared Topic'), deckCard('Archive Only')]);
  const candidates = getServingCandidates(poolCards);
  const copies = candidates.filter((c) => c.title === 'Shared Topic');
  assert.equal(copies.length, 1, 'the topic appears once');
  assert.equal(copies[0].metadata.deckServing, undefined, 'and it is the FULL pool card, not a stub');
  assert.equal(copies[0].facts.length, MIN_FACTS + 2);
  assert.deepEqual(candidates.filter((c) => c.title === 'Archive Only').map((c) => c.metadata.deckServing), ['archive']);
});

test('hydration reattaches the FULL stored deck — no 20-slide cap (gap F-02)', async () => {
  const store = reset();
  const big = deckCard('Very Long Mystery', 27);
  store.seedArchiveForTesting([big]);
  const [stub] = getServingCandidates([]);
  assert.equal(stub.facts.length, 0, 'the candidate is metadata-only');

  const [hydrated] = await hydrateServingCards([stub]);
  assert.equal(hydrated.facts.length, 27, 'every stored slide is served, not a prefix');
  assert.ok(hydrated.declaredCardCount! >= 28, 'the declared slide count covers the whole deck');
  assert.equal(hydrated.metadata.deckServing, 'pool', 'a hydrated deck is served as a normal pool card');
  assert.ok(
    (hydrated.hookSection.rawText || '').length >= 60,
    'the real hook text comes from the stored hook slide'
  );
});

test('the backstop: a candidate whose deck vanished is dropped, never shipped empty', async () => {
  const store = reset();
  store.seedArchiveForTesting([deckCard('Deckable Mystery')]);
  const [stub] = getServingCandidates([]);
  store.seedSlidesForTesting(stub.id, []); // deck disappeared under the index
  invalidateServingIndex();
  assert.deepEqual(await hydrateServingCards([stub]), [], 'undockable → dropped (client never sees a 0-fact card)');
});

test('serving stats explain why an archive topic is not servable', () => {
  const store = reset();
  store.seedArchiveForTesting([deckCard('Deckable Mystery'), stubOnlyCard('Stub Only Lore')]);
  const stats = getServingStats([]);
  assert.equal(stats.archiveRows, 2);
  assert.equal(stats.servable, 1);
  assert.equal(stats.deckedTopics, 1, 'only the decked topic counts as decked');
  assert.equal(stats.archiveOnly, 1, 'and it is the only archive-only candidate');
  const unsafe = {
    ...store.getActiveTopics().find((t) => t.title === 'Deckable Mystery')!,
    categories: ['category:living people'],
    safetyVerified: true,
    safetySignalsVersion: 2,
  };
  assert.equal(evaluateArchiveServability(unsafe).reason, 'safety');
  assert.ok(evaluateArchiveServability(unsafe).reasons?.includes('living_person_category'));
});

test('stored safety signals from BEFORE the hardened gate are not trusted', () => {
  const store = reset();
  const card = deckCard('Unverified Figure');
  // Biography evidence from a people category, with no tense signal at all —
  // so the ONLY thing that can clear it is a trusted, complete category set.
  card.hookSection.rawText = 'Unverified Figure worked in Lyon and exhibited once in Paris.';
  (card.metadata as any).categories = ['category:1975 births'];
  store.seedArchiveForTesting([card]);
  const row = () => store.getActiveTopics().find((t) => t.title === 'Unverified Figure')!;

  // Stamped by the current gate → trusted, and served.
  row().safetyVerified = true;
  row().safetySignalsVersion = 2;
  invalidateServingIndex();
  assert.equal(evaluateArchiveServability(row()).servable, true);

  // The SAME row stamped by the pre-F-03 gate (20-category truncated list) is
  // not proof of anything → the strict rule fails it closed.
  row().safetySignalsVersion = 1;
  const stale = evaluateArchiveServability(row());
  assert.equal(stale.servable, false, 'a truncated-category row proves nothing');
  assert.equal(stale.reason, 'safety_unverified');
  assert.ok(stale.reasons?.includes('living_person_unverified'));
});

test('the index is memoised and invalidated by a version bump (no per-request rebuild)', () => {
  const store = reset();
  store.seedArchiveForTesting([deckCard('Deckable Mystery')]);
  const a = getServingCandidates([]);
  const b = getServingCandidates([]);
  assert.equal(a.length, b.length);
  assert.equal(a[0].id, b[0].id, 'same objects — the index was reused, not rebuilt');
  invalidateServingIndex();
  const c = getServingCandidates([]);
  assert.notEqual(c[0], a[0], 'after invalidation a fresh stub is built');
});

test('feed candidates: archive topics are eligible for the topic slots', async () => {
  const store = reset();
  store.seedArchiveForTesting([deckCard('Deckable Mystery'), stubOnlyCard('Stub Only Lore')]);
  const { generateFeed } = await import('../server/feedEngine.ts');
  const { hydrateServingCards } = await import('../server/servingIndex.ts');
  const feed = generateFeed({ batchSeed: 'f01-archive', limit: 3 });
  assert.ok(feed.cards.length > 0, 'the feed still builds with archive-served candidates');
  for (const card of feed.cards) {
    if (card.metadata.deckServing === 'archive') continue; // stub: hydrated by the route
    assert.ok(
      (card.facts.length || 0) >= MIN_FACTS,
      `"${card.title}" ships its whole deck (${card.facts.length} facts)`
    );
  }
  const hydrated = await hydrateServingCards(feed.cards);
  for (const card of hydrated) {
    assert.ok(
      (card.facts.length || 0) >= MIN_FACTS,
      `"${card.title}" still ships the 5-fact floor after hydration (${card.facts.length})`
    );
  }
});
