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
import { getMutedCardIds } from './muteStore.js';
import { recordSkipped, getExcludedSkipIds, getResurfacedSkipIds, markResurfaced } from './skipStore.js';
import { getDislikeStats, getCatalogWeightedDislikeRate } from './dislikeStore.js';
import { consumeDampen, DampenEntry } from './sessionSkipStore.js';
import { getFeedConfig } from './feedConfig.js';
import { isFeatureEnabled } from './featureFlags.js';
import { logFeedDecisions } from './auditLog.js';
import { buildTakeaways, estimateReadSeconds } from '../src/utils/takeaways.js';
import { normalizeTopicKey, meetsMinFacts } from './textUtils.js';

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

/** Five-pool engine pool tags (W2.2, docs/feed-improvements.md §5). */
export type FeedPool = 'anchor' | 'new' | 'skipped' | 'wildcard' | 'matched';

/**
 * A scored candidate card carrying every input the audit trail and reason
 * generator need (docs/riffle-improvements.md §2).
 */
interface ScoredCard {
  card: RiffleCard;
  globalQuality: number;
  // W2.3 shadow mode: the new dislike-dampened quality, logged beside the
  // current score with no ranking effect until FF_THUMBS_DOWN promotes it.
  newGlobalQuality: number | null;
  // W2.3: dislikeRate / catalogue μ (1 = at catalogue average).
  dislikeRelative: number;
  personalRelevance: number;
  finalScore: number;
  isColdStart: boolean;
  isWildcard: boolean;
  // W2.1: this card was skipped by the device earlier and is resurfacing.
  isResurfaced: boolean;
  // W2.2: the pool this card was served from (five-pool engine only).
  pool: FeedPool | null;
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
 * Tag-like identifiers for session-dampening comparison (W1.4): the focus
 * tag, narrative group, parent category, and related-topic titles.
 */
function cardTagSet(card: RiffleCard): Set<string> {
  const tags = new Set<string>();
  if (card.focusTag) tags.add(card.focusTag.toLowerCase());
  if (card.metadata.narrativeGroup) tags.add(card.metadata.narrativeGroup.toLowerCase());
  const parent = card.metadata.parentCategory?.replace(/^Category:\s*/i, '').trim();
  if (parent) tags.add(parent.toLowerCase());
  for (const rt of card.relatedTopics || []) tags.add(rt.toLowerCase());
  return tags;
}

function sharedTagCount(a: Set<string>, b: string[]): number {
  let n = 0;
  for (const t of b) if (a.has(t.toLowerCase())) n++;
  return n;
}

/**
 * Deterministic PRNG (mulberry32) for feed placement (W2.4): seeded from
 * (deviceId, batchIndex) so a batch's ordering is stable — the client
 * fresh-feed cache (W1.3) then guarantees Back/forward never reshuffles.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a string hash → uint32 seed. */
export function hashSeed(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * In-place Fisher-Yates shuffle so equal-score candidates (such as cold-start
 * cards) never stay pinned to their static pool insertion order.
 */
function shuffleInPlace<T>(items: T[], rng: () => number = Math.random): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

/**
 * Pick up to `count` cards from `pool` using stochastic category multiplexing:
 * pre-shuffles ties, perturbs each candidate's ordering score within a bounded
 * band (~±28% by default) so sessions vary without burying top content, and
 * samples among the top category-diverse candidates in the look-ahead window
 * so no single category dominates a contiguous run. Does not mutate
 * `sc.finalScore` — honest scores and reasons remain intact for audit logging.
 */
function pickCategoryDiverse(
  pool: ScoredCard[],
  count: number,
  alreadyPicked: Set<string>,
  jitterRatio = 0.28,
  rng: () => number = Math.random
): ScoredCard[] {
  const chosen: ScoredCard[] = [];
  const remaining = pool.filter((sc) => !alreadyPicked.has(sc.card.id));
  if (remaining.length === 0 || count <= 0) return chosen;

  // Shuffle first so tied scores are broken randomly every request.
  shuffleInPlace(remaining, rng);

  const byScore = remaining
    .map((sc) => {
      const factor =
        jitterRatio > 0 ? 1 - jitterRatio + rng() * (jitterRatio * 2) : 1;
      return {
        sc,
        sortScore: sc.finalScore * factor + rng() * 1e-6,
      };
    })
    .sort((a, b) => b.sortScore - a.sortScore)
    .map((entry) => entry.sc);

  const groupCursor: Record<string, number> = {};
  const used = new Set<string>();
  const LOOKAHEAD = 16;

  while (chosen.length < count) {
    const windowCandidates: Array<{ sc: ScoredCard; cursor: number }> = [];
    let minCursor = Infinity;

    for (let i = 0; i < byScore.length && windowCandidates.length < LOOKAHEAD; i++) {
      const sc = byScore[i];
      if (used.has(sc.card.id)) continue;
      const group = sc.card.metadata.narrativeGroup || 'UNKNOWN';
      const cursor = groupCursor[group] || 0;
      windowCandidates.push({ sc, cursor });
      if (cursor < minCursor) minCursor = cursor;
    }

    if (windowCandidates.length === 0) break;

    // Sample randomly among the top few candidates tied for the least-used group
    // so even Slot 1 rotates naturally across sessions.
    const topDiverse = windowCandidates
      .filter((c) => c.cursor === minCursor)
      .slice(0, 3);
    const pickedEntry = topDiverse[Math.floor(rng() * topDiverse.length)];
    const best = pickedEntry.sc;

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
 * Five-pool partition & blend (docs/feed-improvements.md §5, W2.2).
 *
 *   Anchor        1 (Slot 1)   fresh, unseen, high quality, matches recent
 *                              interests, passes dislike exclusion (W2.3)
 *   New arrivals  ≤ 2          addedAt > lastVisitAt, age ≤ 14 days
 *   Skipped       ≤ 2 (Slots 4, 8)  W2.1 resurfaced topics
 *   Wildcard      ≤ 2          unseen, quality above median, affinity below
 *                              median — "something different"
 *   Matched fresh remainder    unseen, ranked by interest match × quality
 *
 * Empty pools fall back to matched fresh; when the user has seen most of the
 * catalogue the budgets shift toward new arrivals and skipped. Completed
 * topics never fill a batch (the client's seenIds already excludes them).
 */
interface PooledFeedInput {
  limit: number;
  rng: () => number;
  alphaEff: number;
  lastVisitAt?: number;
  now: number;
  thumbsDownOn: boolean;
}

interface PooledFeedResult {
  selected: ScoredCard[];
  established: ScoredCard[]; // for stats.trendingCount
  cold: ScoredCard[]; // for stats.controlCount (new arrivals)
}

function buildPooledFeed(scoredCards: ScoredCard[], input: PooledFeedInput): PooledFeedResult {
  const { limit, rng, alphaEff, lastVisitAt, now, thumbsDownOn } = input;
  const cfg = getFeedConfig();
  const picked = new Set<string>();

  const median = (values: number[]): number => {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };
  const qualityMedian = median(scoredCards.map((sc) => sc.globalQuality));
  const affinityMedian = median(scoredCards.map((sc) => sc.personalRelevance));

  const DAY_MS = 24 * 60 * 60 * 1000;
  const isFreshArrival = (sc: ScoredCard): boolean => {
    const added = sc.card.addedAt ? new Date(sc.card.addedAt).getTime() : 0;
    if (!added) return false;
    if (now - added > cfg.newArrivalsMaxAgeDays * DAY_MS) return false;
    return !lastVisitAt || added > lastVisitAt;
  };
  // W2.3 anchor exclusion: heavily disliked, well-evidenced topics never
  // anchor Slot 1 (they stay eligible for other slots).
  const passesDislikeExclusion = (sc: ScoredCard): boolean =>
    !(thumbsDownOn && sc.dislikeRelative >= cfg.anchorExcludeRelativeDislike && sc.impressions >= cfg.anchorExcludeMinImpressions);

  const anchorCandidates = scoredCards
    .filter((sc) => !sc.isColdStart && !sc.isResurfaced && passesDislikeExclusion(sc))
    .sort((a, b) => b.finalScore - a.finalScore);
  const anchorBracket = anchorCandidates.slice(
    0,
    Math.max(1, Math.ceil(anchorCandidates.length * 0.2))
  );

  const newCandidates = scoredCards.filter(
    (sc) => !sc.isResurfaced && isFreshArrival(sc) && passesDislikeExclusion(sc)
  );
  const skippedCandidates = scoredCards.filter((sc) => sc.isResurfaced);
  const wildcardCandidates = scoredCards.filter(
    (sc) =>
      !sc.isResurfaced &&
      sc.globalQuality > qualityMedian &&
      sc.personalRelevance < affinityMedian &&
      passesDislikeExclusion(sc)
  );

  // Shift budgets toward new/skipped when the user has seen most of the
  // catalogue (few eligible cards left to choose from).
  const seenMost = scoredCards.length <= limit * 2;
  const newBudget = Math.min(newCandidates.length, cfg.newArrivalsMax + (seenMost ? 1 : 0));
  const skippedBudget = Math.min(skippedCandidates.length, cfg.skippedSlots.length + (seenMost ? 1 : 0));
  const wildcardBudget = Math.min(wildcardCandidates.length, cfg.wildcardMax);

  const anchorSelected = pickCategoryDiverse(anchorBracket, cfg.anchorSlots.length, picked, 0.28, rng);
  const newSelected = pickCategoryDiverse(newCandidates, newBudget, picked, 0.28, rng);
  const skippedSelected = pickCategoryDiverse(skippedCandidates, skippedBudget, picked, 0.28, rng);
  const wildcardSelected = pickCategoryDiverse(wildcardCandidates, wildcardBudget, picked, 0.28, rng);

  for (const sc of anchorSelected) sc.pool = 'anchor';
  for (const sc of newSelected) sc.pool = 'new';
  for (const sc of skippedSelected) sc.pool = 'skipped';
  for (const sc of wildcardSelected) {
    sc.pool = 'wildcard';
    sc.isWildcard = true;
  }

  // Matched fresh: everything left, ranked by interest match × quality.
  const matchedPool = scoredCards.filter((sc) => !picked.has(sc.card.id));
  for (const sc of matchedPool) sc.pool = 'matched';

  // W2.3 probation: reserve ~probationFraction of mid-feed slots for
  // penalized topics (relativeDislike > 1) so they keep collecting evidence.
  let probationSelected: ScoredCard[] = [];
  if (thumbsDownOn && cfg.probationFraction > 0 && matchedPool.length > 0) {
    const probationBudget = Math.max(1, Math.floor(limit * cfg.probationFraction));
    const penalized = matchedPool
      .filter((sc) => sc.dislikeRelative > cfg.probationRelaxRelativeDislike)
      .sort((a, b) => b.finalScore - a.finalScore);
    probationSelected = pickCategoryDiverse(penalized, probationBudget, picked, 0.28, rng);
    for (const sc of probationSelected) sc.pool = 'matched';
  }

  const matchedSelected = pickCategoryDiverse(
    matchedPool,
    Math.max(0, limit - anchorSelected.length - newSelected.length - skippedSelected.length - wildcardSelected.length - probationSelected.length),
    picked,
    0.28,
    rng
  );

  // Assemble: anchor first, new arrivals next, matched behind; skipped lands
  // on its configured slots (4, 8) and wildcards interleave (never Slot 1).
  const selected: ScoredCard[] = [];
  selected.push(...anchorSelected);
  selected.push(...newSelected);
  selected.push(...matchedSelected);
  selected.push(...probationSelected);

  const insertAt = (slot: number): number =>
    Math.min(selected.length, Math.max(slot, 1) - 1);
  cfg.skippedSlots.forEach((slot, i) => {
    const sc = skippedSelected[i];
    if (sc) selected.splice(insertAt(slot), 0, sc);
  });
  if (wildcardSelected.length > 0) {
    const stride = Math.max(
      2,
      Math.floor((selected.length + wildcardSelected.length) / (wildcardSelected.length + 1))
    );
    wildcardSelected.forEach((wc, i) => {
      selected.splice(Math.min(selected.length, (i + 1) * stride + i), 0, wc);
    });
  }

  // Empty pools fall back to matched fresh: top up from whatever is left.
  if (selected.length < limit) {
    const leftover = scoredCards.filter((sc) => !picked.has(sc.card.id));
    for (const sc of leftover) sc.pool = sc.pool ?? 'matched';
    selected.push(
      ...pickCategoryDiverse(leftover, limit - selected.length, picked, 0.28, rng)
    );
  }

  return {
    selected: selected.slice(0, limit),
    established: matchedPool,
    cold: newCandidates,
  };
}

/**
 * Variety rules (docs/feed-improvements.md §5, W2.4): never 3+ consecutive
 * topics from the same category, never 3+ with the same dominant media type.
 * A violating card is swapped with the earliest later card that breaks the
 * run. Pure reordering — scores and reasons are untouched.
 */
export function enforceVariety(
  cards: ScoredCard[],
  maxCategory: number,
  maxMedia: number,
  rng: () => number
): ScoredCard[] {
  void rng;
  const out = [...cards];
  const categoryOf = (sc: ScoredCard): string => sc.card.metadata.narrativeGroup || 'UNKNOWN';
  const mediaOf = (sc: ScoredCard): string => sc.card.mediaType || 'text_dominant';

  const runLength = (list: ScoredCard[], idx: number, key: (sc: ScoredCard) => string): number => {
    const k = key(list[idx]);
    let n = 0;
    for (let i = idx; i >= 0 && key(list[i]) === k; i--) n++;
    return n;
  };

  for (let i = 0; i < out.length; i++) {
    const catRun = runLength(out, i, categoryOf);
    const mediaRun = runLength(out, i, mediaOf);
    const violates = catRun > maxCategory || mediaRun > maxMedia;
    if (!violates) continue;
    // Find the earliest later card that doesn't extend either run.
    const prevCat = i > 0 ? categoryOf(out[i - 1]) : null;
    const prevMedia = i > 0 ? mediaOf(out[i - 1]) : null;
    let swapWith = -1;
    for (let j = i + 1; j < out.length; j++) {
      const breaksCat = categoryOf(out[j]) !== prevCat || catRun < maxCategory;
      const breaksMedia = mediaOf(out[j]) !== prevMedia || mediaRun < maxMedia;
      if (breaksCat && breaksMedia) {
        swapWith = j;
        break;
      }
    }
    if (swapWith >= 0) {
      [out[i], out[swapWith]] = [out[swapWith], out[i]];
    }
    // If no swap partner exists the run stands — the pool had no alternative.
  }
  return out;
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
  const { curationType = 'automatic', seenIds = [], seenTitles = [], limit = 10, skippedIds = [] } = request;
  const feedCfg = getFeedConfig();
  const pool = getCardsInPool();
  backfillTakeaways(pool);
  const seenSet = new Set(seenIds);

  // Personal mute (W1.4): this device's muted cards never appear, in any pool.
  const mutedSet = request.deviceId && isFeatureEnabled('thumbs_down')
    ? getMutedCardIds(request.deviceId)
    : new Set<string>();

  // Skipped topics (W1.2/W2.1): the client reports its skips on every request;
  // with a deviceId the server ledger is the source of truth (it survives
  // client storage wipes). A skip stays excluded until the 24h cooldown
  // elapses AND it has resurfaced fewer than `resurfaceMaxAppearances` times
  // AND it was not skipped in this session. Anonymous requests fall back to
  // the pure client-side cooldown.
  const now = Date.now();
  const sessionId = request.sessionId ?? null;
  if (request.deviceId && skippedIds.length > 0) {
    recordSkipped(request.deviceId, skippedIds, sessionId);
  }
  const skipKeys = new Set<string>();
  const resurfacedIds = new Set<string>();
  if (request.deviceId) {
    for (const id of getExcludedSkipIds(request.deviceId, sessionId, now)) skipKeys.add(id);
    for (const id of getResurfacedSkipIds(request.deviceId, sessionId, now)) resurfacedIds.add(id);
  }
  for (const s of skippedIds) {
    if (!s?.id) continue;
    const cardId = s.id.startsWith('topic_') ? s.id.slice('topic_'.length) : s.id;
    if (request.deviceId) {
      if (resurfacedIds.has(cardId)) continue; // resurfacing — eligible
      if (skipKeys.has(cardId)) {
        if (s.title) skipKeys.add(normalizeTopicKey(s.title));
        continue;
      }
      // New skip not yet in the store — fall back to the client cooldown.
      if (now - (s.lastSeenAt || 0) < feedCfg.resurfaceCooldownMs) {
        skipKeys.add(s.id);
        skipKeys.add(cardId);
        if (s.title) skipKeys.add(normalizeTopicKey(s.title));
      }
      continue;
    }
    // Anonymous: pure client-side cooldown.
    if (now - (s.lastSeenAt || 0) >= feedCfg.resurfaceCooldownMs) continue;
    skipKeys.add(s.id);
    if (s.id.startsWith('topic_')) skipKeys.add(cardId);
    if (s.title) skipKeys.add(normalizeTopicKey(s.title));
  }
  const isSkippedCard = (card: RiffleCard): boolean =>
    skipKeys.has(card.id) ||
    skipKeys.has(`topic_${card.id}`) ||
    skipKeys.has(normalizeTopicKey(card.title));
  const isResurfacedCard = (card: RiffleCard): boolean =>
    resurfacedIds.has(card.id) || resurfacedIds.has(`topic_${card.id}`);

  // Session dampening (W1.4): after a thumbs-down, candidates sharing ≥N tags
  // with the downvoted card are down-ranked for the next dampenSlots slots.
  const dampenEntries: DampenEntry[] =
    request.deviceId && isFeatureEnabled('thumbs_down')
      ? consumeDampen(request.deviceId, limit, feedCfg.dampenSlots)
      : [];
  const dampenTagLists = dampenEntries.map((e) => e.tags);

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

  // 1. Client-Side Local Deduplication: drop seen items by ID or normalized title key.
  // Also enforce the 5-fact floor (docs/riffle-improvements.md §3): a topic
  // whose fact list shrank below MIN_FACTS (legacy pool entries) is never
  // served, regardless of how it entered the pool.
  const eligibleCards = uniquePool.filter(
    (card) =>
      meetsMinFacts(card) &&
      !seenSet.has(card.id) &&
      !seenTitleKeys.has(normalizeTopicKey(card.title)) &&
      !mutedSet.has(card.id) &&
      !isSkippedCard(card)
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

  // W2.3 flags: shadow logs the new scores, full applies them.
  const thumbsDownShadowOn = isFeatureEnabled('thumbs_down_shadow');
  const thumbsDownOn = isFeatureEnabled('thumbs_down');
  // μ is O(catalogue) — compute it once per request, not per card.
  const catalogDislikeMu =
    thumbsDownOn || thumbsDownShadowOn ? getCatalogWeightedDislikeRate(now) : 0;
  const engagedTitles = new Set<string>();
  if (deviceId) {
    for (const id of getEngagedCardIds(deviceId)) {
      const t = cardIdToTitle.get(id);
      if (t) engagedTitles.add(t);
    }
  }

  const scoredCards: ScoredCard[] = eligibleCards.map((card) => {
    const metric = getMetricRecord(card.id);
    let globalQuality = calculateGlobalQuality(metric, cfg);
    // Global thumbs-down algorithm (W2.3): the dislike dampener. Shadow mode
    // logs the new score beside the current one; full mode applies it.
    // (The legacy −0.15 negativeFeedback weight stays — the dampener is the
    // weighted, smoothed Layer-B effect on top.)
    let newGlobalQuality: number | null = null;
    let dislikeRelative = 1;
    if (thumbsDownOn || thumbsDownShadowOn) {
      const dislike = getDislikeStats(card.id, now, catalogDislikeMu);
      dislikeRelative = dislike.relativeDislike;
      if (thumbsDownShadowOn) newGlobalQuality = globalQuality * dislike.dampener;
      if (thumbsDownOn) globalQuality = globalQuality * dislike.dampener;
    }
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
    // Session dampening (W1.4): a recent thumbs-down down-ranks similar topics.
    const dampened =
      dampenTagLists.length > 0 &&
      dampenTagLists.some((tags) => sharedTagCount(cardTagSet(card), tags) >= feedCfg.dampenSharedTagThreshold);
    return {
      card,
      globalQuality,
      newGlobalQuality,
      dislikeRelative,
      personalRelevance,
      finalScore: dampened ? finalScore * feedCfg.dampenFactor : finalScore,
      isColdStart,
      isWildcard: false,
      isResurfaced: isResurfacedCard(card),
      pool: null,
      matchedCategoryLabel,
      matchedRelatedTitle,
      impressions: metric.impressions,
    };
  });

  // 3. Partition + assemble. Five-pool engine (W2.2, FF_POOLS) or the legacy
  //    wildcard/cold-start/established partitioning. Placement randomness is
  //    seeded from (deviceId, batchIndex) (W2.4) so a batch is stable.
  const rng = mulberry32(hashSeed(`${deviceId || 'anon'}:${request.batchIndex ?? 0}`));
  const poolsOn = isFeatureEnabled('pools');
  let establishedPool: ScoredCard[] = [];
  let coldStartPool: ScoredCard[] = [];
  let selected: ScoredCard[];
  if (poolsOn) {
    const pooled = buildPooledFeed(scoredCards, {
      limit,
      rng,
      alphaEff,
      lastVisitAt: request.lastVisitAt,
      now,
      thumbsDownOn,
    });
    establishedPool = pooled.established;
    coldStartPool = pooled.cold;
    selected = pooled.selected;
  } else {
  // Legacy partitioning: Wildcard exploration slots (§1.3), cold-start (§2), established.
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
        : shuffleInPlace([...scoredCards], rng)
            .sort((a, b) => a.personalRelevance - b.personalRelevance)
            .slice(0, Math.max(wildcardBudget * 3, outsideInterests.length));

    const chosenWildcards = pickCategoryDiverse(explorationPool, wildcardBudget, picked, 0.28, rng);
    for (const wc of chosenWildcards) {
      wc.isWildcard = true;
      wildcardSelected.push(wc);
    }
  }

  coldStartPool = scoredCards.filter((sc) => !picked.has(sc.card.id) && sc.isColdStart);
  establishedPool = scoredCards.filter((sc) => !picked.has(sc.card.id) && !sc.isColdStart);

  // Reserve a fraction of the remaining slots for new / low-traffic cards so
  // new content can be evaluated without being buried (brief: cold-start strategy).
  const remainingTarget = Math.max(0, limit - wildcardSelected.length);
  const coldBudget =
    remainingTarget > 0
      ? Math.min(remainingTarget, Math.max(1, Math.floor(limit * cfg.coldStartFraction)))
      : 0;

  const coldSelected = pickCategoryDiverse(coldStartPool, coldBudget, picked, 0.28, rng);
  const establishedTarget = Math.max(0, remainingTarget - coldSelected.length);

  const establishedSelected: ScoredCard[] = [];
  if (establishedPool.length >= 6 && establishedTarget > 0) {
    // Top-tier Slot 1 anchor sampled randomly from the top ~20% bracket (docs/feed.md §3.2)
    const rankedEstablished = shuffleInPlace([...establishedPool], rng).sort(
      (a, b) => b.finalScore - a.finalScore
    );
    const topBracketSize = Math.min(
      rankedEstablished.length,
      Math.max(3, Math.ceil(rankedEstablished.length * 0.2))
    );
    const topBracket = rankedEstablished.slice(0, topBracketSize);
    establishedSelected.push(...pickCategoryDiverse(topBracket, 1, picked, 0.28, rng));
    if (establishedTarget > establishedSelected.length) {
      establishedSelected.push(
        ...pickCategoryDiverse(
          establishedPool,
          establishedTarget - establishedSelected.length,
          picked,
          0.28,
          rng
        )
      );
    }
  } else if (establishedPool.length > 0 && establishedTarget > 0) {
    // When only a handful of established cards exist, sample at most half per
    // request so those same few cards aren't pinned into every session.
    const cappedQuota = Math.min(
      establishedTarget,
      Math.max(1, Math.ceil(establishedPool.length * 0.5))
    );
    establishedSelected.push(...pickCategoryDiverse(establishedPool, cappedQuota, picked, 0.28, rng));
  }

  // Interleave cold-start cards into the established track (slots 3, 5, ...)
  // when a healthy established pool exists; when establishedPool is tiny (<6),
  // build mainSelected from cold-start + backfill first and insert established
  // picks at a varied position so Slot 1 rotates freely.
  const mainSelected: ScoredCard[] = [];
  if (establishedPool.length >= 6) {
    mainSelected.push(...establishedSelected);
    if (coldSelected.length > 0) {
      const stride =
        mainSelected.length > 0
          ? Math.max(2, Math.floor((mainSelected.length + coldSelected.length) / (coldSelected.length + 1)))
          : 1;
      coldSelected.forEach((cs, i) => {
        const insertAt = Math.min(mainSelected.length, (i + 1) * stride + i);
        mainSelected.splice(insertAt, 0, cs);
      });
    }
  } else {
    mainSelected.push(...coldSelected);
  }

  // Backfill: if partitions came up short, top up stochastically from the rest.
  const reservedForTinyEstablished = establishedPool.length < 6 ? establishedSelected.length : 0;
  const targetBeforeTinyEstablished = Math.max(0, limit - wildcardSelected.length - reservedForTinyEstablished);
  if (mainSelected.length < targetBeforeTinyEstablished) {
    const remaining = scoredCards.filter((sc) => !picked.has(sc.card.id));
    mainSelected.push(
      ...pickCategoryDiverse(
        remaining,
        targetBeforeTinyEstablished - mainSelected.length,
        picked,
        0.28,
        rng
      )
    );
  }

  if (establishedPool.length < 6 && establishedSelected.length > 0) {
    for (const est of establishedSelected) {
      const insertAt = Math.floor(rng() * (mainSelected.length + 1));
      mainSelected.splice(insertAt, 0, est);
    }
  }

  // Interleave Wildcard cards naturally into the feed (never clumped at slot 0).
  selected = [...mainSelected];
  if (wildcardSelected.length > 0) {
    const stride = Math.max(
      2,
      Math.floor((mainSelected.length + wildcardSelected.length) / (wildcardSelected.length + 1))
    );
    wildcardSelected.forEach((wc, i) => {
      const insertAt = Math.min(selected.length, (i + 1) * stride + i);
      selected.splice(insertAt, 0, wc);
    });
  }
  } // end legacy partitioning (pools off)

  // 4. Finalize: dedup by title key, apply variety rules, derive honest
  //    reasons, attach score / reason metadata, and write the audit trail.
  const selectedTitleKeys = new Set<string>();
  const deduped: ScoredCard[] = [];
  for (const sc of selected) {
    const titleKey = normalizeTopicKey(sc.card.title);
    if (selectedTitleKeys.has(titleKey)) continue;
    selectedTitleKeys.add(titleKey);
    deduped.push(sc);
    if (deduped.length >= limit) break;
  }

  // W2.4: never 3+ consecutive from the same category / media type.
  const finalSelected = enforceVariety(
    deduped,
    feedCfg.maxConsecutiveCategory,
    feedCfg.maxConsecutiveMediaType,
    rng
  );

  // W2.1: serving a resurfaced card counts against its resurface budget (at
  // the cap the topic is retired from the skipped pool).
  if (deviceId) {
    for (const sc of finalSelected) {
      if (sc.isResurfaced) markResurfaced(deviceId, sc.card.id);
    }
  }

  // "Popular with readers" = the top global-quality, non-cold-start card.
  const topGlobalQuality = finalSelected.reduce((m, sc) => Math.max(m, sc.globalQuality), 0);

  const nowIso = new Date().toISOString();
  const decisions: FeedDecisionRecord[] = [];

  // W2.2 unboxed pool reasons (docs/feed-improvements.md §5).
  const poolReason = (sc: ScoredCard): string | null => {
    if (sc.pool === 'new') return 'New since your last visit';
    if (sc.pool === 'skipped') return 'Skipped earlier — still curious?';
    if (sc.pool === 'wildcard') return 'Something different';
    return null;
  };

  const selectedCards: RiffleCard[] = finalSelected.map((sc, idx) => {
    const isTopGlobal = !sc.isColdStart && !sc.isWildcard && sc.globalQuality >= topGlobalQuality * 0.99;
    const poolR = poolReason(sc);
    const reason = poolR ?? deriveReason(sc, alphaEff, isTopGlobal, cfg.personalReasonThreshold);
    const out: RiffleCard = {
      ...sc.card,
      metadata: {
        ...sc.card.metadata,
        curationType,
        slotIndex: idx + 1,
        rankScore: Number(sc.finalScore.toFixed(4)),
        feedReason: reason,
        ...(sc.pool ? { pool: sc.pool } : {}),
      },
    };
    decisions.push({
      deviceId: deviceId || 'anonymous',
      cardId: sc.card.id,
      title: sc.card.title,
      slotIndex: idx + 1,
      globalQuality: Number(sc.globalQuality.toFixed(4)),
      ...(sc.newGlobalQuality !== null ? { newGlobalQuality: Number(sc.newGlobalQuality.toFixed(4)) } : {}),
      personalRelevance: Number(sc.personalRelevance.toFixed(4)),
      finalScore: Number(sc.finalScore.toFixed(4)),
      reason,
      coldStart: sc.isColdStart,
      wildcard: sc.isWildcard,
      ...(sc.pool ? { pool: sc.pool } : {}),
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
