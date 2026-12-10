/**
 * BUG-2026-12-10T21-11-53Z — dedupe alias twins dead-end on the retired
 * landing, and re-syncs wipe provenance.
 *
 * Memory mode only (new ArchiveStore(false)) — the suite has no Postgres.
 * Covers:
 *   A. getTopic resolves a retired `duplicate_of_` twin to the kept topic
 *      (redirectedFrom set; retired/unknown/self targets keep the retired
 *      payload), and the deck payload lives under the RESOLVED id.
 *   B. retirement provenance survives a full re-upsert (pure merge helper +
 *      the memory index does not resurrect or strip retirement state).
 *   C. the dedupe keep choice prefers canonical ids on a full tie and never
 *      retires a deck-bearing row for a 0-card same-key row.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ArchiveStore,
  cardToArchiveRow,
  mergeRetirementProvenance,
  type ArchiveTopicRow,
} from '../server/archiveStore.ts';
import {
  chooseDedupeKeep,
  dedupeRichnessComparator,
  type DedupeCandidate,
} from '../server/archiveDedupe.ts';
import type { RiffleCard, RiffleCardMetadata, RiffleFact } from '../server/types.ts';

/** Synthetic card factory (in-memory mode — never touches Postgres). */
function makeCard(id: string, meta: Record<string, unknown> = {}): RiffleCard {
  const base: RiffleCardMetadata = {
    curationType: 'automatic',
    slotIndex: 0,
    narrativeGroup: 'HISTORICAL_MYSTERY',
  };
  return {
    id,
    title: `Topic ${id}`,
    sourceUrl: `https://en.wikipedia.org/wiki/T_${id}`,
    mediaType: 'image',
    imageUrl: `https://example.com/${id}.jpg`,
    hookSection: { title: `Hook ${id}`, rawText: 'A '.repeat(30).trim() },
    metadata: { ...base, ...meta } as RiffleCardMetadata,
    facts: [],
  };
}

function makeFacts(n: number): RiffleFact[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `f${i}`,
    title: `Fact ${i}`,
    text: `Fact text number ${i} ${'x '.repeat(20).trim()}`,
  }));
}

const CANONICAL_ID = 'wiki-apollo-11-abc123';
const ALIAS_ID = 'apollo-11';

/** makeCard with a deck that clears the 5-fact floor (archiveDeck gate). */
function makeCardWithFacts(id: string, n: number): RiffleCard {
  const card = makeCard(id);
  card.facts = makeFacts(n);
  return card;
}

/** Store with an active canonical row (full deck) + a dedupe-retired alias twin. */
async function seededTwinStore(): Promise<ArchiveStore> {
  const store = new ArchiveStore(false);
  await store.upsertCards([makeCardWithFacts(CANONICAL_ID, 5)]);
  await store.upsertCards([
    makeCard(ALIAS_ID, { retireReason: `duplicate_of_${CANONICAL_ID}` }),
  ]);
  await store.retireTopic(ALIAS_ID);
  return store;
}

// ---------------------------------------------------------------------------
// A — twin redirect at getTopic
// ---------------------------------------------------------------------------

test('A: retired duplicate twin resolves to the kept topic with redirectedFrom', async () => {
  const store = await seededTwinStore();
  const result = store.getTopic(ALIAS_ID);
  assert.ok(result, 'alias id must resolve, not 404');
  assert.equal(result.status, 'active');
  assert.equal(result.topic.id, CANONICAL_ID);
  assert.equal(result.redirectedFrom, ALIAS_ID);
  // The requested id itself is still retired in the index (never resurrected).
  assert.equal(store.getRetiredTopics().some((t) => t.id === ALIAS_ID), true);
});

test('A: the deck payload lives under the resolved id, not the alias id', async () => {
  const store = await seededTwinStore();
  const result = store.getTopic(ALIAS_ID)!;
  // Alias ids have no deck of their own — resolving getTopic alone is not
  // enough; the payload lookup must use result.topic.id.
  assert.equal(await store.getTopicCardPayload(ALIAS_ID), null);
  const card = await store.getTopicCardPayload(result.topic.id);
  assert.ok(card, 'kept topic must yield a deck payload');
  assert.equal(card.id, CANONICAL_ID);
});

test('A: safety-sweep retirement (no duplicate stamp) still serves retired', async () => {
  const store = new ArchiveStore(false);
  await store.upsertCards([makeCard('swept-topic')]);
  await store.retireTopic('swept-topic', 'safety_sweep');
  const result = store.getTopic('swept-topic');
  assert.equal(result?.status, 'retired');
  assert.equal(result?.redirectedFrom, undefined);
  assert.equal(result?.topic.retiredReason, 'safety_sweep');
});

test('A: duplicate stamp with retired / unknown / self targets keeps retired', async () => {
  for (const target of ['missing-id', 'also-retired', ALIAS_ID]) {
    const store = new ArchiveStore(false);
    await store.upsertCards([makeCard(target, { retireReason: `duplicate_of_${target}` })]);
    await store.retireTopic(target);
    const result = store.getTopic(target);
    assert.equal(result?.status, 'retired', `target ${target} must not redirect`);
  }
});

