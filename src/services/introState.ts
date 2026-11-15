import { getClientFeedConfig } from '../config/feedConfig';

/**
 * Smart intro cadence (docs/feed-improvements.md §1, W1.1).
 *
 * The intro card shows for new users, then again only after the user has
 * been away for `introReturnDays` (14). State:
 *   - `introSeenAt` — when the user last saw the intro (set on CTA tap or
 *     swiping past it).
 *   - `lastVisitAt` — updated on every app load.
 */
const STORAGE_KEY = 'riffle:intro';

export interface IntroState {
  introSeenAt?: number;
  lastVisitAt: number;
}

function load(): IntroState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<IntroState>;
      return {
        introSeenAt: typeof parsed.introSeenAt === 'number' ? parsed.introSeenAt : undefined,
        lastVisitAt: typeof parsed.lastVisitAt === 'number' ? parsed.lastVisitAt : 0,
      };
    }
  } catch {
    // Corrupt state — fall through to defaults.
  }
  return { lastVisitAt: 0 };
}

/** Raw state (read-only view for the feed's last-visit parameter). */
export function loadIntroState(): IntroState {
  return load();
}

function save(state: IntroState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage full / unavailable — cadence degrades to "always show".
  }
}

/** Record that the user saw the intro (CTA tap or swipe past). */
export function markIntroSeen(now: number = Date.now()): void {
  const state = load();
  state.introSeenAt = now;
  save(state);
}

/** Record an app visit. Call once at boot. */
export function markVisited(now: number = Date.now()): void {
  const state = load();
  state.lastVisitAt = Math.max(state.lastVisitAt, now);
  save(state);
}

/**
 * Should the intro card render this visit?
 *  - Never seen before → true.
 *  - Otherwise → true only if the user has been away ≥ introReturnDays.
 */
export function shouldShowIntro(now: number = Date.now()): boolean {
  const state = load();
  if (!state.introSeenAt) return true;
  const returnMs = getClientFeedConfig().introReturnDays * 24 * 60 * 60 * 1000;
  return now - state.lastVisitAt >= returnMs;
}

/** Test helper. */
export function _resetIntroState(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
