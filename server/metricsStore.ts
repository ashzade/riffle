import fs from 'fs';
import path from 'path';
import { CardMetricRecord, DislikeReason } from './types.js';
import {
  computeCardWeightedDownvotes,
  computeVoterReliability,
  evaluateCardDisapproval,
} from './thumbsDownAlgorithm.js';
import { getFeedConfig } from '../src/config/feedConfig.js';
import {
  calculateEmpiricalEvergreenDcr,
  getRankingConfig,
  type CatalogMetricPriors,
} from './qualityScore.js';

export type MetricEvent =
  | 'impression'
  | 'swipe'
  | 'completion'
  | 'goDeeper'
  | 'save'
  | 'share'
  | 'positiveFeedback'
  | 'negativeFeedback'
  | 'hookViewed3s'
  | 'activeDwell'
  | 'sourceClick';

function emptyMetricRecord(): CardMetricRecord {
  return {
    impressions: 0,
    swipes: 0,
    completions: 0,
    goDeeper: 0,
    saves: 0,
    shares: 0,
    positiveFeedback: 0,
    negativeFeedback: 0,
    visitors: 0,
    returnVisitors: 0,
    hookViewed3s: 0,
    activeDwellMs: 0,
    dwellSamples: 0,
    sourceClicks: 0,
    createdAt: new Date().toISOString(),
    downvotes: {},
    everDampened: false,
  };
}

import { DATA_DIR } from './paths.js';
const METRICS_FILE = path.resolve(DATA_DIR, 'metrics.json');

// In-memory metrics registry
const metricsMap = new Map<string, CardMetricRecord>();
let isSaveScheduled = false;

/**
 * Initializes the persistent metrics store, loading from data/metrics.json
 */
export async function initMetricsStore(): Promise<void> {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      await fs.promises.mkdir(DATA_DIR, { recursive: true });
    }

    if (fs.existsSync(METRICS_FILE)) {
      const raw = await fs.promises.readFile(METRICS_FILE, 'utf-8');
      const data: Record<string, CardMetricRecord> = JSON.parse(raw);
      metricsMap.clear();
      for (const [id, record] of Object.entries(data)) {
        metricsMap.set(id, {
          ...emptyMetricRecord(),
          ...record,
          impressions: Number(record.impressions) || 0,
          swipes: Number(record.swipes) || 0,
          hookViewed3s: Number(record.hookViewed3s) || 0,
          activeDwellMs: Number(record.activeDwellMs) || 0,
          dwellSamples: Number(record.dwellSamples) || 0,
          sourceClicks: Number(record.sourceClicks) || 0,
          createdAt: record.createdAt || new Date().toISOString(),
          downvotes: record.downvotes && typeof record.downvotes === 'object' ? record.downvotes : {},
          everDampened: Boolean(record.everDampened),
        });
      }
      console.log(`[MetricsStore] Loaded ${metricsMap.size} metrics records from disk.`);
    } else {
      await persistMetrics();
      console.log(`[MetricsStore] Created initial metrics store at ${METRICS_FILE}`);
    }
  } catch (err) {
    console.error('[MetricsStore] Failed to initialize metrics store:', err);
  }
}

/**
 * Schedules debounced atomic write to disk
 */
function schedulePersist(): void {
  if (isSaveScheduled) return;
  isSaveScheduled = true;
  setTimeout(async () => {
    isSaveScheduled = false;
    await persistMetrics();
  }, 1000);
}

/**
 * Writes the metrics to data/metrics.json
 */
async function persistMetrics(): Promise<void> {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      await fs.promises.mkdir(DATA_DIR, { recursive: true });
    }
    const recordObj: Record<string, CardMetricRecord> = {};
    for (const [id, rec] of metricsMap.entries()) {
      recordObj[id] = rec;
    }
    const tempFile = `${METRICS_FILE}.tmp.${Date.now()}`;
    await fs.promises.writeFile(tempFile, JSON.stringify(recordObj, null, 2), 'utf-8');
    await fs.promises.rename(tempFile, METRICS_FILE);
  } catch (err) {
    console.error('[MetricsStore] Failed to persist metrics:', err);
  }
}

/**
 * Records an engagement event for a card item ID. `opts` carries the
 * visitor-transition flags the telemetry queue derives from the per-device
 * signal store, so the global store can maintain distinct-visitor and
 * return-visitor counts (the return-visit quality input).
 */
