import { CardMetricRecord, QualityWeights, UserSignalRecord } from './types.js';

/**
 * Ranking configuration (docs/riffle-improvements.md §2).
 *
 * Every knob is overridable at runtime via `configureRanking()` and via
 * environment variables (read in `applyEnvOverrides()`), so product can tune
 * the blend without a code change. Sensible defaults are chosen per the
 * brief's guidance and flagged for product review:
 *
 *  - `weights`: deliberate actions (go-deeper, saves, explicit feedback) are
 *    weighted with active reading dwell (V1, docs/v2/phase_3 task 1). Dwell
 *    is calibrated (hook_viewed_3s + clamped active read time) — idle time
 *    never scores. External source clicks carry a small positive weight
 *    (ADR-0003), but remain excluded from DCR.
 *  - `personalizationStrength` (α): how hard personal relevance re-ranks the
 *    global quality prior. Ramps with the user's signal count (see below) so
 *    new users get a pure global feed (no filter bubble).
 *  - `coldStart*`: a guaranteed exposure budget for new topics so they can be
 *    evaluated without being buried (brief: "cold-start strategy").
 */
export interface RankingConfig {
  weights: QualityWeights;
  // α ∈ [0,1]: max personalization strength once the user has enough signals.
  personalizationStrength: number;
  // Signal count at which personalization reaches full strength (α_eff = α).
  personalizationK: number;
  // A card is "cold" while its impression count is below this.
  coldStartThreshold: number;
  // Fraction of each feed reserved for cold-start cards.
  coldStartFraction: number;
  // Fraction of each personalized feed reserved for out-of-interest Wildcard topics (§1.3).
  explorationFraction: number;
  // Freshness decay: finalQuality = quality / (daysSinceAdded + 1)^exponent.
  decayExponent: number;
  // Gentle decay exponent used when FF_EVERGREEN_DCR_RANKING is enabled.
  evergreenDecayExponent: number;
  // Pseudo-impression weight K for the intrinsic editorial prior in evergreen DCR scoring.
  evergreenPriorStrength: number;
  // Fallback catalog-average empirical DCR baseline used to scale the intrinsic prior
  // when the metrics store does not yet have enough rated cards/impressions.
  evergreenPriorBaseline: number;
  // Pseudo-impression weight K for catalog-average empirical-Bayes smoothing on the legacy path.
  legacyPriorStrength: number;
  // DCR-first weights (excludes external sourceClicks; dwell is a soft tie-breaker).
  evergreenWeights: {
    completion: number;
    goDeeper: number;
    saves: number;
    shares: number;
    positiveFeedback: number;
    dwell: number;
  };
  // Relevance blend: relevance = categoryWeight·categoryAffinity +
  // relatedWeight·relatedOverlap (both normalized to [0,1]).
  relevance: { categoryWeight: number; relatedWeight: number };
  // Minimum personal relevance for the "because you explored similar topics"
  // reason to be shown (docs/riffle-improvements.md §1.2). Below this the
  // match is too weak to claim honestly.
  personalReasonThreshold: number;
  // Anti-gaming (docs/riffle-improvements.md §2).
  antiGaming: {
    // One-shot events (completion/save/share/feedback) are ignored if repeated
    // within this window for the same (device, card).
    dedupWindowMs: number;
    // Per-calendar-day caps per (device, card). Beyond the cap the event is
    // dropped so a single device cannot inflate a card's quality.
    maxPerDay: {
      completion: number;
      goDeeper: number;
      save: number;
      share: number;
      feedback: number;
      impression: number;
      swipe: number;
      sourceClick: number;
    };
  };
}

