import { SmartScrollCard, FeedRequest, FeedResponse, FeedDecisionRecord } from './types.js';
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
 * Backfill (docs/smartscroll-v2.md §2.1): pool entries harvested before the
 * summary card existed carry no takeaways. Derive them on the fly with the
 * same deterministic extraction used at harvest time and write them back into
 * the in-memory pool so each card is only computed once per process.
 */
function backfillTakeaways(pool: SmartScrollCard[]): void {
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
 * generator need (docs/smartscroll-improvements.md §2).
 */
interface ScoredCard {
  card: SmartScrollCard;
  globalQuality: number;
  personalRelevance: number;
  finalScore: number;
  isColdStart: boolean;
  impressions: number;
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
    const lookAhead = Math.min(byScore.length, 12);
    for (let i = 0; i < lookAhead; i++) {
      const sc = byScore[i];
      if (used.has(sc.card.id)) continue;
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
 * Derive an honest selection reason from the real ranking inputs
 * (docs/smartscroll-improvements.md §2 + §1.2). Returns null when no honest
 * reason exists — the UI then shows nothing rather than inventing one.
 */
function deriveReason(sc: ScoredCard, alphaEff: number, isTopGlobal: boolean, threshold: number): string | null {
  // Personal match first (most informative; the "you shape your feed" pillar).
  // Requires the user to have enough signal (α ramped) and a genuine match.
  if (alphaEff > 0.05 && sc.personalRelevance >= threshold) {
    return 'Because you explored similar topics';
  }
  if (sc.isColdStart) return 'New topic';
  if (isTopGlobal) return 'Popular with readers';
  return null;
}

/**
 * Core dynamic recommendation feed generator (docs/smartscroll-improvements.md §2).
 *
 * Ranks each eligible card by a blended score — the global quality prior
 * (completion, Go Deeper, saves, shares, feedback, return visits, freshness)
 * scaled by the requesting device's personal relevance (category affinity +
 * related-topics overlap). Reserves a cold-start exposure budget for new /
 * low-traffic cards, keeps the feed category-diverse, derives an honest
 * reason per card, and writes the full decision to the audit trail.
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
  const poolByTitleKey = new Map<string, SmartScrollCard>();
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

  // If pool has cards but all were seen, trigger background refresh to ingest new topics,
  // and do NOT recycle old cards so topics never repeat in the user's feed
  if (eligibleCards.length === 0) {
    refreshContentPool().catch((err) => console.warn('[FeedEngine] Pool replenish notice:', err));
    return {
      cards: [],
      stats: {
        totalPoolSize: uniquePool.length,
        trendingCount: 0,
        controlCount: 0,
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
    if (alphaEff > 0) {
      const group = card.metadata.narrativeGroup || 'UNKNOWN';
      const categoryAffinity = affinityMap.get(group) || 0;
      const related = card.relatedTopics || [];
      let overlap = 0;
      if (related.length > 0 && engagedTitles.size > 0) {
        let hits = 0;
        for (const rt of related) if (engagedTitles.has(rt)) hits += 1;
        overlap = hits / related.length;
      }
      personalRelevance = calculatePersonalRelevance(categoryAffinity, overlap, cfg);
    }

    const finalScore = calculateFinalScore(globalQuality, personalRelevance, alphaEff);
    return { card, globalQuality, personalRelevance, finalScore, isColdStart, impressions: metric.impressions };
  });

  // 3. Partition into cold-start (guaranteed exposure budget) and established.
  const coldStartPool = scoredCards.filter((sc) => sc.isColdStart);
  const establishedPool = scoredCards.filter((sc) => !sc.isColdStart);

  // Reserve a fraction of the feed for new / low-traffic cards so new content
  // can be evaluated without being buried (brief: cold-start strategy).
  const coldBudget = Math.max(1, Math.floor(limit * cfg.coldStartFraction));

  const picked = new Set<string>();
  const selected: ScoredCard[] = [];

  // Draw cold-start cards first (category-diverse), then established cards.
  selected.push(...pickCategoryDiverse(coldStartPool, coldBudget, picked));
  selected.push(...pickCategoryDiverse(establishedPool, limit - selected.length, picked));

  // Backfill: if a partition was short, top up from the rest so the feed is
  // full (still category-diverse).
  if (selected.length < limit) {
    const remaining = scoredCards.filter((sc) => !picked.has(sc.card.id));
    selected.push(...pickCategoryDiverse(remaining, limit - selected.length, picked));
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

  const selectedCards: SmartScrollCard[] = finalSelected.map((sc, idx) => {
    const isTopGlobal = !sc.isColdStart && sc.globalQuality >= topGlobalQuality * 0.99;
    const reason = deriveReason(sc, alphaEff, isTopGlobal, cfg.personalReasonThreshold);
    const out: SmartScrollCard = {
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
      returnedCount: selectedCards.length,
    },
  };
}
