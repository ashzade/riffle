import { getClientFeedConfig } from '../config/feedConfig';
import { getFeatureFlags } from './featureFlags';
import { recordVisitAndGetRepeatCount } from './session';

/**
 * Contextual tips (docs/feed-improvements.md §3, W1.6).
 *
 * Four unboxed, dismissible tips, each with a cap and a stop condition:
 *   - `help_gesture` — first 3 repeat visits, on slide 0, until the help
 *     gesture is used.
 *   - `next_only`    — after 3 sessions of tapping Next without swiping.
 *   - `go_deeper`    — after 3 completed topics without ever swiping left.
 *   - `feedback`     — 5 topics viewed this session with no feedback action.
 *
 * Global rules: max 1 tip per session, never on the session's first topic,
 * max 2 shows per tip lifetime, permanent dismissal.
 */
export type TipId = 'help_gesture' | 'next_only' | 'go_deeper' | 'feedback';

const LIFETIME_KEY = 'riffle:tips';
const SESSION_KEY = 'riffle:tips_session';

interface TipLifetime {
  [tipId: string]: { count: number; dismissed: boolean };
}

interface TipSession {
  shown: TipId[];
  nextTaps: number;
  swipes: number;
  completions: number;
  feedbackActions: number;
  helpUsed: boolean;
  topicsViewed: number;
  nextOnlySessions: number; // lifetime-ish: sessions that ended Next-only
}

function loadLifetime(): TipLifetime {
  try {
    const raw = localStorage.getItem(LIFETIME_KEY);
    return raw ? (JSON.parse(raw) as TipLifetime) : {};
  } catch {
    return {};
  }
}

function saveLifetime(state: TipLifetime): void {
  try {
    localStorage.setItem(LIFETIME_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

function loadSession(): TipSession {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<TipSession>;
      return {
        shown: Array.isArray(parsed.shown) ? parsed.shown : [],
        nextTaps: parsed.nextTaps ?? 0,
        swipes: parsed.swipes ?? 0,
        completions: parsed.completions ?? 0,
        feedbackActions: parsed.feedbackActions ?? 0,
        helpUsed: parsed.helpUsed ?? false,
        topicsViewed: parsed.topicsViewed ?? 0,
        nextOnlySessions: parsed.nextOnlySessions ?? 0,
      };
    }
  } catch {
    // fall through
  }
  return { shown: [], nextTaps: 0, swipes: 0, completions: 0, feedbackActions: 0, helpUsed: false, topicsViewed: 0, nextOnlySessions: 0 };
}

function saveSession(state: TipSession): void {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// Session stat hooks — called from the existing interaction handlers.
// ---------------------------------------------------------------------------

export function noteNextTap(): void {
  const s = loadSession();
  s.nextTaps += 1;
  saveSession(s);
}

export function noteSwipe(): void {
  const s = loadSession();
  s.swipes += 1;
  saveSession(s);
}

export function noteCompletion(): void {
  const s = loadSession();
  s.completions += 1;
  saveSession(s);
}

export function noteFeedbackAction(): void {
  const s = loadSession();
  s.feedbackActions += 1;
  saveSession(s);
}

export function noteHelpGestureUsed(): void {
  const s = loadSession();
  s.helpUsed = true;
  saveSession(s);
}

/** Call once per distinct topic the user lands on. */
export function noteTopicViewed(): void {
  const s = loadSession();
  s.topicsViewed += 1;
  saveSession(s);
}

/** Call once at boot: count a Next-only session from the previous run. */
export function recordPreviousSessionStats(): void {
  const s = loadSession();
  if (s.nextTaps > 0 && s.swipes === 0) {
    s.nextOnlySessions += 1;
    saveSession(s);
  }
}

export function dismissTip(tipId: TipId): void {
  const state = loadLifetime();
  state[tipId] = { count: state[tipId]?.count ?? 0, dismissed: true };
  saveLifetime(state);
}

/**
 * Resolve the tip to show right now (or null). Increments the shown counters
 * so the same tip does not re-fire this session.
 */
export function getActiveTip(ctx: {
  isFirstTopicOfSession: boolean;
  activeFactIndex: number;
  repeatVisitCount: number;
}): TipId | null {
  if (!getFeatureFlags().tips) return null;
  if (ctx.isFirstTopicOfSession) return null;

  const session = loadSession();
  if (session.shown.length >= getClientFeedConfig().tipMaxPerSession) return null; // max N per session

  const lifetime = loadLifetime();
  const cap = getClientFeedConfig().tipMaxShown;
  const eligible = (id: TipId) => {
    const entry = lifetime[id];
    return !entry?.dismissed && (entry?.count ?? 0) < cap;
  };

  let pick: TipId | null = null;
  if (eligible('help_gesture') && ctx.repeatVisitCount >= 1 && !session.helpUsed && ctx.activeFactIndex === 0) {
    pick = 'help_gesture';
  } else if (eligible('next_only') && session.nextOnlySessions >= 3) {
    pick = 'next_only';
  } else if (eligible('go_deeper') && session.completions >= 3 && session.swipes === 0) {
    pick = 'go_deeper';
  } else if (eligible('feedback') && session.topicsViewed >= 5 && session.feedbackActions === 0) {
    pick = 'feedback';
  }

  if (!pick) return null;

  session.shown.push(pick);
  saveSession(session);
  lifetime[pick] = { count: (lifetime[pick]?.count ?? 0) + 1, dismissed: lifetime[pick]?.dismissed ?? false };
  saveLifetime(lifetime);
  return pick;
}

/** Copy for each tip — unboxed, single line, plain language. */
export const TIP_COPY: Record<TipId, string> = {
  help_gesture: 'Tip: swipe right on a topic’s first card to open help.',
  next_only: 'Tip: swipe left to go deeper — or tap the dots to jump to any slide.',
  go_deeper: 'Tip: swipe left to explore more facts on this topic.',
  feedback: 'Tip: use 👍 / 👎 to tune what Riffle shows you.',
};

/** Test helper. */
export function _resetTips(): void {
  try {
    localStorage.removeItem(LIFETIME_KEY);
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
}
