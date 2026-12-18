/**
 * kanban t_51c49f97 — fixture-based tests for the pool parentCategory
 * re-sync tool (scripts/parentCategoryPoolResync.ts). No DB, no real data/:
 * the pure core (plan → apply → write) runs on temp fixtures, and the CLI
 * entry never fires on import (the script's invokedAsMain guard).
 *
 * Isolation: throwaway DATA_DIR/LOG_DIR before the module loads (same
 * pattern as parentCategoryRepairPlan.test.ts).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-pool-resync-'));
process.env.DATA_DIR = dataDir;
process.env.LOG_DIR = path.join(dataDir, 'logs');

const { planPoolResync, applyPlannedParents, writePoolWithBackup } = await import(
  '../scripts/parentCategoryPoolResync.js'
);
const { normalizeTopicKey } = await import('../server/textUtils.js');
import type { RiffleCard } from '../server/types.js';
import type { ResyncArchiveRow } from '../scripts/parentCategoryPoolResync.js';

function makeCard(
  id: string,
  title: string,
  parentCategory: string | undefined,
  overrides: Partial<RiffleCard> = {}
): RiffleCard {
  return {
    id,
    title,
    sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
    mediaType: 'text_dominant',
    hookSection: { title, rawText: `Hook for ${title}` },
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: 'CULTURAL_LORE',
      ...(parentCategory !== undefined ? { parentCategory } : {}),
    },
    facts: [],
    ...overrides,
  };
}

/** The card with metadata.parentCategory removed — for byte-comparisons. */
function withoutParent(card: RiffleCard): RiffleCard {
  const copy = structuredClone(card);
  delete copy.metadata.parentCategory;
  return copy;
}

// ---------------------------------------------------------------------------
// Matching — buildIndex() semantics: id first, normalized-title fallback
// ---------------------------------------------------------------------------

test('id match updates the card even when the titles differ completely', () => {
  const cards = [makeCard('c1', 'Pool Title', 'Category:Old')];
  const rows: ResyncArchiveRow[] = [{ id: 'c1', title: 'Totally Different Title', parentCategory: 'Category:New' }];
  const plan = planPoolResync(cards, rows, normalizeTopicKey);
  assert.deepEqual(plan.changes, [{ id: 'c1', title: 'Pool Title', from: 'Category:Old', to: 'Category:New' }]);
  assert.equal(plan.unmatched.length, 0);
});

test('title-key fallback matches when the ids differ (normalizeTopicKey on both sides)', () => {
  // normalizeTopicKey strips the leading article and all non-alphanumerics:
  // 'The Great Pyramid' and 'great pyramid!' both key to 'greatpyramid'.
  const cards = [makeCard('pool-id-1', 'The Great Pyramid', 'Category:Old')];
  const rows: ResyncArchiveRow[] = [{ id: 'archive-id-9', title: 'great pyramid!', parentCategory: 'Category:Architecture' }];
  const plan = planPoolResync(cards, rows, normalizeTopicKey);
  assert.deepEqual(plan.changes.map((c) => [c.id, c.from, c.to]), [['pool-id-1', 'Category:Old', 'Category:Architecture']]);
  assert.equal(plan.unmatched.length, 0);
});

test('no-op when the card value already equals the archive row', () => {
  const cards = [makeCard('c1', 'Same', 'Category:Same')];
  const rows: ResyncArchiveRow[] = [{ id: 'c1', title: 'Same', parentCategory: 'Category:Same' }];
  const plan = planPoolResync(cards, rows, normalizeTopicKey);
  assert.equal(plan.changes.length, 0);
  assert.equal(plan.unmatched.length, 0);
});

test('absent card value equals a null row; a valued card against a null row clears the field', () => {
  const cards = [makeCard('c-nokey', 'No Key', undefined), makeCard('c-val', 'Valued', 'Category:Old')];
  const rows: ResyncArchiveRow[] = [
    { id: 'c-nokey', title: 'No Key', parentCategory: null },
    { id: 'c-val', title: 'Valued', parentCategory: null },
  ];
  const plan = planPoolResync(cards, rows, normalizeTopicKey);
  assert.deepEqual(plan.changes.map((c) => [c.id, c.from, c.to]), [['c-val', 'Category:Old', null]]);
  const applied = applyPlannedParents(cards, plan.changes);
  assert.equal(applied[0], cards[0], 'the already-in-sync card must come back as the same reference');
  assert.equal(applied[1].metadata?.parentCategory, undefined);
  // A null target must drop the key at serialize time, not write JSON null.
  const serialized = JSON.parse(JSON.stringify(applied[1])) as RiffleCard;
  assert.equal('parentCategory' in serialized.metadata, false);
});

// ---------------------------------------------------------------------------
// Unmatched pool cards
// ---------------------------------------------------------------------------

test('unmatched pool cards are reported and left untouched', () => {
  const cards = [makeCard('orphan', 'Orphan Topic', 'Category:Old'), makeCard('c1', 'Matched', 'Category:Old')];
  const rows: ResyncArchiveRow[] = [{ id: 'c1', title: 'Matched', parentCategory: 'Category:New' }];
  const plan = planPoolResync(cards, rows, normalizeTopicKey);
  assert.deepEqual(plan.unmatched, [{ id: 'orphan', title: 'Orphan Topic' }]);
  assert.equal(plan.changes.length, 1);
  const applied = applyPlannedParents(cards, plan.changes);
  assert.equal(applied[0], cards[0], 'the unmatched card must be byte-identical');
  assert.equal(applied[0].metadata?.parentCategory, 'Category:Old');
});