export const DEFAULT_RANKING_CONFIG: RankingConfig = {
  weights: {
    // V1 blend (docs/v2/phase_3 task 1): active reading dwell is a primary
    // signal alongside destination actions (completion, keep-reading
    // expansions, related-topic trail clicks, saves, shares). Weights are
    // relative — the scorer normalizes by their absolute sum.
    completion: 0.12,
    goDeeper: 0.22,
    saves: 0.18,
    shares: 0.1,
    positiveFeedback: 0.13,
    negativeFeedback: -0.15, // penalty
    returnVisit: 0.05,
    dwell: 0.2, // active reading dwell (calibrated — see calculateActiveDwellEngagement)
    sourceClicks: 0.05, // external source clicks (ADR-0003) — small, excluded from DCR
  },
  personalizationStrength: 0.5,
  personalizationK: 8,
  coldStartThreshold: 30,
  coldStartFraction: 0.2,
  explorationFraction: 0.2,
  // ADR-0017: gentle legacy decay (30-day card only ÷2.8) so the legacy path
  // no longer buries evergreen content; was 1.2 (≈61.6× at 30 days).
  decayExponent: 0.3,
  evergreenDecayExponent: 0.05,
  evergreenPriorStrength: 20,
  evergreenPriorBaseline: 0.12,
  legacyPriorStrength: 30,
  evergreenWeights: {
    completion: 0.24,
    goDeeper: 0.28,
    saves: 0.22,
    shares: 0.14,
    positiveFeedback: 0.06,
    dwell: 0.06,
  },
  relevance: { categoryWeight: 0.6, relatedWeight: 0.4 },
  personalReasonThreshold: 0.4,
  antiGaming: {
    dedupWindowMs: 5 * 60 * 1000,
    maxPerDay: {
      completion: 3,
      goDeeper: 5,
      save: 5,
      share: 3,
      feedback: 5,
      impression: 60,
      swipe: 60,
      sourceClick: 5,
    },
  },
};

let config: RankingConfig = { ...DEFAULT_RANKING_CONFIG };

/** Override any subset of the ranking config at runtime. */
export function configureRanking(overrides: Partial<RankingConfig>): void {
  config = {
    ...config,
    ...overrides,
    weights: { ...config.weights, ...(overrides.weights || {}) },
    evergreenWeights: { ...config.evergreenWeights, ...(overrides.evergreenWeights || {}) },
    relevance: { ...config.relevance, ...(overrides.relevance || {}) },
    antiGaming: {
      ...config.antiGaming,
      ...(overrides.antiGaming || {}),
      maxPerDay: {
        ...config.antiGaming.maxPerDay,
        ...(overrides.antiGaming?.maxPerDay || {}),
      },
    },
  };
}

/**
 * Read a few high-value knobs from the environment so the ranking can be tuned
 * per-deployment without a code change. Only overrides when the var is present.
 */
export function applyEnvOverrides(): void {
  const env = process.env;
  const overrides: Partial<RankingConfig> = {};
  if (env.RANK_PERSONALIZATION_STRENGTH) {
    overrides.personalizationStrength = clamp01(Number(env.RANK_PERSONALIZATION_STRENGTH));
  }
  if (env.RANK_PERSONALIZATION_K !== undefined && env.RANK_PERSONALIZATION_K !== '') {
    const val = Number(env.RANK_PERSONALIZATION_K);
    if (Number.isFinite(val) && val >= 1) overrides.personalizationK = val;
  }
  if (env.RANK_COLD_START_FRACTION) {
    overrides.coldStartFraction = clamp01(Number(env.RANK_COLD_START_FRACTION));
  }
  if (env.RANK_EXPLORATION_FRACTION) {
    overrides.explorationFraction = clamp01(Number(env.RANK_EXPLORATION_FRACTION));
  }
  if (env.RANK_COLD_START_THRESHOLD) {
    overrides.coldStartThreshold = Math.max(0, Number(env.RANK_COLD_START_THRESHOLD));
  }
  if (env.RANK_EVERGREEN_DECAY_EXPONENT !== undefined && env.RANK_EVERGREEN_DECAY_EXPONENT !== '') {
    const val = Number(env.RANK_EVERGREEN_DECAY_EXPONENT);
    if (Number.isFinite(val) && val >= 0) overrides.evergreenDecayExponent = val;
  }
  if (env.RANK_EVERGREEN_PRIOR_STRENGTH !== undefined && env.RANK_EVERGREEN_PRIOR_STRENGTH !== '') {
    const val = Number(env.RANK_EVERGREEN_PRIOR_STRENGTH);
    if (Number.isFinite(val) && val >= 0) overrides.evergreenPriorStrength = val;
  }
  if (env.RANK_EVERGREEN_PRIOR_BASELINE !== undefined && env.RANK_EVERGREEN_PRIOR_BASELINE !== '') {
    const val = Number(env.RANK_EVERGREEN_PRIOR_BASELINE);
    if (Number.isFinite(val) && val > 0) overrides.evergreenPriorBaseline = Math.max(0.04, Math.min(0.5, val));
  }
  if (env.RANK_LEGACY_PRIOR_STRENGTH !== undefined && env.RANK_LEGACY_PRIOR_STRENGTH !== '') {
    const val = Number(env.RANK_LEGACY_PRIOR_STRENGTH);
    if (Number.isFinite(val) && val >= 0) overrides.legacyPriorStrength = val;
  }
  if (Object.keys(overrides).length > 0) configureRanking(overrides);
}

