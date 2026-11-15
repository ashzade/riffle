/**
 * Single source of truth for every tunable feed threshold
 * (docs/feed-improvements-implementation-plan.md W0.1, per the global rule in
 * docs/feed-improvements.md: "Make every threshold a named constant in one
 * config module so values can be tuned without code changes.").
 *
 * Every knob is overridable at runtime via `configureFeed()` and via
 * `FEED_*` environment variables (read in `applyFeedEnvOverrides()`), so
 * product can tune values per-deployment without a code change.
 */
export interface FeedConfig {
  // ── §1 Skipped-topic resurfacing ─────────────────────────────────────────
  // A skipped topic becomes eligible to resurface only this long after it was
  // last seen (default 24h).
  resurfaceCooldownMs: number;
  // Cap of resurface appearances per topic; after the 2nd the topic is
  // retired from the skipped pool.
  resurfaceMaxAppearances: number;

  // ── §2 Intro cadence ─────────────────────────────────────────────────────
  // The intro returns after this many days since the user's last visit.
  introReturnDays: number;

  // ── §5 Freshness pools (10-topic batch) ──────────────────────────────────
  anchorSlots: number[]; // Slot 1 only
  newArrivalsMax: number;
  // A "new arrival" is added since the user's last visit and no older than…
  newArrivalsMaxAgeDays: number;
  skippedSlots: number[]; // Slots 4 and 8
  wildcardMax: number;
  // Share of mid-feed slots reserved for penalized topics (probation) so they
  // keep collecting fresh evidence.
  probationFraction: number;

  // ── §5 Variety rules ─────────────────────────────────────────────────────
  maxConsecutiveCategory: number; // never 3+ from the same category
  maxConsecutiveMediaType: number; // never 3+ with the same dominant media type

  // ── §4 Thumbs-down global algorithm (Layer B) ────────────────────────────
  // Bayesian prior strength (impressions).
  dislikePriorK: number;
  // Disapproval dampener: dampener = max(floor, 1 / (1 + γ·max(0, rel−1))).
  dampenerGamma: number;
  dampenerFloor: number;
  // Vote recency decay: recency = 0.5 ^ (ageDays / halfLife).
  recencyHalfLifeDays: number;
  // Personal soft tag penalty decay + floor (a category never drops below
  // 0.3× its normal weight).
  affinityPenaltyHalfLifeDays: number;
  affinityPenaltyFloor: number;
  // Anchor (Slot 1) exclusion thresholds.
  anchorExcludeRelativeDislike: number;
  anchorExcludeMinImpressions: number;
  // Probation relaxes automatically when relativeDislike falls below this.
  probationRelaxRelativeDislike: number;
  // Editorial review queue thresholds.
  reviewQueueRelativeDislike: number;
  reviewQueueMinImpressions: number;

  // ── §4 Thumbs-down personal effect (Layer A) ─────────────────────────────
  // For this many served slots after a thumbs-down, topics sharing ≥N tags
  // with the downvoted topic are down-ranked.
  dampenSlots: number;
  dampenSharedTagThreshold: number;
  // Multiplier applied to the final score of dampened candidates.
  dampenFactor: number;

  // ── §6 Contextual tips ───────────────────────────────────────────────────
  tipMaxShown: number; // each tip at most this many times, ever
  tipMaxPerSession: number; // at most one tip per session

  // ── §4.1 Meaningful impressions ──────────────────────────────────────────
  // An impression counts toward the dislike rate only when the hook card was
  // visible for at least this long (fast flicks neither dilute nor inflate).
  meaningfulImpressionMinVisibleMs: number;
}

export const DEFAULT_FEED_CONFIG: FeedConfig = {
  resurfaceCooldownMs: 24 * 60 * 60 * 1000, // 24 hours
  resurfaceMaxAppearances: 2,

  introReturnDays: 14,

  anchorSlots: [1],
  newArrivalsMax: 2,
  newArrivalsMaxAgeDays: 14,
  skippedSlots: [4, 8],
  wildcardMax: 2,
  probationFraction: 0.05,

  maxConsecutiveCategory: 2,
  maxConsecutiveMediaType: 2,

  dislikePriorK: 30,
  dampenerGamma: 0.6,
  dampenerFloor: 0.25,
  recencyHalfLifeDays: 90,
  affinityPenaltyHalfLifeDays: 30,
  affinityPenaltyFloor: 0.3,
  anchorExcludeRelativeDislike: 2,
  anchorExcludeMinImpressions: 50,
  probationRelaxRelativeDislike: 1.5,
  reviewQueueRelativeDislike: 2.5,
  reviewQueueMinImpressions: 100,

  dampenSlots: 10,
  dampenSharedTagThreshold: 2,
  dampenFactor: 0.5,

  tipMaxShown: 2,
  tipMaxPerSession: 1,

  meaningfulImpressionMinVisibleMs: 1000,
};