// ---------------------------------------------------------------------------
// Field isolation — only parentCategory may change
// ---------------------------------------------------------------------------

test('only parentCategory changes — every other field stays byte-identical', () => {
  const rich = makeCard('c1', 'Rich Card', 'Category:Old', {
    takeaways: ['a', 'b'],
    relatedTopics: ['X'],
    disputeLabel: 'Myth',
    declaredCardCount: 7,
    contentNote: 'note',
  });
  rich.facts.push({ id: 'f1', title: 'fact', text: 'text' });
  const cards = [rich, makeCard('c2', 'Other', 'Category:Keep')];
  const rows: ResyncArchiveRow[] = [
    { id: 'c1', title: 'Rich Card', parentCategory: 'Category:New' },
    { id: 'c2', title: 'Other', parentCategory: 'Category:Keep' },
  ];
  const plan = planPoolResync(cards, rows, normalizeTopicKey);
  const applied = applyPlannedParents(cards, plan.changes);

  assert.equal(applied[0].metadata?.parentCategory, 'Category:New');
  assert.equal(
    JSON.stringify(withoutParent(applied[0])),
    JSON.stringify(withoutParent(cards[0])),
    'all fields except parentCategory must be byte-identical'
  );
  assert.equal(applied[1], cards[1], 'the in-sync card must come back as the same reference');
});

// ---------------------------------------------------------------------------
// Idempotency — a second plan after apply is empty
// ---------------------------------------------------------------------------

test('idempotency: a second plan after apply yields 0 changes', () => {
  // c1 exercises a string→string update; c2 exercises a value→null clear
  // (the key drops out at serialize time, and re-planning must still see
  // absent == the row's null → 0 changes).
  const cards = [makeCard('c1', 'A', 'Category:Old'), makeCard('c2', 'B', 'Category:Stale')];
  const rows: ResyncArchiveRow[] = [
    { id: 'c1', title: 'A', parentCategory: 'Category:New' },
    { id: 'c2', title: 'B', parentCategory: null },
  ];
  const first = planPoolResync(cards, rows, normalizeTopicKey);
  assert.equal(first.changes.length, 2);
  assert.deepEqual(first.changes.map((c) => [c.id, c.from, c.to]), [
    ['c1', 'Category:Old', 'Category:New'],
    ['c2', 'Category:Stale', null],
  ]);
  const applied = applyPlannedParents(cards, first.changes);
  const second = planPoolResync(applied, rows, normalizeTopicKey);
  assert.equal(second.changes.length, 0);
  assert.equal(second.unmatched.length, 0);
});

// ---------------------------------------------------------------------------
// Write path — backup next to the target, server serialization format
// ---------------------------------------------------------------------------

test('--apply write path: backup saved next to the target, pool written in server format', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-pool-resync-write-'));
  const poolFile = path.join(dir, 'contentPool.json');
  const original = [makeCard('c1', 'A', 'Category:Old')];
  fs.writeFileSync(poolFile, JSON.stringify(original, null, 2), 'utf-8');

  const cards = applyPlannedParents(original, [
    { id: 'c1', title: 'A', from: 'Category:Old', to: 'Category:New' },
  ]);
  const backupPath = writePoolWithBackup(poolFile, cards, '20261217T213045Z');

  assert.equal(backupPath, `${poolFile}.bak-20261217T213045Z`);
  assert.ok(fs.existsSync(backupPath));
  assert.equal(
    fs.readFileSync(backupPath, 'utf-8'),
    JSON.stringify(original, null, 2),
    'backup must hold the pre-apply bytes'
  );
  assert.equal(
    fs.readFileSync(poolFile, 'utf-8'),
    JSON.stringify(cards, null, 2),
    'pool must be written with JSON.stringify(cards, null, 2) — the server persistence format'
  );

  // The default stamp is a UTC second-resolution timestamp.
  const autoBackup = writePoolWithBackup(poolFile, cards);
  assert.match(autoBackup, /^.*contentPool\.json\.bak-\d{4}-\d{2}-\d{2}T\d{6}Z$/);
  assert.ok(fs.existsSync(autoBackup));
});

test('full loop: plan → apply → write → re-read → re-plan yields 0 changes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-pool-resync-loop-'));
  const poolFile = path.join(dir, 'contentPool.json');
  const cards = [makeCard('c1', 'A', 'Category:Old'), makeCard('c2', 'B', 'Category:Keep')];
  fs.writeFileSync(poolFile, JSON.stringify(cards, null, 2), 'utf-8');
  const rows: ResyncArchiveRow[] = [
    { id: 'c1', title: 'A', parentCategory: 'Category:New' },
    { id: 'c2', title: 'B', parentCategory: 'Category:Keep' },
  ];

  const first = planPoolResync(cards, rows, normalizeTopicKey);
  assert.equal(first.changes.length, 1);
  writePoolWithBackup(poolFile, applyPlannedParents(cards, first.changes), '20261217T213045Z');

  const reread = JSON.parse(fs.readFileSync(poolFile, 'utf-8')) as RiffleCard[];
  const second = planPoolResync(reread, rows, normalizeTopicKey);
  assert.equal(second.changes.length, 0, 'a second apply over the written file must plan nothing');
  assert.equal(second.unmatched.length, 0);
});