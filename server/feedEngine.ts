import {
  FeedDecisionRecord,
  FeedPoolType,
  FeedRequest,
  FeedResponse,
  RiffleCard,
  TopicFilter,
} from './types.js';
import { getCardsInPool, refreshContentPool } from './contentPool.js';
import {
  getServableGroupsWithCards,
  getServingCandidates,
  cardSafetyVerdict,
} from './servingIndex.js';
import {
  isServerGenericTopicExcluded,
  loadGenericTopicConfig,
} from './genericTopicFilter.js';
import { getArchiveStore, currentUtcDateStr } from './archiveStore.js';
import { stripReportedMediaFromCard } from './reportedMediaStore.js';
import { DISCOVERY_CATEGORIES, type NarrativeGroup } from '../src/data/curationConfig.js';
import {
  getCatalogDownvoteStats,
  getCatalogMetricPriors,
  getMetricRecord,
  markCardEverDampened,
} from './metricsStore.js';
import { getResurfacedGoDeeperComparison } from './analyticsStore.js';
import {
  calculateCalibratedGlobalQuality,
  calculateEvergreenDcrQuality,
  calculateFinalScore,
  calculateGlobalQuality,
  calculatePersonalRelevance,
  effectivePersonalizationStrength,
  getRankingConfig,
} from './qualityScore.js';
import {
  computeTrendBoost,
  getCachedTrendSnapshot,
  getTrendBoostMaxMultiplier,
  getTrendBoostMaxSlots,
} from './trendBooster.js';
import {
  computeLiveBoost,
  getCachedLiveSnapshot,
  getLiveBoostMaxMultiplier,
} from './liveEditBooster.js';
import {
  computeUnifiedTrendScore,
  getCachedTrendAggregatorSnapshot,
} from './trendAggregator.js';
import {
  allocateCategoryQuotas,
  buildRankedCatalogNames,
  computeHierarchyRollups,
  computeVisualReadiness,
  makeSubcategoryCompositeKey,
  normalizeQualityPercentiles,
  scoreUnifiedTopic,
  type RankedCatalogOrder,
  type UnifiedTopicScore,
} from './unifiedRanking.js';

/** Combined trend x live cap (Option B): both boosts together never exceed 2.0x. */
export const COMBINED_BOOST_CAP = 2.0;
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
  getSubcategoryAffinity,
} from './userSignals.js';
import { logFeedDecisions } from './auditLog.js';
import { buildTakeaways, estimateReadSeconds } from '../src/utils/takeaways.js';
import {
  cardDisplayCategory,
  formatAssociatedTopicLabel,
  normalizeCategoryKey,
  separateByCategory,
} from '../src/utils/categoryCadence.js';
import { deckMeetsFactFloor, isArchiveDeckStub, isVerbatimCard, normalizeTopicKey } from './textUtils.js';
import { getFeedConfig } from '../src/config/feedConfig.js';
import {
  evaluateCardDisapproval,
  extractTopicTags,
  getSessionDampenMultiplier,
} from './thumbsDownAlgorithm.js';

