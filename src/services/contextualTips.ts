import { FeedConfig, getFeedConfig } from '../config/feedConfig';
import { NEXT_TOPIC_SWIPE } from '../utils/gestureConfig';

export type ContextualTipId =
  | 'help_gesture'
  | 'swipe_next_topic'
  | 'go_deeper_swipe_left'
  | 'feedback_unused';

export interface TipShownRecord {
  count: number;
  dismissed: boolean;
}

export interface ContextualTipsLifetimeState {
  consecutiveNextOnlySessions: number;
  completedTopicsWithoutGoDeeper: number;
  topicsWithoutFeedback: number;
  hasUsedHelpGesture: boolean;
  hasUsedGoDeeper: boolean;
  hasUsedFeedback: boolean;
}

export interface ContextualTipsPersistedState {
  tipsShown: Record<ContextualTipId, TipShownRecord>;
  lifetime: ContextualTipsLifetimeState;
}

export interface ContextualTipSessionState {
  topicsViewedInSession: number;
  tipsShownInSession: number;
  usedNextOnlyInSession: boolean;
  usedGoDeeperInSession: boolean;
}

export interface ContextualTip {
  id: ContextualTipId;
  text: string;
}

const STORAGE_KEY = 'riffle:contextual_tips';

export function createEmptyTipsState(): ContextualTipsPersistedState {
  return {
    tipsShown: {
      help_gesture: { count: 0, dismissed: false },
      swipe_next_topic: { count: 0, dismissed: false },
      go_deeper_swipe_left: { count: 0, dismissed: false },
      feedback_unused: { count: 0, dismissed: false },
    },
    lifetime: {
      consecutiveNextOnlySessions: 0,
      completedTopicsWithoutGoDeeper: 0,
      topicsWithoutFeedback: 0,
      hasUsedHelpGesture: false,
      hasUsedGoDeeper: false,
      hasUsedFeedback: false,
    },
  };
}

export function loadTipState(): ContextualTipsPersistedState {
  const fallback = createEmptyTipsState();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return fallback;
    return {
      tipsShown: {
        help_gesture: parsed.tipsShown?.help_gesture ?? fallback.tipsShown.help_gesture,
        swipe_next_topic: parsed.tipsShown?.swipe_next_topic ?? fallback.tipsShown.swipe_next_topic,
        go_deeper_swipe_left:
          parsed.tipsShown?.go_deeper_swipe_left ?? fallback.tipsShown.go_deeper_swipe_left,
        feedback_unused: parsed.tipsShown?.feedback_unused ?? fallback.tipsShown.feedback_unused,
      },
      lifetime: {
        ...fallback.lifetime,
        ...(parsed.lifetime || {}),
      },
    };
  } catch {
    return fallback;
  }
}

export function saveTipState(state: ContextualTipsPersistedState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage unavailable
  }
}

export function getTipCopy(tipId: ContextualTipId): string {
  switch (tipId) {
    case 'help_gesture':
      return 'Swipe right for help';
    case 'swipe_next_topic':
      return NEXT_TOPIC_SWIPE === 'up' ? 'Swipe up for a new topic' : 'Swipe down for a new topic';
    case 'go_deeper_swipe_left':
      return 'Swipe left to go deeper';
    case 'feedback_unused':
      return 'Tap thumbs up or down to tune your feed';
  }
}

function isTipEligibleToShow(
  state: ContextualTipsPersistedState,
  tipId: ContextualTipId,
  config: FeedConfig
): boolean {
  const entry = state.tipsShown[tipId];
  if (!entry) return true;
  if (entry.dismissed) return false;
  return entry.count < config.tipMaxShows;
}

/**
 * Pure tip selector enforcing Section 6 caps and triggers:
 *  - Max 2 shows per tip (`tipMaxShows`)
 *  - Permanent dismissal (`dismissed: true`)
 *  - Max 1 tip per session (`tipMaxPerSession`)
 *  - Never on the first topic of a session (`topicsViewedInSession <= 1`)
 *  - Only on Slide 0 (`activeSlideIndex === 0`)
 */
