import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { CardMetricRecord } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '../data');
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
          impressions: Number(record.impressions) || 0,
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
 * Records an engagement event ('impression' or 'swipe') for a card item ID
 */
export function recordMetricEvent(cardId: string, event: 'impression' | 'swipe'): CardMetricRecord {
  let record = metricsMap.get(cardId);
  if (!record) {
    record = {
      impressions: 0,
      swipes: 0,
      createdAt: new Date().toISOString(),
    };
    metricsMap.set(cardId, record);
  }

  if (event === 'impression') {
    record.impressions += 1;
  } else if (event === 'swipe') {
    record.swipes += 1;
  }

  schedulePersist();
  return record;
}

/**
 * Retrieves metric record for a single card
 */
export function getMetricRecord(cardId: string): CardMetricRecord {
  return (
    metricsMap.get(cardId) || {
      impressions: 0,
      swipes: 0,
      createdAt: new Date().toISOString(),
    }
  );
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
 * Seed initial metric records (e.g. for initial seed cards to populate trending pool)
 */
export function seedInitialMetrics(initialRecords: Record<string, Partial<CardMetricRecord>>): void {
  let changed = false;
  for (const [id, rec] of Object.entries(initialRecords)) {
    if (!metricsMap.has(id)) {
      metricsMap.set(id, {
        impressions: rec.impressions ?? 0,
        swipes: rec.swipes ?? 0,
        createdAt: rec.createdAt ?? new Date(Date.now() - Math.floor(Math.random() * 5 * 86400000)).toISOString(),
      });
      changed = true;
    }
  }
  if (changed) {
    schedulePersist();
  }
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
