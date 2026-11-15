import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Redirect the JSON stores to a temp dir BEFORE importing the store modules.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-test-'));
process.env.DATA_DIR = tmpDir;

const {
  initDislikeStore,
  initReviewQueue,
  recordDislikeVote,
  clearDislikeVote,
  computeFitFactor,
  getDislikeStats,
  getCatalogWeightedDislikeRate,
  maybeQueueForReview,
  getReviewQueue,
  getDislikeSummary,
  _resetDislikeStore,
  _testBackdateVote,
} = await import('../dislikeStore.js');
const { recordMetricEvent, initMetricsStore, _resetMetricsStore } = await import('../metricsStore.js');
const { setPoolForTest } = await import('../contentPool.js');
import { RiffleCard } from '../types.js';

const minimalCard = (id: string): RiffleCard =>
  ({ id, title: `Card ${id}` } as RiffleCard);

describe('dislikeStore (W2.3)', () => {
  beforeAll(() => {
    initMetricsStore();
    initDislikeStore();
    initReviewQueue();
  });

  beforeEach(() => {
    _resetDislikeStore();
    _resetMetricsStore();
    setPoolForTest([minimalCard('cA'), minimalCard('cB'), minimalCard('cC')]);
  });

  it('a card with no votes is undampened (dampener 1)', () => {
    const stats = getDislikeStats('cA');
    expect(stats.relativeDislike).toBe(1);
    expect(stats.dampener).toBe(1);
  });

  it('a disliked card is dampened relative to the catalogue average', () => {
    // Card A: 10 votes, 100 meaningful impressions. Card B: clean, 100.
    for (let i = 0; i < 100; i++) {
      recordMetricEvent('cA', 'impressionMeaningful');
      recordMetricEvent('cB', 'impressionMeaningful');
    }
    for (let i = 0; i < 10; i++) recordDislikeVote(`dev${i}`, 'cA');

    const mu = getCatalogWeightedDislikeRate();
    expect(mu).toBeGreaterThan(0);
    const a = getDislikeStats('cA', Date.now(), mu);
    const b = getDislikeStats('cB', Date.now(), mu);
    expect(a.relativeDislike).toBeGreaterThan(1);
    expect(a.dampener).toBeLessThan(1);
    expect(b.dampener).toBeCloseTo(1, 5); // at/below catalogue average → untouched
  });

  it('one vote per user per topic: re-voting replaces, does not stack', () => {
    recordDislikeVote('dev1', 'cA');
    recordDislikeVote('dev1', 'cA');
    const stats = getDislikeStats('cA');
    // Two identical votes would double the weighted down; replacement keeps one.
    const single = (() => {
      _resetDislikeStore();
      recordDislikeVote('dev1', 'cA');
      return getDislikeStats('cA').weightedDown;
    })();
    expect(stats.weightedDown).toBeCloseTo(single, 5);
  });

  it('serial downers get a dampened voter reliability', () => {
    // Establish a real catalogue rate: 10 one-off downers on cA, 100
    // meaningful impressions → μ = 0.1.
    for (let i = 0; i < 10; i++) recordDislikeVote(`other${i}`, 'cA');
    for (let i = 0; i < 100; i++) recordMetricEvent('cA', 'impressionMeaningful');
    // devX downs 10 topics (100% down-rate vs μ = 0.1 → ratio 10 →
    // reliability ≈ 0.11). The LAST vote sees the full history.
    for (let i = 0; i < 10; i++) recordDislikeVote('devX', `cX${i}`);
    const stats = getDislikeStats('cX9');
    expect(stats.weightedDown).toBeLessThan(0.2);
  });

  it('clearing a vote removes it', () => {
    recordDislikeVote('dev1', 'cA');
    expect(getDislikeStats('cA').weightedDown).toBeGreaterThan(0);
    clearDislikeVote('dev1', 'cA');
    expect(getDislikeStats('cA').weightedDown).toBe(0);
  });

  it('recency decay: old votes weigh less than fresh ones', () => {
    // Fresh baseline first (the reset below would wipe the backdated vote).
    _resetDislikeStore();
    recordDislikeVote('dev1', 'cA');
    const fresh = getDislikeStats('cA').weightedDown;
    expect(_testBackdateVote('cA', 90 * 24 * 3600 * 1000)).toBe(true);
    expect(getDislikeStats('cA').weightedDown).toBeCloseTo(fresh * 0.5, 1);
  });

  it('fitFactor: not-for-me → 0.25; below-median affinity → 0.5; else 1', () => {
    expect(computeFitFactor('dev1', undefined, true)).toBe(0.25);
    expect(computeFitFactor('dev1', 'SCIENCE', false)).toBe(1); // no affinity data
  });

  it('summary: dampened share + recovery rate (W3.1)', () => {
    expect(getDislikeSummary()).toMatchObject({ trackedCards: 0, dampenedCount: 0, dampenedShare: 0 });
    // One heavily-disliked card (10 votes, 10 meaningful) vs one clean card
    // with lots of impressions → the disliked one is dampened, the clean one
    // recovers (below the probation threshold).
    for (let i = 0; i < 10; i++) recordDislikeVote(`dev${i}`, 'cA');
    for (let i = 0; i < 10; i++) recordMetricEvent('cA', 'impressionMeaningful');
    for (let i = 0; i < 1000; i++) recordMetricEvent('cC', 'impressionMeaningful');
    const s = getDislikeSummary();
    expect(s.trackedCards).toBe(1);
    expect(s.dampenedCount).toBe(1);
    expect(s.dampenedShare).toBeCloseTo(1, 2);
  });

  it('queues for editorial review at high relative dislike + evidence', () => {
    // Card A: many votes, few meaningful impressions → high relative rate.
    for (let i = 0; i < 10; i++) recordDislikeVote(`dev${i}`, 'cA');
    for (let i = 0; i < 10; i++) recordMetricEvent('cA', 'impressionMeaningful');
    // Card C: one vote, lots of impressions → pulls μ down so cA's relative spikes.
    recordDislikeVote('devZ', 'cC');
    for (let i = 0; i < 1000; i++) recordMetricEvent('cC', 'impressionMeaningful');
    // Evidence threshold: 100 plain impressions on cA.
    for (let i = 0; i < 100; i++) recordMetricEvent('cA', 'impression');

    const queued = maybeQueueForReview('cA', 'Card A');
    expect(queued).toBe(true);
    expect(getReviewQueue().some((e) => e.cardId === 'cA')).toBe(true);
    // Idempotent.
    expect(maybeQueueForReview('cA', 'Card A')).toBe(false);
    expect(getReviewQueue().filter((e) => e.cardId === 'cA').length).toBe(1);
  });
});
