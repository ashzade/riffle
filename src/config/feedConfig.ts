/**
 * Centralized configuration for feed cadence, resurfacing, thumbs-down
 * calibration, pool composition, and feature flags.
 *
 * Every threshold is exported as a named constant and tunable at runtime
 * (via `configureFeedConfig` or server environment variables) without code changes.
 */

// ---------------------------------------------------------------------------
// Section 1: Skipped Topic Resurfacing
// ---------------------------------------------------------------------------
export const RESURFACE_COOLDOWN_HOURS = 24;
export const RESURFACE_COOLDOWN_MS = RESURFACE_COOLDOWN_HOURS * 60 * 60 * 1000;
export const MAX_RESURFACE_COUNT = 2;
export const SKIPPED_MAX_LAST_INDEX = 1;

// ---------------------------------------------------------------------------
// Section 2: Intro Return Interval
// ---------------------------------------------------------------------------
export const INTRO_RETURN_DAYS = 14;
export const INTRO_RETURN_MS = INTRO_RETURN_DAYS * 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Plan Decision 4: Fresh Warm-Start Cache
// ---------------------------------------------------------------------------
export const FRESH_CACHE_MAX_ITEMS = 16;
export const FRESH_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const WARM_START_TOPIC_COUNT = 4;

// ---------------------------------------------------------------------------
// Section 4: Improved Thumbs-Down Algorithm (Layers A & B)
// ---------------------------------------------------------------------------
// Layer A — Personal
export const TAG_PENALTY_AMOUNT = 0.35;
export const TAG_PENALTY_HALF_LIFE_DAYS = 30;
export const TAG_AFFINITY_FLOOR_RATIO = 0.3;
export const SESSION_DAMPEN_SLOTS = 10;
export const SESSION_DAMPEN_SHARED_TAGS_MIN = 2;
export const SESSION_DAMPEN_MULTIPLIER = 0.5;

// Layer B — Global
export const MEANINGFUL_IMPRESSION_MIN_MS = 1000;
export const VOTER_RELIABILITY_OVER_RATIO = 2;
export const FIT_FACTOR_NORMAL = 1.0;
export const FIT_FACTOR_LOW_AFFINITY = 0.5;
export const FIT_FACTOR_PROMPT_NOT_FOR_ME = 0.25;
export const FIT_FACTOR_PROMPT_LOW_QUALITY = 1.0;
export const VOTE_RECENCY_HALF_LIFE_DAYS = 90;
export const BAYESIAN_PRIOR_STRENGTH_K = 30;
export const CATALOG_BASELINE_MU_FLOOR = 0.02;
export const DISAPPROVAL_GAMMA = 0.6;
export const DAMPENER_FLOOR = 0.25;
export const ANCHOR_EXCLUSION_RELATIVE_DISLIKE = 2.0;
export const ANCHOR_EXCLUSION_MIN_IMPRESSIONS = 50;
export const PROBATION_SLOT_FRACTION = 0.05;
export const PROBATION_RECOVERY_RELATIVE_DISLIKE = 1.5;
export const REVIEW_QUEUE_RELATIVE_DISLIKE = 2.5;
export const REVIEW_QUEUE_MIN_IMPRESSIONS = 100;

// ---------------------------------------------------------------------------
// Section 5: Freshness Pools & Variety Rules
// ---------------------------------------------------------------------------
export const DEFAULT_BATCH_SIZE = 10;
export const POOL_ANCHOR_COUNT = 1;
export const POOL_NEW_ARRIVALS_MAX = 2;
export const NEW_ARRIVAL_MAX_AGE_DAYS = 14;
export const NEW_ARRIVAL_MAX_AGE_MS = NEW_ARRIVAL_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
export const POOL_SKIPPED_MAX = 2;
export const SKIPPED_SLOT_POSITIONS = [3, 7] as const; // 0-indexed Slots 4 and 8
export const POOL_WILDCARD_MAX = 2;
export const MAX_CONSECUTIVE_SAME_CATEGORY = 1; // adjacent topics must be from different categories
export const MAX_CONSECUTIVE_SAME_MEDIA_TYPE = 2; // avoid 3+ consecutive
export const FEED_VIDEO_QUOTA = 1; // min video topics per batch (0 disables)
export const CATALOGUE_SATURATION_THRESHOLD = 0.75;
export const LONG_DWELL_AFFINITY_MS = 15_000;
export const QUICK_SKIP_MAX_MS = 2_000;
export const QUICK_SKIP_CATEGORY_THRESHOLD = 3;
export const QUICK_SKIP_PENALTY_PER_EXTRA = 0.15;
export const QUICK_SKIP_PENALTY_CAP = 0.6;
export const TOPIC_ONBOARDING_BOOST_MULTIPLIER = 1.5;
export const RESURFACE_MIN_SAMPLE_VIEWS = 30;
export const RESURFACE_GO_DEEPER_LAG_RATIO = 0.8;

