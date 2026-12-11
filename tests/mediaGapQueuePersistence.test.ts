/**
 * BUG-2026-12-11T15-00-00Z (Part A) — the gap queue's attempt bound must hold.
 *
 * Two attempt-loss paths kept MAX_SLOT_ATTEMPTS from ever engaging (trace
 * mix in BUG-2026-12-11T12-56-00Z: attempts distribution stuck at {0: 216,
 * 1: 39} across weeks):
 *
 *   1. Clobber: several dev instances share `data/`; a persist() from an
 *      instance holding a stale in-memory snapshot last-writer-wins over the
 *      file, rolling back or erasing another writer's attempt history.
 *   2. Restart: restoreMediaGapQueue() dropped still-cooling slots, so the
 *      archive sweep re-derived them with attempts=0 and the history was gone.
 *
 * Both are asserted here against the module boundary (the queue file itself).
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-gapq-'));
process.env.LOG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-gapq-logs-'));
process.env.MEDIA_GAP_PASS_ENABLED = '1';
process.env.MEDIA_GAP_COOLDOWN_MS = '600000';

const { ArchiveStore, setArchiveStoreForTesting } = await import('../server/archiveStore.ts');
// In-memory store only: this file must not open the real Postgres pool.
setArchiveStoreForTesting(new ArchiveStore(false));
const gaps = await import('../server/mediaGaps.ts');

const dir = process.env.DATA_DIR!;
const QUEUE_FILE = path.join(dir, 'mediaGapQueue.json');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

function writeQueueFile(fileGaps: Record<string, unknown>[]): void {
  fs.mkdirSync(path.dirname(QUEUE_FILE), { recursive: true });
  fs.writeFileSync(
    QUEUE_FILE,
    JSON.stringify({ savedAt: new Date().toISOString(), gaps: fileGaps }, null, 2)
  );
}

function readQueueFile(): Record<string, any>[] {
  const raw = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf-8')) as { gaps?: Record<string, any>[] };
  return raw.gaps || [];
}

test('persist: a stale in-memory snapshot does not roll back attempt history on disk', () => {
  const now = Date.now();
  // Instance 1 already persisted three failed attempts on tA:hook:0 and two
  // on tB:fact:1 — a slot instance 2 never saw at all.
  writeQueueFile([
    {
      key: 'tA:hook:0', topicId: 'tA', kind: 'hook', slotIndex: 0,
      title: 'A', category: 'Test', priority: 100, attempts: 3, lastAttemptAt: now,
    },
    {
      key: 'tB:fact:1', topicId: 'tB', kind: 'fact', slotIndex: 1,
      title: 'B', category: 'Test', priority: 40, attempts: 2, lastAttemptAt: now,
    },
  ]);

  // Instance 2 booted earlier and only knows the slot it re-derived itself,
  // with the attempt counter reset (what the archive sweep produces).
  gaps.clearMediaGapQueueForTesting();
  gaps.__testEnqueueGap({ topicId: 'tA', kind: 'hook', slotIndex: 0, attempts: 0 });
  gaps.flushMediaGapQueue();

  const onDisk = readQueueFile();
  const a = onDisk.find((g) => g.key === 'tA:hook:0');
  assert.equal(a?.attempts, 3, 'a stale writer must not roll back another writer’s attempts');
  assert.equal(a?.lastAttemptAt, now, 'the newer attempt timestamp wins');
  const b = onDisk.find((g) => g.key === 'tB:fact:1');
  assert.ok(b, 'a slot this instance never saw must survive its persist');
  assert.equal(b?.attempts, 2);
});

test('restore: attempt history survives a restart while the slot is still cooling', () => {
  const now = Date.now();
  writeQueueFile([
    {
      key: 'tC:hook:0', topicId: 'tC', kind: 'hook', slotIndex: 0,
      title: 'C', category: 'Test', priority: 60, attempts: 2, lastAttemptAt: now,
    },
  ]);

  gaps.clearMediaGapQueueForTesting();
  const restored = gaps.restoreMediaGapQueue();
  assert.equal(restored, 1, 'a cooling-down slot must be restored with its history');
  const t = gaps.getQueuedGaps().find((g) => g.key === 'tC:hook:0');
  assert.equal(t?.attempts, 2, 'restored attempts are what keeps the bound from resetting');
});