/**
 * Unified internal ranking engine (0–100 scale, never exposed in UI).
 *
 * Hierarchically ranks:
 *   1. Topics (`Rank_topic ∈ [0, 100]`)
 *      - Base + capped-bonus trend score: T_topic = 0.75*T_base + min(0.25, sum(bonuses))
 *      - Quality score Q_topic normalized from Bayesian Evergreen DCR
 *      - Smooth shift u(s) = min(1, s / K_ramp) with K_ramp = 12:
 *          u = 0: 0.55*T + 0.35*Q + 0.10*VisualReadiness
 *          u = 1: 0.25*T + 0.35*Q + 0.40*P  (subcategory + group + related overlap)
 *      - Disapproval & session dampeners apply LAST so trends never rescue downvoted topics.
 *   2. Subcategories (`parentCategory`, 0–100)
 *      - 0.60*topKMean(5) + 0.25*mean + 0.15*directTrend, shrunk toward group when < 3 cards.
 *   3. Narrative Groups (`narrativeGroup`, 0–100)
 *      - 0.60*topKMean(5) + 0.25*mean + 0.15*directTrend over child subcategories.
 *   4. Proportional Category Frequency Allocation
 *      - Softmax temperature scaling with default τ = 30, largest-remainder rounding,
 *        max-3-per-10 cap (when alternatives exist), and wildcard floor.
 */

import { DISCOVERY_CATEGORIES, NARRATIVE_GROUPS, type NarrativeGroup } from '../src/data/curationConfig.js';
import { getFeedConfig, type FeedConfig } from '../src/config/feedConfig.js';
import type { UnifiedTrendBreakdown } from './trendAggregator.js';

export interface UnifiedTopicInputs {
  id: string;
  group: string;
  subcategory: string;
  trend: UnifiedTrendBreakdown;
  qualityNorm: number; // [0, 1]
  visualReadiness: number; // [0, 1]
  subcategoryAffinity: number; // [0, 1]
  groupAffinity: number; // [0, 1]
  relatedOverlap: number; // [0, 1]
  hasSubcategorySignal: boolean;
  signalCount: number;
  disapprovalDampener: number; // [0, 1]
  sessionDampener: number; // [0, 1]
}

export interface UnifiedTopicScore {
  id: string;
  group: string;
  subcategory: string;
  tBase: number;
  cappedBonus: number;
  trendScore: number; // [0, 1]
  qualityNorm: number; // [0, 1]
  personalScore: number; // [0, 1]
  rampU: number; // [0, 1]
  rawScore: number; // [0, 100]
  activeSources: string[];
}

export interface HierarchyRollupResult {
  subcategoryScores: Map<string, number>; // key = `${group}::${subcategory}` -> [0, 100]
  groupScores: Map<string, number>; // key = group -> [0, 100]
}

export interface RankedCatalogOrder {
  groups: NarrativeGroup[];
  categories: Partial<Record<NarrativeGroup, string[]>>;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function topKMean(values: number[], k: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => b - a);
  const slice = sorted.slice(0, Math.max(1, k));
  return slice.reduce((s, v) => s + v, 0) / slice.length;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

/**
 * Normalize raw quality floats (typically ~0.04–0.25 DCR) into [0, 1] using
 * mid-rank percentiles so the quality component sits on the exact same scale
 * as trend and personal scores. Ties receive the same average percentile.
 */
export function normalizeQualityPercentiles(rawValues: number[]): number[] {
  const n = rawValues.length;
  if (n === 0) return [];
  if (n === 1) return [0.5];

  const indexed = rawValues.map((val, idx) => ({ val: Number.isFinite(val) ? val : 0, idx }));
  indexed.sort((a, b) => a.val - b.val);

  // If all raw scores are effectively identical, return neutral 0.5 for every item
  if (indexed[n - 1].val - indexed[0].val < 1e-9) {
    return new Array(n).fill(0.5);
  }

  const out = new Array<number>(n);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && Math.abs(indexed[j + 1].val - indexed[i].val) < 1e-9) {
      j += 1;
    }
    const avgRank = (i + j) / 2;
    const pct = avgRank / (n - 1);
    for (let k = i; k <= j; k++) {
      out[indexed[k].idx] = pct;
    }
    i = j + 1;
  }
  return out;
}