// ---------------------------------------------------------------------------
// Unified Internal Ranking Engine (0–100 scale, never exposed in UI)
// ---------------------------------------------------------------------------
export const RANK_PERSONALIZATION_RAMP_K = 12;
export const RANK_TREND_BASE_WEIGHT = 0.75;
export const RANK_TREND_BONUS_CAP = 0.25;
export const RANK_CATEGORY_TEMPERATURE = 30;
export const RANK_CATEGORY_MAX_PER_BATCH = 3;
export const RANK_FIRST_SESSION_DIVERSITY_SLOTS = 6;
export const RANK_SUBCATEGORY_SHRINKAGE_MIN = 3;
export const RANK_SUBCATEGORY_TOP_K = 5;
export const RANK_NEW_VISITOR_TREND_WEIGHT = 0.55;
export const RANK_NEW_VISITOR_QUALITY_WEIGHT = 0.35;
export const RANK_NEW_VISITOR_VISUAL_WEIGHT = 0.1;
export const RANK_REPEAT_VISITOR_TREND_WEIGHT = 0.25;
export const RANK_REPEAT_VISITOR_QUALITY_WEIGHT = 0.35;
export const RANK_REPEAT_VISITOR_PERSONAL_WEIGHT = 0.4;

// ---------------------------------------------------------------------------
// Section 7: Help Gesture
// ---------------------------------------------------------------------------
export const HELP_SWIPE_MIN_DX = 45;
export const HELP_SWIPE_DOMINANCE_RATIO = 1.4;

// ---------------------------------------------------------------------------
// Feature Flags (Section 6 Rollout + Section 4 Optional Prompt)
// ---------------------------------------------------------------------------
export interface FeedFeatureFlags {
  /** Rollout 1: first-visit-only intro cadence (ADR-0006) + Slide-0 swipe-right help overlay */
  introCadenceAndHelpGesture: boolean;
  /** Rollout 2: Local fresh-feed warm-start cache */
  freshFeedCache: boolean;
  /** Rollout 3: 5-pool blending, variety rules, and 24-hour resurfacing */
  poolsVarietyAndResurfacing: boolean;
  /** Rollout 4: Compute new Layers A & B thumbs-down algorithm */
  newThumbsDownAlgorithm: boolean;
  /** Rollout 4b: When true, compute & log new thumbs-down scores without altering ranking */
  thumbsDownShadowMode: boolean;
  /** Optional (default off): Post-thumbs-down "Not for me" vs "Inaccurate or low quality" prompt */
  optionalDislikeReasonPrompt: boolean;
  /** ADR-0013 topic-selection personalization (FF_TOPIC_ONBOARDING, plan §8):
   * client topic-prefs store + filtered-feed wiring. Client default OFF — flag
   * off means zero behavior change; e12s04/rollout flips it on via the server's
   * FF_* env vars (GET /api/flags serves the whole flags object). */
  topicOnboarding: boolean;
  /** Experiment flag (default off, FF_TOPIC_ONBOARDING_SOFT_BOOST): apply
   * active topicFilter picks as a score boost instead of a strict filter so
   * narrow selections never exhaust the feed. */
  topicOnboardingSoftBoost: boolean;
  /** Default ON (ADR-0017): Evergreen intrinsic-prior + Bayesian DCR ranking
   * (FF_EVERGREEN_DCR_RANKING). Replaces news-style recency decay and seeds
   * cold-start topics from intrinsic media/deck quality while prioritizing the
   * 5 DCR conversion events. Set FF_EVERGREEN_DCR_RANKING=false to force the
   * legacy path. */
  evergreenDcrRanking: boolean;
  /** Opt-in (default off): Daily-cached Wikimedia Topviews theme boost
   * (FF_WIKIMEDIA_TREND_BOOST). Gently boosts up to 1–2 matching evergreen
   * topics per batch without turning the feed into breaking news. */
  wikimediaTrendBoost: boolean;
  /** Default ON (FF_WIKIMEDIA_LIVE_BOOST): live Wikimedia recentchange edit-activity boost, combined cap 2.0x with trend. */
  wikimediaLiveBoost: boolean;
  /** Opt-in, default off (FF_FIRST_SESSION_CURATION): legacy standalone
   * first-session curated opening batch. Superseded by the unified ranker's
   * absorbed s=0 rules (video-first Slot 0 + 6-card group diversity). */
  firstSessionCuration: boolean;
  /** Unified 0–100 internal ranking engine (FF_UNIFIED_RANKING): base+bonus
   * multi-source trend score, subcategory affinity, hierarchical rollups,
   * softmax τ=30 category frequency allocation, and ranked catalog ordering. */
  unifiedRanking: boolean;
  /** Shadow logging toggle (FF_UNIFIED_RANKING_SHADOW_MODE): when true,
   * computes & logs unified 0–100 scores to the server audit trail without
   * altering live feed ordering. */
  unifiedRankingShadowMode: boolean;
}

