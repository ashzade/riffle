import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { shouldRunMediaGapTick, getMediaGapSweepIntervalMs } from '../server/mediaConfig.ts';

describe('media-gap demand gate', () => {
  it('runs when the demand queue is non-empty, regardless of sweep age', () => {
    assert.equal(shouldRunMediaGapTick(1, 0, 8 * 60 * 60 * 1000), true);
    assert.equal(shouldRunMediaGapTick(12, 1, 8 * 60 * 60 * 1000), true);
  });

  it('skips an empty queue until the sweep interval elapses', () => {
    assert.equal(shouldRunMediaGapTick(0, 0, 8 * 60 * 60 * 1000), false);
    assert.equal(shouldRunMediaGapTick(0, 8 * 60 * 60 * 1000 - 1, 8 * 60 * 60 * 1000), false);
    assert.equal(shouldRunMediaGapTick(0, 8 * 60 * 60 * 1000, 8 * 60 * 60 * 1000), true);
  });

  it('sweep interval defaults to 8 hours and honours the env var', () => {
    const prev = process.env.MEDIA_GAP_SWEEP_INTERVAL_HOURS;
    delete process.env.MEDIA_GAP_SWEEP_INTERVAL_HOURS;
    assert.equal(getMediaGapSweepIntervalMs(), 8 * 60 * 60 * 1000);
    process.env.MEDIA_GAP_SWEEP_INTERVAL_HOURS = '2';
    assert.equal(getMediaGapSweepIntervalMs(), 2 * 60 * 60 * 1000);
    if (prev === undefined) delete process.env.MEDIA_GAP_SWEEP_INTERVAL_HOURS;
    else process.env.MEDIA_GAP_SWEEP_INTERVAL_HOURS = prev;
  });
});