/** Visual readiness proxy in [0, 1] used as the 10% opening-hook tie-breaker for new visitors. */
export function computeVisualReadiness(card: {
  videoUrl?: string;
  youtubeVideoId?: string;
  imageUrl?: string;
  mediaType?: string;
  mediaTier?: number;
}): number {
  if (card.videoUrl || card.youtubeVideoId || card.mediaType === 'video') {
    if (card.mediaTier === 1 || card.mediaTier === 2) return 1.0;
    return 0.9;
  }
  if (card.imageUrl || card.mediaType === 'image') return 0.6;
  return 0.2;
}

/**
 * Hierarchical personal relevance in [0, 1]:
 *   - When user has subcategory signal: 0.45*subcat + 0.30*group + 0.25*related
 *   - Otherwise falls back smoothly: 0.65*group + 0.35*related
 */
export function computeHierarchicalPersonalScore(params: {
  subcategoryAffinity: number;
  groupAffinity: number;
  relatedOverlap: number;
  hasSubcategorySignal: boolean;
}): number {
  const sub = clamp01(params.subcategoryAffinity);
  const grp = clamp01(params.groupAffinity);
  const rel = clamp01(params.relatedOverlap);
  if (params.hasSubcategorySignal) {
    return clamp01(0.45 * sub + 0.3 * grp + 0.25 * rel);
  }
  return clamp01(0.65 * grp + 0.35 * rel);
}

export function computePersonalizationRamp(
  signalCount: number,
  rampK: number = getFeedConfig().rankPersonalizationRampK
): number {
  if (!Number.isFinite(signalCount) || signalCount <= 0) return 0;
  return clamp01(signalCount / Math.max(1, rampK));
}

export function scoreUnifiedTopic(
  input: UnifiedTopicInputs,
  cfg: FeedConfig = getFeedConfig()
): UnifiedTopicScore {
  const u = computePersonalizationRamp(input.signalCount, cfg.rankPersonalizationRampK);
  const personalScore = computeHierarchicalPersonalScore({
    subcategoryAffinity: input.subcategoryAffinity,
    groupAffinity: input.groupAffinity,
    relatedOverlap: input.relatedOverlap,
    hasSubcategorySignal: input.hasSubcategorySignal,
  });

  const trendScore = clamp01(input.trend.trendScore);
  const qualityNorm = clamp01(input.qualityNorm);
  const visual = clamp01(input.visualReadiness);

  // Smooth linear interpolation from trend-led new visitor (u = 0) to
  // behavior-informed repeat visitor (u = 1)
  const wTrend = cfg.rankNewVisitorTrendWeight * (1 - u) + cfg.rankRepeatVisitorTrendWeight * u;
  const wQuality = cfg.rankNewVisitorQualityWeight * (1 - u) + cfg.rankRepeatVisitorQualityWeight * u;
  const wVisual = cfg.rankNewVisitorVisualWeight * (1 - u);
  const wPersonal = cfg.rankRepeatVisitorPersonalWeight * u;

  const base = clamp01(
    wTrend * trendScore + wQuality * qualityNorm + wVisual * visual + wPersonal * personalScore
  );

  // Protective guardrails apply LAST so trending spikes never rescue downvoted topics.
  const rawScore =
    100 * base * clamp01(input.disapprovalDampener) * clamp01(input.sessionDampener);

  return {
    id: input.id,
    group: input.group,
    subcategory: input.subcategory,
    tBase: input.trend.tBase,
    cappedBonus: input.trend.cappedBonus,
    trendScore,
    qualityNorm,
    personalScore,
    rampU: u,
    rawScore,
    activeSources: input.trend.matchedSources,
  };
}