export interface FeedConfig {
  resurfaceCooldownMs: number;
  maxResurfaceCount: number;
  skippedMaxLastIndex: number;
  introReturnDays: number;
  introReturnMs: number;
  freshCacheMaxItems: number;
  freshCacheTtlMs: number;
  warmStartTopicCount: number;
  tagPenaltyAmount: number;
  tagPenaltyHalfLifeDays: number;
  tagAffinityFloorRatio: number;
  sessionDampenSlots: number;
  sessionDampenSharedTagsMin: number;
  sessionDampenMultiplier: number;
  meaningfulImpressionMinMs: number;
  voterReliabilityOverRatio: number;
  fitFactorNormal: number;
  fitFactorLowAffinity: number;
  fitFactorPromptNotForMe: number;
  fitFactorPromptLowQuality: number;
  voteRecencyHalfLifeDays: number;
  bayesianPriorStrengthK: number;
  catalogBaselineMuFloor: number;
  disapprovalGamma: number;
  dampenerFloor: number;
  anchorExclusionRelativeDislike: number;
  anchorExclusionMinImpressions: number;
  probationSlotFraction: number;
  probationRecoveryRelativeDislike: number;
  reviewQueueRelativeDislike: number;
  reviewQueueMinImpressions: number;
  defaultBatchSize: number;
  poolAnchorCount: number;
  poolNewArrivalsMax: number;
  newArrivalMaxAgeMs: number;
  poolSkippedMax: number;
  skippedSlotPositions: readonly number[];
  poolWildcardMax: number;
  maxConsecutiveSameCategory: number;
  maxConsecutiveSameMediaType: number;
  videoQuotaPerBatch: number;
  catalogueSaturationThreshold: number;
  longDwellAffinityMs: number;
  quickSkipMaxMs: number;
  quickSkipCategoryThreshold: number;
  quickSkipPenaltyPerExtra: number;
  quickSkipPenaltyCap: number;
  topicOnboardingBoostMultiplier: number;
  resurfaceMinSampleViews: number;
  resurfaceGoDeeperLagRatio: number;
  helpSwipeMinDx: number;
  helpSwipeDominanceRatio: number;
  rankPersonalizationRampK: number;
  rankTrendBaseWeight: number;
  rankTrendBonusCap: number;
  rankCategoryTemperature: number;
  rankCategoryMaxPerBatch: number;
  rankFirstSessionDiversitySlots: number;
  rankSubcategoryShrinkageMin: number;
  rankSubcategoryTopK: number;
  rankNewVisitorTrendWeight: number;
  rankNewVisitorQualityWeight: number;
  rankNewVisitorVisualWeight: number;
  rankRepeatVisitorTrendWeight: number;
  rankRepeatVisitorQualityWeight: number;
  rankRepeatVisitorPersonalWeight: number;
  flags: FeedFeatureFlags;
}

