import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Redirect the JSON stores to a temp dir BEFORE importing the store modules
// (server/paths.ts resolves DATA_DIR at import time). dotenv(override) in
// src/db/index.ts only touches vars present in .env, which has no DATA_DIR.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-test-'));
process.env.DATA_DIR = tmpDir;

// Top-level await so the env redirect runs before module evaluation.
const { recordMetricEvent, getMetricRecord, initMetricsStore } = await import('../metricsStore.js');

describe('metricsStore — meaningful impressions (W0.4)', () => {
  beforeAll(async () => {
    // Ensure the store is initialized against the temp DATA_DIR.
    await initMetricsStore();
  });

  it('empty records start at zero meaningfulImpressions', () => {
    const rec = getMetricRecord('card_never_seen');
    expect(rec.meaningfulImpressions).toBe(0);
    expect(rec.impressions).toBe(0);
  });

  it('impressionMeaningful increments only the meaningful counter', () => {
    const rec = recordMetricEvent('card_test_mi', 'impressionMeaningful');
    expect(rec.meaningfulImpressions).toBe(1);
    // The legacy counter (quality-prior input) is untouched.
    expect(rec.impressions).toBe(0);
  });

  it('impression still increments the legacy counter', () => {
    const rec = recordMetricEvent('card_test_imp', 'impression');
    expect(rec.impressions).toBe(1);
    expect(rec.meaningfulImpressions).toBe(0);
  });

  it('both counters accumulate independently', () => {
    recordMetricEvent('card_test_both', 'impression');
    recordMetricEvent('card_test_both', 'impression');
    recordMetricEvent('card_test_both', 'impressionMeaningful');
    const rec = getMetricRecord('card_test_both');
    expect(rec.impressions).toBe(2);
    expect(rec.meaningfulImpressions).toBe(1);
  });
});