export function makeSubcategoryCompositeKey(group: string, subcategory: string): string {
  return `${group}::${subcategory}`;
}

/**
 * Rolls up 0–100 topic scores into subcategory scores and narrative-group scores
 * using a damped top-heavy blend (0.60*topKMean + 0.25*mean + 0.15*directTrend)
 * plus small-sample shrinkage toward the parent group average when a subcategory
 * has fewer than `rankSubcategoryShrinkageMin` (default 3) servable topics.
 */
export function computeHierarchyRollups(
  topics: UnifiedTopicScore[],
  cfg: FeedConfig = getFeedConfig()
): HierarchyRollupResult {
  const byGroup = new Map<string, UnifiedTopicScore[]>();
  const bySubcat = new Map<string, UnifiedTopicScore[]>();

  for (const t of topics) {
    let gList = byGroup.get(t.group);
    if (!gList) {
      gList = [];
      byGroup.set(t.group, gList);
    }
    gList.push(t);

    const subKey = makeSubcategoryCompositeKey(t.group, t.subcategory);
    let sList = bySubcat.get(subKey);
    if (!sList) {
      sList = [];
      bySubcat.set(subKey, sList);
    }
    sList.push(t);
  }

  // First compute raw group baselines for small-sample shrinkage
  const groupRawBase = new Map<string, number>();
  for (const [group, list] of byGroup.entries()) {
    const scores = list.map((t) => t.rawScore);
    const trends = list.map((t) => t.trendScore * 100);
    const blended = 0.6 * topKMean(scores, cfg.rankSubcategoryTopK) + 0.25 * mean(scores) + 0.15 * mean(trends);
    groupRawBase.set(group, Math.max(0, Math.min(100, blended)));
  }

  const shrinkMin = Math.max(1, cfg.rankSubcategoryShrinkageMin);
  const subcategoryScores = new Map<string, number>();
  const subScoresByGroup = new Map<string, number[]>();

  for (const [subKey, list] of bySubcat.entries()) {
    const group = list[0].group;
    const scores = list.map((t) => t.rawScore);
    const trends = list.map((t) => t.trendScore * 100);
    const direct = 0.6 * topKMean(scores, cfg.rankSubcategoryTopK) + 0.25 * mean(scores) + 0.15 * mean(trends);
    const parentBase = groupRawBase.get(group) ?? 50;
    const weight = Math.min(1, list.length / shrinkMin);
    const shrunk = weight * direct + (1 - weight) * parentBase;
    const finalSub = Math.max(0, Math.min(100, shrunk));
    subcategoryScores.set(subKey, finalSub);

    let sg = subScoresByGroup.get(group);
    if (!sg) {
      sg = [];
      subScoresByGroup.set(group, sg);
    }
    sg.push(finalSub);
  }

  const groupScores = new Map<string, number>();
  for (const [group, list] of byGroup.entries()) {
    const subScores = subScoresByGroup.get(group) ?? list.map((t) => t.rawScore);
    const trends = list.map((t) => t.trendScore * 100);
    // Gentle exploration bonus (+2 pts max) so small underserved groups aren't starved
    const explorationBonus = list.length < 5 ? 2 : 0;
    const score =
      0.6 * topKMean(subScores, cfg.rankSubcategoryTopK) +
      0.25 * mean(subScores) +
      0.15 * mean(trends) +
      explorationBonus;
    groupScores.set(group, Math.max(0, Math.min(100, score)));
  }

  return { subcategoryScores, groupScores };
}

/**
 * Proportional softmax-temperature slot allocation using the largest-remainder
 * method, with default temperature τ = 30 and max ceiling per group (default 3).
 *
 * For ranks [75, 70, 62, 55, 50, 46, 40] at τ = 30 and batchSize = 10:
 *   returns quotas [2, 2, 2, 1, 1, 1, 1].
 */