export function recordMetricEvent(
  cardId: string,
  event: MetricEvent,
  opts?: { isNewVisitor?: boolean; isReturnVisit?: boolean; dwellMs?: number }
): CardMetricRecord {
  let record = metricsMap.get(cardId);
  if (!record) {
    record = emptyMetricRecord();
    metricsMap.set(cardId, record);
  }

  switch (event) {
    case 'impression':
      record.impressions += 1;
      if (opts?.isNewVisitor) record.visitors += 1;
      if (opts?.isReturnVisit) record.returnVisitors += 1;
      break;
    case 'swipe':
      record.swipes += 1;
      break;
    case 'completion':
      record.completions += 1;
      break;
    case 'goDeeper':
      record.goDeeper += 1;
      break;
    case 'save':
      record.saves += 1;
      break;
    case 'share':
      record.shares += 1;
      break;
    case 'positiveFeedback':
      record.positiveFeedback += 1;
      break;
    case 'negativeFeedback':
      record.negativeFeedback += 1;
      break;
    case 'hookViewed3s':
      record.hookViewed3s += 1;
      break;
    case 'activeDwell': {
      const ms = typeof opts?.dwellMs === 'number' && Number.isFinite(opts.dwellMs) ? opts.dwellMs : 0;
      if (ms > 0) {
        record.activeDwellMs += ms;
        record.dwellSamples += 1;
      }
      break;
    }
    case 'sourceClick':
      // External source click (ADR-0003) — dedup/cap gating happens upstream
      // in recordUserSignal/shouldCountEvent; by here it is an accepted event.
      record.sourceClicks += 1;
      break;
  }

  schedulePersist();
  return record;
}

/**
 * Adjust global feedback counters by explicit deltas (supports vote switches
 * and vote clearing without dropping below zero).
 */
export function adjustFeedbackCount(
  cardId: string,
  posDelta: number,
  negDelta: number
): void {
  if (!cardId || (posDelta === 0 && negDelta === 0)) return;
  let record = metricsMap.get(cardId);
  if (!record) {
    record = emptyMetricRecord();
    metricsMap.set(cardId, record);
  }
  record.positiveFeedback = Math.max(0, record.positiveFeedback + posDelta);
  record.negativeFeedback = Math.max(0, record.negativeFeedback + negDelta);
  schedulePersist();
}

/**
 * Record or update a single voter's weighted downvote on `cardId` (capped at
 * 1 active vote per device per topic).
 */
export function recordWeightedDownvote(
  cardId: string,
  deviceId: string,
  fitFactor: number,
  now: number = Date.now(),
  reason?: DislikeReason
): void {
  if (!cardId || !deviceId) return;
  let record = metricsMap.get(cardId);
  if (!record) {
    record = emptyMetricRecord();
    metricsMap.set(cardId, record);
  }
  if (!record.downvotes) record.downvotes = {};
  record.downvotes[deviceId] = {
    votedAt: now,
    fitFactor,
    ...(reason ? { reason } : {}),
  };
  schedulePersist();
}

export function removeWeightedDownvote(cardId: string, deviceId: string): void {
  if (!cardId || !deviceId) return;
  const record = metricsMap.get(cardId);
  if (!record?.downvotes?.[deviceId]) return;
  delete record.downvotes[deviceId];
  schedulePersist();
}

export function markCardEverDampened(cardId: string): void {
  const record = metricsMap.get(cardId);
  if (!record || record.everDampened) return;
  record.everDampened = true;
  schedulePersist();
}

/**
 * Retrieves metric record for a single card (empty record if unseen).
 */
export function getMetricRecord(cardId: string): CardMetricRecord {
  return metricsMap.get(cardId) || { ...emptyMetricRecord() };
}

export function getAllMetricEntries(): Array<[string, CardMetricRecord]> {
  return Array.from(metricsMap.entries());
}

const MIN_CATALOG_PRIOR_CARDS = 5;
const MIN_CATALOG_PRIOR_IMPRESSIONS = 100;

/**
 * Computes impression-weighted catalog conversion averages for empirical-Bayes
 * smoothing and evergreen DCR prior scaling. Returns `undefined` when the
 * catalog has too little data (< 5 rated cards or < 100 total impressions) so
 * callers fall back to explicit configured baselines instead of overfitting.
 */
