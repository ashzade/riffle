/**
 * Client-side mirror of `server/feedConfig.ts`
 * (docs/feed-improvements-implementation-plan.md W0.1).
 *
 * Only the thresholds the browser needs live here; server-side knobs (dampener
 * γ, prior strength, pool slot lists, …) stay server-side. Where the two must
 * agree (intro cadence, tip caps, meaningful-impression gate), keep them in
 * lockstep — the server can also ship its values via `GET /api/flags` if they
 * ever need to diverge per-deployment.
 */
export interface ClientFeedConfig {
  // §2 Intro cadence — the intro returns after this many days since last visit.
  introReturnDays: number;
  // §6 Contextual tips.
  tipMaxShown: number; // each tip at most this many times, ever
  tipMaxPerSession: number; // at most one tip per session
  // §4.1 Meaningful impressions — a hook card must be visible this long for
  // the impression to count (fast flicks neither dilute nor inflate rates).
  meaningfulImpressionMinVisibleMs: number;
  // §7 Help gesture — a deliberate right swipe on Slide 0 opens help when the
  // horizontal travel exceeds this and dominates the vertical.
  helpSwipeMinDx: number; // px
  helpSwipeDominanceRatio: number; // |dx| must exceed |dy| × this
}

export const DEFAULT_CLIENT_FEED_CONFIG: ClientFeedConfig = {
  introReturnDays: 14,
  tipMaxShown: 2,
  tipMaxPerSession: 1,
  meaningfulImpressionMinVisibleMs: 1000,
  helpSwipeMinDx: 45,
  helpSwipeDominanceRatio: 1.4,
};

let config: ClientFeedConfig = { ...DEFAULT_CLIENT_FEED_CONFIG };

/** Override any subset of the client feed config at runtime. */
export function configureClientFeed(overrides: Partial<ClientFeedConfig>): void {
  config = { ...config, ...overrides };
}

/** Reset to defaults (used by tests). */
export function resetClientFeedConfig(): void {
  config = { ...DEFAULT_CLIENT_FEED_CONFIG };
}

export function getClientFeedConfig(): ClientFeedConfig {
  return config;
}
