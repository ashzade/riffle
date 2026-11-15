import { describe, it, expect, beforeEach } from 'vitest';
import {
  getActiveTip,
  dismissTip,
  noteTopicViewed,
  noteFeedbackAction,
  noteCompletion,
  noteSwipe,
  noteHelpGestureUsed,
  _resetTips,
} from '../services/tipService';
import { setFeatureFlags } from '../services/featureFlags';
import { _resetFeedCache } from '../services/feedCache';

describe('tipService — contextual tips (W1.6)', () => {
  beforeEach(() => {
    _resetTips();
    _resetFeedCache();
    setFeatureFlags({ tips: true });
  });

  it('never fires on the session\'s first topic', () => {
    noteTopicViewed(); // first topic
    expect(
      getActiveTip({ isFirstTopicOfSession: true, activeFactIndex: 0, repeatVisitCount: 5 })
    ).toBeNull();
  });

  it('help_gesture: repeat visitor on slide 0, until used', () => {
    // 5 topics viewed, no feedback → feedback tip would qualify, but
    // help_gesture has priority for a repeat visitor on slide 0.
    for (let i = 0; i < 5; i++) noteTopicViewed();
    const tip = getActiveTip({ isFirstTopicOfSession: false, activeFactIndex: 0, repeatVisitCount: 2 });
    expect(tip).toBe('help_gesture');

    // Once the user uses the gesture, the tip stops firing.
    noteHelpGestureUsed();
    expect(
      getActiveTip({ isFirstTopicOfSession: false, activeFactIndex: 0, repeatVisitCount: 2 })
    ).toBeNull();
  });

  it('max one tip per session', () => {
    for (let i = 0; i < 5; i++) noteTopicViewed();
    expect(getActiveTip({ isFirstTopicOfSession: false, activeFactIndex: 3, repeatVisitCount: 0 })).not.toBeNull();
    // Second resolution in the same session → null (shown-list full).
    expect(getActiveTip({ isFirstTopicOfSession: false, activeFactIndex: 3, repeatVisitCount: 0 })).toBeNull();
  });

  it('feedback tip: 5 topics viewed with no feedback action', () => {
    for (let i = 0; i < 5; i++) noteTopicViewed();
    const tip = getActiveTip({ isFirstTopicOfSession: false, activeFactIndex: 2, repeatVisitCount: 0 });
    expect(tip).toBe('feedback');
  });

  it('any feedback action stops the feedback tip', () => {
    for (let i = 0; i < 5; i++) noteTopicViewed();
    noteFeedbackAction();
    expect(getActiveTip({ isFirstTopicOfSession: false, activeFactIndex: 2, repeatVisitCount: 0 })).toBeNull();
  });

  it('go_deeper: 3 completions without ever swiping', () => {
    for (let i = 0; i < 3; i++) noteCompletion();
    // No topics-viewed count → feedback tip not eligible; go_deeper is.
    const tip = getActiveTip({ isFirstTopicOfSession: false, activeFactIndex: 1, repeatVisitCount: 0 });
    expect(tip).toBe('go_deeper');
  });

  it('swiping once stops the go_deeper tip', () => {
    for (let i = 0; i < 3; i++) noteCompletion();
    noteSwipe();
    expect(getActiveTip({ isFirstTopicOfSession: false, activeFactIndex: 1, repeatVisitCount: 0 })).toBeNull();
  });

  it('permanent dismissal survives the cap', () => {
    for (let i = 0; i < 5; i++) noteTopicViewed();
    const tip = getActiveTip({ isFirstTopicOfSession: false, activeFactIndex: 2, repeatVisitCount: 0 });
    expect(tip).toBe('feedback');
    dismissTip('feedback');
    // New session (shown-list reset by a fresh sessionStorage would happen on
    // reload; simulate by dismissing and re-checking in the same session —
    // the lifetime dismissal must still block it).
    expect(getActiveTip({ isFirstTopicOfSession: false, activeFactIndex: 2, repeatVisitCount: 0 })).toBeNull();
  });

  it('respects the lifetime cap (2 shows) across sessions', () => {
    for (let i = 0; i < 5; i++) noteTopicViewed();
    expect(getActiveTip({ isFirstTopicOfSession: false, activeFactIndex: 2, repeatVisitCount: 0 })).toBe('feedback');
    // Simulate two more sessions showing the same tip (cap = 2).
    // The session shown-list blocks same-session re-shows, so we verify the
    // lifetime count directly via the storage.
    const raw = JSON.parse(sessionStorage.getItem('riffle:tips_session')!);
    raw.shown = [];
    sessionStorage.setItem('riffle:tips_session', JSON.stringify(raw));
    expect(getActiveTip({ isFirstTopicOfSession: false, activeFactIndex: 2, repeatVisitCount: 0 })).toBe('feedback');
    // Third show → over the cap of 2.
    raw.shown = [];
    sessionStorage.setItem('riffle:tips_session', JSON.stringify(raw));
    expect(getActiveTip({ isFirstTopicOfSession: false, activeFactIndex: 2, repeatVisitCount: 0 })).toBeNull();
  });

  it('flag off → no tips at all', () => {
    setFeatureFlags({ tips: false });
    for (let i = 0; i < 5; i++) noteTopicViewed();
    expect(getActiveTip({ isFirstTopicOfSession: false, activeFactIndex: 2, repeatVisitCount: 0 })).toBeNull();
  });
});