export function getCatalogMetricPriors(): CatalogMetricPriors | undefined {
  const rankCfg = getRankingConfig();
  let ratedCardCount = 0;
  let totalImpressions = 0;
  let totalCompletions = 0;
  let totalGoDeeper = 0;
  let totalSaves = 0;
  let totalShares = 0;
  let totalPositive = 0;
  let totalNegative = 0;
  let totalHook3s = 0;
  let totalSourceClicks = 0;
  let totalVisitors = 0;
  let totalReturnVisitors = 0;
  let weightedDcrSum = 0;

  for (const rec of metricsMap.values()) {
    const imp = Math.max(0, rec.impressions);
    if (imp <= 0) continue;
    ratedCardCount += 1;
    totalImpressions += imp;
    totalCompletions += Math.max(0, rec.completions);
    totalGoDeeper += Math.max(0, rec.goDeeper);
    totalSaves += Math.max(0, rec.saves);
    totalShares += Math.max(0, rec.shares);
    totalPositive += Math.max(0, rec.positiveFeedback);
    totalNegative += Math.max(0, rec.negativeFeedback);
    totalHook3s += Math.max(0, rec.hookViewed3s);
    totalSourceClicks += Math.max(0, rec.sourceClicks || 0);
    totalVisitors += Math.max(0, rec.visitors);
    totalReturnVisitors += Math.max(0, rec.returnVisitors);
    const empiricalDcr = calculateEmpiricalEvergreenDcr(rec, rankCfg);
    if (empiricalDcr !== null) {
      weightedDcrSum += empiricalDcr * imp;
    }
  }

  if (ratedCardCount < MIN_CATALOG_PRIOR_CARDS || totalImpressions < MIN_CATALOG_PRIOR_IMPRESSIONS) {
    return undefined;
  }

  const rate = (n: number) => Math.max(0, Math.min(1, n / totalImpressions));
  return {
    completion: rate(totalCompletions),
    goDeeper: rate(totalGoDeeper),
    saves: rate(totalSaves),
    shares: rate(totalShares),
    positiveFeedback: rate(totalPositive),
    negativeFeedback: rate(totalNegative),
    hookViewed3s: rate(totalHook3s),
    sourceClicks: rate(totalSourceClicks),
    returnVisit:
      totalVisitors > 0 ? Math.max(0, Math.min(1, totalReturnVisitors / totalVisitors)) : 0.05,
    evergreenDcr: Math.max(0, Math.min(1, weightedDcrSum / totalImpressions)),
    ratedCardCount,
    totalImpressions,
  };
}

/**
 * Computes catalogue-wide weighted dislike baseline (μ), catalogue raw
 * downvote rate, and per-device downvote rates for voter reliability scoring.
 */
export function getCatalogDownvoteStats(
  now: number = Date.now(),
  deviceDownRatesOverride?: Map<string, number>
): {
  catalogDownRate: number;
  catalogMu: number;
  deviceDownRates: Map<string, number>;
} {
  const cfg = getFeedConfig();
  let totalImpressions = 0;
  let totalRawDowns = 0;
  const perDeviceDowns = new Map<string, number>();

  for (const rec of metricsMap.values()) {
    totalImpressions += Math.max(0, rec.impressions);
    const dvCount = rec.downvotes ? Object.keys(rec.downvotes).length : 0;
    totalRawDowns += Math.max(rec.negativeFeedback || 0, dvCount);
    if (rec.downvotes) {
      for (const devId of Object.keys(rec.downvotes)) {
        perDeviceDowns.set(devId, (perDeviceDowns.get(devId) || 0) + 1);
      }
    }
  }

  const catalogDownRate =
    totalImpressions > 0 ? totalRawDowns / totalImpressions : cfg.catalogBaselineMuFloor;

  let deviceDownRates = deviceDownRatesOverride;
  if (!deviceDownRates) {
    deviceDownRates = new Map<string, number>();
    const avgImpressionsPerDevice =
      perDeviceDowns.size > 0 ? Math.max(10, totalImpressions / Math.max(1, perDeviceDowns.size)) : 20;
    for (const [devId, downs] of perDeviceDowns.entries()) {
      deviceDownRates.set(devId, downs / avgImpressionsPerDevice);
    }
  }

  let totalWeightedDown = 0;
  for (const rec of metricsMap.values()) {
    totalWeightedDown += computeCardWeightedDownvotes(
      rec,
      deviceDownRates,
      catalogDownRate,
      now,
      cfg
    );
  }

  const rawMu = totalImpressions > 0 ? totalWeightedDown / totalImpressions : cfg.catalogBaselineMuFloor;
  const catalogMu = Math.max(cfg.catalogBaselineMuFloor, rawMu);

  return { catalogDownRate, catalogMu, deviceDownRates };
}

/**
 * Returns topics flagged for editorial review (relativeDislike >= 2.5 and
 * impressions >= 100) sorted highest relativeDislike first.
 */