export function selectContextualTip(params: {
  state: ContextualTipsPersistedState;
  session: ContextualTipSessionState;
  isRepeatVisit: boolean;
  repeatVisitCount: number;
  activeSlideIndex: number;
  config?: FeedConfig;
}): ContextualTip | null {
  const {
    state,
    session,
    isRepeatVisit,
    repeatVisitCount,
    activeSlideIndex,
    config = getFeedConfig(),
  } = params;

  if (!config.flags.contextualTips) return null;
  if (activeSlideIndex !== 0) return null;
  if (session.topicsViewedInSession <= 1) return null;
  if (session.tipsShownInSession >= config.tipMaxPerSession) return null;

  // 1. Help gesture hint: first 3 repeat visits on Slide 0, stops once used
  if (
    isRepeatVisit &&
    repeatVisitCount >= 1 &&
    repeatVisitCount <= config.tipHelpGestureRepeatVisits &&
    !state.lifetime.hasUsedHelpGesture &&
    isTipEligibleToShow(state, 'help_gesture', config)
  ) {
    return { id: 'help_gesture', text: getTipCopy('help_gesture') };
  }

  // 2. Swipe up for new topic: after 3 sessions using only the "Next" button
  if (
    state.lifetime.consecutiveNextOnlySessions >= config.tipNextOnlySessions &&
    isTipEligibleToShow(state, 'swipe_next_topic', config)
  ) {
    return { id: 'swipe_next_topic', text: getTipCopy('swipe_next_topic') };
  }

  // 3. Swipe left to go deeper: after 3 completed topics without swipe-left
  if (
    !state.lifetime.hasUsedGoDeeper &&
    state.lifetime.completedTopicsWithoutGoDeeper >= config.tipGoDeeperCompletedTopics &&
    isTipEligibleToShow(state, 'go_deeper_swipe_left', config)
  ) {
    return { id: 'go_deeper_swipe_left', text: getTipCopy('go_deeper_swipe_left') };
  }

  // 4. Feedback hint: after 5 topics with no feedback action
  if (
    !state.lifetime.hasUsedFeedback &&
    state.lifetime.topicsWithoutFeedback >= config.tipFeedbackUnusedTopics &&
    isTipEligibleToShow(state, 'feedback_unused', config)
  ) {
    return { id: 'feedback_unused', text: getTipCopy('feedback_unused') };
  }

  return null;
}

export function recordTipDisplayed(
  prev: ContextualTipsPersistedState,
  tipId: ContextualTipId
): ContextualTipsPersistedState {
  const entry = prev.tipsShown[tipId] ?? { count: 0, dismissed: false };
  const next: ContextualTipsPersistedState = {
    ...prev,
    tipsShown: {
      ...prev.tipsShown,
      [tipId]: {
        ...entry,
        count: entry.count + 1,
      },
    },
  };
  saveTipState(next);
  return next;
}

export function dismissContextualTip(
  prev: ContextualTipsPersistedState,
  tipId: ContextualTipId
): ContextualTipsPersistedState {
  const entry = prev.tipsShown[tipId] ?? { count: 0, dismissed: false };
  const next: ContextualTipsPersistedState = {
    ...prev,
    tipsShown: {
      ...prev.tipsShown,
      [tipId]: {
        ...entry,
        dismissed: true,
      },
    },
  };
  saveTipState(next);
  return next;
}

export function markHelpGestureUsed(
  prev: ContextualTipsPersistedState
): ContextualTipsPersistedState {
  if (prev.lifetime.hasUsedHelpGesture) return prev;
  const next: ContextualTipsPersistedState = {
    ...prev,
    lifetime: {
      ...prev.lifetime,
      hasUsedHelpGesture: true,
    },
  };
  saveTipState(next);
  return next;
}

export function markGoDeeperUsed(
  prev: ContextualTipsPersistedState
): ContextualTipsPersistedState {
  const next: ContextualTipsPersistedState = {
    ...prev,
    lifetime: {
      ...prev.lifetime,
      hasUsedGoDeeper: true,
      completedTopicsWithoutGoDeeper: 0,
    },
  };
  saveTipState(next);
  return next;
}

export function markFeedbackUsed(
  prev: ContextualTipsPersistedState
): ContextualTipsPersistedState {
  const next: ContextualTipsPersistedState = {
    ...prev,
    lifetime: {
      ...prev.lifetime,
      hasUsedFeedback: true,
      topicsWithoutFeedback: 0,
    },
  };
  saveTipState(next);
  return next;
}

export function markVerticalSwipeUsed(
  prev: ContextualTipsPersistedState
): ContextualTipsPersistedState {
  if (prev.lifetime.consecutiveNextOnlySessions === 0) return prev;
  const next: ContextualTipsPersistedState = {
    ...prev,
    lifetime: {
      ...prev.lifetime,
      consecutiveNextOnlySessions: 0,
    },
  };
  saveTipState(next);
  return next;
}

export function recordTopicViewedForTips(
  prev: ContextualTipsPersistedState
): ContextualTipsPersistedState {
  if (prev.lifetime.hasUsedFeedback) return prev;
  const next: ContextualTipsPersistedState = {
    ...prev,
    lifetime: {
      ...prev.lifetime,
      topicsWithoutFeedback: prev.lifetime.topicsWithoutFeedback + 1,
    },
  };
  saveTipState(next);
  return next;
}

export function recordTopicCompletedForTips(
  prev: ContextualTipsPersistedState
): ContextualTipsPersistedState {
  if (prev.lifetime.hasUsedGoDeeper) return prev;
  const next: ContextualTipsPersistedState = {
    ...prev,
    lifetime: {
      ...prev.lifetime,
      completedTopicsWithoutGoDeeper: prev.lifetime.completedTopicsWithoutGoDeeper + 1,
    },
  };
  saveTipState(next);
  return next;
}

export function recordNextOnlySessionForTips(
  prev: ContextualTipsPersistedState
): ContextualTipsPersistedState {
  const next: ContextualTipsPersistedState = {
    ...prev,
    lifetime: {
      ...prev.lifetime,
      consecutiveNextOnlySessions: prev.lifetime.consecutiveNextOnlySessions + 1,
    },
  };
  saveTipState(next);
  return next;
}
