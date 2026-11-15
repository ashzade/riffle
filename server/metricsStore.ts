import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { CardMetricRecord } from './types.js';

export type MetricEvent =
  | 'impression'
  | 'impressionMeaningful'
  | 'swipe'
  | 'completion'
  | 'goDeeper'
  | 'save'
  | 'share'
  | 'positiveFeedback'
  | 'negativeFeedback';

function emptyMetricRecord(): CardMetricRecord {
  return {
    impressions: 0,
    meaningfulImpressions: 0,
    swipes: 0,
    completions: 0,
    goDeeper: 0,
    saves: 0,
    shares: 0,
    positiveFeedback: 0,
    negativeFeedback: 0,
    visitors: 0,
    returnVisitors: 0,
    createdAt: new Date().toISOString(),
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
          meaningfulImpressions: Number(record.meaningfulImpressions) || 0,
          swipes: Number(record.swipes) || 0,
          createdAt: record.createdAt || new Date().toISOString(),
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
  opts?: { isNewVisitor?: boolean; isReturnVisit?: boolean }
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
    case 'impressionMeaningful':
      record.meaningfulImpressions += 1;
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
 * Retrieves metric record for a single card (empty record if unseen).
 */
export function getMetricRecord(cardId: string): CardMetricRecord {
  return metricsMap.get(cardId) || { ...emptyMetricRecord() };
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
/** Test helper: clear all metric records. */
export function _resetMetricsStore(): void {
  metricsMap.clear();
}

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
