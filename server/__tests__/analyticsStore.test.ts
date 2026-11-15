import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Redirect the JSON stores to a temp dir BEFORE importing the store modules.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-test-'));
process.env.DATA_DIR = tmpDir;

const { initAnalyticsStore, recordAnalyticsEvent, getAnalyticsDashboardMetrics } =
  await import('../analyticsStore.js');

const DAY = 24 * 3600 * 1000;

/** UTC noon `daysAgo` days back — avoids UTC day-boundary flakiness. */
function isoAt(daysAgo: number, hourOffset = 0): string {
  const d = new Date(Date.now() - daysAgo * DAY);
  d.setUTCHours(12 + hourOffset, 0, 0, 0);
  return d.toISOString();
}

/** UTC time `minutesAgo` minutes back. */
function isoMinutesAgo(minutesAgo: number): string {
  return new Date(Date.now() - minutesAgo * 60 * 1000).toISOString();
}

describe('analyticsStore — W3.1 dashboard metrics', () => {
  beforeAll(() => {
    initAnalyticsStore();
  });

  it('attributes outcomes to the feed pool (metadata.pool)', () => {
    const dev = 'w31-pool-dev';
    recordAnalyticsEvent({ deviceId: dev, cardId: 'c1', topicId: 't1', eventType: 'TOPIC_VIEW', metadata: { pool: 'new' } });
    recordAnalyticsEvent({ deviceId: dev, cardId: 'c1', topicId: 't1', eventType: 'TOPIC_COMPLETE', metadata: { pool: 'new' } });
    recordAnalyticsEvent({ deviceId: dev, cardId: 'c2', topicId: 't2', eventType: 'TOPIC_VIEW', metadata: { pool: 'skipped' } });
    recordAnalyticsEvent({ deviceId: dev, cardId: 'c2', topicId: 't2', eventType: 'TOPIC_SKIP', metadata: { pool: 'skipped' } });
    recordAnalyticsEvent({ deviceId: dev, cardId: 'c2', topicId: 't2', eventType: 'LESS_LIKE_THIS', metadata: { pool: 'skipped' } });

    const m = getAnalyticsDashboardMetrics();
    expect(m.poolOutcomes.new).toMatchObject({ views: 1, completions: 1, completionRate: 1 });
    expect(m.poolOutcomes.skipped).toMatchObject({ views: 1, skips: 1, skipRate: 1, thumbsDown: 1, thumbsDownRate: 1 });
    // TOPIC_SKIP is a first-class event count.
    expect(m.eventCounts.topic_skip).toBe(1);
  });

  it('measures gesture adoption before/after each tip', () => {
    const dev = 'w31-tip-dev';
    // Session 1: two gestures, then the tip (28 min later, inside the 30-min
    // session window), then one more gesture → adopted.
    recordAnalyticsEvent({ deviceId: dev, eventType: 'GESTURE_USED', metadata: { gesture: 'left' }, timestamp: isoMinutesAgo(95) });
    recordAnalyticsEvent({ deviceId: dev, eventType: 'GESTURE_USED', metadata: { gesture: 'left' }, timestamp: isoMinutesAgo(94) });
    recordAnalyticsEvent({ deviceId: dev, eventType: 'TIP_SHOWN', metadata: { tipId: 'swipe_left' }, timestamp: isoMinutesAgo(66) });
    recordAnalyticsEvent({ deviceId: dev, eventType: 'GESTURE_USED', metadata: { gesture: 'left' }, timestamp: isoMinutesAgo(40) });
    // Session 2 (35 min after the last event → new session): tip shown, no
    // gestures → not adopted.
    recordAnalyticsEvent({ deviceId: dev, eventType: 'TIP_SHOWN', metadata: { tipId: 'swipe_left' }, timestamp: isoMinutesAgo(5) });

    const m = getAnalyticsDashboardMetrics();
    expect(m.tipAdoption.swipe_left).toMatchObject({ shown: 2, sessionsWithTip: 2, adoptedSessions: 1, adoptionRate: 0.5 });
  });

  it('computes D30 return rate', () => {
    const dev = 'w31-d30-dev';
    // First seen 31 days ago, returned exactly on day 30.
    recordAnalyticsEvent({ deviceId: dev, eventType: 'TOPIC_VIEW', timestamp: isoAt(31) });
    recordAnalyticsEvent({ deviceId: dev, eventType: 'TOPIC_VIEW', timestamp: isoAt(1) });
    const m = getAnalyticsDashboardMetrics();
    expect(m.rates.d30EligibleDevices).toBeGreaterThanOrEqual(1);
    expect(m.rates.d30ReturnRate).toBeGreaterThan(0);
  });

  it('computes intro dismissal rate and help-gesture usage', () => {
    const dev = 'w31-intro-dev';
    recordAnalyticsEvent({ deviceId: dev, eventType: 'ONBOARDING_COMPLETED', metadata: { method: 'button' } });
    recordAnalyticsEvent({ deviceId: dev, eventType: 'INTRO_DISMISSED', metadata: { method: 'swipe' } });
    recordAnalyticsEvent({ deviceId: dev, eventType: 'HELP_GESTURE_USED' });
    recordAnalyticsEvent({ deviceId: dev, eventType: 'TOPIC_VIEW' });

    const m = getAnalyticsDashboardMetrics();
    // This device: 1 completed + 1 dismissed = 1/2 for its share.
    expect(m.rates.introDismissalRate).toBeGreaterThan(0);
    expect(m.rates.helpGestureUsed).toBe(1);
    expect(m.rates.helpGestureUsageRate).toBeGreaterThan(0);
  });
});
