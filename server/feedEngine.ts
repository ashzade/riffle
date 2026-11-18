import {
  FeedDecisionRecord,
  FeedPoolType,
  FeedRequest,
  FeedResponse,
  RiffleCard,
} from './types.js';
import { getCardsInPool, getCachedDailyFeatureTopicId, refreshContentPool } from './contentPool.js';
import { stripReportedMediaFromCard } from './reportedMediaStore.js';
import {
  getCatalogDownvoteStats,
  getMetricRecord,
  markCardEverDampened,
} from './metricsStore.js';
import {
  calculateCalibratedGlobalQuality,
  calculateFinalScore,
  calculateGlobalQuality,
  calculatePersonalRelevance,
  effectivePersonalizationStrength,
  getRankingConfig,
} from './qualityScore.js';
import {
  consumeSessionDampeningSlots,
  countDeviceSignals,
  getActiveSessionDampenings,
  getAllDeviceDownvoteRates,
  getCategoryAffinity,
  getDownvotedCardIds,
  getEngagedCardIds,
  getSkippedCardIds,
  getSoftPenalizedCategoryAffinity,
} from './userSignals.js';
import { logFeedDecisions } from './auditLog.js';
import { buildTakeaways, estimateReadSeconds } from '../src/utils/takeaways.js';
import { meetsMinFacts, isVerbatimCard, normalizeTopicKey } from './textUtils.js';
import { getFeedConfig } from '../src/config/feedConfig.js';
import {
  evaluateCardDisapproval,
  extractTopicTags,
  getSessionDampenMultiplier,
} from './thumbsDownAlgorithm.js';

function backfillTakeaways(pool: RiffleCard[]): void {
  for (const card of pool) {
    // Verbatim sourced cards (docs/content_sourcing_prd.md §3.2) are
    // single-slide: no facts, no takeaways — the passage is the whole card.
    if (isVerbatimCard(card)) continue;
    if (card.takeaways?.length && card.estimatedReadSeconds) continue;
    const factTexts = card.facts.map((f) => f.text);
    if (!card.takeaways?.length) {
      card.takeaways = buildTakeaways(card.hookSection.rawText, factTexts);
    }
    if (!card.estimatedReadSeconds) {
      card.estimatedReadSeconds = estimateReadSeconds(card.hookSection.rawText, factTexts);
    }
  }
}

export type DominantMediaType = 'video' | 'image' | 'text';

export function getDominantMediaType(card: RiffleCard): DominantMediaType {
  if (card.videoUrl || card.youtubeVideoId || card.mediaType === 'video') return 'video';
  if (card.imageUrl || card.mediaType === 'image') return 'image';
  return 'text';
}

export function getCardCategoryKey(card: RiffleCard): string {
  return (
    card.metadata?.narrativeGroup ||
    card.metadata?.parentCategory?.replace(/^Category:\s*/i, '').trim() ||
    'UNKNOWN'
  );
}

interface ScoredCard {
  card: RiffleCard;
  categoryKey: string;
  dominantMediaType: DominantMediaType;
  globalQuality: number;
  personalRelevance: number;
  finalScore: number;
  // Shadow / calibrated values
  calibratedGlobalQuality: number;
  calibratedPersonalRelevance: number;
  calibratedFinalScore: number;
  dampener: number;
  relativeDislike: number;
  anchorExcluded: boolean;
  isDampened: boolean;
  isColdStart: boolean;
  isWildcard: boolean;
  isNewArrival: boolean;
  isSkippedCandidate: boolean;
  pool: FeedPoolType;
  matchedCategoryLabel: string | null;
  matchedRelatedTitle: string | null;
  impressions: number;
  userCategoryAffinity: number;
}

