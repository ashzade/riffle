import { RiffleCard, FeedRequest, FeedResponse, FeedDecisionRecord } from './types.js';
import { getCardsInPool, refreshContentPool } from './contentPool.js';
import { getMetricRecord } from './metricsStore.js';
import {
  calculateGlobalQuality,
  calculatePersonalRelevance,
  calculateFinalScore,
  effectivePersonalizationStrength,
  getRankingConfig,
} from './qualityScore.js';
import { countDeviceSignals, getEngagedCardIds, getCategoryAffinity } from './userSignals.js';
import { logFeedDecisions } from './auditLog.js';
import { buildTakeaways, estimateReadSeconds } from '../src/utils/takeaways.js';
import { normalizeTopicKey } from './textUtils.js';

/**
 * Backfill (docs/riffle-v2.md §2.1): pool entries harvested before the
 * summary card existed carry no takeaways. Derive them on the fly with the
 * same deterministic extraction used at harvest time and write them back into
 * the in-memory pool so each card is only computed once per process.
 */
function backfillTakeaways(pool: RiffleCard[]): void {
  for (const card of pool) {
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

/**
 * A scored candidate card carrying every input the audit trail and reason
 * generator need (docs/riffle-improvements.md §2).
 */
interface ScoredCard {
  card: RiffleCard;
  globalQuality: number;
  personalRelevance: number;
  finalScore: number;
  isColdStart: boolean;
  isWildcard: boolean;
  matchedCategoryLabel: string | null;
  matchedRelatedTitle: string | null;
  impressions: number;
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

/**
 * Pick up to `count` cards from `pool` using category multiplexing: among the
 * highest-scored candidates, prefer the least-recently-chosen narrative group
 * so no single category dominates a contiguous run of the feed (preserves the
 * "discover odd topics" promise). Falls back to any remaining card to avoid
 * stalling. Mutates `alreadyPicked` and returns the chosen cards in pick order.
 */
function pickCategoryDiverse(
  pool: ScoredCard[],
  count: number,
  alreadyPicked: Set<string>
): ScoredCard[] {
  const chosen: ScoredCard[] = [];
  const remaining = pool.filter((sc) => !alreadyPicked.has(sc.card.id));
  if (remaining.length === 0 || count <= 0) return chosen;

  // Sort descending by final score; we draw with a bounded look-ahead that
  // prefers the least-used category, tie-breaking by score.
  const byScore = [...remaining].sort((a, b) => b.finalScore - a.finalScore);
  const groupCursor: Record<string, number> = {};
  const used = new Set<string>();

  while (chosen.length < count) {
    let best: ScoredCard | null = null;
    let bestKey = Infinity;
    let scannedUnused = 0;
    for (let i = 0; i < byScore.length && scannedUnused < 12; i++) {
      const sc = byScore[i];
      if (used.has(sc.card.id)) continue;
      scannedUnused += 1;
      const group = sc.card.metadata.narrativeGroup || 'UNKNOWN';
      const key = groupCursor[group] || 0;
      if (key < bestKey) {
        best = sc;
        bestKey = key;
      }
    }
    if (!best) break;
    const group = best.card.metadata.narrativeGroup || 'UNKNOWN';
    groupCursor[group] = (groupCursor[group] || 0) + 1;
    used.add(best.card.id);
    alreadyPicked.add(best.card.id);
    chosen.push(best);
  }
  return chosen;
}

/**
 * Derive a deterministic, honest selection reason from the real ranking inputs
 * (docs/riffle-improvements.md §1.2, §1.3, §2). Zero AI summarization or
 * rephrasing — strictly template strings from real matched signals. Returns
 * null when no honest reason exists — the UI then shows nothing.
 */
function deriveReason(
  sc: ScoredCard,
  alphaEff: number,
  isTopGlobal: boolean,
  threshold: number
): string | null {
  if (sc.isWildcard) {
    return 'Wildcard';
  }
  if (alphaEff > 0.05 && sc.personalRelevance >= threshold) {
    if (sc.matchedRelatedTitle) {
      return `Related to ${sc.matchedRelatedTitle}`;
    }
    if (sc.matchedCategoryLabel) {
      return `Because you explored ${sc.matchedCategoryLabel}`;
    }
  }
  if (sc.isColdStart) return 'New topic';
  if (isTopGlobal) return 'Popular with readers';
  return null;
}

/**
 * Core dynamic recommendation feed generator (docs/riffle-improvements.md §2).
 *
 * Ranks each eligible card by a blended score — the global quality prior
 * (completion, Go Deeper, saves, shares, feedback, return visits, freshness)
 * scaled by the requesting device's personal relevance (category affinity +
 * related-topics overlap). Reserves a cold-start exposure budget for new /
 * low-traffic cards AND a ~20% Wildcard exploration budget for topics outside
 * the user's inferred interests, keeps the feed category-diverse, derives an
 * honest reason per card, and writes the full decision to the audit trail.
 */
export function generateFeed(request: FeedRequest): FeedResponse {
  const { curationType = 'automatic', seenIds = [], seenTitles = [], limit = 10 } = request;
  const pool = getCardsInPool();
  backfillTakeaways(pool);
  const seenSet = new Set(seenIds);

  const seenTitleKeys = new Set(
    seenTitles.map((t) => normalizeTopicKey(t)).filter(Boolean)
  );

  // Collect titles of any seen cards in the pool
  pool.forEach((c) => {
    if (seenSet.has(c.id)) {
      seenTitleKeys.add(normalizeTopicKey(c.title));
    }
  });

  // Internally deduplicate pool: keep only unique topics by normalized key
  const poolByTitleKey = new Map<string, RiffleCard>();
  pool.forEach((card) => {
    const key = normalizeTopicKey(card.title);
    if (!poolByTitleKey.has(key)) {
      poolByTitleKey.set(key, card);
    }
  });
  const uniquePool = Array.from(poolByTitleKey.values());

  // 1. Client-Side Local Deduplication: drop seen items by ID or normalized title key
  const eligibleCards = uniquePool.filter(
    (card) => !seenSet.has(card.id) && !seenTitleKeys.has(normalizeTopicKey(card.title))
  );

  // Proactively replenish the pool in the background before it runs dry.
  if (eligibleCards.length <= limit * 2) {
    refreshContentPool().catch((err) => console.warn('[FeedEngine] Pool replenish notice:', err));
  }

  // If pool has cards but all were seen, do NOT recycle old cards so topics never repeat
  if (eligibleCards.length === 0) {
    return {
      cards: [],
      stats: {
        totalPoolSize: uniquePool.length,
        trendingCount: 0,
        controlCount: 0,
        wildcardCount: 0,
        returnedCount: 0,
      },
    };
  }

  // 2. Score every eligible card: global quality prior blended with personal
  //    relevance. Without a deviceId the personal term is 0 and the feed is
  //    the pure global quality ranking.
  const cfg = getRankingConfig();
  const deviceId = request.deviceId;

  // Lookup maps (group / title per cardId) built from the full unique pool so
  // engaged cards outside this feed still count toward relevance.
  const cardIdToGroup = new Map<string, string>();
  const cardIdToTitle = new Map<string, string>();
  for (const card of uniquePool) {
    cardIdToGroup.set(card.id, card.metadata.narrativeGroup || 'UNKNOWN');
    cardIdToTitle.set(card.id, card.title);
  }

  // Personalization context. α ramps with the user's signal count, so new
  // users get a pure global feed (no filter bubble).
  const alphaEff = deviceId ? effectivePersonalizationStrength(countDeviceSignals(deviceId), cfg) : 0;
  const affinityMap = deviceId
    ? getCategoryAffinity(deviceId, (id) => cardIdToGroup.get(id))
    : new Map<string, number>();
  const engagedTitles = new Set<string>();
  if (deviceId) {
    for (const id of getEngagedCardIds(deviceId)) {
      const t = cardIdToTitle.get(id);
      if (t) engagedTitles.add(t);
    }
  }

  const scoredCards: ScoredCard[] = eligibleCards.map((card) => {
    const metric = getMetricRecord(card.id);
    const globalQuality = calculateGlobalQuality(metric, cfg);
    const isColdStart = metric.impressions < cfg.coldStartThreshold;

    let personalRelevance = 0;
    let matchedCategoryLabel: string | null = null;
    let matchedRelatedTitle: string | null = null;

    if (alphaEff > 0) {
      const group = card.metadata.narrativeGroup || 'UNKNOWN';
      const categoryAffinity = affinityMap.get(group) || 0;
      if (categoryAffinity > 0) {
        matchedCategoryLabel = formatCategoryLabel(card);
      }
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
      personalRelevance = calculatePersonalRelevance(categoryAffinity, overlap, cfg);
    }

    const finalScore = calculateFinalScore(globalQuality, personalRelevance, alphaEff);
    return {
      card,
      globalQuality,
      personalRelevance,
      finalScore,
      isColdStart,
      isWildcard: false,
      matchedCategoryLabel,
      matchedRelatedTitle,
      impressions: metric.impressions,
    };
  });

  // 3. Partition into Wildcard exploration slots (§1.3), cold-start (§2), and established.
  const picked = new Set<string>();
  const wildcardSelected: ScoredCard[] = [];

  const hasInferredInterests = alphaEff > 0.05 && (affinityMap.size > 0 || engagedTitles.size > 0);
  if (hasInferredInterests && cfg.explorationFraction > 0 && limit >= 2) {
    const wildcardBudget = Math.max(1, Math.floor(limit * cfg.explorationFraction));
    // Candidates strictly outside the user's inferred interests first (0 personalRelevance).
    const outsideInterests = scoredCards.filter((sc) => sc.personalRelevance <= 0.01);
    const explorationPool =
      outsideInterests.length >= wildcardBudget
        ? outsideInterests
        : [...scoredCards].sort((a, b) => a.personalRelevance - b.personalRelevance).slice(0, Math.max(wildcardBudget * 2, outsideInterests.length));

    const chosenWildcards = pickCategoryDiverse(explorationPool, wildcardBudget, picked);
    for (const wc of chosenWildcards) {
      wc.isWildcard = true;
      wildcardSelected.push(wc);
    }
  }

  const coldStartPool = scoredCards.filter((sc) => !picked.has(sc.card.id) && sc.isColdStart);
  const establishedPool = scoredCards.filter((sc) => !picked.has(sc.card.id) && !sc.isColdStart);

  // Reserve a fraction of the remaining slots for new / low-traffic cards so
  // new content can be evaluated without being buried (brief: cold-start strategy).
  const remainingTarget = Math.max(0, limit - wildcardSelected.length);
  const coldBudget = remainingTarget > 0 ? Math.min(remainingTarget, Math.max(1, Math.floor(limit * cfg.coldStartFraction))) : 0;

  const mainSelected: ScoredCard[] = [];
  mainSelected.push(...pickCategoryDiverse(coldStartPool, coldBudget, picked));
  mainSelected.push(...pickCategoryDiverse(establishedPool, remainingTarget - mainSelected.length, picked));

  // Backfill: if a partition was short, top up from the rest so the feed is full.
  if (wildcardSelected.length + mainSelected.length < limit) {
    const remaining = scoredCards.filter((sc) => !picked.has(sc.card.id));
    mainSelected.push(...pickCategoryDiverse(remaining, limit - wildcardSelected.length - mainSelected.length, picked));
  }

  // Interleave Wildcard cards naturally into the feed (never clumped at slot 0).
  const selected: ScoredCard[] = [...mainSelected];
  if (wildcardSelected.length > 0) {
    const stride = Math.max(2, Math.floor((mainSelected.length + wildcardSelected.length) / (wildcardSelected.length + 1)));
    wildcardSelected.forEach((wc, i) => {
      const insertAt = Math.min(selected.length, (i + 1) * stride + i);
      selected.splice(insertAt, 0, wc);
    });
  }

  // 4. Finalize: dedup by title key, derive honest reasons, attach score /
  //    reason metadata, and write the audit trail.
  const selectedTitleKeys = new Set<string>();
  const finalSelected: ScoredCard[] = [];
  for (const sc of selected) {
    const titleKey = normalizeTopicKey(sc.card.title);
    if (selectedTitleKeys.has(titleKey)) continue;
    selectedTitleKeys.add(titleKey);
    finalSelected.push(sc);
    if (finalSelected.length >= limit) break;
  }

  // "Popular with readers" = the top global-quality, non-cold-start card.
  const topGlobalQuality = finalSelected.reduce((m, sc) => Math.max(m, sc.globalQuality), 0);

  const nowIso = new Date().toISOString();
  const decisions: FeedDecisionRecord[] = [];

  const selectedCards: RiffleCard[] = finalSelected.map((sc, idx) => {
    const isTopGlobal = !sc.isColdStart && !sc.isWildcard && sc.globalQuality >= topGlobalQuality * 0.99;
    const reason = deriveReason(sc, alphaEff, isTopGlobal, cfg.personalReasonThreshold);
    const out: RiffleCard = {
      ...sc.card,
      metadata: {
        ...sc.card.metadata,
        curationType,
        slotIndex: idx + 1,
        rankScore: Number(sc.finalScore.toFixed(4)),
        feedReason: reason,
      },
    };
    decisions.push({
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
      createdAt: nowIso,
    });
    return out;
  });

  // Audit: log ranking inputs + outcomes (JSON buffer always; DB mirror is
  // best-effort and no-ops when the DB layer is disabled).
  logFeedDecisions(decisions);

  return {
    cards: selectedCards,
    stats: {
      totalPoolSize: pool.length,
      trendingCount: establishedPool.length,
      controlCount: coldStartPool.length,
      wildcardCount: finalSelected.filter((sc) => sc.isWildcard).length,
      returnedCount: selectedCards.length,
    },
  };
}