// ---------------------------------------------------------------------------
// B — provenance preservation across re-syncs
// ---------------------------------------------------------------------------

test('B: mergeRetirementProvenance keeps existing stamps when incoming lacks them', () => {
  const existing = {
    retireReason: 'duplicate_of_x',
    retiredBy: 'phase_7_dedupe',
    retiredReason: 'safety_sweep',
    deckExtras: { hook: {} },
  };
  // Incoming lacks every provenance key → all preserved.
  assert.deepEqual(mergeRetirementProvenance({ title: 't' }, existing), {
    retireReason: 'duplicate_of_x',
    retiredBy: 'phase_7_dedupe',
    retiredReason: 'safety_sweep',
  });
  // Incoming carries a key → incoming wins for that key.
  assert.deepEqual(
    mergeRetirementProvenance({ retireReason: 'duplicate_of_y' }, existing),
    { retireReason: 'duplicate_of_y', retiredBy: 'phase_7_dedupe', retiredReason: 'safety_sweep' }
  );
  // Both empty / null → empty merge, no crash.
  assert.deepEqual(mergeRetirementProvenance(undefined, null), {});
  assert.deepEqual(mergeRetirementProvenance(null, undefined), {});
});

test('B: a dedupe stamp survives a full re-upsert and the row stays retired', async () => {
  const store = await seededTwinStore();

  // Full-pool re-sync of the same alias card (fresh metadata, no stamps) —
  // exactly what persistCardsToArchive does on every refresh.
  await store.upsertCards([makeCard(ALIAS_ID)]);

  const row = store.getTopic(ALIAS_ID)!.topic;
  const raw = await store.getTopicMetadata(ALIAS_ID);
  // Not resurrected, not stripped: the alias row is still retired, stamp intact.
  assert.equal(
    store.getRetiredTopics().some((t) => t.id === ALIAS_ID),
    true,
    're-upsert must not resurrect'
  );
  assert.equal(row.id, CANONICAL_ID); // redirect still lands on the kept row
  assert.equal(raw?.retireReason, `duplicate_of_${CANONICAL_ID}`);
  // And the twin redirect still works after the re-sync.
  const result = store.getTopic(ALIAS_ID);
  assert.equal(result?.status, 'active');
  assert.equal(result?.topic.id, CANONICAL_ID);
});

test('B: cardToArchiveRow maps the retireReason stamp from card metadata', () => {
  const row: ArchiveTopicRow = cardToArchiveRow(
    makeCard(ALIAS_ID, { retireReason: 'duplicate_of_x' })
  );
  assert.equal(row.retireReason, 'duplicate_of_x');
  assert.equal(cardToArchiveRow(makeCard(ALIAS_ID)).retireReason, undefined);
});

// ---------------------------------------------------------------------------
// C — deterministic tie-break toward deck-bearing / canonical rows
// ---------------------------------------------------------------------------

function cand(id: string, over: Partial<DedupeCandidate> = {}): DedupeCandidate {
  return { id, nCards: 0, nChap: 0, quality: 0, publishedAt: 0, ...over };
}

test('C: full tie prefers the canonical id over an alphabetically earlier slug', () => {
  // 'apollo-11' sorts before 'wiki-apollo-11-abc123' — without the canonical
  // preference the slug alias would be kept and the canonical retired.
  const cmp = dedupeRichnessComparator(new Set([CANONICAL_ID]));
  const sorted = [cand(ALIAS_ID), cand(CANONICAL_ID)].sort(cmp);
  assert.equal(sorted[0].id, CANONICAL_ID);

  const { keep, retired } = chooseDedupeKeep(
    [cand(ALIAS_ID), cand(CANONICAL_ID)],
    new Set([CANONICAL_ID])
  );
  assert.equal(keep.id, CANONICAL_ID);
  assert.deepEqual(retired.map((r) => r.id), [ALIAS_ID]);
});

test('C: without a canonical marker the alphabetical fallback still applies', () => {
  const { keep } = chooseDedupeKeep([cand('zeta-topic'), cand(ALIAS_ID)]);
  assert.equal(keep.id, ALIAS_ID);
});

test('C: never retires a deck-bearing row when a 0-card same-key row would be kept', () => {
  // Deck written to the canonical row, alias still at 0 cards — even though
  // the alias sorts alphabetically first.
  const { keep, retired } = chooseDedupeKeep([
    cand(ALIAS_ID),
    cand(CANONICAL_ID, { nCards: 7 }),
  ]);
  assert.equal(keep.id, CANONICAL_ID);
  assert.deepEqual(retired.map((r) => r.id), [ALIAS_ID]);

  // Same guard with NO canonical marker: richness outranks everything.
  const guarded = chooseDedupeKeep([
    cand('aaa-alias', { nCards: 0 }),
    cand('zzz-canonical', { nCards: 3 }),
  ]);
  assert.equal(guarded.keep.id, 'zzz-canonical');
});

test('C: richness outranks the canonical preference (decked alias still wins)', () => {
  const { keep } = chooseDedupeKeep(
    [cand(ALIAS_ID, { nCards: 9 }), cand(CANONICAL_ID, { nCards: 2 })],
    new Set([CANONICAL_ID])
  );
  assert.equal(keep.id, ALIAS_ID);
});