function formatCategoryLabel(card: RiffleCard): string {
  const parent = card.metadata.parentCategory?.replace(/^Category:\s*/i, '').trim();
  if (parent) return parent;
  const group = card.metadata.narrativeGroup || '';
  if (!group) return '';
  return group
    .toLowerCase()
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/** Deterministic FNV-1a 32-bit hash for seeding Mulberry32 PRNG. */
function hashSeed(seed: string | number): number {
  const str = String(seed);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Deterministic PRNG (Mulberry32) so batch placement never reshuffles on Back/Forward. */
function createSeededRng(seed: string | number): () => number {
  let a = hashSeed(seed) || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleDeterministic<T>(items: T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function derivePoolReason(
  sc: ScoredCard,
  alphaEff: number,
  threshold: number,
  legacyMode: boolean,
  isTopGlobal: boolean
): string | null {
  if (sc.pool === 'today_feature') {
    return "Today's topic";
  }
  if (sc.pool === 'skipped') {
    return 'Skipped earlier — still curious?';
  }
  if (sc.pool === 'new_arrivals') {
    return 'New since your last visit';
  }
  if (sc.pool === 'wildcard') {
    return legacyMode ? 'Wildcard' : 'Something different';
  }
  if (sc.pool === 'anchor') {
    if (alphaEff > 0.05 && sc.personalRelevance >= threshold) {
      if (sc.matchedRelatedTitle) return `Related to ${sc.matchedRelatedTitle}`;
      if (sc.matchedCategoryLabel) return `Because you explored ${sc.matchedCategoryLabel}`;
    }
    return null;
  }
  if (legacyMode) {
    if (alphaEff > 0.05 && sc.personalRelevance >= threshold) {
      if (sc.matchedRelatedTitle) return `Related to ${sc.matchedRelatedTitle}`;
      if (sc.matchedCategoryLabel) return `Because you explored ${sc.matchedCategoryLabel}`;
    }
    if (sc.isColdStart) return 'New topic';
    if (isTopGlobal) return 'Popular with readers';
  }
  // Matched fresh pool: no reason label (unboxed clean card)
  return null;
}

/**
 * Enforce Section 5 variety rules on an ordered batch:
 *  - No more than 2 consecutive topics from the same category.
 *  - Avoid 3 or more consecutive topics with the same dominant media type.
 * Pinned slots (e.g. Slot 0 anchor, skipped slots when possible) are respected
 * unless a violation requires swapping with the nearest compliant non-pinned neighbor.
 */
export function enforceVarietyRules(
  ordered: ScoredCard[],
  maxConsecutiveCategory: number,
  maxConsecutiveMedia: number,
  pinnedIndices: Set<number> = new Set([0])
): ScoredCard[] {
  const result = [...ordered];
  const violatesAt = (arr: ScoredCard[], idx: number, candidate: ScoredCard): boolean => {
    // Check backward run up to idx
    let catRun = 1;
    for (let i = idx - 1; i >= 0 && arr[i].categoryKey === candidate.categoryKey; i--) {
      catRun += 1;
    }
    if (catRun > maxConsecutiveCategory) return true;

    let mediaRun = 1;
    for (
      let i = idx - 1;
      i >= 0 && arr[i].dominantMediaType === candidate.dominantMediaType;
      i--
    ) {
      mediaRun += 1;
    }
    if (mediaRun > maxConsecutiveMedia) return true;

    return false;
  };

  for (let i = 1; i < result.length; i++) {
    if (!violatesAt(result, i, result[i])) continue;

    // Search forward first for a swap candidate that fixes `i` without breaking `i`
    let swapIdx = -1;
    for (let j = i + 1; j < result.length; j++) {
      if (pinnedIndices.has(j)) continue;
      if (!violatesAt(result, i, result[j])) {
        swapIdx = j;
        break;
      }
    }

    // If forward search didn't find a non-pinned swap, allow swapping any forward element
    if (swapIdx === -1) {
      for (let j = i + 1; j < result.length; j++) {
        if (!violatesAt(result, i, result[j])) {
          swapIdx = j;
          break;
        }
      }
    }

    if (swapIdx !== -1) {
      [result[i], result[swapIdx]] = [result[swapIdx], result[i]];
    }
  }

  return result;
}

function pickCategoryDiverseLegacy(
  pool: ScoredCard[],
  count: number,
  alreadyPicked: Set<string>,
  rng: () => number,
  jitterRatio = 0.28
): ScoredCard[] {
  const chosen: ScoredCard[] = [];
  const remaining = pool.filter((sc) => !alreadyPicked.has(sc.card.id));
  if (remaining.length === 0 || count <= 0) return chosen;

  const shuffled = shuffleDeterministic(remaining, rng);
  const byScore = shuffled
    .map((sc) => {
      const factor = jitterRatio > 0 ? 1 - jitterRatio + rng() * (jitterRatio * 2) : 1;
      return { sc, sortScore: sc.finalScore * factor + rng() * 1e-6 };
    })
    .sort((a, b) => b.sortScore - a.sortScore)
    .map((e) => e.sc);

  const groupCursor: Record<string, number> = {};
  const used = new Set<string>();
  const LOOKAHEAD = 16;

  while (chosen.length < count) {
    const windowCandidates: Array<{ sc: ScoredCard; cursor: number }> = [];
    let minCursor = Infinity;
    for (let i = 0; i < byScore.length && windowCandidates.length < LOOKAHEAD; i++) {
      const sc = byScore[i];
      if (used.has(sc.card.id)) continue;
      const cursor = groupCursor[sc.categoryKey] || 0;
      windowCandidates.push({ sc, cursor });
      if (cursor < minCursor) minCursor = cursor;
    }
    if (windowCandidates.length === 0) break;

    const topDiverse = windowCandidates.filter((c) => c.cursor === minCursor).slice(0, 3);
    const best = topDiverse[Math.floor(rng() * topDiverse.length)].sc;

    groupCursor[best.categoryKey] = (groupCursor[best.categoryKey] || 0) + 1;
    used.add(best.card.id);
    alreadyPicked.add(best.card.id);
    chosen.push(best);
  }
  return chosen;
}

/**
 * Video quota (docs/media.md §8): guarantee at least `videoQuotaPerBatch`
 * video topics per batch when unseen video topics exist in the pool, so the
 * resolver's video-first work actually surfaces. Replaces the lowest-scored
 * non-anchor slots with the highest-scored unseen video topics, then
 * re-runs the variety rules (a swap can create 3+ consecutive same media
 * type). Set FEED_VIDEO_QUOTA=0 to disable.
 */
function applyVideoQuota(
  selected: ScoredCard[],
  scoredCards: ScoredCard[],
  feedCfg: { videoQuotaPerBatch: number; maxConsecutiveSameCategory: number; maxConsecutiveSameMediaType: number },
  protectedSlots: Set<number> = new Set([0])
): ScoredCard[] {
  const quota = feedCfg.videoQuotaPerBatch;
  if (quota <= 0 || selected.length === 0) return selected;
  const videosInBatch = selected.filter((sc) => sc.dominantMediaType === 'video').length;
  if (videosInBatch >= quota) return selected;

  const inBatch = new Set(selected.map((sc) => sc.card.id));
  const videoCandidates = scoredCards
    .filter((sc) => sc.dominantMediaType === 'video' && !inBatch.has(sc.card.id))
    .sort((a, b) => b.finalScore - a.finalScore);
  if (videoCandidates.length === 0) return selected;

  const need = Math.min(quota - videosInBatch, videoCandidates.length);
  const replaceable = selected
    .map((sc, i) => ({ sc, i }))
    .filter(({ i }) => !protectedSlots.has(i))
    .sort((a, b) => a.sc.finalScore - b.sc.finalScore)
    .slice(0, need);

  const result = [...selected];
  const swappedIn = new Set<number>();
  replaceable.forEach(({ i }, k) => {
    result[i] = videoCandidates[k];
    swappedIn.add(i);
  });

  return enforceVarietyRules(
    result,
    feedCfg.maxConsecutiveSameCategory,
    feedCfg.maxConsecutiveSameMediaType,
    new Set([...protectedSlots, ...swappedIn])
  );
}

/**
 * Core dynamic recommendation feed generator.
 * Implements Sections 1, 4, 5, and 6 of feed-improvements_f336f8ba.md
 * behind configurable feature flags, with deterministic per-batch placement.
 */
export function generateFeed(request: FeedRequest, now: number = Date.now()): FeedResponse {
  const {
    curationType = 'automatic',
    seenIds = [],
    excludeIds = [],
    seenTitles = [],
    skippedIds = [],
    skippedTitles = [],
    lastVisitAt,
    since,
    includeTodayFeature = true,
    sharedTopicId,
    batchSeed,
    limit = getFeedConfig().defaultBatchSize,
  } = request;

  const parsedSince =
    typeof since === 'number'
      ? since
      : typeof since === 'string' && since.trim()
      ? Date.parse(since)
      : NaN;
  const effectiveLastVisitAt =
    typeof lastVisitAt === 'number' && Number.isFinite(lastVisitAt) && lastVisitAt > 0
      ? lastVisitAt
      : Number.isFinite(parsedSince) && parsedSince > 0
      ? parsedSince
      : undefined;

  const feedCfg = getFeedConfig();
  const flags = feedCfg.flags;
  const rankCfg = getRankingConfig();

  const pool = getCardsInPool().map((c) => stripReportedMediaFromCard(c).card);
  backfillTakeaways(pool);

  const deviceId = request.deviceId;
  const downvotedIds = deviceId ? getDownvotedCardIds(deviceId) : new Set<string>();

  const mergedSeenIds = Array.from(new Set([...seenIds, ...excludeIds]));
  const seenSet = new Set(mergedSeenIds);
  for (const id of downvotedIds) seenSet.add(id);

  const seenTitleKeys = new Set(seenTitles.map((t) => normalizeTopicKey(t)).filter(Boolean));
  pool.forEach((c) => {
    if (seenSet.has(c.id)) {
      seenTitleKeys.add(normalizeTopicKey(c.title));
    }
  });

  // Deduplicate pool by normalized title key
  const poolByTitleKey = new Map<string, RiffleCard>();
  pool.forEach((card) => {
    const key = normalizeTopicKey(card.title);
    if (!poolByTitleKey.has(key)) {
      poolByTitleKey.set(key, card);
    }
  });
  const uniquePool = Array.from(poolByTitleKey.values());

  // Eligible cards: active (non-retired), pass MIN_FACTS, not hard-excluded.
  // If a sharedTopicId deep-link is active, keep it eligible even if seen earlier (unless retired/downvoted).
  const eligibleCards = uniquePool.filter(
    (card) =>
      !card.retiredAt &&
      (meetsMinFacts(card) || isVerbatimCard(card)) &&
      !downvotedIds.has(card.id) &&
      (card.id === sharedTopicId ||
        (!seenSet.has(card.id) && !seenTitleKeys.has(normalizeTopicKey(card.title))))
  );

  if (eligibleCards.length <= limit * 2 && !process.env.NODE_TEST_CONTEXT) {
    refreshContentPool().catch((err) => console.warn('[FeedEngine] Pool replenish notice:', err));
  }

  if (eligibleCards.length === 0) {
    return {
      cards: [],
      stats: {
        totalPoolSize: uniquePool.length,
        trendingCount: 0,
        controlCount: 0,
        wildcardCount: 0,
        newArrivalsCount: 0,
        skippedResurfacedCount: 0,
        probationCount: 0,
        returnedCount: 0,
      },
    };
  }

  // Deterministic PRNG per batch
  const effectiveSeed =
    batchSeed ??
    `${deviceId || 'anonymous'}:${mergedSeenIds.length}:${skippedIds.length}:${limit}:${curationType}`;
  const rng = createSeededRng(effectiveSeed);

  // Build skipped candidate lookup (client-provided + server fallback when pools flag enabled)
  const skippedIdSet = new Set(skippedIds);
  if (flags.poolsVarietyAndResurfacing && deviceId && skippedIds.length === 0) {
    for (const id of getSkippedCardIds(deviceId, now, feedCfg.resurfaceCooldownMs)) {
      if (!seenSet.has(id) && !downvotedIds.has(id)) skippedIdSet.add(id);
    }
  }
  const skippedTitleSet = new Set(skippedTitles.map((t) => normalizeTopicKey(t)).filter(Boolean));

  const cardIdToGroup = new Map<string, string>();
  const cardIdToTitle = new Map<string, string>();
  for (const card of uniquePool) {
    cardIdToGroup.set(card.id, getCardCategoryKey(card));
    cardIdToTitle.set(card.id, card.title);
  }

  const alphaEff = deviceId
    ? effectivePersonalizationStrength(countDeviceSignals(deviceId), rankCfg)
    : 0;
  const legacyAffinityMap = deviceId
    ? getCategoryAffinity(deviceId, (id) => cardIdToGroup.get(id))
    : new Map<string, number>();
  const softAffinityMap = deviceId
    ? getSoftPenalizedCategoryAffinity(deviceId, (id) => cardIdToGroup.get(id), now)
    : new Map<string, number>();
  const sessionDampenings = deviceId ? getActiveSessionDampenings(deviceId) : [];

  const engagedTitles = new Set<string>();
  if (deviceId) {
    for (const id of getEngagedCardIds(deviceId)) {
      const t = cardIdToTitle.get(id);
      if (t) engagedTitles.add(t);
    }
  }

  // Layer B catalogue baseline stats
  const deviceDownRates = getAllDeviceDownvoteRates();
  const { catalogDownRate, catalogMu, deviceDownRates: resolvedRates } = getCatalogDownvoteStats(
    now,
    deviceDownRates.size > 0 ? deviceDownRates : undefined
  );

  const useNewScoring = flags.newThumbsDownAlgorithm && !flags.thumbsDownShadowMode;

  const scoredCards: ScoredCard[] = eligibleCards.map((card) => {
    const metric = getMetricRecord(card.id);
    const categoryKey = getCardCategoryKey(card);
    const dominantMediaType = getDominantMediaType(card);
    const isColdStart = metric.impressions < rankCfg.coldStartThreshold;
    const isSkippedCandidate =
      flags.poolsVarietyAndResurfacing &&
      (skippedIdSet.has(card.id) || skippedTitleSet.has(normalizeTopicKey(card.title)));

    // Added/published timestamp for New Since Last Visit check
    const addedTs = Date.parse(card.publishedAt || card.addedAt || metric.createdAt || '') || 0;
    const isRecentEnough = addedTs > 0 && now - addedTs <= feedCfg.newArrivalMaxAgeMs;
    const isAddedSinceLastVisit = effectiveLastVisitAt ? addedTs > effectiveLastVisitAt : isRecentEnough;
    const isNewArrival = !isSkippedCandidate && (effectiveLastVisitAt ? isAddedSinceLastVisit : isRecentEnough);

    // Legacy score
    const legacyGlobalQuality = calculateGlobalQuality(metric, rankCfg, now);

    // Calibrated Layer B score
    const evalDisapproval = evaluateCardDisapproval({
      record: metric,
      deviceDownRates: resolvedRates,
      catalogDownRate,
      catalogMu,
      now,
      cfg: feedCfg,
    });
    if (evalDisapproval.isDampened) {
      markCardEverDampened(card.id);
    }
    const calibratedGlobalQuality = calculateCalibratedGlobalQuality(
      metric,
      evalDisapproval.dampener,
      rankCfg,
      now
    );

    const computePersonal = (affMap: Map<string, number>) => {
      let rel = 0;
      let matchedCategoryLabel: string | null = null;
      let matchedRelatedTitle: string | null = null;
      const catAff = affMap.get(categoryKey) || 0;
      if (alphaEff > 0) {
        if (catAff > 0) matchedCategoryLabel = formatCategoryLabel(card);
        const related = card.relatedTopics || [];
        let overlap = 0;
        if (related.length > 0 && engagedTitles.size > 0) {
          let hits = 0;
          for (const rt of related) {
            if (engagedTitles.has(rt)) {
              hits += 1;
              if (!matchedRelatedTitle) matchedRelatedTitle = rt;
            }
          }
          overlap = hits / related.length;
        }
        rel = calculatePersonalRelevance(catAff, overlap, rankCfg);
      }
      return { rel, catAff, matchedCategoryLabel, matchedRelatedTitle };
    };

    const legacyPers = computePersonal(legacyAffinityMap);
    const softPers = computePersonal(softAffinityMap);

    const legacyFinalScore = calculateFinalScore(legacyGlobalQuality, legacyPers.rel, alphaEff);
    const sessionMultiplier = getSessionDampenMultiplier(
      extractTopicTags(card),
      sessionDampenings,
      feedCfg
    );
    const calibratedFinalScore =
      calculateFinalScore(calibratedGlobalQuality, softPers.rel, alphaEff) * sessionMultiplier;

    return {
      card,
      categoryKey,
      dominantMediaType,
      globalQuality: useNewScoring ? calibratedGlobalQuality : legacyGlobalQuality,
      personalRelevance: useNewScoring ? softPers.rel : legacyPers.rel,
      finalScore: useNewScoring ? calibratedFinalScore : legacyFinalScore,
      calibratedGlobalQuality,
      calibratedPersonalRelevance: softPers.rel,
      calibratedFinalScore,
      dampener: evalDisapproval.dampener,
      relativeDislike: evalDisapproval.relativeDislike,
      anchorExcluded: evalDisapproval.anchorExcluded,
      isDampened: evalDisapproval.isDampened,
      isColdStart,
      isWildcard: false,
      isNewArrival,
      isSkippedCandidate,
      pool: 'matched',
      matchedCategoryLabel: useNewScoring ? softPers.matchedCategoryLabel : legacyPers.matchedCategoryLabel,
      matchedRelatedTitle: useNewScoring ? softPers.matchedRelatedTitle : legacyPers.matchedRelatedTitle,
      impressions: metric.impressions,
      userCategoryAffinity: useNewScoring ? softPers.catAff : legacyPers.catAff,
    };
  });

  // -------------------------------------------------------------------------
  // Legacy Partition & Blend path when poolsVarietyAndResurfacing flag is OFF
  // -------------------------------------------------------------------------
  if (!flags.poolsVarietyAndResurfacing) {
    const picked = new Set<string>();
    const wildcardSelected: ScoredCard[] = [];
    const hasInferred = alphaEff > 0.05 && (legacyAffinityMap.size > 0 || engagedTitles.size > 0);
    if (hasInferred && rankCfg.explorationFraction > 0 && limit >= 2) {
      const wildcardBudget = Math.max(1, Math.floor(limit * rankCfg.explorationFraction));
      const outside = scoredCards.filter((sc) => sc.personalRelevance <= 0.01);
      const expPool =
        outside.length >= wildcardBudget
          ? outside
          : [...scoredCards].sort((a, b) => a.personalRelevance - b.personalRelevance).slice(0, wildcardBudget * 3);
      for (const wc of pickCategoryDiverseLegacy(expPool, wildcardBudget, picked, rng)) {
        wc.isWildcard = true;
        wc.pool = 'wildcard';
        wildcardSelected.push(wc);
      }
    }
    const coldPool = scoredCards.filter((sc) => !picked.has(sc.card.id) && sc.isColdStart);
    const estPool = scoredCards.filter((sc) => !picked.has(sc.card.id) && !sc.isColdStart);
    const remainingTarget = Math.max(0, limit - wildcardSelected.length);
    const coldBudget =
      remainingTarget > 0 ? Math.min(remainingTarget, Math.max(1, Math.floor(limit * rankCfg.coldStartFraction))) : 0;
    const coldSelected = pickCategoryDiverseLegacy(coldPool, coldBudget, picked, rng);
    const estTarget = Math.max(0, remainingTarget - coldSelected.length);
    const estSelected = pickCategoryDiverseLegacy(estPool, estTarget, picked, rng);
    const stillNeeded = Math.max(0, remainingTarget - coldSelected.length - estSelected.length);
    const topUpSelected =
      stillNeeded > 0
        ? pickCategoryDiverseLegacy([...estPool, ...coldPool], stillNeeded, picked, rng)
        : [];
    const selected = enforceVarietyRules(
      [...estSelected, ...coldSelected, ...topUpSelected, ...wildcardSelected].slice(0, limit),
      feedCfg.maxConsecutiveSameCategory,
      feedCfg.maxConsecutiveSameMediaType
    );
    return finalizeFeedResponse({
      selected,
      scoredCards,
      uniquePoolLength: uniquePool.length,
      curationType,
      deviceId,
      alphaEff,
      personalReasonThreshold: rankCfg.personalReasonThreshold,
      legacyMode: true,
      now,
      shadowMode: flags.newThumbsDownAlgorithm && flags.thumbsDownShadowMode,
      hasSinceCutoff: Boolean(effectiveLastVisitAt),
    });
  }

  // -------------------------------------------------------------------------
  // Section 5: 5-Pool Partition, Saturation Shift, Probation, & Variety Rules
  // -------------------------------------------------------------------------
  const freshCandidates = scoredCards.filter((sc) => !sc.isSkippedCandidate);
  const skippedCandidates = scoredCards
    .filter((sc) => sc.isSkippedCandidate)
    .sort((a, b) => b.finalScore - a.finalScore);

  const seenRatio = 1 - freshCandidates.length / Math.max(1, uniquePool.length);
  const isSaturated = seenRatio >= feedCfg.catalogueSaturationThreshold;

  const qualityMedian = medianOf(freshCandidates.map((sc) => sc.globalQuality));
  const activeAffinities = Array.from((useNewScoring ? softAffinityMap : legacyAffinityMap).values());
  const affinityMedian = medianOf(activeAffinities);

  const picked = new Set<string>();
  const batchSlots: Array<ScoredCard | null> = new Array(Math.min(limit, eligibleCards.length)).fill(null);

  const takeFrom = (candidates: ScoredCard[], count: number, poolName: FeedPoolType): ScoredCard[] => {
    const out: ScoredCard[] = [];
    for (const sc of candidates) {
      if (out.length >= count) break;
      if (picked.has(sc.card.id)) continue;
      picked.add(sc.card.id);
      sc.pool = poolName;
      if (poolName === 'wildcard') sc.isWildcard = true;
      out.push(sc);
    }
    return out;
  };

  const pinnedPositions = new Set<number>([0]);

  // 1. Slot 0: Pinned Shared Deep-Link Topic (if ?t=<topicId> active) -> Slot 1 Today's Topic,
  //    or Slot 0 Featured "Today's Topic" (global per UTC day) -> otherwise Anchor pick.
  const dailyFeatureId = includeTodayFeature
    ? (request.todayFeatureCardId ?? getCachedDailyFeatureTopicId(new Date(now).toISOString().slice(0, 10)))
    : null;
  const sharedCard = sharedTopicId
    ? scoredCards.find((sc) => sc.card.id === sharedTopicId && !picked.has(sc.card.id))
    : undefined;
  const dailyFeatureCard = dailyFeatureId
    ? freshCandidates.find(
        (sc) => sc.card.id === dailyFeatureId && !picked.has(sc.card.id) && sc.card.id !== sharedCard?.card.id
      )
    : undefined;

  if (sharedCard && batchSlots.length > 0) {
    picked.add(sharedCard.card.id);
    sharedCard.pool = sharedCard.card.id === dailyFeatureId ? 'today_feature' : 'anchor';
    batchSlots[0] = sharedCard;
    if (dailyFeatureCard && batchSlots.length > 1) {
      picked.add(dailyFeatureCard.card.id);
      dailyFeatureCard.pool = 'today_feature';
      batchSlots[1] = dailyFeatureCard;
      pinnedPositions.add(1);
    }
  } else if (dailyFeatureCard && batchSlots.length > 0) {
    picked.add(dailyFeatureCard.card.id);
    dailyFeatureCard.pool = 'today_feature';
    batchSlots[0] = dailyFeatureCard;
  } else {
    const anchorPool = shuffleDeterministic(freshCandidates, rng)
      .filter((sc) => (useNewScoring ? !sc.anchorExcluded : true))
      .sort((a, b) => b.finalScore - a.finalScore);
    const anchorFallbackPool = shuffleDeterministic(freshCandidates, rng).sort(
      (a, b) => b.finalScore - a.finalScore
    );
    const anchorPicks = takeFrom(
      anchorPool.length > 0 ? anchorPool : anchorFallbackPool,
      Math.min(feedCfg.poolAnchorCount, batchSlots.length),
      'anchor'
    );
    if (anchorPicks[0]) {
      batchSlots[0] = anchorPicks[0];
    }
  }
  const slotZeroAnchor = batchSlots[0];

  // 2. Returning visitor New Arrivals: surface unseen topics published since `since` / `lastVisitAt` immediately
  const newArrivalCandidates = shuffleDeterministic(
    freshCandidates.filter((sc) => !picked.has(sc.card.id) && sc.isNewArrival),
    rng
  ).sort((a, b) => {
    if (effectiveLastVisitAt) {
      const tsA = Date.parse(a.card.publishedAt || a.card.addedAt || '') || 0;
      const tsB = Date.parse(b.card.publishedAt || b.card.addedAt || '') || 0;
      if (tsB !== tsA) return tsB - tsA;
    }
    return b.finalScore - a.finalScore;
  });
  const newArrivalsQuota = effectiveLastVisitAt
    ? Math.min(newArrivalCandidates.length, Math.max(feedCfg.poolNewArrivalsMax, Math.max(0, limit - 2)))
    : isSaturated
      ? Math.min(newArrivalCandidates.length, feedCfg.poolNewArrivalsMax + 1)
      : feedCfg.poolNewArrivalsMax;
  const newArrivalPicks = takeFrom(newArrivalCandidates, newArrivalsQuota, 'new_arrivals');

  // 3. Skipped (resurfaced): up to 2 at Slots 4 & 8 (0-indexed [3, 7]), or shifted when saturated
  const maxSkippedQuota = isSaturated
    ? Math.min(skippedCandidates.length, Math.max(feedCfg.poolSkippedMax, Math.ceil(limit * 0.3)))
    : Math.min(feedCfg.poolSkippedMax, skippedCandidates.length);
  const skippedPicks = takeFrom(skippedCandidates, maxSkippedQuota, 'skipped');
  skippedPicks.forEach((sc, idx) => {
    const preferredPos = feedCfg.skippedSlotPositions[idx];
    if (preferredPos !== undefined && preferredPos < batchSlots.length && !batchSlots[preferredPos]) {
      batchSlots[preferredPos] = sc;
      pinnedPositions.add(preferredPos);
    } else {
      const openIdx = batchSlots.findIndex((s, i) => i > 0 && s === null);
      if (openIdx !== -1) {
        batchSlots[openIdx] = sc;
        pinnedPositions.add(openIdx);
      }
    }
  });

  // 4. Wildcard: up to 2 unseen, quality above median, user affinity below median
  const wildcardCandidates = shuffleDeterministic(
    freshCandidates.filter((sc) => {
      if (picked.has(sc.card.id)) return false;
      const aboveMedianQuality = sc.globalQuality >= qualityMedian;
      if (activeAffinities.length > 0) {
        return aboveMedianQuality && sc.userCategoryAffinity < affinityMedian;
      }
      return aboveMedianQuality && sc.categoryKey !== slotZeroAnchor?.categoryKey;
    }),
    rng
  ).sort((a, b) => b.globalQuality - a.globalQuality);
  const wildcardPicks = takeFrom(wildcardCandidates, feedCfg.poolWildcardMax, 'wildcard');

  // 5. Probation & Recovery (Section 4 Layer B #6): ~5% mid-feed slots for dampened topics
  const dampenedPool = shuffleDeterministic(
    freshCandidates.filter((sc) => !picked.has(sc.card.id) && sc.isDampened),
    rng
  ).sort((a, b) => b.finalScore - a.finalScore);
  const probationQuota =
    dampenedPool.length > 0 && batchSlots.length >= 6 && rng() < feedCfg.probationSlotFraction * limit
      ? 1
      : 0;
  const probationPicks = takeFrom(dampenedPool, probationQuota, 'probation');

  // 6. Matched fresh (remainder) + fallback for any empty pool
  const openSlotCount = batchSlots.filter((s) => s === null).length;
  const remainingNeeded = Math.max(
    0,
    openSlotCount - newArrivalPicks.length - wildcardPicks.length - probationPicks.length
  );
  const matchedCandidates = shuffleDeterministic(
    freshCandidates.filter((sc) => !picked.has(sc.card.id)),
    rng
  ).sort((a, b) => b.finalScore - a.finalScore);
  const matchedPicks = takeFrom(matchedCandidates, remainingNeeded, 'matched');

  // Place New Since Last Visit immediately beneath Today's Topic when `since` / `lastVisitAt` is supplied;
  // otherwise interleave new arrivals, wildcards, probation, and matched cleanly.
  const midPoolQueue: ScoredCard[] = [];
  if (effectiveLastVisitAt) {
    midPoolQueue.push(...newArrivalPicks);
    const maxRestLen = Math.max(matchedPicks.length, wildcardPicks.length, probationPicks.length);
    for (let i = 0; i < maxRestLen; i++) {
      if (matchedPicks[i]) midPoolQueue.push(matchedPicks[i]);
      if (wildcardPicks[i]) midPoolQueue.push(wildcardPicks[i]);
      if (probationPicks[i]) midPoolQueue.push(probationPicks[i]);
    }
  } else {
    const maxQueueLen = Math.max(
      newArrivalPicks.length,
      wildcardPicks.length,
      probationPicks.length,
      matchedPicks.length
    );
    for (let i = 0; i < maxQueueLen; i++) {
      if (matchedPicks[i]) midPoolQueue.push(matchedPicks[i]);
      if (newArrivalPicks[i]) midPoolQueue.push(newArrivalPicks[i]);
      if (wildcardPicks[i]) midPoolQueue.push(wildcardPicks[i]);
      if (probationPicks[i]) midPoolQueue.push(probationPicks[i]);
    }
  }

  let qIdx = 0;
  for (let i = 0; i < batchSlots.length; i++) {
    if (!batchSlots[i] && qIdx < midPoolQueue.length) {
      batchSlots[i] = midPoolQueue[qIdx++];
    }
  }

  // Final fallback: if still short (e.g. skipped slots couldn't fill, or high saturation),
  // top up from any remaining unseen eligible cards (never repeating completed topics).
  const leftoverFresh = shuffleDeterministic(
    scoredCards.filter((sc) => !picked.has(sc.card.id)),
    rng
  ).sort((a, b) => b.finalScore - a.finalScore);
  let lIdx = 0;
  for (let i = 0; i < batchSlots.length; i++) {
    if (!batchSlots[i] && lIdx < leftoverFresh.length) {
      const sc = leftoverFresh[lIdx++];
      picked.add(sc.card.id);
      sc.pool = sc.isSkippedCandidate ? 'skipped' : 'matched';
      batchSlots[i] = sc;
    }
  }

  const compactSelected = batchSlots.filter((s): s is ScoredCard => s !== null);
  const varietyOrdered = enforceVarietyRules(
    compactSelected,
    feedCfg.maxConsecutiveSameCategory,
    feedCfg.maxConsecutiveSameMediaType,
    pinnedPositions
  );

  // Consume short-term session dampening slots for this device
  if (deviceId && useNewScoring) {
    consumeSessionDampeningSlots(deviceId, varietyOrdered.length);
  }

  return finalizeFeedResponse({
    selected: varietyOrdered,
    scoredCards,
    uniquePoolLength: uniquePool.length,
    curationType,
    deviceId,
    alphaEff,
    personalReasonThreshold: rankCfg.personalReasonThreshold,
    legacyMode: false,
    now,
    shadowMode: flags.newThumbsDownAlgorithm && flags.thumbsDownShadowMode,
    hasSinceCutoff: Boolean(effectiveLastVisitAt),
    protectedSlots: sharedCard && dailyFeatureCard ? new Set([0, 1]) : new Set([0]),
  });
}

function finalizeFeedResponse(params: {
  selected: ScoredCard[];
  scoredCards: ScoredCard[];
  uniquePoolLength: number;
  curationType: 'automatic' | 'user_theme';
  deviceId?: string;
  alphaEff: number;
  personalReasonThreshold: number;
  legacyMode: boolean;
  now: number;
  shadowMode: boolean;
  hasSinceCutoff?: boolean;
  protectedSlots?: Set<number>;
}): FeedResponse {
  const {
    selected,
    scoredCards,
    uniquePoolLength,
    curationType,
    deviceId,
    alphaEff,
    personalReasonThreshold,
    legacyMode,
    now,
    shadowMode,
    hasSinceCutoff = false,
    protectedSlots = new Set([0]),
  } = params;

  const selectedTitleKeys = new Set<string>();
  const dedupedSelected: ScoredCard[] = [];
  for (const sc of selected) {
    const titleKey = normalizeTopicKey(sc.card.title);
    if (selectedTitleKeys.has(titleKey)) continue;
    selectedTitleKeys.add(titleKey);
    dedupedSelected.push(sc);
  }

  // Video quota: guarantee the batch surfaces at least N video topics (see
  // applyVideoQuota). Runs on both the legacy and 5-pool paths.
  const finalSelected = applyVideoQuota(
    dedupedSelected,
    scoredCards,
    getFeedConfig(),
    protectedSlots
  );

  const topGlobalQuality = finalSelected.reduce((m, sc) => Math.max(m, sc.globalQuality), 0);
  const nowIso = new Date(now).toISOString();
  const decisions: FeedDecisionRecord[] = [];

  const selectedCards: RiffleCard[] = finalSelected.map((sc, idx) => {
    const isTopGlobal =
      !sc.isColdStart && !sc.isWildcard && sc.globalQuality >= topGlobalQuality * 0.99;
    const reason = derivePoolReason(
      sc,
      alphaEff,
      personalReasonThreshold,
      legacyMode,
      isTopGlobal
    );
    const out: RiffleCard = {
      ...sc.card,
      isTodayFeature: sc.pool === 'today_feature',
      isTodaysTopic: sc.pool === 'today_feature',
      isNewSinceLastVisit: hasSinceCutoff && sc.pool === 'new_arrivals',
      metadata: {
        ...sc.card.metadata,
        curationType,
        slotIndex: idx + 1,
        rankScore: Number(sc.finalScore.toFixed(4)),
        feedReason: reason,
        feedPool: sc.pool,
        isResurfaced: sc.pool === 'skipped',
      },
    };
    const record: FeedDecisionRecord = {
      deviceId: deviceId || 'anonymous',
      cardId: sc.card.id,
      title: sc.card.title,
      slotIndex: idx + 1,
      globalQuality: Number(sc.globalQuality.toFixed(4)),
      personalRelevance: Number(sc.personalRelevance.toFixed(4)),
      finalScore: Number(sc.finalScore.toFixed(4)),
      reason,
      coldStart: sc.isColdStart,
      wildcard: sc.isWildcard,
      pool: sc.pool,
      isResurfaced: sc.pool === 'skipped',
      createdAt: nowIso,
    };
    if (shadowMode || sc.isDampened) {
      record.shadowGlobalQuality = Number(sc.calibratedGlobalQuality.toFixed(4));
      record.shadowFinalScore = Number(sc.calibratedFinalScore.toFixed(4));
      record.shadowDampener = Number(sc.dampener.toFixed(4));
      record.relativeDislike = Number(sc.relativeDislike.toFixed(4));
    }
    decisions.push(record);
    return out;
  });

  logFeedDecisions(decisions);

  return {
    cards: selectedCards,
    stats: {
      totalPoolSize: uniquePoolLength,
      trendingCount: scoredCards.filter((sc) => !sc.isColdStart).length,
      controlCount: scoredCards.filter((sc) => sc.isColdStart).length,
      wildcardCount: finalSelected.filter((sc) => sc.pool === 'wildcard').length,
      newArrivalsCount: finalSelected.filter((sc) => sc.pool === 'new_arrivals').length,
      skippedResurfacedCount: finalSelected.filter((sc) => sc.pool === 'skipped').length,
      probationCount: finalSelected.filter((sc) => sc.pool === 'probation').length,
      videoCount: finalSelected.filter((sc) => sc.dominantMediaType === 'video').length,
      returnedCount: selectedCards.length,
    },
  };
}