let config: FeedConfig = { ...DEFAULT_FEED_CONFIG, anchorSlots: [...DEFAULT_FEED_CONFIG.anchorSlots], skippedSlots: [...DEFAULT_FEED_CONFIG.skippedSlots] };

/** Override any subset of the feed config at runtime. */
export function configureFeed(overrides: Partial<FeedConfig>): void {
  config = {
    ...config,
    ...overrides,
    anchorSlots: overrides.anchorSlots ? [...overrides.anchorSlots] : config.anchorSlots,
    skippedSlots: overrides.skippedSlots ? [...overrides.skippedSlots] : config.skippedSlots,
  };
}

/** Reset to defaults (used by tests). */
export function resetFeedConfig(): void {
  config = {
    ...DEFAULT_FEED_CONFIG,
    anchorSlots: [...DEFAULT_FEED_CONFIG.anchorSlots],
    skippedSlots: [...DEFAULT_FEED_CONFIG.skippedSlots],
  };
}

/**
 * Read `FEED_*` environment variables (only overrides when the var is present
 * and parses). Examples:
 *   FEED_RESURFACE_COOLDOWN_MS, FEED_INTRO_RETURN_DAYS, FEED_DAMPENER_GAMMA,
 *   FEED_DISLIKE_PRIOR_K, FEED_ANCHOR_SLOTS="1", FEED_SKIPPED_SLOTS="4,8"
 */