export const DEFAULT_FEED_CONFIG: FeedConfig = {
  resurfaceCooldownMs: RESURFACE_COOLDOWN_MS,
  maxResurfaceCount: MAX_RESURFACE_COUNT,
  skippedMaxLastIndex: SKIPPED_MAX_LAST_INDEX,
  introReturnDays: INTRO_RETURN_DAYS,
  introReturnMs: INTRO_RETURN_MS,
  freshCacheMaxItems: FRESH_CACHE_MAX_ITEMS,
  freshCacheTtlMs: FRESH_CACHE_TTL_MS,
  warmStartTopicCount: WARM_START_TOPIC_COUNT,
  tagPenaltyAmount: TAG_PENALTY_AMOUNT,
  tagPenaltyHalfLifeDays: TAG_PENALTY_HALF_LIFE_DAYS,
  tagAffinityFloorRatio: TAG_AFFINITY_FLOOR_RATIO,
  sessionDampenSlots: SESSION_DAMPEN_SLOTS,
  sessionDampenSharedTagsMin: SESSION_DAMPEN_SHARED_TAGS_MIN,
  sessionDampenMultiplier: SESSION_DAMPEN_MULTIPLIER,
  meaningfulImpressionMinMs: MEANINGFUL_IMPRESSION_MIN_MS,
  voterReliabilityOverRatio: VOTER_RELIABILITY_OVER_RATIO,
  fitFactorNormal: FIT_FACTOR_NORMAL,
  fitFactorLowAffinity: FIT_FACTOR_LOW_AFFINITY,
  fitFactorPromptNotForMe: FIT_FACTOR_PROMPT_NOT_FOR_ME,
  fitFactorPromptLowQuality: FIT_FACTOR_PROMPT_LOW_QUALITY,
  voteRecencyHalfLifeDays: VOTE_RECENCY_HALF_LIFE_DAYS,
  bayesianPriorStrengthK: BAYESIAN_PRIOR_STRENGTH_K,
  catalogBaselineMuFloor: CATALOG_BASELINE_MU_FLOOR,
  disapprovalGamma: DISAPPROVAL_GAMMA,
  dampenerFloor: DAMPENER_FLOOR,
  anchorExclusionRelativeDislike: ANCHOR_EXCLUSION_RELATIVE_DISLIKE,
  anchorExclusionMinImpressions: ANCHOR_EXCLUSION_MIN_IMPRESSIONS,
  probationSlotFraction: PROBATION_SLOT_FRACTION,
  probationRecoveryRelativeDislike: PROBATION_RECOVERY_RELATIVE_DISLIKE,
  reviewQueueRelativeDislike: REVIEW_QUEUE_RELATIVE_DISLIKE,
  reviewQueueMinImpressions: REVIEW_QUEUE_MIN_IMPRESSIONS,
  defaultBatchSize: DEFAULT_BATCH_SIZE,
  poolAnchorCount: POOL_ANCHOR_COUNT,
  poolNewArrivalsMax: POOL_NEW_ARRIVALS_MAX,
  newArrivalMaxAgeMs: NEW_ARRIVAL_MAX_AGE_MS,
  poolSkippedMax: POOL_SKIPPED_MAX,
  skippedSlotPositions: SKIPPED_SLOT_POSITIONS,
  poolWildcardMax: POOL_WILDCARD_MAX,
  maxConsecutiveSameCategory: MAX_CONSECUTIVE_SAME_CATEGORY,
  maxConsecutiveSameMediaType: MAX_CONSECUTIVE_SAME_MEDIA_TYPE,
  videoQuotaPerBatch: FEED_VIDEO_QUOTA,
  catalogueSaturationThreshold: CATALOGUE_SATURATION_THRESHOLD,
  longDwellAffinityMs: LONG_DWELL_AFFINITY_MS,
  quickSkipMaxMs: QUICK_SKIP_MAX_MS,
  quickSkipCategoryThreshold: QUICK_SKIP_CATEGORY_THRESHOLD,
  quickSkipPenaltyPerExtra: QUICK_SKIP_PENALTY_PER_EXTRA,
  quickSkipPenaltyCap: QUICK_SKIP_PENALTY_CAP,
  topicOnboardingBoostMultiplier: TOPIC_ONBOARDING_BOOST_MULTIPLIER,
  resurfaceMinSampleViews: RESURFACE_MIN_SAMPLE_VIEWS,
  resurfaceGoDeeperLagRatio: RESURFACE_GO_DEEPER_LAG_RATIO,
  helpSwipeMinDx: HELP_SWIPE_MIN_DX,
  helpSwipeDominanceRatio: HELP_SWIPE_DOMINANCE_RATIO,
  rankPersonalizationRampK: RANK_PERSONALIZATION_RAMP_K,
  rankTrendBaseWeight: RANK_TREND_BASE_WEIGHT,
  rankTrendBonusCap: RANK_TREND_BONUS_CAP,
  rankCategoryTemperature: RANK_CATEGORY_TEMPERATURE,
  rankCategoryMaxPerBatch: RANK_CATEGORY_MAX_PER_BATCH,
  rankFirstSessionDiversitySlots: RANK_FIRST_SESSION_DIVERSITY_SLOTS,
  rankSubcategoryShrinkageMin: RANK_SUBCATEGORY_SHRINKAGE_MIN,
  rankSubcategoryTopK: RANK_SUBCATEGORY_TOP_K,
  rankNewVisitorTrendWeight: RANK_NEW_VISITOR_TREND_WEIGHT,
  rankNewVisitorQualityWeight: RANK_NEW_VISITOR_QUALITY_WEIGHT,
  rankNewVisitorVisualWeight: RANK_NEW_VISITOR_VISUAL_WEIGHT,
  rankRepeatVisitorTrendWeight: RANK_REPEAT_VISITOR_TREND_WEIGHT,
  rankRepeatVisitorQualityWeight: RANK_REPEAT_VISITOR_QUALITY_WEIGHT,
  rankRepeatVisitorPersonalWeight: RANK_REPEAT_VISITOR_PERSONAL_WEIGHT,
  // Rollout flags (docs/feed-improvements.md §6 + Riffle V1 audit, Decision 2):
  // the validated V1 rollouts ship ON by default. The server can still
  // override them via FF_* env vars (applyFeedConfigEnvOverrides) and serves
  // its state to the client at GET /api/flags, which the client applies at
  // boot. The first-visit IntroCard is preserved by introCadenceAndHelpGesture.
  flags: {
    introCadenceAndHelpGesture: true,
    freshFeedCache: true,
    // V1 (docs/v2/phase_3): the 5-pool ranking (variety rules + resurfacing)
    // and the down-weighted thumbs-down algorithm ship ON by default.
    poolsVarietyAndResurfacing: true,
    newThumbsDownAlgorithm: true,
    thumbsDownShadowMode: false,
    optionalDislikeReasonPrompt: false,
    // ADR-0013: client topic-prefs + filtered-feed wiring. OFF by default —
    // flag off means zero behavior change (plan §8); the server's
    // FF_TOPIC_ONBOARDING env var governs the rollout.
    topicOnboarding: false,
    topicOnboardingSoftBoost: false,
    // ADR-0017: evergreen DCR ranking is the default scorer; the legacy path
    // stays reachable via FF_EVERGREEN_DCR_RANKING=false.
    evergreenDcrRanking: true,
    // 8-day Wikimedia Topviews spike boost: ON by default (FF_WIKIMEDIA_TREND_BOOST=false to disable).
    wikimediaTrendBoost: true,
    wikimediaLiveBoost: true,
    firstSessionCuration: false,
    // Unified 0–100 internal ranking engine: ON by default (FF_UNIFIED_RANKING=false
    // rolls back immediately; FF_UNIFIED_RANKING_SHADOW_MODE=true logs only).
    unifiedRanking: true,
    unifiedRankingShadowMode: false,
  },
};

