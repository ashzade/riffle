import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Redirect JSON stores to a temp dir before importing (paths.ts reads at import).
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-test-'));
process.env.DATA_DIR = tmpDir;

const { enqueueTelemetryEvent } = await import('../telemetryQueue.js');
const { getMetricRecord } = await import('../metricsStore.js');
const { initMetricsStore } = await import('../metricsStore.js');

describe('telemetryQueue — feed-improvements event mapping (W0.4)', () => {
  beforeAll(async () => {
    await initMetricsStore();
  });

  it('MEANINGFUL_IMPRESSION increments the global meaningful counter', () => {
    enqueueTelemetryEvent({
      deviceId: 'anonymous_device',
      cardId: 'card_tq_mi',
      eventType: 'MEANINGFUL_IMPRESSION',
    });
    const rec = getMetricRecord('card_tq_mi');
    expect(rec.meaningfulImpressions).toBe(1);
    // Not a quality-prior input: the legacy impression counter is untouched.
    expect(rec.impressions).toBe(0);
  });

  it('TIP_SHOWN / TIP_DISMISSED / HELP_GESTURE_USED / INTRO_DISMISSED are accepted without error', () => {
    expect(() => {
      enqueueTelemetryEvent({ deviceId: 'dev_tq', eventType: 'TIP_SHOWN', metadata: { tipId: 'help_gesture' } });
      enqueueTelemetryEvent({ deviceId: 'dev_tq', eventType: 'TIP_DISMISSED', metadata: { tipId: 'help_gesture' } });
      enqueueTelemetryEvent({ deviceId: 'dev_tq', eventType: 'HELP_GESTURE_USED', cardId: 'card_x', topicId: 'topic_x' });
      enqueueTelemetryEvent({ deviceId: 'dev_tq', eventType: 'INTRO_DISMISSED', metadata: { method: 'button' } });
    }).not.toThrow();
  });
});
