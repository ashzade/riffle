import { describe, it, expect, beforeEach } from 'vitest';
import {
  classifyTopicExit,
  recordSkip,
  getSkippedTopicIds,
  getSkippedTopicsForFeed,
  _resetProgress,
  ProgressMap,
} from '../services/topicProgress';

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2026-01-15T12:00:00Z');
const NOW_ISO = new Date(NOW).toISOString();

const NO_ENGAGEMENT = { isSaved: false, hasFeedback: false };

function mapWith(entry: { topicId: string; lastIndex: number; completed?: boolean }): ProgressMap {
  return {
    [entry.topicId]: {
      lastIndex: entry.lastIndex,
      completed: entry.completed ?? false,
      updatedAt: NOW_ISO,
      resurfaceCount: 0,
    },
  };
}

describe('topicProgress — skipped-topic classification (W1.2)', () => {
  beforeEach(() => {
    _resetProgress();
  });

  it('hook card only (lastIndex 1), no engagement → skipped', () => {
    expect(classifyTopicExit(mapWith({ topicId: 't1', lastIndex: 1 }), 't1', NO_ENGAGEMENT)).toBe('skipped');
  });

  it('a completed topic is never skipped', () => {
    expect(
      classifyTopicExit(mapWith({ topicId: 't1', lastIndex: 1, completed: true }), 't1', NO_ENGAGEMENT)
    ).toBe('completed');
  });

  it('saved or feedback-engaged topics are not skipped', () => {
    const m = mapWith({ topicId: 't1', lastIndex: 1 });
    expect(classifyTopicExit(m, 't1', { isSaved: true, hasFeedback: false })).toBe('engaged');
    expect(classifyTopicExit(m, 't1', { isSaved: false, hasFeedback: true })).toBe('engaged');
  });

  it('a user who went deeper (lastIndex >= 2) is not skipped', () => {
    expect(classifyTopicExit(mapWith({ topicId: 't1', lastIndex: 2 }), 't1', NO_ENGAGEMENT)).toBe('engaged');
  });

  it('no progress record → engaged (cannot be sure it was a skip)', () => {
    expect(classifyTopicExit({}, 't1', NO_ENGAGEMENT)).toBe('engaged');
  });

  it('recordSkip persists a timestamp; getSkippedTopicIds lists it', () => {
    const m = recordSkip(mapWith({ topicId: 't1', lastIndex: 1 }), 't1', NOW_ISO);
    expect(m.t1.skippedAt).toBe(NOW_ISO);
    expect(getSkippedTopicIds(m)).toEqual(['t1']);
  });

  it('recordSkip is idempotent for an already-skipped topic', () => {
    const first = recordSkip(mapWith({ topicId: 't1', lastIndex: 1 }), 't1', NOW_ISO);
    const again = recordSkip(first, 't1', new Date(NOW + HOUR).toISOString());
    expect(again.t1.skippedAt).toBe(NOW_ISO); // original timestamp kept
  });

  it('completing a skipped topic removes it from the skip list', () => {
    let m = recordSkip(mapWith({ topicId: 't1', lastIndex: 1 }), 't1', NOW_ISO);
    m = { ...m, t1: { ...m.t1, completed: true } };
    expect(getSkippedTopicIds(m)).toEqual([]);
  });

  it('getSkippedTopicsForFeed carries the skip timestamp (epoch ms)', () => {
    const m = recordSkip(mapWith({ topicId: 't1', lastIndex: 1 }), 't1', NOW_ISO);
    expect(getSkippedTopicsForFeed(m)).toEqual([{ id: 't1', lastSeenAt: NOW }]);
  });
});