export function getRankingConfig(): RankingConfig {
  return config;
}

function clamp01(n: number): number {
  if (Number.isNaN(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

// ---------------------------------------------------------------------------
// Global quality score
// ---------------------------------------------------------------------------

/**
 * Impression-weighted catalog conversion averages used as empirical-Bayes priors
 * so unseen or low-traffic cards start near the catalog average instead of 50%.
 */
export interface CatalogMetricPriors {
  completion: number;
  goDeeper: number;
  saves: number;
  shares: number;
  positiveFeedback: number;
  negativeFeedback: number;
  hookViewed3s: number;
  sourceClicks: number;
  returnVisit: number;
  evergreenDcr: number;
  ratedCardCount: number;
  totalImpressions: number;
}

/**
 * Laplace-smoothed rate: (count + 1) / (impressions + 2). Used only when no
 * catalog-average prior is supplied (e.g., isolated unit tests).
 */
function laplaceRate(count: number, impressions: number): number {
  return (count + 1) / (impressions + 2);
}

/**
 * Empirical-Bayes smoothed rate: (count + k * prior) / (impressions + k).
 * Falls back to Laplace smoothing when `prior` is omitted.
 */
function empiricalBayesRate(
  count: number,
  impressions: number,
  prior?: number,
  k: number = config.legacyPriorStrength
): number {
  if (typeof prior !== 'number' || !Number.isFinite(prior)) {
    return laplaceRate(count, impressions);
  }
  const p = clamp01(prior);
  const strength = Math.max(0, k);
  return impressions + strength > 0 ? (count + strength * p) / (impressions + strength) : p;
}

/**
 * Calibrated active-reading engagement (docs/v2/phase_3 task 1), in [0, 1]:
 *   0.5 · hook_viewed_3s conversion rate   (Slide 0 held for >= 3s)
 * + 0.5 · normalized per-card active dwell (clamp(dwellMs, 0, 45000) / 45000)
 * Dwell is gated on the hook actually being read, so idle tabs and accidental
 * impressions can't inflate it — this is what makes dwell safe to rank on.
 * External source clicks (WIKI/SOURCE/CITATION) are NOT part of this
 * engagement measure; per ADR-0003 they carry their own small quality weight
 * (see calculateGlobalQuality) while staying excluded from DCR.
 */
export const MAX_DWELL_MS = 45_000;

export function calculateActiveDwellEngagement(
  record: CardMetricRecord,
  _now: number = Date.now(),
  catalogPriors?: Partial<CatalogMetricPriors>,
  priorStrengthK: number = config.legacyPriorStrength
): number {
  const imp = Math.max(0, record.impressions);
  const hook3sRate = empiricalBayesRate(
    record.hookViewed3s,
    imp,
    catalogPriors?.hookViewed3s,
    priorStrengthK
  );
  const avgDwellMs = record.dwellSamples > 0 ? record.activeDwellMs / record.dwellSamples : 0;
  const normalizedDwell = Math.min(Math.max(avgDwellMs, 0), MAX_DWELL_MS) / MAX_DWELL_MS;
  return Math.max(0, Math.min(1, 0.5 * hook3sRate + 0.5 * normalizedDwell));
}

/**
 * Compute raw (unsmoothed) empirical evergreen DCR for a record with impressions > 0.
 */
export function calculateEmpiricalEvergreenDcr(
  record: CardMetricRecord,
  cfg: RankingConfig = config
): number | null {
  const imp = Math.max(0, record.impressions);
  if (imp <= 0) return null;
  const w = cfg.evergreenWeights;
  const weightSum =
    Math.abs(w.completion) +
    Math.abs(w.goDeeper) +
    Math.abs(w.saves) +
    Math.abs(w.shares) +
    Math.abs(w.positiveFeedback) +
    Math.abs(w.dwell);
  if (weightSum <= 0) return null;

  const completionRate = clamp01(record.completions / imp);
  const goDeeperRate = clamp01(record.goDeeper / imp);
  const saveRate = clamp01(record.saves / imp);
  const shareRate = clamp01(record.shares / imp);
  const positiveRate = clamp01(record.positiveFeedback / imp);
  const avgDwellMs = record.dwellSamples > 0 ? record.activeDwellMs / record.dwellSamples : 0;
  const normalizedDwell = clamp01(avgDwellMs / MAX_DWELL_MS);
  const hook3sRate = clamp01(record.hookViewed3s / imp);
  const dwellSignal = clamp01(0.5 * hook3sRate + 0.5 * normalizedDwell);

  const raw =
    w.completion * completionRate +
    w.goDeeper * goDeeperRate +
    w.saves * saveRate +
    w.shares * shareRate +
    w.positiveFeedback * positiveRate +
    w.dwell * dwellSignal;
  return clamp01(raw / weightSum);
}

/**
 * Positive-only global quality base (before calibrated disapproval dampener),
 * in [0, 1]. Used by the Section 4 Layer B algorithm:
 *   globalQuality = baseQuality * dampener
 */
export function calculateBaseGlobalQuality(
  record: CardMetricRecord,
  cfg: RankingConfig = config,
  now: number = Date.now(),
  catalogPriors?: CatalogMetricPriors
): number {
  const imp = Math.max(0, record.impressions);
  const w = cfg.weights;
  const k = cfg.legacyPriorStrength;

  const completionRate = empiricalBayesRate(record.completions, imp, catalogPriors?.completion, k);
  const goDeeperRate = empiricalBayesRate(record.goDeeper, imp, catalogPriors?.goDeeper, k);
  const saveRate = empiricalBayesRate(record.saves, imp, catalogPriors?.saves, k);
  const shareRate = empiricalBayesRate(record.shares, imp, catalogPriors?.shares, k);
  const positiveRate = empiricalBayesRate(
    record.positiveFeedback,
    imp,
    catalogPriors?.positiveFeedback,
    k
  );
  const returnVisitRate =
    catalogPriors !== undefined
      ? empiricalBayesRate(
          record.returnVisitors,
          Math.max(0, record.visitors),
          catalogPriors.returnVisit,
          k
        )
      : record.visitors > 0
        ? (record.returnVisitors + 1) / (record.visitors + 2)
        : 0.5;

  let quality =
    w.completion * completionRate +
    w.goDeeper * goDeeperRate +
    w.saves * saveRate +
    w.shares * shareRate +
    w.positiveFeedback * positiveRate +
    w.returnVisit * returnVisitRate +
    w.dwell * calculateActiveDwellEngagement(record, now, catalogPriors, k) +
    w.sourceClicks * empiricalBayesRate(record.sourceClicks || 0, imp, catalogPriors?.sourceClicks, k);

  const positiveWeightSum =
    Math.abs(w.completion) +
    Math.abs(w.goDeeper) +
    Math.abs(w.saves) +
    Math.abs(w.shares) +
    Math.abs(w.positiveFeedback) +
    Math.abs(w.returnVisit) +
    Math.abs(w.dwell) +
    Math.abs(w.sourceClicks);
  if (positiveWeightSum > 0) quality /= positiveWeightSum;

  quality = clamp01(quality);

  const createdMs = new Date(record.createdAt).getTime() || now;
  const daysSinceAdded = Math.max(0, (now - createdMs) / (1000 * 60 * 60 * 24));
  const decay = Math.pow(daysSinceAdded + 1, cfg.decayExponent);
  return quality / decay;
}

export function calculateCalibratedGlobalQuality(
  record: CardMetricRecord,
  dampener: number,
  cfg: RankingConfig = config,
  now: number = Date.now(),
  catalogPriors?: CatalogMetricPriors
): number {
  const baseQuality = calculateBaseGlobalQuality(record, cfg, now, catalogPriors);
  return baseQuality * Math.max(0, Math.min(1, dampener));
}

/**
 * Minimal structural view of a topic/archive-stub card used to compute an
 * intrinsic editorial readiness prior with zero extra DB queries.
 */
export interface IntrinsicQualityCard {
  mediaType?: 'video' | 'image' | 'text_dominant';
  mediaTier?: number;
  imageUrl?: string;
  videoUrl?: string;
  youtubeVideoId?: string;
  facts?: readonly unknown[];
  declaredCardCount?: number;
  takeaways?: readonly unknown[];
  relatedTopics?: readonly unknown[];
  topicQualityScore?: number;
  addedAt?: string;
  hookSection?: { rawText?: string };
  metadata?: { archiveFactCount?: number };
}

/**
 * Deterministic [0, 1] intrinsic editorial quality prior for cold-start and
 * evergreen ranking (no engagement history required). Works identically on
 * hydrated pool cards and compact archive stubs (using metadata.archiveFactCount).
 */
export function calculateIntrinsicQualityPrior(card?: IntrinsicQualityCard | null): number {
  if (!card) return 0.5;

  // 1. Visual hook / media readiness (40%)
  const hasPlayableVideo = Boolean(card.videoUrl || card.youtubeVideoId);
  let mediaScore = 0.25;
  if (card.mediaType === 'video' && hasPlayableVideo) {
    if (card.mediaTier === 1 || card.mediaTier === 2) mediaScore = 1.0;
    else if (card.mediaTier === 3) mediaScore = 0.9;
    else mediaScore = 0.75;
  } else if (card.mediaType === 'image' && card.imageUrl) {
    mediaScore = 0.65;
  }

  // 2. Deck depth & completeness (30%)
  const liveFacts = Array.isArray(card.facts) ? card.facts.length : 0;
  const archiveFacts = card.metadata?.archiveFactCount ?? 0;
  const fallbackFacts = card.declaredCardCount ? Math.max(0, card.declaredCardCount - 2) : 0;
  const factCount = liveFacts > 0 ? liveFacts : archiveFacts > 0 ? archiveFacts : fallbackFacts;
  let depthScore = factCount >= 8 ? 1.0 : factCount >= 7 ? 0.85 : factCount >= 5 ? 0.65 : 0.2;
  if (Array.isArray(card.takeaways) && card.takeaways.length >= 3) depthScore += 0.1;
  if (Array.isArray(card.relatedTopics) && card.relatedTopics.length >= 1) depthScore += 0.05;
  depthScore = clamp01(depthScore);

  // 3. Source/article quality prior (20%, 0–100 scale; neutral 0.5 when absent)
  const topicScore =
    typeof card.topicQualityScore === 'number' && Number.isFinite(card.topicQualityScore) && card.topicQualityScore > 0
      ? clamp01(card.topicQualityScore / 100)
      : 0.5;

  // 4. Hook tightness (10%)
  const hookLen = (card.hookSection?.rawText || '').trim().length;
  const hookScore = hookLen >= 60 && hookLen <= 260 ? 1.0 : hookLen > 0 ? 0.5 : 0.2;

  return clamp01(0.4 * mediaScore + 0.3 * depthScore + 0.2 * topicScore + 0.1 * hookScore);
}

/**
 * Evergreen DCR-first quality score (default scorer; FF_EVERGREEN_DCR_RANKING).
 *
 * Uses a Bayesian posterior anchored to the card's intrinsic editorial prior
 * **scaled onto the empirical DCR scale** (`baseline * (0.85 + 0.3 * intrinsic)`),
 * so untested cards still sort video > image > text around the catalog average
 * without burying proven real-world performers whose conversion rates live in
 * the ~0.05–0.20 range. Excludes external sourceClicks from primary DCR rank and
 * applies a gentle evergreen decay curve instead of crushing older archive gems.
 */
export function calculateEvergreenDcrQuality(
  record: CardMetricRecord,
  card: IntrinsicQualityCard | null | undefined,
  dampener: number,
  cfg: RankingConfig = config,
  now: number = Date.now(),
  catalogBaselineDcr?: number
): number {
  const intrinsicPrior = calculateIntrinsicQualityPrior(card);
  const rawBaseline =
    typeof catalogBaselineDcr === 'number' && Number.isFinite(catalogBaselineDcr)
      ? catalogBaselineDcr
      : cfg.evergreenPriorBaseline;
  const baseline = Math.max(0.04, Math.min(0.5, rawBaseline));
  const prior = clamp01(baseline * (0.85 + 0.3 * intrinsicPrior));
  const imp = Math.max(0, record.impressions);
  const k = Math.max(0, cfg.evergreenPriorStrength);

  const empirical = imp > 0 ? (calculateEmpiricalEvergreenDcr(record, cfg) ?? prior) : prior;
  const posterior = imp + k > 0 ? (empirical * imp + prior * k) / (imp + k) : prior;

  const createdMs =
    Date.parse(record.createdAt || '') || Date.parse(card?.addedAt || '') || now;
  const daysSinceAdded = Math.max(0, (now - createdMs) / (1000 * 60 * 60 * 24));
  const decay = Math.pow(daysSinceAdded + 1, Math.max(0, cfg.evergreenDecayExponent));

  return (posterior / decay) * clamp01(dampener);
}

/**
 * Legacy global quality score for a card, in [~0, 1] (used when shadow mode
 * is active or new thumbs-down algorithm flag is off).
 */
export function calculateGlobalQuality(
  record: CardMetricRecord,
  cfg: RankingConfig = config,
  now: number = Date.now(),
  catalogPriors?: CatalogMetricPriors
): number {
  const imp = Math.max(0, record.impressions);
  const w = cfg.weights;
  const k = cfg.legacyPriorStrength;

  const completionRate = empiricalBayesRate(record.completions, imp, catalogPriors?.completion, k);
  const goDeeperRate = empiricalBayesRate(record.goDeeper, imp, catalogPriors?.goDeeper, k);
  const saveRate = empiricalBayesRate(record.saves, imp, catalogPriors?.saves, k);
  const shareRate = empiricalBayesRate(record.shares, imp, catalogPriors?.shares, k);
  const positiveRate = empiricalBayesRate(
    record.positiveFeedback,
    imp,
    catalogPriors?.positiveFeedback,
    k
  );
  const negativeRate = empiricalBayesRate(
    record.negativeFeedback,
    imp,
    catalogPriors?.negativeFeedback,
    k
  );
  // Return-visit rate is over distinct visitors, not impressions.
  const returnVisitRate =
    catalogPriors !== undefined
      ? empiricalBayesRate(
          record.returnVisitors,
          Math.max(0, record.visitors),
          catalogPriors.returnVisit,
          k
        )
      : record.visitors > 0
        ? (record.returnVisitors + 1) / (record.visitors + 2)
        : 0.5;

  let quality =
    w.completion * completionRate +
    w.goDeeper * goDeeperRate +
    w.saves * saveRate +
    w.shares * shareRate +
    w.positiveFeedback * positiveRate +
    w.negativeFeedback * negativeRate +
    w.returnVisit * returnVisitRate +
    w.dwell * calculateActiveDwellEngagement(record, now, catalogPriors, k) +
    w.sourceClicks * empiricalBayesRate(record.sourceClicks || 0, imp, catalogPriors?.sourceClicks, k);

  // Weights are tuned to sum to ~1 for the positive terms, but normalize to be
  // safe against misconfiguration so the score stays in a stable range.
  const positiveWeightSum =
    Math.abs(w.completion) +
    Math.abs(w.goDeeper) +
    Math.abs(w.saves) +
    Math.abs(w.shares) +
    Math.abs(w.positiveFeedback) +
    Math.abs(w.returnVisit) +
    Math.abs(w.dwell) +
    Math.abs(w.sourceClicks);
  if (positiveWeightSum > 0) quality /= positiveWeightSum;

  quality = clamp01(quality);

  // Freshness decay: newer content ranks higher until it accumulates data.
  const createdMs = new Date(record.createdAt).getTime() || now;
  const daysSinceAdded = Math.max(0, (now - createdMs) / (1000 * 60 * 60 * 24));
  const decay = Math.pow(daysSinceAdded + 1, cfg.decayExponent);
  return quality / decay;
}

// ---------------------------------------------------------------------------
// Personal relevance + blend
// ---------------------------------------------------------------------------

/**
 * Effective personalization strength, ramping from 0 (no signals → pure
 * global feed) to `personalizationStrength` as the user accumulates signals.
 * This prevents a filter bubble for new users while letting engaged users
 * shape their feed (the third pillar of the pitch).
 */
export function effectivePersonalizationStrength(totalUserSignals: number, cfg: RankingConfig = config): number {
  if (totalUserSignals <= 0) return 0;
  const ramp = Math.min(1, totalUserSignals / cfg.personalizationK);
  return cfg.personalizationStrength * ramp;
}

/**
 * Personal relevance of a (typically unseen) candidate card, in [0,1]:
 *   0.6 · categoryAffinity  +  0.4 · relatedOverlap
 * - categoryAffinity: the share of the user's deliberate signals that landed
 *   in this card's narrative group.
 * - relatedOverlap: how much the card's related-topics graph overlaps the
 *   topics the user has engaged (item 3's graph, not just popularity).
 */
export function calculatePersonalRelevance(
  categoryAffinity: number,
  relatedOverlap: number,
  cfg: RankingConfig = config
): number {
  const { categoryWeight, relatedWeight } = cfg.relevance;
  const sum = categoryWeight + relatedWeight;
  if (sum <= 0) return 0;
  return clamp01((categoryWeight * clamp01(categoryAffinity) + relatedWeight * clamp01(relatedOverlap)) / sum);
}

/**
 * Final blended rank score. Global quality is the prior; personal relevance
 * scales it. A card with zero relevance is penalized at most 50% (at full α),
 * never zeroed, so the feed personalizes without collapsing into a loop.
 *
 *   final = globalQuality · (1 − α_eff · (1 − relevance))
 *
 * ADR-0017: the penalty factor is α_eff itself (max 0.5), so a zero-relevance
 * card at full α_eff loses exactly 50% — matching the stated design.
 */
export function calculateFinalScore(
  globalQuality: number,
  personalRelevance: number,
  alphaEff: number
): number {
  return globalQuality * (1 - clamp01(alphaEff) * (1 - clamp01(personalRelevance)));
}

// ---------------------------------------------------------------------------
// Anti-gaming
// ---------------------------------------------------------------------------

/** Current calendar-day key (local time) for per-day rate limiting. */
export function dayKey(now: number = Date.now()): string {
  const d = new Date(now);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

export type OneShotEvent = 'completion' | 'goDeeper' | 'save' | 'share' | 'feedback' | 'sourceClick';

/**
 * Decide whether a signal event should be counted, applying anti-gaming
 * protections (docs/riffle-improvements.md §2):
 *  - one-shot events (completion/save/share/feedback) are deduped within a
 *    window per (device, card) so a user cannot spam-tap to inflate a card;
 *  - per-calendar-day caps stop a single device from dominating a card's
 *    quality score.
 * Returns `true` if the event should be recorded. Mutates `rec`'s
 * anti-gaming bookkeeping when it allows the event.
 */
export function shouldCountEvent(
  rec: UserSignalRecord,
  event: OneShotEvent | 'impression' | 'swipe',
  now: number = Date.now(),
  cfg: RankingConfig = config
): boolean {
  const { dedupWindowMs, maxPerDay } = cfg.antiGaming;

  // Reset per-day counters when the calendar day rolls over.
  const today = dayKey(now);
  if (rec.dayKey !== today) {
    rec.dayKey = today;
    rec.dayCompletions = 0;
    rec.dayGoDeeper = 0;
    rec.daySaves = 0;
    rec.dayShares = 0;
    rec.dayFeedback = 0;
    rec.dayImpressions = 0;
    rec.daySwipes = 0;
    rec.daySourceClicks = 0;
  }

  if (event === 'impression') {
    if (rec.dayImpressions >= maxPerDay.impression) return false;
    rec.dayImpressions += 1;
    return true;
  }
  if (event === 'swipe') {
    if (rec.daySwipes >= maxPerDay.swipe) return false;
    rec.daySwipes += 1;
    return true;
  }

  // One-shot events: per-type window dedupe + per-day cap. Distinct actions
  // (go-deeper, save, feedback) each have their own window, so a user can do
  // several different things close together; only a repeated *same* action is
  // dropped within the window.
  if (now - (rec.lastOneShot[event] || 0) < dedupWindowMs) return false;

  switch (event) {
    case 'completion':
      if (rec.dayCompletions >= maxPerDay.completion) return false;
      rec.dayCompletions += 1;
      break;
    case 'goDeeper':
      if (rec.dayGoDeeper >= maxPerDay.goDeeper) return false;
      rec.dayGoDeeper += 1;
      break;
    case 'save':
      if (rec.daySaves >= maxPerDay.save) return false;
      rec.daySaves += 1;
      break;
    case 'share':
      if (rec.dayShares >= maxPerDay.share) return false;
      rec.dayShares += 1;
      break;
    case 'feedback':
      if (rec.dayFeedback >= maxPerDay.feedback) return false;
      rec.dayFeedback += 1;
      break;
    case 'sourceClick':
      if (rec.daySourceClicks >= maxPerDay.sourceClick) return false;
      rec.daySourceClicks += 1;
      break;
  }
  rec.lastOneShot[event] = now;
  return true;
}