export function allocateCategoryQuotas(params: {
  groupScores: Map<string, number>;
  availableCounts: Map<string, number>;
  batchSize: number;
  temperature?: number;
  maxPerGroup?: number;
}): Map<string, number> {
  const { groupScores, availableCounts, batchSize } = params;
  const cfg = getFeedConfig();
  const tau = Math.max(1, params.temperature ?? cfg.rankCategoryTemperature);
  const maxPerGroup = Math.max(1, params.maxPerGroup ?? cfg.rankCategoryMaxPerBatch);

  const active = [...availableCounts.entries()]
    .filter(([, count]) => count > 0)
    .map(([group, avail]) => ({
      group,
      avail,
      score: groupScores.get(group) ?? 50,
    }))
    .sort((a, b) => b.score - a.score || a.group.localeCompare(b.group));

  const result = new Map<string, number>();
  if (active.length === 0 || batchSize <= 0) return result;

  const totalAvail = active.reduce((s, a) => s + a.avail, 0);
  const target = Math.min(batchSize, totalAvail);

  // Softmax shares shifted by max score for numerical stability
  const maxScore = active[0].score;
  const weights = active.map((a) => Math.exp((a.score - maxScore) / tau));
  const weightSum = weights.reduce((s, w) => s + w, 0) || 1;
  const rawQuotas = weights.map((w) => (w / weightSum) * target);

  // Floor + largest-remainder rounding
  const floors = rawQuotas.map((q, i) => Math.min(Math.floor(q), active[i].avail, maxPerGroup));
  let assigned = floors.reduce((s, n) => s + n, 0);

  const remainders = rawQuotas
    .map((q, i) => ({ i, rem: q - Math.floor(q), score: active[i].score }))
    .sort((a, b) => b.rem - a.rem || b.score - a.score);

  for (const r of remainders) {
    if (assigned >= target) break;
    if (floors[r.i] < Math.min(active[r.i].avail, maxPerGroup)) {
      floors[r.i] += 1;
      assigned += 1;
    }
  }

  // If maxPerGroup cap prevented filling the batch, spill over to available items by score
  if (assigned < target) {
    for (let i = 0; i < active.length && assigned < target; i++) {
      while (floors[i] < active[i].avail && assigned < target) {
        floors[i] += 1;
        assigned += 1;
      }
    }
  }

  active.forEach((a, i) => {
    if (floors[i] > 0) result.set(a.group, floors[i]);
  });
  return result;
}

/**
 * Produces strictly ordered narrative groups and subcategories per group for
 * the public `/api/topics/ranked-catalog` response — ZERO numeric scores leave
 * this boundary.
 */
export function buildRankedCatalogNames(
  rollups: HierarchyRollupResult,
  servableGroups: NarrativeGroup[]
): RankedCatalogOrder {
  const catalogIndex = new Map<string, number>();
  NARRATIVE_GROUPS.forEach((g, idx) => catalogIndex.set(g, idx));

  const orderedGroups = [...servableGroups].sort((a, b) => {
    const scoreA = rollups.groupScores.get(a) ?? 0;
    const scoreB = rollups.groupScores.get(b) ?? 0;
    if (Math.abs(scoreB - scoreA) > 1e-6) return scoreB - scoreA;
    return (catalogIndex.get(a) ?? 99) - (catalogIndex.get(b) ?? 99);
  });

  const categories: Partial<Record<NarrativeGroup, string[]>> = {};
  for (const group of orderedGroups) {
    const canonical = DISCOVERY_CATEGORIES[group] ?? [];
    const sorted = [...canonical].sort((a, b) => {
      const scoreA = rollups.subcategoryScores.get(makeSubcategoryCompositeKey(group, a)) ?? -1;
      const scoreB = rollups.subcategoryScores.get(makeSubcategoryCompositeKey(group, b)) ?? -1;
      if (Math.abs(scoreB - scoreA) > 1e-6) return scoreB - scoreA;
      return canonical.indexOf(a) - canonical.indexOf(b);
    });
    categories[group] = sorted;
  }

  return { groups: orderedGroups, categories };
}
