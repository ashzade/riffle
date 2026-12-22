import {
  CardMetricRecord,
  DownvoteHistoryEntry,
  RiffleCard,
  SessionDampenEntry,
} from './types.js';
import { FeedConfig, getFeedConfig } from '../src/config/feedConfig.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Extract deterministic normalized tags for a card from its category,
 * narrative group, focus tags, and related topics. Used for Layer A soft
 * tag penalty and short-term session dampening.
 */
export function extractTopicTags(card: RiffleCard): string[] {
  const raw: string[] = [];
  if (card.metadata?.narrativeGroup) raw.push(card.metadata.narrativeGroup);
  if (card.metadata?.parentCategory) {
    raw.push(card.metadata.parentCategory.replace(/^Category:\s*/i, ''));
  }
  if (card.focusTag) raw.push(card.focusTag);
  if (Array.isArray(card.relatedTopics)) {
    for (const rt of card.relatedTopics) raw.push(rt);
  }
  if (Array.isArray(card.facts)) {
    for (const f of card.facts) {
      if (f.focusTag) raw.push(f.focusTag);
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of raw) {
    const clean = tag.trim().toLowerCase().replace(/\s+/g, ' ');
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Layer A: Personal Effect Formulas
// ---------------------------------------------------------------------------

/**
 * Layer A #2: Soft tag/category penalty with exponential decay (~30-day
 * half-life) and a 0.3x floor so one thumbs-down never wipes out a whole category.
 */
export function computeSoftPenalizedAffinities(
  normalWeights: Map<string, number>,
  downvotes: DownvoteHistoryEntry[],
  now: number = Date.now(),
  cfg: FeedConfig = getFeedConfig(),
  extraPenalties?: Map<string, number>
): Map<string, number> {
  if (normalWeights.size === 0) return new Map();

  const decayedPenalties = new Map<string, number>();
  for (const dv of downvotes) {
    const ageInDays = Math.max(0, (now - dv.votedAt) / MS_PER_DAY);
    const decay = Math.pow(0.5, ageInDays / cfg.tagPenaltyHalfLifeDays);
    const penalty = cfg.tagPenaltyAmount * decay;
    if (dv.category) {
      decayedPenalties.set(dv.category, (decayedPenalties.get(dv.category) || 0) + penalty);
    }
    for (const tag of dv.tags) {
      if (tag && tag !== dv.category) {
        decayedPenalties.set(tag, (decayedPenalties.get(tag) || 0) + penalty * 0.5);
      }
    }
  }

  const effective = new Map<string, number>();
  let normalMax = 0;
  for (const [category, normal] of normalWeights.entries()) {
    if (normal <= 0) continue;
    if (normal > normalMax) normalMax = normal;
    const catKey = category.toLowerCase();
    const catPenalty =
      (decayedPenalties.get(category) || 0) +
      (catKey !== category ? decayedPenalties.get(catKey) || 0 : 0) +
      (extraPenalties?.get(category) || 0);
    const floor = normal * cfg.tagAffinityFloorRatio;
    const adjusted = Math.max(floor, normal - catPenalty);
    effective.set(category, adjusted);
  }

  if (normalMax <= 0) return new Map();
  const normalized = new Map<string, number>();
  for (const [cat, weight] of effective.entries()) {
    normalized.set(cat, weight / normalMax);
  }
  return normalized;
}

/**
 * Layer A #3: Check whether a candidate shares >= N tags with any active
 * short-term session dampening entry (next 10 slots).
 */
export function countSharedTags(tagsA: string[], tagsB: string[]): number {
  if (tagsA.length === 0 || tagsB.length === 0) return 0;
  const setB = new Set(tagsB);
  let shared = 0;
  for (const t of tagsA) {
    if (setB.has(t)) shared += 1;
  }
  return shared;
}

export function getSessionDampenMultiplier(
  candidateTags: string[],
  activeDampenings: SessionDampenEntry[],
  cfg: FeedConfig = getFeedConfig()
): number {
  if (candidateTags.length === 0 || activeDampenings.length === 0) return 1;
  for (const entry of activeDampenings) {
    if (entry.remainingSlots <= 0) continue;
    if (countSharedTags(candidateTags, entry.tags) >= cfg.sessionDampenSharedTagsMin) {
      return cfg.sessionDampenMultiplier;
    }
  }
  return 1;
}

// ---------------------------------------------------------------------------
// Layer B: Global Calibrated Disapproval Formulas
// ---------------------------------------------------------------------------

/**
 * voterReliability = 1 / (1 + max(0, userDownRate / catalogDownRate - 2))
 * A user who downvotes far more than average counts for less.
 */
export function computeVoterReliability(
  userDownRate: number,
  catalogDownRate: number,
  cfg: FeedConfig = getFeedConfig()
): number {
  if (catalogDownRate <= 0 || userDownRate <= 0) return 1;
  const ratio = userDownRate / catalogDownRate;
  const excess = Math.max(0, ratio - cfg.voterReliabilityOverRatio);
  return Math.max(0, Math.min(1, 1 / (1 + excess)));
}

/**
 * w = voterReliability × fitFactor × recency
 * where recency = 0.5 ^ (ageInDays / 90).
 */
export function computeVoteWeight(params: {
  voterReliability: number;
  fitFactor: number;
  ageInDays: number;
  halfLifeDays?: number;
}): number {
  const halfLife = params.halfLifeDays ?? getFeedConfig().voteRecencyHalfLifeDays;
  const recency = Math.pow(0.5, Math.max(0, params.ageInDays) / Math.max(1, halfLife));
  const raw = params.voterReliability * params.fitFactor * recency;
  return Math.max(0, Math.min(1, raw));
}

/**
 * Bayesian-smoothed dislike rate:
 *   dislikeRate = (weightedDown + k · μ) / (impressions + k)
 */
export function computeBayesianDislikeRate(params: {
  weightedDown: number;
  impressions: number;
  catalogMu: number;
  priorStrengthK?: number;
}): number {
  const k = params.priorStrengthK ?? getFeedConfig().bayesianPriorStrengthK;
  const imp = Math.max(0, params.impressions);
  const weightedDown = Math.max(0, params.weightedDown);
  const mu = Math.max(0, params.catalogMu);
  if (imp + k <= 0) return mu;
  return (weightedDown + k * mu) / (imp + k);
}

/**
 * Disapproval dampener:
 *   dampener = max(DAMPENER_FLOOR, 1 / (1 + γ · max(0, relativeDislike - 1)))
 * Topics at or below catalogue average (relativeDislike <= 1) are not penalized.
 */
export function computeDisapprovalDampener(params: {
  relativeDislike: number;
  gamma?: number;
  floor?: number;
}): number {
  const cfg = getFeedConfig();
  const gamma = params.gamma ?? cfg.disapprovalGamma;
  const floor = params.floor ?? cfg.dampenerFloor;
  const excess = Math.max(0, params.relativeDislike - 1);
  if (excess === 0) return 1;
  return Math.max(floor, 1 / (1 + gamma * excess));
}

export function isAnchorExcluded(
  relativeDislike: number,
  impressions: number,
  cfg: FeedConfig = getFeedConfig()
): boolean {
  return (
    relativeDislike >= cfg.anchorExclusionRelativeDislike &&
    impressions >= cfg.anchorExclusionMinImpressions
  );
}

export function isReviewQueueCandidate(
  relativeDislike: number,
  impressions: number,
  cfg: FeedConfig = getFeedConfig()
): boolean {
  return (
    relativeDislike >= cfg.reviewQueueRelativeDislike &&
    impressions >= cfg.reviewQueueMinImpressions
  );
}

export interface CardDisapprovalEvaluation {
  weightedDown: number;
  dislikeRate: number;
  relativeDislike: number;
  dampener: number;
  anchorExcluded: boolean;
  reviewFlagged: boolean;
  isDampened: boolean;
  wasRecovered: boolean;
}

/**
 * Sum the weighted downvotes for a single card at `now` using per-voter
 * reliability and 90-day recency decay. Falls back cleanly to legacy
 * `negativeFeedback` count when no per-voter `downvotes` records exist.
 */
export function computeCardWeightedDownvotes(
  record: CardMetricRecord,
  deviceDownRates: Map<string, number>,
  catalogDownRate: number,
  now: number = Date.now(),
  cfg: FeedConfig = getFeedConfig()
): number {
  const downvotes = record.downvotes;
  if (downvotes && Object.keys(downvotes).length > 0) {
    let total = 0;
    for (const [deviceId, vote] of Object.entries(downvotes)) {
      const userRate = deviceDownRates.get(deviceId) ?? catalogDownRate;
      const reliability = computeVoterReliability(userRate, catalogDownRate, cfg);
      const ageInDays = Math.max(0, (now - vote.votedAt) / MS_PER_DAY);
      total += computeVoteWeight({
        voterReliability: reliability,
        fitFactor: vote.fitFactor,
        ageInDays,
        halfLifeDays: cfg.voteRecencyHalfLifeDays,
      });
    }
    return total;
  }

  // Fallback for legacy records without per-device timestamps
  return Math.max(0, record.negativeFeedback || 0);
}

export function evaluateCardDisapproval(params: {
  record: CardMetricRecord;
  deviceDownRates: Map<string, number>;
  catalogDownRate: number;
  catalogMu: number;
  now?: number;
  cfg?: FeedConfig;
}): CardDisapprovalEvaluation {
  const cfg = params.cfg ?? getFeedConfig();
  const now = params.now ?? Date.now();
  const mu = Math.max(cfg.catalogBaselineMuFloor, params.catalogMu);
  const weightedDown = computeCardWeightedDownvotes(
    params.record,
    params.deviceDownRates,
    params.catalogDownRate,
    now,
    cfg
  );
  const impressions = Math.max(0, params.record.impressions);
  const dislikeRate = computeBayesianDislikeRate({
    weightedDown,
    impressions,
    catalogMu: mu,
    priorStrengthK: cfg.bayesianPriorStrengthK,
  });
  const relativeDislike = mu > 0 ? dislikeRate / mu : 1;
  const dampener = computeDisapprovalDampener({
    relativeDislike,
    gamma: cfg.disapprovalGamma,
    floor: cfg.dampenerFloor,
  });
  const anchorExcluded = isAnchorExcluded(relativeDislike, impressions, cfg);
  const reviewFlagged = isReviewQueueCandidate(relativeDislike, impressions, cfg);
  const isDampened = dampener < 0.999;
  const wasRecovered =
    Boolean(params.record.everDampened) &&
    relativeDislike < cfg.probationRecoveryRelativeDislike;

  return {
    weightedDown,
    dislikeRate,
    relativeDislike,
    dampener,
    anchorExcluded,
    reviewFlagged,
    isDampened,
    wasRecovered,
  };
}
