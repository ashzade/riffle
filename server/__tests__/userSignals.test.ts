import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Redirect the JSON stores to a temp dir BEFORE importing the store modules
// (server/paths.ts resolves DATA_DIR at import time).
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-test-'));
process.env.DATA_DIR = tmpDir;

// Top-level await so the env redirect runs before module evaluation.
const { recordUserFeedback, getCategoryAffinity } = await import('../userSignals.js');
const { setFeatureFlags } = await import('../featureFlags.js');

const DAY = 24 * 60 * 60 * 1000;

/** Two-group world: 'h*' cards → history, 's*' cards → science. */
const groupOfCard = (cardId: string) =>
  cardId.startsWith('h') ? 'history' : cardId.startsWith('s') ? 'science' : undefined;

describe('userSignals — thumbs-down affinity decay (W1.4)', () => {
  it('flag on: a fresh thumbs-down is floored at 0.3× the positive weight (category survives)', () => {
    setFeatureFlags({ thumbs_down: true });
    const d = 'device_floor';
    recordUserFeedback(d, 'h1', 'up'); // history pos = 2
    recordUserFeedback(d, 'h2', 'down'); // history neg = 2 (fresh, no decay)
    recordUserFeedback(d, 's1', 'up'); // science pos = 2

    const affinity = getCategoryAffinity(d, groupOfCard);
    // Without the floor, history weight would be max(2-2, 0) = 0 (gone).
    // With it: max(2-2, 2*0.3) = 0.6 → share 0.6/2.6 ≈ 0.23.
    expect(affinity.has('history')).toBe(true);
    expect(affinity.get('history')).toBeCloseTo(0.6 / 2.6, 3);
  });

  it('flag on: a 60-day-old thumbs-down has decayed (half-life 30d → 0.25×)', () => {
    setFeatureFlags({ thumbs_down: true });
    const d = 'device_decay';
    recordUserFeedback(d, 'h1', 'up'); // history pos = 2
    recordUserFeedback(d, 'h2', 'down', Date.now() - 60 * DAY); // neg = 2 * 0.25 = 0.5
    recordUserFeedback(d, 's1', 'up'); // science pos = 2

    const affinity = getCategoryAffinity(d, groupOfCard);
    // history weight = max(2 - 0.5, 0.6) = 1.5 → share 1.5/3.5.
    expect(affinity.get('history')).toBeCloseTo(1.5 / 3.5, 3);
  });

  it('flag off: a fresh thumbs-down removes the category (today\'s behavior)', () => {
    setFeatureFlags({ thumbs_down: false });
    const d = 'device_off';
    recordUserFeedback(d, 'h1', 'up'); // history pos = 2
    recordUserFeedback(d, 'h2', 'down'); // history neg = 2
    recordUserFeedback(d, 's1', 'up'); // science pos = 2

    const affinity = getCategoryAffinity(d, groupOfCard);
    // weight = max(2-2, 0) = 0 → history gone, science is the only group.
    expect(affinity.has('history')).toBe(false);
    expect(affinity.get('science')).toBe(1);
    setFeatureFlags({ thumbs_down: true });
  });
});
