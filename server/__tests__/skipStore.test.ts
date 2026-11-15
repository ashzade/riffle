import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Redirect the JSON stores to a temp dir BEFORE importing the store modules
// (server/paths.ts resolves DATA_DIR at import time).
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-test-'));
process.env.DATA_DIR = tmpDir;

const {
  initSkipStore,
  recordSkipped,
  getEligibleSkipRecord,
  getExcludedSkipIds,
  getResurfacedSkipIds,
  markResurfaced,
  _resetSkipStore,
} = await import('../skipStore.js');
const { configureFeed } = await import('../feedConfig.js');

const HOUR = 3600 * 1000;

describe('skipStore (W2.1)', () => {
  beforeAll(() => {
    configureFeed({ resurfaceCooldownMs: 24 * HOUR, resurfaceMaxAppearances: 2 });
    initSkipStore();
  });

  beforeEach(() => {
    _resetSkipStore();
  });

  it('a fresh skip is excluded (cooldown not elapsed)', () => {
    const now = Date.now();
    recordSkipped('dev1', [{ id: 'c1', lastSeenAt: now - 1 * HOUR, skippedAt: now - 1 * HOUR }], 'sessA');
    expect(getEligibleSkipRecord('dev1', 'c1', 'sessB', now)).toBeNull();
    expect(getExcludedSkipIds('dev1', 'sessB', now).has('c1')).toBe(true);
  });

  it('after the cooldown + different session, the skip resurfaces', () => {
    const t0 = Date.now();
    recordSkipped('dev1', [{ id: 'c1', lastSeenAt: t0 - 25 * HOUR, skippedAt: t0 - 25 * HOUR }], 'sessA');
    const now = t0;
    expect(getEligibleSkipRecord('dev1', 'c1', 'sessB', now)).not.toBeNull();
    expect(getResurfacedSkipIds('dev1', 'sessB', now).has('c1')).toBe(true);
    expect(getExcludedSkipIds('dev1', 'sessB', now).has('c1')).toBe(false);
  });

  it('a skip never resurfaces in the session it was skipped', () => {
    // Short cooldown so the skip is past it, but still inside the 12h
    // session-max-age window → attributed to the skipping session.
    configureFeed({ resurfaceCooldownMs: 1 * HOUR });
    const t0 = Date.now();
    recordSkipped('dev1', [{ id: 'c1', lastSeenAt: t0 - 2 * HOUR, skippedAt: t0 - 2 * HOUR }], 'sessA');
    expect(getEligibleSkipRecord('dev1', 'c1', 'sessA', t0)).toBeNull(); // same session
    expect(getEligibleSkipRecord('dev1', 'c1', 'sessB', t0)).not.toBeNull(); // later session
    configureFeed({ resurfaceCooldownMs: 24 * HOUR });
  });

  it('retires after the resurface cap (2 appearances) — deleted, back to a normal card', () => {
    const t0 = Date.now();
    recordSkipped('dev1', [{ id: 'c1', lastSeenAt: t0 - 25 * HOUR, skippedAt: t0 - 25 * HOUR }], 'sessA');
    markResurfaced('dev1', 'c1'); // 1st resurface
    expect(getResurfacedSkipIds('dev1', 'sessB', t0).has('c1')).toBe(true);
    markResurfaced('dev1', 'c1'); // 2nd → retired (deleted from the ledger)
    expect(getEligibleSkipRecord('dev1', 'c1', 'sessB', t0)).toBeNull();
    expect(getExcludedSkipIds('dev1', 'sessB', t0).has('c1')).toBe(false);
  });

  it('strips the topic_ prefix when recording', () => {
    const t0 = Date.now();
    recordSkipped('dev1', [{ id: 'topic_c1', lastSeenAt: t0 - 1 * HOUR }], 'sessA');
    expect(getExcludedSkipIds('dev1', 'sessB', t0).has('c1')).toBe(true);
  });

  it('persists and reloads across process restarts', async () => {
    const t0 = Date.now();
    recordSkipped('dev1', [{ id: 'c1', lastSeenAt: t0 - 25 * HOUR, skippedAt: t0 - 25 * HOUR }], 'sessA');
    markResurfaced('dev1', 'c1');
    await new Promise((r) => setTimeout(r, 400)); // let the debounced write land
    _resetSkipStore();
    initSkipStore();
    const rec = getEligibleSkipRecord('dev1', 'c1', 'sessB', t0);
    expect(rec).not.toBeNull();
    expect(rec?.resurfaceCount).toBe(1);
    // 25h-old skip → older than the 12h session window → not attributed to a session.
    expect(rec?.skippedSessionId).toBeNull();
  });
});
