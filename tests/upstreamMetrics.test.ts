import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  recordUpstreamCall,
  getUpstreamMetricsSnapshot,
  resetUpstreamMetricsForTesting,
} from '../server/upstreamMetrics.ts';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2026-01-05T12:00:00Z');

describe('upstreamMetrics', () => {
  beforeEach(() => resetUpstreamMetricsForTesting());

  it('counts calls, errors, and rate limits per source for today', () => {
    recordUpstreamCall('wikimedia', 'ok', T0);
    recordUpstreamCall('wikimedia', 'error', T0);
    recordUpstreamCall('wikimedia', 'rate_limited', T0);
    recordUpstreamCall('gemini', 'ok', T0);
    const snap = getUpstreamMetricsSnapshot(T0);
    assert.equal(snap.today, '2026-01-05');
    assert.deepEqual(snap.sources.wikimedia.today, { calls: 3, errors: 1, rateLimited: 1 });
    assert.equal(snap.sources.wikimedia.lastCallAt, T0);
    assert.deepEqual(snap.sources.gemini.today, { calls: 1, errors: 0, rateLimited: 0 });
  });

  it('aggregates the last 7 days and prunes older buckets', () => {
    recordUpstreamCall('media:commons', 'ok', T0 - 3 * DAY);
    recordUpstreamCall('media:commons', 'ok', T0 - 8 * DAY);
    const snap = getUpstreamMetricsSnapshot(T0);
    assert.deepEqual(snap.sources['media:commons'].last7Days, { calls: 1, errors: 0, rateLimited: 0 });
    assert.deepEqual(snap.sources['media:commons'].today, { calls: 0, errors: 0, rateLimited: 0 });
  });

  it('empty snapshot has no sources', () => {
    assert.deepEqual(getUpstreamMetricsSnapshot(T0).sources, {});
  });
});