export function applyFeedEnvOverrides(): void {
  const env = process.env;
  const overrides: Partial<FeedConfig> = {};

  const num = (key: string): number | undefined => {
    const raw = env[key];
    if (raw === undefined || raw === '') return undefined;
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
  };
  const intList = (key: string): number[] | undefined => {
    const raw = env[key];
    if (raw === undefined || raw === '') return undefined;
    const list = raw.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));
    return list.length > 0 ? list : undefined;
  };

  const resurfaceCooldownMs = num('FEED_RESURFACE_COOLDOWN_MS');
  if (resurfaceCooldownMs !== undefined) overrides.resurfaceCooldownMs = resurfaceCooldownMs;
  const resurfaceMaxAppearances = num('FEED_RESURFACE_MAX_APPEARANCES');
  if (resurfaceMaxAppearances !== undefined) overrides.resurfaceMaxAppearances = resurfaceMaxAppearances;
  const introReturnDays = num('FEED_INTRO_RETURN_DAYS');
  if (introReturnDays !== undefined) overrides.introReturnDays = introReturnDays;

  const anchorSlots = intList('FEED_ANCHOR_SLOTS');
  if (anchorSlots) overrides.anchorSlots = anchorSlots;
  const skippedSlots = intList('FEED_SKIPPED_SLOTS');
  if (skippedSlots) overrides.skippedSlots = skippedSlots;
  const newArrivalsMax = num('FEED_NEW_ARRIVALS_MAX');
  if (newArrivalsMax !== undefined) overrides.newArrivalsMax = newArrivalsMax;
  const newArrivalsMaxAgeDays = num('FEED_NEW_ARRIVALS_MAX_AGE_DAYS');
  if (newArrivalsMaxAgeDays !== undefined) overrides.newArrivalsMaxAgeDays = newArrivalsMaxAgeDays;
  const wildcardMax = num('FEED_WILDCARD_MAX');
  if (wildcardMax !== undefined) overrides.wildcardMax = wildcardMax;
  const probationFraction = num('FEED_PROBATION_FRACTION');
  if (probationFraction !== undefined) overrides.probationFraction = probationFraction;

  const maxConsecutiveCategory = num('FEED_MAX_CONSECUTIVE_CATEGORY');
  if (maxConsecutiveCategory !== undefined) overrides.maxConsecutiveCategory = maxConsecutiveCategory;
  const maxConsecutiveMediaType = num('FEED_MAX_CONSECUTIVE_MEDIA_TYPE');
  if (maxConsecutiveMediaType !== undefined) overrides.maxConsecutiveMediaType = maxConsecutiveMediaType;

  const dislikePriorK = num('FEED_DISLIKE_PRIOR_K');
  if (dislikePriorK !== undefined) overrides.dislikePriorK = dislikePriorK;
  const dampenerGamma = num('FEED_DAMPENER_GAMMA');
  if (dampenerGamma !== undefined) overrides.dampenerGamma = dampenerGamma;
  const dampenerFloor = num('FEED_DAMPENER_FLOOR');
  if (dampenerFloor !== undefined) overrides.dampenerFloor = dampenerFloor;
  const recencyHalfLifeDays = num('FEED_RECENCY_HALF_LIFE_DAYS');
  if (recencyHalfLifeDays !== undefined) overrides.recencyHalfLifeDays = recencyHalfLifeDays;
  const affinityPenaltyHalfLifeDays = num('FEED_AFFINITY_PENALTY_HALF_LIFE_DAYS');
  if (affinityPenaltyHalfLifeDays !== undefined) overrides.affinityPenaltyHalfLifeDays = affinityPenaltyHalfLifeDays;
  const affinityPenaltyFloor = num('FEED_AFFINITY_PENALTY_FLOOR');
  if (affinityPenaltyFloor !== undefined) overrides.affinityPenaltyFloor = affinityPenaltyFloor;
  const anchorExcludeRelativeDislike = num('FEED_ANCHOR_EXCLUDE_RELATIVE_DISLIKE');
  if (anchorExcludeRelativeDislike !== undefined) overrides.anchorExcludeRelativeDislike = anchorExcludeRelativeDislike;
  const anchorExcludeMinImpressions = num('FEED_ANCHOR_EXCLUDE_MIN_IMPRESSIONS');
  if (anchorExcludeMinImpressions !== undefined) overrides.anchorExcludeMinImpressions = anchorExcludeMinImpressions;
  const probationRelaxRelativeDislike = num('FEED_PROBATION_RELAX_RELATIVE_DISLIKE');
  if (probationRelaxRelativeDislike !== undefined) overrides.probationRelaxRelativeDislike = probationRelaxRelativeDislike;
  const reviewQueueRelativeDislike = num('FEED_REVIEW_QUEUE_RELATIVE_DISLIKE');
  if (reviewQueueRelativeDislike !== undefined) overrides.reviewQueueRelativeDislike = reviewQueueRelativeDislike;
  const reviewQueueMinImpressions = num('FEED_REVIEW_QUEUE_MIN_IMPRESSIONS');
  if (reviewQueueMinImpressions !== undefined) overrides.reviewQueueMinImpressions = reviewQueueMinImpressions;

  const dampenSlots = num('FEED_DAMPEN_SLOTS');
  if (dampenSlots !== undefined) overrides.dampenSlots = dampenSlots;
  const dampenSharedTagThreshold = num('FEED_DAMPEN_SHARED_TAG_THRESHOLD');
  if (dampenSharedTagThreshold !== undefined) overrides.dampenSharedTagThreshold = dampenSharedTagThreshold;
  const dampenFactor = num('FEED_DAMPEN_FACTOR');
  if (dampenFactor !== undefined) overrides.dampenFactor = dampenFactor;

  const tipMaxShown = num('FEED_TIP_MAX_SHOWN');
  if (tipMaxShown !== undefined) overrides.tipMaxShown = tipMaxShown;
  const tipMaxPerSession = num('FEED_TIP_MAX_PER_SESSION');
  if (tipMaxPerSession !== undefined) overrides.tipMaxPerSession = tipMaxPerSession;

  const meaningfulImpressionMinVisibleMs = num('FEED_MEANINGFUL_IMPRESSION_MIN_VISIBLE_MS');
  if (meaningfulImpressionMinVisibleMs !== undefined) overrides.meaningfulImpressionMinVisibleMs = meaningfulImpressionMinVisibleMs;

  if (Object.keys(overrides).length > 0) configureFeed(overrides);
}

export function getFeedConfig(): FeedConfig {
  return config;
}