let activeConfig: FeedConfig = cloneConfig(DEFAULT_FEED_CONFIG);

function cloneConfig(cfg: FeedConfig): FeedConfig {
  return {
    ...cfg,
    skippedSlotPositions: [...cfg.skippedSlotPositions],
    flags: { ...cfg.flags },
  };
}

export function getFeedConfig(): FeedConfig {
  return activeConfig;
}

export function configureFeedConfig(
  overrides: Partial<Omit<FeedConfig, 'flags'>> & { flags?: Partial<FeedFeatureFlags> }
): FeedConfig {
  activeConfig = {
    ...activeConfig,
    ...overrides,
    skippedSlotPositions: overrides.skippedSlotPositions
      ? [...overrides.skippedSlotPositions]
      : activeConfig.skippedSlotPositions,
    flags: {
      ...activeConfig.flags,
      ...(overrides.flags || {}),
    },
  };
  return activeConfig;
}

export function resetFeedConfig(): FeedConfig {
  activeConfig = cloneConfig(DEFAULT_FEED_CONFIG);
  return activeConfig;
}

function parseBoolEnv(val: string | undefined): boolean | undefined {
  if (val === undefined) return undefined;
  const norm = val.trim().toLowerCase();
  if (norm === 'true' || norm === '1' || norm === 'yes') return true;
  if (norm === 'false' || norm === '0' || norm === 'no') return false;
  return undefined;
}