export function getEditorialReviewQueue(
  now: number = Date.now(),
  deviceDownRatesOverride?: Map<string, number>
): Array<{
  cardId: string;
  impressions: number;
  weightedDown: number;
  dislikeRate: number;
  relativeDislike: number;
  dampener: number;
}> {
  const cfg = getFeedConfig();
  const { catalogDownRate, catalogMu, deviceDownRates } = getCatalogDownvoteStats(
    now,
    deviceDownRatesOverride
  );
  const flagged: Array<{
    cardId: string;
    impressions: number;
    weightedDown: number;
    dislikeRate: number;
    relativeDislike: number;
    dampener: number;
  }> = [];

  for (const [cardId, record] of metricsMap.entries()) {
    const evalResult = evaluateCardDisapproval({
      record,
      deviceDownRates,
      catalogDownRate,
      catalogMu,
      now,
      cfg,
    });
    if (evalResult.reviewFlagged) {
      flagged.push({
        cardId,
        impressions: record.impressions,
        weightedDown: Number(evalResult.weightedDown.toFixed(4)),
        dislikeRate: Number(evalResult.dislikeRate.toFixed(4)),
        relativeDislike: Number(evalResult.relativeDislike.toFixed(4)),
        dampener: Number(evalResult.dampener.toFixed(4)),
      });
    }
  }

  return flagged.sort((a, b) => b.relativeDislike - a.relativeDislike);
}

/**
 * Dashboard diagnostics for dampening share, recovery rate, and review queue.
 */
export function getDampeningStats(
  now: number = Date.now(),
  deviceDownRatesOverride?: Map<string, number>
): {
  totalScoredTopics: number;
  dampenedTopicsCount: number;
  dampenedShare: number;
  everDampenedCount: number;
  recoveredTopicsCount: number;
  recoveryRate: number;
  reviewQueueCount: number;
} {
  const cfg = getFeedConfig();
  const { catalogDownRate, catalogMu, deviceDownRates } = getCatalogDownvoteStats(
    now,
    deviceDownRatesOverride
  );
  let totalScoredTopics = 0;
  let dampenedTopicsCount = 0;
  let everDampenedCount = 0;
  let recoveredTopicsCount = 0;
  let reviewQueueCount = 0;

  for (const record of metricsMap.values()) {
    totalScoredTopics += 1;
    const evalResult = evaluateCardDisapproval({
      record,
      deviceDownRates,
      catalogDownRate,
      catalogMu,
      now,
      cfg,
    });
    if (evalResult.isDampened) dampenedTopicsCount += 1;
    if (record.everDampened || evalResult.isDampened) everDampenedCount += 1;
    if (evalResult.wasRecovered) recoveredTopicsCount += 1;
    if (evalResult.reviewFlagged) reviewQueueCount += 1;
  }

  return {
    totalScoredTopics,
    dampenedTopicsCount,
    dampenedShare:
      totalScoredTopics > 0 ? Number((dampenedTopicsCount / totalScoredTopics).toFixed(4)) : 0,
    everDampenedCount,
    recoveredTopicsCount,
    recoveryRate:
      everDampenedCount > 0 ? Number((recoveredTopicsCount / everDampenedCount).toFixed(4)) : 0,
    reviewQueueCount,
  };
}

/**
 * Calculates raw Engagement Score using Laplace smoothing:
 * Engagement Score = (total_swipes + 1) / (total_impressions + 2)
 */
export function calculateEngagementScore(record: CardMetricRecord): number {
  return (record.swipes + 1) / (record.impressions + 2);
}

/**
 * Calculates Final Rank Score using time fatigue decay:
 * Final Rank Score = Engagement Score / (Days Since Added + 1)^1.2
 */
export function calculateFinalRankScore(record: CardMetricRecord): number {
  const engagementScore = calculateEngagementScore(record);
  const createdMs = new Date(record.createdAt).getTime() || Date.now();
  const daysSinceAdded = Math.max(0, (Date.now() - createdMs) / (1000 * 60 * 60 * 24));
  const decayDenominator = Math.pow(daysSinceAdded + 1, 1.2);
  return engagementScore / decayDenominator;
}

/**
 * Returns overall metrics summary statistics
 */
export function getMetricsStats(): {
  totalTrackedCards: number;
  totalImpressions: number;
  totalSwipes: number;
} {
  let totalImpressions = 0;
  let totalSwipes = 0;
  for (const rec of metricsMap.values()) {
    totalImpressions += rec.impressions;
    totalSwipes += rec.swipes;
  }
  return {
    totalTrackedCards: metricsMap.size,
    totalImpressions,
    totalSwipes,
  };
}

/** Exposed for unit tests to reset in-memory metrics state safely. */
export function clearMetricsStoreForTesting(): void {
  metricsMap.clear();
}

export { computeVoterReliability };