function backfillTakeaways(pool: RiffleCard[]): void {
  for (const card of pool) {
    // Archive serving stubs (V1 gap F-01) have no fact slides yet — their
    // takeaways come from the stored summary slide when the batch is hydrated.
    if (isArchiveDeckStub(card)) continue;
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

export function getCardSubcategoryKey(card: RiffleCard): string {
  const parent = card.metadata?.parentCategory?.trim();
  if (parent) {
    return parent.startsWith('Category:') ? parent : `Category:${parent}`;
  }
  return getCardCategoryKey(card);
}

interface ScoredCard {
  card: RiffleCard;
  categoryKey: string;
  // User-visible category (card header), normalized — the key the Section 5
  // category-cadence rule compares (see src/utils/categoryCadence.ts).
  displayCategoryKey: string;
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
  // V1 feed ordering (docs/v2/phase_3 task 2): pinned slot-0/1 cards.
  isTodaysTopic?: boolean;
  isSharedPinned?: boolean;
  // Unified internal ranking metadata (0–100 scale, server-side audit only).
  unified?: UnifiedTopicScore;
  subcategoryScore?: number;
  groupScore?: number;
  categoryQuota?: number;
  sessionMultiplier?: number;
  relatedOverlap?: number;
}

function formatCategoryLabel(card: RiffleCard): string {
  const parent = card.metadata.parentCategory?.replace(/^Category:\s*/i, '').trim();
  const formattedParent = formatAssociatedTopicLabel(parent);
  if (formattedParent) return formattedParent;
  const group = card.metadata.narrativeGroup || '';
  const formattedGroup = formatAssociatedTopicLabel(group);
  if (formattedGroup) return formattedGroup;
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
  if (sc.pool === 'skipped') {
    return 'Skipped earlier — still curious?';
  }
  if (sc.pool === 'new_arrivals') {
    return 'New since your last visit';
  }
  if (sc.pool === 'wildcard') {
    return legacyMode ? 'Wildcard' : 'Something different';
  }
  if (alphaEff > 0.05 && sc.personalRelevance >= threshold) {
    if (sc.matchedRelatedTitle) return `Related to ${sc.matchedRelatedTitle}`;
    if (sc.matchedCategoryLabel) return `Because you explored ${sc.matchedCategoryLabel}`;
  }
  if (sc.pool === 'anchor') {
    return null;
  }
  if (legacyMode) {
    if (sc.isColdStart) return 'New topic';
    if (isTopGlobal) return 'Popular with readers';
  }
  // Matched fresh pool: no reason label (unboxed clean card)
  return null;
}

/**
 * Enforce Section 5 variety rules on an ordered batch:
 *  - Adjacent topics must be from DIFFERENT categories (max 1 consecutive).
 *  - Avoid 3 or more consecutive topics with the same dominant media type.
 *
 * Categories are compared by normalized user-visible key (`displayCategoryKey`)
 * so `Category: X` / `X` / `X_Y` / `x y` all count as the same category.
 *
 * `prefixCategories` are the display categories of the last few topics already
 * in the client's feed (oldest → newest). They act as a virtual prefix so a new
 * batch never OPENS with the same category as the feed's current tail — the
 * variety rule holds across the batch boundary, not just within a batch.
 *
 * Pinned slots (Slot 0 anchor, pinned slot-1 card, swapped-in video slots) never
 * move. Repair is a forward-swap to a fixed point; if a category violation still
 * survives (a batch dominated by one category), non-pinned slots are reorganized
 * frequency-greedy (most-frequent-category-first, ties by rank) so the feed
 * alternates wherever a compliant arrangement exists.
 */
export function enforceVarietyRules(
  ordered: ScoredCard[],
  maxConsecutiveCategory: number,
  maxConsecutiveMedia: number,
  pinnedIndices: Set<number> = new Set([0]),
  prefixCategories: string[] = []
): ScoredCard[] {
  const result = [...ordered];
  const prefix = prefixCategories.map((c) => normalizeCategoryKey(c));
  const catKey = (sc: ScoredCard) => sc.displayCategoryKey;

  // Backward run of `cand`'s category / media type ending at `idx`. A category
  // run that reaches the head of the batch continues into the virtual prefix.
  const runAt = (idx: number, cand: ScoredCard, kind: 'cat' | 'media'): number => {
    const val = kind === 'cat' ? catKey(cand) : cand.dominantMediaType;
    let run = 1;
    let i = idx - 1;
    for (; i >= 0; i--) {
      const v = kind === 'cat' ? catKey(result[i]) : result[i].dominantMediaType;
      if (v !== val) break;
      run += 1;
    }
    if (i === -1 && kind === 'cat') {
      for (let p = prefix.length - 1; p >= 0; p--) {
        if (prefix[p] !== val) break;
        run += 1;
      }
    }
    return run;
  };

  const catViolatesAt = (idx: number): boolean =>
    runAt(idx, result[idx], 'cat') > maxConsecutiveCategory;

  // Full category run that would contain `idx` if `cand` were placed there
  // (both directions, plus the virtual prefix when the run reaches the head).
  // Used by the post-reorganization pass so a media swap can't re-park a
  // category cluster (the reorg already minimizes cat runs to what the
  // supply allows; this pass must not undo it).
  const runThrough = (idx: number, cand: ScoredCard): number => {
    const val = catKey(cand);
    let run = 1;
    let i = idx - 1;
    for (; i >= 0 && catKey(result[i]) === val; i--) run += 1;
    if (i === -1) {
      for (let p = prefix.length - 1; p >= 0 && prefix[p] === val; p--) run += 1;
    }
    for (let f = idx + 1; f < result.length && catKey(result[f]) === val; f++) run += 1;
    return run;
  };

  // Local repair to a fixed point: swap a violating slot with the first forward
  // card that complies there (non-pinned first, then any). Pinned slots never
  // move. Bounded so a pathological batch can't loop forever.
  //
  // `mediaOnly` (post-reorg pass): only media runs are violations. Category
  // runs up to max+1 are legitimate under skewed supply (e.g. 6:4) and must
  // not be swapped away; swaps are additionally rejected when either card
  // would land inside a category run longer than max+1.
  const localRepair = (mediaOnly: boolean): void => {
    const catCeil = maxConsecutiveCategory + 1;
    for (let pass = 0; pass <= result.length; pass++) {
      let progress = false;
      for (let i = 1; i < result.length; i++) {
        if (pinnedIndices.has(i)) continue;
        const violation =
          runAt(i, result[i], 'media') > maxConsecutiveMedia ||
          (!mediaOnly && runAt(i, result[i], 'cat') > maxConsecutiveCategory);
        if (!violation) continue;
        let swapIdx = -1;
        for (let j = i + 1; j < result.length; j++) {
          if (pinnedIndices.has(j)) continue;
          // Incoming card at i, outgoing card (result[i]) at j — both must
          // stay within the ceiling in mediaOnly mode.
          const incomingOk =
            runAt(i, result[j], 'media') <= maxConsecutiveMedia &&
            (mediaOnly
              ? runThrough(i, result[j]) <= catCeil &&
                runAt(j, result[i], 'media') <= maxConsecutiveMedia &&
                runThrough(j, result[i]) <= catCeil
              : runAt(i, result[j], 'cat') <= maxConsecutiveCategory);
          if (incomingOk) {
            swapIdx = j;
            break;
          }
        }
        if (swapIdx === -1) {
          for (let j = i + 1; j < result.length; j++) {
            if (
              runAt(i, result[j], 'media') <= maxConsecutiveMedia &&
              runAt(i, result[j], 'cat') <= (mediaOnly ? catCeil : maxConsecutiveCategory)
            ) {
              swapIdx = j;
              break;
            }
          }
        }
        if (swapIdx !== -1) {
          [result[i], result[swapIdx]] = [result[swapIdx], result[i]];
          progress = true;
        }
      }
      if (!progress) break;
    }
  };

  localRepair(false);

  // Frequency-greedy fallback: if a category violation survives the local pass
  // (a batch dominated by one category), reorganize the non-pinned slots —
  // most-frequent-category-first, ties by rank score — so the feed still
  // alternates categories wherever a compliant arrangement exists. Pinned slots
  // stay fixed and act as anchors for the "last placed" category.
  const hasCatViolation = (): boolean => {
    for (let i = 0; i < result.length; i++) {
      if (catViolatesAt(i)) return true;
    }
    return false;
  };

  if (hasCatViolation()) {
    const remaining = result.filter((sc, i) => !pinnedIndices.has(i));
    const out: ScoredCard[] = new Array(result.length);
    result.forEach((sc, i) => {
      if (pinnedIndices.has(i)) out[i] = sc;
    });
    let last: string | null = prefix.length > 0 ? prefix[prefix.length - 1] : null;
    // The prefix tail already rendered one card; treat it as a run of 2 so the
    // new batch never OPENS with the same category even under a 2:1 supply
    // skew (a seam pair is fine — a run of 3 across the boundary is not).
    let lastRun = prefix.length > 0 ? 2 : 1;
    for (let i = 0; i < result.length; i++) {
      if (out[i]) {
        const k = catKey(out[i]);
        lastRun = k === last ? lastRun + 1 : 1;
        last = k;
        continue;
      }
      const counts = new Map<string, number>();
      for (const sc of remaining) {
        const k = catKey(sc);
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }
      // Highest remaining count, ties broken by rank (first in `remaining`).
      let topIdx = 0;
      let topCount = -1;
      for (let r = 0; r < remaining.length; r++) {
        const c = counts.get(catKey(remaining[r])) ?? 0;
        if (c > topCount) {
          topCount = c;
          topIdx = r;
        }
      }
      let pickIdx = topIdx;
      if (last !== null && catKey(remaining[topIdx]) === last) {
        // Top category equals the trailing run. Continue the run only when it
        // cannot be helped: run is still length 1 AND the category strictly
        // outnumbers everything else (unavoidable 2:1+ supply ratio). A naive
        // "always avoid last" wastes separators early and parks the longest
        // run at the tail; this keeps the worst run as short as the supply
        // allows (docs/v2/v2-categories.md subcategory variety guard).
        const others = remaining.length - topCount;
        if (lastRun >= 2 || topCount <= others) {
          let altIdx = -1;
          let altCount = -1;
          for (let r = 0; r < remaining.length; r++) {
            if (catKey(remaining[r]) === last) continue;
            const c = counts.get(catKey(remaining[r])) ?? 0;
            if (c > altCount) {
              altCount = c;
              altIdx = r;
            }
          }
          if (altIdx !== -1) pickIdx = altIdx;
          // else every remaining card shares `last` — take the top (unavoidable).
        }
      }
      const picked = remaining.splice(pickIdx, 1)[0];
      const pickedKey = catKey(picked);
      out[i] = picked;
      lastRun = pickedKey === last ? lastRun + 1 : 1;
      last = pickedKey;
    }
    result.length = 0;
    result.push(...out);
    localRepair(true); // re-fix media runs the reorganization introduced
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
  protectedPrefix = 1,
  prefixCategories: string[] = []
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
    .filter(({ i }) => i >= protectedPrefix) // never displace the anchor (or pinned slot-1 card)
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
    new Set([0, ...swappedIn]),
    prefixCategories
  );
}

// ── ADR-0013: topic-selection filter (plan §5.2) ─────────────────────────────

/**
 * True when a request carries an ACTIVE topic filter: present and selecting at
 * least one group. `groups: []` (SHOW EVERYTHING, §5.7) and D8's zero-picks
 * state are unfiltered — the feed then behaves byte-identically to no filter.
 */
export function isTopicFilterActive(filter?: TopicFilter): boolean {
  return Boolean(filter?.groups?.length);
}

/**
 * STRICT canonical match of one card against a topic filter (ADR-0013): the
 * card's `narrativeGroup` must be in `filter.groups`; when the filter also
 * carries refined picks for that group, the card's effective parent category
 * must be one of them — canonical `DISCOVERY_CATEGORIES` names only (e12s02
 * owns normalization, so a non-canonical parent never matches a refined pick).
 *
 * Staleness rule (plan §5.1): unknown pick names are ignored; if nothing
 * canonical remains, the group is treated as UNREFINED (all its cards match).
 */
export function matchesTopicFilter(card: RiffleCard, filter: TopicFilter): boolean {
  const group = card.metadata?.narrativeGroup;
  if (!group) return false;
  const groups: readonly string[] = filter.groups;
  if (!groups.includes(group)) return false;
  const picks = filter.categories?.[group as NarrativeGroup];
  if (!picks || picks.length === 0) return true; // unrefined group pick
  const canonical: string[] | undefined = Object.prototype.hasOwnProperty.call(
    DISCOVERY_CATEGORIES,
    group
  )
    ? DISCOVERY_CATEGORIES[group as NarrativeGroup]
    : undefined;
  if (!canonical) return true; // unknown group: refined picks cannot be canonical
  const refined = new Set(picks.filter((p) => canonical.includes(p)));
  if (refined.size === 0) return true; // unknown names ignored; nothing left → unrefined (§5.1)
  // Effective parent category. Archive stubs already carry archiveStubCard()'s
  // `parentCategory ?? tags[1] ?? tags[0]` fallback (the same rule the serving
  // index groups by); pool cards carry their own parentCategory and no tags.
  const parent = card.metadata?.parentCategory;
  return Boolean(parent && refined.has(parent));
}

/**
 * Stable fingerprint of a topic filter for batch keys (ADR-0013: no
 * stale-filter responses). Canonical form: groups sorted, per-group picks
 * sorted, empty/absent pick lists dropped — filters that behave identically
 * fingerprint identically; filters that differ in selection never share one.
 */
export function topicFilterFingerprint(filter: TopicFilter): string {
  const groups = [...filter.groups].sort().join(',');
  const refined: string[] = [];
  for (const [group, picks] of Object.entries(filter.categories ?? {})) {
    if (picks && picks.length > 0) refined.push(`${group}=${[...picks].sort().join(',')}`);
  }
  refined.sort();
  return refined.length > 0 ? `${groups}|${refined.join(';')}` : groups;
}

/**
 * Validate the wire shape of a request's `topicFilter` at the route boundary.
 * Only the shape is enforced (groups: string[], categories: group → string[]);
 * taxonomy membership is deliberately NOT filtered here — unknown group names
 * simply never match a serving card, and `groups: []` stays a valid
 * SHOW-EVERYTHING filter (§5.7).
 */
export function parseTopicFilter(raw: unknown): TopicFilter | undefined {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const { groups, categories } = raw as { groups?: unknown; categories?: unknown };
  if (!Array.isArray(groups)) return undefined;
  const cleanGroups = groups.filter((g): g is NarrativeGroup => typeof g === 'string');
  let cleanCategories: Partial<Record<NarrativeGroup, string[]>> | undefined;
  if (categories != null && typeof categories === 'object' && !Array.isArray(categories)) {
    const entries: Partial<Record<NarrativeGroup, string[]>> = {};
    let anyValid = false;
    for (const [group, picks] of Object.entries(categories as Record<string, unknown>)) {
      if (Array.isArray(picks) && picks.every((p) => typeof p === 'string')) {
        entries[group as NarrativeGroup] = picks as string[];
        anyValid = true;
      }
    }
    if (anyValid) cleanCategories = entries;
  }
  return cleanCategories
    ? { groups: cleanGroups, categories: cleanCategories }
    : { groups: cleanGroups };
}
const FIRST_SESSION_BATCH_SIZE = 6;

/**
 * First-session picks: a video first (if none is pinned), then the best-scored
 * cards from narrative groups not used yet. Media and dislike requirements are
 * relaxed only if the strict pass cannot fill the batch.
 */
export function pickFirstSession(
  candidates: ScoredCard[],
  pinned: ScoredCard[],
  count: number
): ScoredCard[] {
  const ranked = [...candidates].sort((a, b) => b.finalScore - a.finalScore);
  const strong = ranked.filter(
    (sc) => sc.dominantMediaType !== 'text' && !sc.isDampened && !sc.anchorExcluded
  );
  const chosen: ScoredCard[] = [];
  const ids = new Set<string>();
  const groups = new Set(pinned.map((sc) => sc.categoryKey));
  const add = (sc: ScoredCard) => {
    chosen.push(sc);
    ids.add(sc.card.id);
    groups.add(sc.categoryKey);
  };

  if (count > 0 && !pinned.some((sc) => sc.dominantMediaType === 'video')) {
    const videos = strong.filter((sc) => sc.dominantMediaType === 'video');
    const video = videos.find((sc) => !groups.has(sc.categoryKey)) ?? videos[0];
    if (video) add(video);
  }
  for (const sc of strong) {
    if (chosen.length >= count) break;
    if (!ids.has(sc.card.id) && !groups.has(sc.categoryKey)) add(sc);
  }
  for (const sc of [...strong, ...ranked]) {
    if (chosen.length >= count) break;
    if (!ids.has(sc.card.id)) add(sc);
  }
  return chosen.sort((a, b) => b.finalScore - a.finalScore);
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
    seenTitles = [],
    skippedIds = [],
    skippedTitles = [],
    lastVisitAt,
    batchSeed,
    limit = getFeedConfig().defaultBatchSize,
    tailCategories = [],
  } = request;

  // ADR-0013 (plan §5.2): the reader's topic selection. An INACTIVE filter
  // (absent, or `groups: []` = SHOW EVERYTHING §5.7) leaves every decision
  // below byte-identical to the unfiltered feed.
  const topicFilter = isTopicFilterActive(request.topicFilter)
    ? request.topicFilter
    : undefined;

  const feedCfg = getFeedConfig();
  const flags = feedCfg.flags;
  const rankCfg = getRankingConfig();
  const archiveStore = getArchiveStore();

  // V1 vision gap F-01: rank the WHOLE serving set — the hot in-memory pool
  // plus a compact stub for every permanent-archive topic that is actually
  // deckable and safe to serve. The batch's stubs get their stored decks
  // lazily hydrated by the caller (`hydrateServingCards`), so ranking costs an
  // index walk and a response costs one batched deck query.
  const pool = getServingCandidates(getCardsInPool()).map((c) => stripReportedMediaFromCard(c).card);
  backfillTakeaways(pool);

  const deviceId = request.deviceId;
  const downvotedIds = deviceId ? getDownvotedCardIds(deviceId) : new Set<string>();

  const seenSet = new Set(seenIds);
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

  // Eligible cards: pass MIN_FACTS, not hard-excluded by seenSet/seenTitleKeys/downvotedIds.
  // V1 audit (Decision 3): the verbatim single-card bypass is retired — every
  // live topic must carry a real 5–10 fact deck, no single-card exceptions.
  // ADR-0013: with an ACTIVE topic filter the strict match applies BEFORE
  // scoring. D4's shared/deep-link card bypasses the filter ONLY — it must
  // still pass the fact floor, safety gate, and seen/downvote exclusions.
  const genericTopicConfig = loadGenericTopicConfig();
  const sharedRef = request.sharedTopicId;
  const softBoostTopicFilter = Boolean(topicFilter && flags.topicOnboardingSoftBoost);
  const eligibleCards = uniquePool.filter(
    (card) =>
      deckMeetsFactFloor(card) &&
      // V1 gap F-03: nothing reaches a reader without the safety gate, even a
      // card that is already in the pool (the pool predates the probes).
      cardSafetyVerdict(card).ok &&
      !isServerGenericTopicExcluded(card.title, genericTopicConfig) &&
      !seenSet.has(card.id) &&
      !seenTitleKeys.has(normalizeTopicKey(card.title)) &&
      !downvotedIds.has(card.id) &&
      (!topicFilter ||
        softBoostTopicFilter ||
        matchesTopicFilter(card, topicFilter) ||
        (sharedRef != null &&
          (card.id === sharedRef ||
            normalizeTopicKey(card.title) === normalizeTopicKey(sharedRef))))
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
      // ADR-0013 §5.7 / e12s05: a FILTERED feed with nothing left to serve has
      // EXHAUSTED — hand the client the end-of-picks data (D11 quick-add chips
      // are data-driven: only groups with ≥1 serving card). Unfiltered feeds
      // never carry this field (byte-identical responses).
      ...(topicFilter
        ? { exhaustion: { groupsWithCards: getServableGroupsWithCards(getCardsInPool()) } }
        : {}),
    };
  }

  // Deterministic PRNG per batch. ADR-0013 (race rules §5.2/§5.4): an active
  // topic filter contributes its fingerprint to the default batch key, so two
  // selections never share a batch decision and stale-filter responses are
  // impossible. Unfiltered seeds keep today's exact shape.
  const effectiveSeed =
    batchSeed ??
    `${deviceId || 'anonymous'}:${seenIds.length}:${skippedIds.length}:${limit}:${curationType}` +
      (topicFilter ? `:tf:${topicFilterFingerprint(topicFilter)}` : '');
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
  const cardIdToSubcat = new Map<string, string>();
  const cardIdToTitle = new Map<string, string>();
  for (const card of uniquePool) {
    cardIdToGroup.set(card.id, getCardCategoryKey(card));
    cardIdToSubcat.set(card.id, getCardSubcategoryKey(card));
    cardIdToTitle.set(card.id, card.title);
  }

  const deviceSignalCount = deviceId ? countDeviceSignals(deviceId) : 0;
  const alphaEff = deviceId
    ? effectivePersonalizationStrength(deviceSignalCount, rankCfg)
    : 0;
  const legacyAffinityMap = deviceId
    ? getCategoryAffinity(deviceId, (id) => cardIdToGroup.get(id))
    : new Map<string, number>();
  const softAffinityMap = deviceId
    ? getSoftPenalizedCategoryAffinity(deviceId, (id) => cardIdToGroup.get(id), now)
    : new Map<string, number>();
  const subcatAffinityMap =
    deviceId && (flags.unifiedRanking || flags.unifiedRankingShadowMode)
      ? getSubcategoryAffinity(deviceId, (id) => cardIdToSubcat.get(id), now)
      : new Map<string, number>();
  const sessionDampenings = deviceId ? getActiveSessionDampenings(deviceId) : [];

  const engagedTitles = new Set<string>();
  if (deviceId) {
    for (const id of getEngagedCardIds(deviceId)) {
      const t = cardIdToTitle.get(id);
      if (t) engagedTitles.add(t);
    }
  }

  // Layer B catalogue baseline stats + empirical-Bayes metric priors
  const deviceDownRates = getAllDeviceDownvoteRates();
  const { catalogDownRate, catalogMu, deviceDownRates: resolvedRates } = getCatalogDownvoteStats(
    now,
    deviceDownRates.size > 0 ? deviceDownRates : undefined
  );
  const catalogPriors = getCatalogMetricPriors();

  const useNewScoring = flags.newThumbsDownAlgorithm && !flags.thumbsDownShadowMode;

  const scoredCards: ScoredCard[] = eligibleCards.map((card) => {
    const metric = getMetricRecord(card.id);
    const categoryKey = getCardCategoryKey(card);
    const dominantMediaType = getDominantMediaType(card);
    const isColdStart = metric.impressions < rankCfg.coldStartThreshold;
    const isSkippedCandidate =
      flags.poolsVarietyAndResurfacing &&
      (skippedIdSet.has(card.id) || skippedTitleSet.has(normalizeTopicKey(card.title)));

    // Publication timestamp for the New Arrivals check: the archive
    // publishedAt is the stable "when this was made" time (V1 task 2) —
    // card.addedAt is volatile (reset on re-harvest).
    const addedTs =
      archiveStore.getTopic(card.id)?.topic.publishedAt ||
      Date.parse(card.addedAt || metric.createdAt || '') ||
      0;
    const isRecentEnough = addedTs > 0 && now - addedTs <= feedCfg.newArrivalMaxAgeMs;
    const isNewArrival =
      lastVisitAt != null
        ? !isSkippedCandidate && addedTs > lastVisitAt
        : !isSkippedCandidate && isRecentEnough;

    // Legacy score
    const legacyGlobalQuality = calculateGlobalQuality(metric, rankCfg, now, catalogPriors);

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
      now,
      catalogPriors
    );

    const computePersonal = (affMap: Map<string, number>) => {
      let rel = 0;
      let overlap = 0;
      let matchedCategoryLabel: string | null = null;
      let matchedRelatedTitle: string | null = null;
      const catAff = affMap.get(categoryKey) || 0;
      if (alphaEff > 0) {
        if (catAff > 0) matchedCategoryLabel = formatCategoryLabel(card);
        const related = card.relatedTopics || [];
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
      return { rel, overlap, catAff, matchedCategoryLabel, matchedRelatedTitle };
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

    const useEvergreenDcr = flags.evergreenDcrRanking;
    const evergreenGlobalQuality = useEvergreenDcr
      ? calculateEvergreenDcrQuality(
          metric,
          card,
          useNewScoring ? evalDisapproval.dampener : 1,
          rankCfg,
          now,
          catalogPriors?.evergreenDcr
        )
      : calibratedGlobalQuality;
    const activeGlobalQuality = useEvergreenDcr
      ? evergreenGlobalQuality
      : useNewScoring
        ? calibratedGlobalQuality
        : legacyGlobalQuality;
    const activePersonalRel = useNewScoring ? softPers.rel : legacyPers.rel;
    const activeFinalScore = useEvergreenDcr
      ? calculateFinalScore(evergreenGlobalQuality, activePersonalRel, alphaEff) *
        (useNewScoring ? sessionMultiplier : 1)
      : useNewScoring
        ? calibratedFinalScore
        : legacyFinalScore;

    return {
      card,
      categoryKey,
      displayCategoryKey: normalizeCategoryKey(
        cardDisplayCategory(card.metadata?.parentCategory, card.metadata?.narrativeGroup)
      ),
      dominantMediaType,
      globalQuality: activeGlobalQuality,
      personalRelevance: activePersonalRel,
      finalScore: activeFinalScore,
      calibratedGlobalQuality: useEvergreenDcr ? evergreenGlobalQuality : calibratedGlobalQuality,
      calibratedPersonalRelevance: softPers.rel,
      calibratedFinalScore: useEvergreenDcr
        ? calculateFinalScore(evergreenGlobalQuality, softPers.rel, alphaEff) * sessionMultiplier
        : calibratedFinalScore,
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
      sessionMultiplier: useNewScoring ? sessionMultiplier : 1,
      relatedOverlap: useNewScoring ? softPers.overlap : legacyPers.overlap,
    };
  });

  // -------------------------------------------------------------------------
  // Unified 0–100 Internal Ranking Engine (base+bonus trends, subcategory
  // affinity, hierarchical rollups, softmax τ=30 category frequency).
  // Runs in shadow mode (log-only) when unifiedRankingShadowMode is true.
  // -------------------------------------------------------------------------
  const unifiedActive = flags.unifiedRanking && !flags.unifiedRankingShadowMode;
  const computeUnified = flags.unifiedRanking || flags.unifiedRankingShadowMode;
  let unifiedGroupScores = new Map<string, number>();

  if (computeUnified) {
    const aggSnapshot = getCachedTrendAggregatorSnapshot(now);
    const qualityPercentiles = normalizeQualityPercentiles(scoredCards.map((sc) => sc.globalQuality));
    const unifiedTopics: UnifiedTopicScore[] = scoredCards.map((sc, idx) => {
      const subcatKey = getCardSubcategoryKey(sc.card);
      const hasSubcatSignal = subcatAffinityMap.has(subcatKey);
      const trend = computeUnifiedTrendScore(sc.card, aggSnapshot, { now });
      const uScore = scoreUnifiedTopic(
        {
          id: sc.card.id,
          group: sc.categoryKey,
          subcategory: subcatKey,
          trend,
          qualityNorm: qualityPercentiles[idx] ?? 0.5,
          visualReadiness: computeVisualReadiness(sc.card),
          subcategoryAffinity: subcatAffinityMap.get(subcatKey) ?? 0,
          groupAffinity: softAffinityMap.get(sc.categoryKey) ?? 0,
          relatedOverlap: sc.relatedOverlap ?? 0,
          hasSubcategorySignal: hasSubcatSignal,
          signalCount: deviceSignalCount,
          disapprovalDampener: useNewScoring ? sc.dampener : 1,
          sessionDampener: sc.sessionMultiplier ?? 1,
        },
        feedCfg
      );
      sc.unified = uScore;
      return uScore;
    });

    const rollups = computeHierarchyRollups(unifiedTopics, feedCfg);
    unifiedGroupScores = rollups.groupScores;
    for (const sc of scoredCards) {
      const subKey = makeSubcategoryCompositeKey(sc.categoryKey, getCardSubcategoryKey(sc.card));
      sc.subcategoryScore = rollups.subcategoryScores.get(subKey);
      sc.groupScore = rollups.groupScores.get(sc.categoryKey);
      if (unifiedActive && sc.unified) {
        sc.finalScore = sc.unified.rawScore / 100;
        sc.calibratedFinalScore = sc.unified.rawScore / 100;
      }
    }
  }

  // Soft-boost onboarding mode (FF_TOPIC_ONBOARDING_SOFT_BOOST): lifts cards
  // matching the reader's topic picks without hard-excluding the rest of the
  // catalogue, preventing narrow selections from exhausting the feed.
  if (softBoostTopicFilter && topicFilter && feedCfg.topicOnboardingBoostMultiplier > 1) {
    for (const sc of scoredCards) {
      if (matchesTopicFilter(sc.card, topicFilter)) {
        sc.finalScore *= feedCfg.topicOnboardingBoostMultiplier;
        sc.calibratedFinalScore *= feedCfg.topicOnboardingBoostMultiplier;
      }
    }
  }

  // Legacy late multiplier boosts (only when unifiedRanking is NOT active, so
  // Topviews / live-edit trends are never double-counted).
  if (!unifiedActive && (flags.wikimediaTrendBoost || flags.wikimediaLiveBoost)) {
    const maxSlots = getTrendBoostMaxSlots();
    const trendSnapshot = flags.wikimediaTrendBoost ? getCachedTrendSnapshot(now) : null;
    const liveSnapshot = flags.wikimediaLiveBoost ? getCachedLiveSnapshot(now) : null;
    const trendMax = getTrendBoostMaxMultiplier();
    const liveMax = getLiveBoostMaxMultiplier();
    if (maxSlots > 0 && (trendSnapshot || liveSnapshot)) {
      const matched = scoredCards
        .filter((sc) => !sc.isDampened)
        .map((sc) => {
          const trend = trendSnapshot && trendMax > 1 ? computeTrendBoost(sc.card, trendSnapshot, trendMax) : { multiplier: 1, matched: false };
          const live = liveSnapshot && liveMax > 1 ? computeLiveBoost(sc.card, liveSnapshot, liveMax) : { multiplier: 1, matched: false };
          return { sc, multiplier: Math.min(COMBINED_BOOST_CAP, trend.multiplier * live.multiplier), matched: trend.matched || live.matched };
        })
        .filter((item) => item.matched && item.multiplier > 1)
        .sort((a, b) => b.sc.finalScore - a.sc.finalScore)
        .slice(0, maxSlots);
      for (const { sc, multiplier } of matched) {
        sc.finalScore *= multiplier;
        sc.calibratedFinalScore *= multiplier;
      }
    }
  }

  // -------------------------------------------------------------------------
  // V1 feed ordering (docs/v2/phase_3 task 2):
  //   Slot 0 — Today's Topic (deterministic daily feature), UNLESS the user is
  //   landing on a shared `?t=` link — then the shared topic takes Slot 0 and
  //   Today's Topic moves to Slot 1.
  // Pinned cards must be eligible (unseen, not downvoted, passes the fact
  // gate) — a pinned card the user already read this session is dropped.
  // -------------------------------------------------------------------------
  const pinnedScs: ScoredCard[] = [];
  const pinCard = (idOrTitle: string, flag: 'shared' | 'todays'): void => {
    const card =
      uniquePool.find((c) => c.id === idOrTitle) ||
      uniquePool.find((c) => normalizeTopicKey(c.title) === normalizeTopicKey(idOrTitle));
    if (!card) return;
    const sc = scoredCards.find((s) => s.card.id === card.id);
    if (!sc) return; // not eligible this session
    if (pinnedScs.some((p) => p.card.id === sc.card.id)) return;
    if (flag === 'shared') sc.isSharedPinned = true;
    else sc.isTodaysTopic = true;
    pinnedScs.push(sc);
  };
  if (request.sharedTopicId) pinCard(request.sharedTopicId, 'shared');
  const dailyFeature = archiveStore.getDailyFeature(currentUtcDateStr(new Date(now)));
  if (dailyFeature) pinCard(dailyFeature.id, 'todays');
  const pinnedIds = new Set(pinnedScs.map((p) => p.card.id));
  const unpinnedScored = scoredCards.filter((sc) => !pinnedIds.has(sc.card.id));
  const remainderLimit = Math.max(0, limit - pinnedScs.length);

  // First-session path (opt-in: FF_FIRST_SESSION_CURATION=true). Only for a
  // request with no visit, view or signal history.
  const isFirstSession =
    flags.firstSessionCuration &&
    !topicFilter &&
    lastVisitAt == null &&
    seenIds.length === 0 &&
    seenTitles.length === 0 &&
    skippedIds.length === 0 &&
    tailCategories.length === 0 &&
    (!deviceId || countDeviceSignals(deviceId) === 0);

  if (isFirstSession) {
    const size = Math.min(limit, FIRST_SESSION_BATCH_SIZE);
    return finalizeFeedResponse({
      selected: pickFirstSession(unpinnedScored, pinnedScs, Math.max(0, size - pinnedScs.length)),
      pinned: pinnedScs,
      scoredCards,
      uniquePoolLength: uniquePool.length,
      curationType,
      deviceId,
      alphaEff,
      personalReasonThreshold: rankCfg.personalReasonThreshold,
      legacyMode: false,
      now,
      tailCategories,
      shadowMode: flags.newThumbsDownAlgorithm && flags.thumbsDownShadowMode,
    });
  }

  // -------------------------------------------------------------------------
  // Legacy Partition & Blend path when poolsVarietyAndResurfacing flag is OFF
  // -------------------------------------------------------------------------
  if (!flags.poolsVarietyAndResurfacing) {
    const picked = new Set<string>();
    const wildcardSelected: ScoredCard[] = [];
    const hasInferred = alphaEff > 0.05 && (legacyAffinityMap.size > 0 || engagedTitles.size > 0);
    if (hasInferred && rankCfg.explorationFraction > 0 && limit >= 2) {
      const wildcardBudget = Math.max(1, Math.floor(remainderLimit * rankCfg.explorationFraction));
      const outside = unpinnedScored.filter((sc) => sc.personalRelevance <= 0.01);
      const expPool =
        outside.length >= wildcardBudget
          ? outside
          : [...unpinnedScored].sort((a, b) => a.personalRelevance - b.personalRelevance).slice(0, wildcardBudget * 3);
      for (const wc of pickCategoryDiverseLegacy(expPool, wildcardBudget, picked, rng)) {
        wc.isWildcard = true;
        wc.pool = 'wildcard';
        wildcardSelected.push(wc);
      }
    }
    const coldPool = unpinnedScored.filter((sc) => !picked.has(sc.card.id) && sc.isColdStart);
    const estPool = unpinnedScored.filter((sc) => !picked.has(sc.card.id) && !sc.isColdStart);
    const remainingTarget = Math.max(0, remainderLimit - wildcardSelected.length);
    const coldBudget =
      remainingTarget > 0
        ? Math.min(remainingTarget, Math.max(1, Math.floor(remainderLimit * rankCfg.coldStartFraction)))
        : 0;
    const coldSelected = pickCategoryDiverseLegacy(coldPool, coldBudget, picked, rng);
    const estTarget = Math.max(0, remainingTarget - coldSelected.length);
    const estSelected = pickCategoryDiverseLegacy(estPool, estTarget, picked, rng);
    const stillNeeded = Math.max(0, remainingTarget - coldSelected.length - estSelected.length);
    const topUpSelected =
      stillNeeded > 0
        ? pickCategoryDiverseLegacy([...estPool, ...coldPool], stillNeeded, picked, rng)
        : [];
    const selected = [...estSelected, ...coldSelected, ...topUpSelected, ...wildcardSelected].slice(
      0,
      remainderLimit
    );
    return finalizeFeedResponse({
      selected,
      pinned: pinnedScs,
      scoredCards,
      uniquePoolLength: uniquePool.length,
      curationType,
      deviceId,
      alphaEff,
      personalReasonThreshold: rankCfg.personalReasonThreshold,
      legacyMode: true,
      now,
      lastVisitAt: request.lastVisitAt,
      tailCategories,
      shadowMode: flags.newThumbsDownAlgorithm && flags.thumbsDownShadowMode,
    });
  }

  // -------------------------------------------------------------------------
  // Section 5: 5-Pool Partition, Saturation Shift, Probation, & Variety Rules
  // -------------------------------------------------------------------------
  const freshCandidates = unpinnedScored.filter((sc) => !sc.isSkippedCandidate);
  const skippedCandidates = unpinnedScored
    .filter((sc) => sc.isSkippedCandidate)
    .sort((a, b) => b.finalScore - a.finalScore);

  const seenRatio = 1 - freshCandidates.length / Math.max(1, uniquePool.length);
  const isSaturated = seenRatio >= feedCfg.catalogueSaturationThreshold;

  const qualityMedian = medianOf(freshCandidates.map((sc) => sc.globalQuality));
  const activeAffinities = Array.from((useNewScoring ? softAffinityMap : legacyAffinityMap).values());
  const affinityMedian = medianOf(activeAffinities);

  const picked = new Set<string>();
  const batchSlots: Array<ScoredCard | null> = new Array(
    Math.min(remainderLimit, unpinnedScored.length)
  ).fill(null);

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

  const tailCat =
    tailCategories.length > 0
      ? normalizeCategoryKey(tailCategories[tailCategories.length - 1])
      : null;

  // 1. Returning-visitor new arrivals (vision §5.1 / §6): when lastVisitAt is
  // provided, unseen topics published since lastVisitAt lead the batch at the top
  // before resuming regular personalized/skipped discovery.
  const allNewArrivalCandidates = shuffleDeterministic(
    freshCandidates.filter((sc) => sc.isNewArrival),
    rng
  ).sort((a, b) => b.finalScore - a.finalScore);

  const pinnedPositions = new Set<number>();
  let prioritizedNewCount = 0;
  let headCategoryKey: string | undefined;

  if (lastVisitAt != null && allNewArrivalCandidates.length > 0) {
    const separatedNew = separateByCategory(
      allNewArrivalCandidates,
      tailCat ?? '',
      (sc) => sc.displayCategoryKey
    );
    const prioritizedNew = takeFrom(separatedNew, batchSlots.length, 'new_arrivals');
    prioritizedNew.forEach((sc, idx) => {
      batchSlots[idx] = sc;
      pinnedPositions.add(idx);
    });
    prioritizedNewCount = prioritizedNew.length;
    headCategoryKey = prioritizedNew[0]?.categoryKey;
  } else {
    // 1b. Anchor (Slot 1 / index 0): Fresh, unseen, high quality, relevant, passes dislike exclusion.
    // Unified engine absorbs legacy firstSessionCuration's video-first opening rule for s=0 visitors.
    const isColdVisitor =
      unifiedActive &&
      !topicFilter &&
      lastVisitAt == null &&
      seenIds.length === 0 &&
      seenTitles.length === 0 &&
      skippedIds.length === 0 &&
      tailCategories.length === 0 &&
      deviceSignalCount === 0;
    const anchorPool = shuffleDeterministic(freshCandidates, rng)
      .filter((sc) => (useNewScoring ? !sc.anchorExcluded : true))
      .sort((a, b) => b.finalScore - a.finalScore);
    const anchorFallbackPool = shuffleDeterministic(freshCandidates, rng).sort(
      (a, b) => b.finalScore - a.finalScore
    );
    const preferredAnchorSource = anchorPool.length > 0 ? anchorPool : anchorFallbackPool;
    let anchorPicks: ScoredCard[];
    if (isColdVisitor && !pinnedScs.some((p) => p.dominantMediaType === 'video')) {
      const topVideo = preferredAnchorSource.find((sc) => sc.dominantMediaType === 'video');
      if (topVideo && feedCfg.poolAnchorCount > 0 && batchSlots.length > 0) {
        picked.add(topVideo.card.id);
        topVideo.pool = 'anchor';
        anchorPicks = [topVideo];
      } else {
        anchorPicks = takeFrom(preferredAnchorSource, Math.min(feedCfg.poolAnchorCount, batchSlots.length), 'anchor');
      }
    } else {
      anchorPicks = takeFrom(
        preferredAnchorSource,
        Math.min(feedCfg.poolAnchorCount, batchSlots.length),
        'anchor'
      );
    }
    if (anchorPicks[0]) {
      batchSlots[0] = anchorPicks[0];
      pinnedPositions.add(0);
    }

    // Section 5 category cadence: the anchor opens the batch — never open with
    // the same category as the feed's current tail when a different-category
    // alternative exists.
    if (tailCat && anchorPicks[0] && anchorPicks[0].displayCategoryKey === tailCat) {
      const alt = (anchorPool.length > 0 ? anchorPool : anchorFallbackPool).find(
        (sc) => !picked.has(sc.card.id) && sc.displayCategoryKey !== tailCat
      );
      if (alt) {
        picked.delete(anchorPicks[0].card.id);
        picked.add(alt.card.id);
        alt.pool = 'anchor';
        anchorPicks[0] = alt;
        batchSlots[0] = alt;
      }
    }
    headCategoryKey = anchorPicks[0]?.categoryKey;
  }

  // 2. Skipped (resurfaced): up to 2 at Slots 4 & 8 (0-indexed [3, 7]), auto-capped
  // to 1 when resurfaced go-deeper rate lags fresh cards by >=20% (with >=30 views each).
  const resurfacedComparison = getResurfacedGoDeeperComparison(
    feedCfg.resurfaceMinSampleViews,
    feedCfg.resurfaceGoDeeperLagRatio
  );
  const effectivePoolSkippedMax = resurfacedComparison.lagging
    ? Math.min(feedCfg.poolSkippedMax, 1)
    : feedCfg.poolSkippedMax;
  const remainingOpenBeforeSkipped = batchSlots.filter((s) => s === null).length;
  const maxSkippedQuota = Math.min(
    remainingOpenBeforeSkipped,
    isSaturated
      ? Math.min(skippedCandidates.length, Math.max(effectivePoolSkippedMax, Math.ceil(limit * 0.3)))
      : Math.min(effectivePoolSkippedMax, skippedCandidates.length)
  );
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

  // 3. Mid-feed New arrivals (first-visit or fallback when lastVisitAt wasn't provided)
  const remainingNewCandidates = allNewArrivalCandidates.filter((sc) => !picked.has(sc.card.id));
  const newArrivalsQuota = isSaturated
    ? Math.min(remainingNewCandidates.length, feedCfg.poolNewArrivalsMax + 1)
    : feedCfg.poolNewArrivalsMax;
  const newArrivalPicks = takeFrom(remainingNewCandidates, newArrivalsQuota, 'new_arrivals');

  // 4. Wildcard: up to 2 unseen, quality above median, user affinity below median
  const wildcardCandidates = shuffleDeterministic(
    freshCandidates.filter((sc) => {
      if (picked.has(sc.card.id)) return false;
      const aboveMedianQuality = sc.globalQuality >= qualityMedian;
      if (activeAffinities.length > 0) {
        return aboveMedianQuality && sc.userCategoryAffinity < affinityMedian;
      }
      // Cold user fallback: pick a strong card from a category distinct from head
      return aboveMedianQuality && sc.categoryKey !== headCategoryKey;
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

  let matchedPicks: ScoredCard[];
  if (unifiedActive && !topicFilter && remainingNeeded > 0 && unifiedGroupScores.size > 0) {
    // Proportional category frequency allocation via softmax τ = 30 (replaces supply skew)
    const availCounts = new Map<string, number>();
    for (const sc of matchedCandidates) {
      availCounts.set(sc.categoryKey, (availCounts.get(sc.categoryKey) ?? 0) + 1);
    }
    const quotas = allocateCategoryQuotas({
      groupScores: unifiedGroupScores,
      availableCounts: availCounts,
      batchSize: remainingNeeded,
      temperature: feedCfg.rankCategoryTemperature,
      maxPerGroup: feedCfg.rankCategoryMaxPerBatch,
    });
    for (const sc of scoredCards) {
      sc.categoryQuota = quotas.get(sc.categoryKey) ?? 0;
    }

    const isColdDiversityWindow =
      lastVisitAt == null &&
      seenIds.length === 0 &&
      seenTitles.length === 0 &&
      skippedIds.length === 0 &&
      tailCategories.length === 0 &&
      deviceSignalCount === 0;
    const diversitySlots = isColdDiversityWindow ? feedCfg.rankFirstSessionDiversitySlots : 0;
    const usedGroupsEarly = new Set<string>(pinnedScs.map((sc) => sc.categoryKey));
    if (headCategoryKey) usedGroupsEarly.add(headCategoryKey);

    const quotaUsed = new Map<string, number>();
    matchedPicks = [];
    // Pass 1: honor absorbed s=0 one-per-group diversity window (first 6 cards)
    if (diversitySlots > 0) {
      for (const sc of matchedCandidates) {
        if (matchedPicks.length >= remainingNeeded || matchedPicks.length >= diversitySlots) break;
        if (picked.has(sc.card.id) || usedGroupsEarly.has(sc.categoryKey)) continue;
        const q = quotas.get(sc.categoryKey) ?? 0;
        if (q > 0 && (quotaUsed.get(sc.categoryKey) ?? 0) >= q) continue;
        picked.add(sc.card.id);
        sc.pool = 'matched';
        matchedPicks.push(sc);
        usedGroupsEarly.add(sc.categoryKey);
        quotaUsed.set(sc.categoryKey, (quotaUsed.get(sc.categoryKey) ?? 0) + 1);
      }
    }
    // Pass 2: fill remaining slots honoring softmax category quotas
    for (const sc of matchedCandidates) {
      if (matchedPicks.length >= remainingNeeded) break;
      if (picked.has(sc.card.id)) continue;
      const q = quotas.get(sc.categoryKey) ?? 0;
      if ((quotaUsed.get(sc.categoryKey) ?? 0) >= q) continue;
      picked.add(sc.card.id);
      sc.pool = 'matched';
      matchedPicks.push(sc);
      quotaUsed.set(sc.categoryKey, (quotaUsed.get(sc.categoryKey) ?? 0) + 1);
    }
    // Pass 3: safety fallback if quotas left any gap
    if (matchedPicks.length < remainingNeeded) {
      matchedPicks.push(...takeFrom(matchedCandidates, remainingNeeded - matchedPicks.length, 'matched'));
    }
  } else {
    matchedPicks = takeFrom(matchedCandidates, remainingNeeded, 'matched');
  }

  // Interleave new arrivals, wildcards, probation, and matched into open slots
  const midPoolQueue: ScoredCard[] = [];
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

  let qIdx = 0;
  for (let i = 0; i < batchSlots.length; i++) {
    if (!batchSlots[i] && qIdx < midPoolQueue.length) {
      batchSlots[i] = midPoolQueue[qIdx++];
    }
  }

  // Final fallback: if still short (e.g. skipped slots couldn't fill, or high saturation),
  // top up from any remaining unseen eligible cards (never repeating completed topics).
  const leftoverFresh = shuffleDeterministic(
    unpinnedScored.filter((sc) => !picked.has(sc.card.id)),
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
    pinnedPositions,
    tailCategories
  );

  // Consume short-term session dampening slots for this device
  if (deviceId && useNewScoring) {
    consumeSessionDampeningSlots(deviceId, varietyOrdered.length);
  }

  return finalizeFeedResponse({
    selected: varietyOrdered,
    pinned: pinnedScs,
    scoredCards,
    uniquePoolLength: uniquePool.length,
    curationType,
    deviceId,
    alphaEff,
    personalReasonThreshold: rankCfg.personalReasonThreshold,
    legacyMode: false,
    now,
    lastVisitAt: request.lastVisitAt,
    tailCategories,
    protectedBatchPrefix: Math.max(1, prioritizedNewCount),
    shadowMode: flags.newThumbsDownAlgorithm && flags.thumbsDownShadowMode,
  });
}

function finalizeFeedResponse(params: {
  selected: ScoredCard[];
  pinned: ScoredCard[];
  scoredCards: ScoredCard[];
  uniquePoolLength: number;
  curationType: 'automatic' | 'user_theme';
  deviceId?: string;
  alphaEff: number;
  personalReasonThreshold: number;
  legacyMode: boolean;
  now: number;
  lastVisitAt?: number;
  shadowMode: boolean;
  protectedBatchPrefix?: number;
  // Section 5 category cadence: virtual prefix for the variety guard (see
  // FeedRequest.tailCategories). Newest last.
  tailCategories?: string[];
}): FeedResponse {
  const {
    selected,
    pinned,
    scoredCards,
    uniquePoolLength,
    curationType,
    deviceId,
    alphaEff,
    personalReasonThreshold,
    legacyMode,
    now,
    lastVisitAt,
    shadowMode,
    protectedBatchPrefix = 1,
    tailCategories = [],
  } = params;

  // V1 feed ordering (docs/v2/phase_3 task 2): pinned cards hold slots 0..pinned.length-1
  // (shared topic first, then Today's Topic). The remainder keeps its pool ordering.
  const combinedSelected = [...pinned, ...selected];

  const selectedTitleKeys = new Set<string>();
  const dedupedSelected: ScoredCard[] = [];
  for (const sc of combinedSelected) {
    const titleKey = normalizeTopicKey(sc.card.title);
    if (selectedTitleKeys.has(titleKey)) continue;
    selectedTitleKeys.add(titleKey);
    dedupedSelected.push(sc);
  }

  // Video quota: guarantee the batch surfaces at least N video topics (see
  // applyVideoQuota). Runs on both the legacy and 5-pool paths. Pinned
  // slot-0/1 cards and returning-visitor new arrivals are protected from displacement.
  const finalSelected = applyVideoQuota(
    dedupedSelected,
    scoredCards,
    getFeedConfig(),
    pinned.length + protectedBatchPrefix,
    tailCategories
  );

  // Re-enforce the variety guard over the combined list (pins + remainder):
  // pinned indices are never swapped, so a same-category remainder card right
  // after two same-category pins gets swapped with a later card.
  const varietyOrderedFinal = enforceVarietyRules(
    finalSelected,
    getFeedConfig().maxConsecutiveSameCategory,
    getFeedConfig().maxConsecutiveSameMediaType,
    new Set(pinned.map((_, i) => i)),
    tailCategories
  );

  const topGlobalQuality = varietyOrderedFinal.reduce((m, sc) => Math.max(m, sc.globalQuality), 0);
  const nowIso = new Date(now).toISOString();
  const decisions: FeedDecisionRecord[] = [];

  const selectedCards: RiffleCard[] = varietyOrderedFinal.map((sc, idx) => {
    const isTopGlobal =
      !sc.isColdStart && !sc.isWildcard && sc.globalQuality >= topGlobalQuality * 0.99;
    let reason = derivePoolReason(
      sc,
      alphaEff,
      personalReasonThreshold,
      legacyMode,
      isTopGlobal
    );
    if (sc.isSharedPinned) reason = 'Shared with you';
    else if (sc.isTodaysTopic) reason = "Today's Topic";
    const out: RiffleCard = {
      ...sc.card,
      metadata: {
        ...sc.card.metadata,
        curationType,
        slotIndex: idx + 1,
        rankScore: Number(sc.finalScore.toFixed(4)),
        feedReason: reason,
        feedPool: sc.pool,
        isResurfaced: sc.pool === 'skipped',
        // V1 feed ordering flags (docs/v2/phase_3 task 2).
        isTodaysTopic: sc.isTodaysTopic || undefined,
        isNewSinceLastVisit: lastVisitAt != null && sc.isNewArrival ? true : undefined,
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
    if (sc.unified) {
      record.unifiedScore = Number(sc.unified.rawScore.toFixed(2));
      record.unifiedTrendBase = Number(sc.unified.tBase.toFixed(4));
      record.unifiedTrendBonus = Number(sc.unified.cappedBonus.toFixed(4));
      record.unifiedTrendScore = Number(sc.unified.trendScore.toFixed(4));
      record.unifiedQualityScore = Number(sc.unified.qualityNorm.toFixed(4));
      record.unifiedPersonalScore = Number(sc.unified.personalScore.toFixed(4));
      record.unifiedRampU = Number(sc.unified.rampU.toFixed(4));
      record.unifiedActiveSources = sc.unified.activeSources;
      if (sc.subcategoryScore !== undefined) {
        record.unifiedSubcategoryScore = Number(sc.subcategoryScore.toFixed(2));
      }
      if (sc.groupScore !== undefined) {
        record.unifiedGroupScore = Number(sc.groupScore.toFixed(2));
      }
      if (sc.categoryQuota !== undefined) {
        record.unifiedCategoryQuota = sc.categoryQuota;
      }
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
      wildcardCount: varietyOrderedFinal.filter((sc) => sc.pool === 'wildcard').length,
      newArrivalsCount: varietyOrderedFinal.filter((sc) => sc.pool === 'new_arrivals').length,
      skippedResurfacedCount: varietyOrderedFinal.filter((sc) => sc.pool === 'skipped').length,
      probationCount: varietyOrderedFinal.filter((sc) => sc.pool === 'probation').length,
      videoCount: varietyOrderedFinal.filter((sc) => sc.dominantMediaType === 'video').length,
      returnedCount: selectedCards.length,
    },
  };
}

/**
 * Returns strictly ordered narrative-group names and ordered subcategory names
 * per group for the Topic Picker and Loading Slide — ZERO numeric rank scores
 * are ever included in this public payload.
 *
 * Uses the exact same unified trend-led -> user-blended scoring pipeline as
 * `generateFeed()`, failing open to canonical taxonomy order when empty.
 */
export function getRankedTopicCatalog(
  deviceId?: string,
  now: number = Date.now()
): RankedCatalogOrder {
  const poolCards = getCardsInPool();
  const candidates = getServingCandidates(poolCards);
  const servableGroups = getServableGroupsWithCards(poolCards);
  if (candidates.length === 0 || servableGroups.length === 0) {
    return { groups: servableGroups, categories: {} };
  }

  const feedCfg = getFeedConfig();
  const rankCfg = getRankingConfig();
  const aggSnapshot = getCachedTrendAggregatorSnapshot(now);
  const catalogPriors = getCatalogMetricPriors();
  const deviceDownRates = getAllDeviceDownvoteRates();
  const { catalogDownRate, catalogMu, deviceDownRates: resolvedRates } = getCatalogDownvoteStats(
    now,
    deviceDownRates.size > 0 ? deviceDownRates : undefined
  );

  const cardIdToGroup = new Map<string, string>();
  const cardIdToSubcat = new Map<string, string>();
  const cardIdToTitle = new Map<string, string>();
  for (const c of candidates) {
    cardIdToGroup.set(c.id, getCardCategoryKey(c));
    cardIdToSubcat.set(c.id, getCardSubcategoryKey(c));
    cardIdToTitle.set(c.id, c.title);
  }

  const signalCount = deviceId ? countDeviceSignals(deviceId) : 0;
  const groupAff = deviceId
    ? getSoftPenalizedCategoryAffinity(deviceId, (id) => cardIdToGroup.get(id), now)
    : new Map<string, number>();
  const subcatAff = deviceId
    ? getSubcategoryAffinity(deviceId, (id) => cardIdToSubcat.get(id), now)
    : new Map<string, number>();
  const sessionDampenings = deviceId ? getActiveSessionDampenings(deviceId) : [];

  const engagedTitles = new Set<string>();
  if (deviceId) {
    for (const id of getEngagedCardIds(deviceId)) {
      const t = cardIdToTitle.get(id);
      if (t) engagedTitles.add(t);
    }
  }

  const rawQualities = candidates.map((card) => {
    const metric = getMetricRecord(card.id);
    const evalDis = evaluateCardDisapproval({
      record: metric,
      deviceDownRates: resolvedRates,
      catalogDownRate,
      catalogMu,
      now,
      cfg: feedCfg,
    });
    return {
      dampener: evalDis.dampener,
      quality: feedCfg.flags.evergreenDcrRanking
        ? calculateEvergreenDcrQuality(metric, card, evalDis.dampener, rankCfg, now, catalogPriors?.evergreenDcr)
        : calculateCalibratedGlobalQuality(metric, evalDis.dampener, rankCfg, now, catalogPriors),
    };
  });
  const qNorms = normalizeQualityPercentiles(rawQualities.map((r) => r.quality));

  const unifiedTopics = candidates.map((card, idx) => {
    const group = getCardCategoryKey(card);
    const subcat = getCardSubcategoryKey(card);
    const related = card.relatedTopics || [];
    let overlap = 0;
    if (related.length > 0 && engagedTitles.size > 0) {
      let hits = 0;
      for (const rt of related) {
        if (engagedTitles.has(rt)) hits += 1;
      }
      overlap = hits / related.length;
    }
    const trend = computeUnifiedTrendScore(card, aggSnapshot, { now });
    return scoreUnifiedTopic(
      {
        id: card.id,
        group,
        subcategory: subcat,
        trend,
        qualityNorm: qNorms[idx] ?? 0.5,
        visualReadiness: computeVisualReadiness(card),
        subcategoryAffinity: subcatAff.get(subcat) ?? 0,
        groupAffinity: groupAff.get(group) ?? 0,
        relatedOverlap: overlap,
        hasSubcategorySignal: subcatAff.has(subcat),
        signalCount,
        disapprovalDampener: rawQualities[idx].dampener,
        sessionDampener: getSessionDampenMultiplier(extractTopicTags(card), sessionDampenings, feedCfg),
      },
      feedCfg
    );
  });

  const rollups = computeHierarchyRollups(unifiedTopics, feedCfg);
  return buildRankedCatalogNames(rollups, servableGroups);
}