function parseNumEnv(val: string | undefined): number | undefined {
  if (val === undefined || val === '') return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Applies environment variable overrides on the server at startup so thresholds
 * and rollout flags can be tuned without code changes.
 */
export function applyFeedConfigEnvOverrides(env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}): void {
  const numOverrides: Partial<FeedConfig> = {};
  const flagOverrides: Partial<FeedFeatureFlags> = {};

  const resurfaceHours = parseNumEnv(env.RIFFLE_RESURFACE_COOLDOWN_HOURS);
  if (resurfaceHours !== undefined && resurfaceHours >= 0) {
    numOverrides.resurfaceCooldownMs = resurfaceHours * 60 * 60 * 1000;
  }
  const introDays = parseNumEnv(env.RIFFLE_INTRO_RETURN_DAYS);
  if (introDays !== undefined && introDays >= 0) {
    numOverrides.introReturnDays = introDays;
    numOverrides.introReturnMs = introDays * 24 * 60 * 60 * 1000;
  }
  const k = parseNumEnv(env.RIFFLE_BAYESIAN_K);
  if (k !== undefined && k >= 0) numOverrides.bayesianPriorStrengthK = k;
  const gamma = parseNumEnv(env.RIFFLE_DISAPPROVAL_GAMMA);
  if (gamma !== undefined && gamma >= 0) numOverrides.disapprovalGamma = gamma;
  const floor = parseNumEnv(env.RIFFLE_DAMPENER_FLOOR);
  if (floor !== undefined && floor > 0 && floor <= 1) numOverrides.dampenerFloor = floor;
  const videoQuota = parseNumEnv(env.FEED_VIDEO_QUOTA);
  if (videoQuota !== undefined && videoQuota >= 0) numOverrides.videoQuotaPerBatch = Math.round(videoQuota);
  const skippedMax = parseNumEnv(env.RIFFLE_POOL_SKIPPED_MAX);
  if (skippedMax !== undefined && skippedMax >= 0) numOverrides.poolSkippedMax = Math.round(skippedMax);
  const boostMult = parseNumEnv(env.RANK_TOPIC_ONBOARDING_BOOST_MULTIPLIER);
  if (boostMult !== undefined && boostMult >= 1) numOverrides.topicOnboardingBoostMultiplier = boostMult;

  const ffIntro = parseBoolEnv(env.FF_INTRO_CADENCE);
  if (ffIntro !== undefined) flagOverrides.introCadenceAndHelpGesture = ffIntro;
  const ffCache = parseBoolEnv(env.FF_FRESH_FEED_CACHE);
  if (ffCache !== undefined) flagOverrides.freshFeedCache = ffCache;
  const ffPools = parseBoolEnv(env.FF_POOLS_VARIETY_RESURFACING);
  if (ffPools !== undefined) flagOverrides.poolsVarietyAndResurfacing = ffPools;
  const ffTD = parseBoolEnv(env.FF_NEW_THUMBS_DOWN);
  if (ffTD !== undefined) flagOverrides.newThumbsDownAlgorithm = ffTD;
  const ffShadow = parseBoolEnv(env.FF_THUMBS_DOWN_SHADOW_MODE);
  if (ffShadow !== undefined) flagOverrides.thumbsDownShadowMode = ffShadow;
  const ffPrompt = parseBoolEnv(env.FF_DISLIKE_REASON_PROMPT);
  if (ffPrompt !== undefined) flagOverrides.optionalDislikeReasonPrompt = ffPrompt;
  const ffTopicOnboarding = parseBoolEnv(env.FF_TOPIC_ONBOARDING);
  if (ffTopicOnboarding !== undefined) flagOverrides.topicOnboarding = ffTopicOnboarding;
  const ffTopicSoftBoost = parseBoolEnv(env.FF_TOPIC_ONBOARDING_SOFT_BOOST);
  if (ffTopicSoftBoost !== undefined) flagOverrides.topicOnboardingSoftBoost = ffTopicSoftBoost;
  const ffEvergreenDcr = parseBoolEnv(env.FF_EVERGREEN_DCR_RANKING);
  if (ffEvergreenDcr !== undefined) flagOverrides.evergreenDcrRanking = ffEvergreenDcr;
  const ffTrendBoost = parseBoolEnv(env.FF_WIKIMEDIA_TREND_BOOST);
  if (ffTrendBoost !== undefined) flagOverrides.wikimediaTrendBoost = ffTrendBoost;
  const ffLiveBoost = parseBoolEnv(env.FF_WIKIMEDIA_LIVE_BOOST);
  if (ffLiveBoost !== undefined) flagOverrides.wikimediaLiveBoost = ffLiveBoost;
  const ffFirstSession = parseBoolEnv(env.FF_FIRST_SESSION_CURATION);
  if (ffFirstSession !== undefined) flagOverrides.firstSessionCuration = ffFirstSession;
  const ffUnifiedRanking = parseBoolEnv(env.FF_UNIFIED_RANKING);
  if (ffUnifiedRanking !== undefined) flagOverrides.unifiedRanking = ffUnifiedRanking;
  const ffUnifiedShadow = parseBoolEnv(env.FF_UNIFIED_RANKING_SHADOW_MODE);
  if (ffUnifiedShadow !== undefined) flagOverrides.unifiedRankingShadowMode = ffUnifiedShadow;

  const rampK = parseNumEnv(env.RANK_PERSONALIZATION_RAMP_K);
  if (rampK !== undefined && rampK >= 1) numOverrides.rankPersonalizationRampK = rampK;
  const trendBaseW = parseNumEnv(env.RANK_TREND_BASE_WEIGHT);
  if (trendBaseW !== undefined && trendBaseW >= 0 && trendBaseW <= 1) {
    numOverrides.rankTrendBaseWeight = trendBaseW;
  }
  const trendBonusCap = parseNumEnv(env.RANK_TREND_BONUS_CAP);
  if (trendBonusCap !== undefined && trendBonusCap >= 0 && trendBonusCap <= 1) {
    numOverrides.rankTrendBonusCap = trendBonusCap;
  }
  const catTemp = parseNumEnv(env.RANK_CATEGORY_TEMPERATURE);
  if (catTemp !== undefined && catTemp > 0) numOverrides.rankCategoryTemperature = catTemp;
  const catMax = parseNumEnv(env.RANK_CATEGORY_MAX_PER_BATCH);
  if (catMax !== undefined && catMax >= 1) {
    numOverrides.rankCategoryMaxPerBatch = Math.round(catMax);
  }
  const firstDiv = parseNumEnv(env.RANK_FIRST_SESSION_DIVERSITY_SLOTS);
  if (firstDiv !== undefined && firstDiv >= 0) {
    numOverrides.rankFirstSessionDiversitySlots = Math.round(firstDiv);
  }

  configureFeedConfig({ ...numOverrides, flags: flagOverrides });
}
