import { describe, it, expect, beforeEach } from 'vitest';
import {
  shouldShowIntro,
  markIntroSeen,
  markVisited,
  loadIntroState,
  _resetIntroState,
} from '../services/introState';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-01-15T12:00:00Z');

describe('introState — smart intro cadence (W1.1)', () => {
  beforeEach(() => {
    _resetIntroState();
  });

  it('new users (never seen) always get the intro', () => {
    expect(shouldShowIntro(NOW)).toBe(true);
  });

  it('returning users inside the 14-day window do not get the intro', () => {
    markIntroSeen(NOW - 10 * DAY);
    markVisited(NOW - 10 * DAY);
    expect(shouldShowIntro(NOW)).toBe(false);
  });

  it('the intro returns after a 14-day absence (boundary)', () => {
    markIntroSeen(NOW - 20 * DAY);
    markVisited(NOW - 20 * DAY);
    expect(shouldShowIntro(NOW)).toBe(true);
  });

  it('a visit 13 days after the intro does not re-trigger it', () => {
    markIntroSeen(NOW - 14 * DAY);
    markVisited(NOW - 13 * DAY);
    expect(shouldShowIntro(NOW)).toBe(false);
  });

  it('markVisited only moves lastVisitAt forward', () => {
    markVisited(NOW - 5 * DAY);
    markVisited(NOW - 10 * DAY); // older timestamp — ignored
    expect(loadIntroState().lastVisitAt).toBe(NOW - 5 * DAY);
  });
});
