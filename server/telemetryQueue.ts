import { db } from '../src/db/index.ts';
import { telemetryEvents, cards, topics } from '../src/db/schema.ts';
import { sql, eq } from 'drizzle-orm';
import { recordMetricEvent, calculateEngagementScore, calculateFinalRankScore, getMetricRecord } from './metricsStore.js';

export interface RawTelemetryEvent {
  deviceId: string;
  cardId?: string;
  topicId?: string;
  eventType:
    | 'IMPRESSION'
    | 'SWIPE'
    | 'DWELL'
    | 'DEEP_DIVE_EXPAND'
    | 'CITATION_CLICK'
    | 'TOPIC_SAVE'
    | 'GO_DEEPER_OPEN'
    | 'GO_DEEPER_COMPLETE';
  dwellMs?: number;
  metadata?: Record<string, any>;
  timestamp?: string;
}

// In-Memory Telemetry Ingestion Buffer
let eventQueue: RawTelemetryEvent[] = [];
let isFlushing = false;

// Running session stats for Depth Conversion Rate (DCR) calculation
const activeSessions = new Set<string>();
const depthConvertedSessions = new Set<string>();

/**
 * Enqueue an event into the high-throughput 60-second in-memory buffer
 */
export function enqueueTelemetryEvent(event: RawTelemetryEvent): void {
  eventQueue.push({
    ...event,
    timestamp: event.timestamp || new Date().toISOString(),
  });

  if (event.deviceId) {
    activeSessions.add(event.deviceId);
    if (
      event.eventType === 'DEEP_DIVE_EXPAND' ||
      event.eventType === 'CITATION_CLICK' ||
      event.eventType === 'TOPIC_SAVE'
    ) {
      depthConvertedSessions.add(event.deviceId);
    }
  }

  // Fast in-memory reflection for active recommendation scoring
  if (event.cardId) {
    if (event.eventType === 'IMPRESSION') {
      recordMetricEvent(event.cardId, 'impression');
    } else if (event.eventType === 'SWIPE') {
      recordMetricEvent(event.cardId, 'swipe');
    }
  }

  // Trigger flush early if buffer exceeds 150 items
  if (eventQueue.length >= 150 && !isFlushing) {
    flushTelemetryQueue().catch((err) =>
      console.error('[TelemetryQueue] Threshold flush error:', err)
    );
  }
}

/**
 * Enqueue a batch of events
 */
export function enqueueTelemetryBatch(events: RawTelemetryEvent[]): void {
  for (const ev of events) {
    enqueueTelemetryEvent(ev);
  }
}

/**
 * Flushes in-memory events to PostgreSQL in a single transactional batch
 */
export async function flushTelemetryQueue(): Promise<{
  flushedCount: number;
  remainingCount: number;
}> {
  if (isFlushing || eventQueue.length === 0) {
    return { flushedCount: 0, remainingCount: eventQueue.length };
  }

  isFlushing = true;
  const batch = eventQueue.splice(0, eventQueue.length);

  try {
    // 1. Bulk insert events into PostgreSQL telemetry_events
    const insertPayload = batch.map((ev) => ({
      deviceId: ev.deviceId || 'anonymous_unknown',
      cardId: ev.cardId || null,
      topicId: ev.topicId || null,
      eventType: ev.eventType,
      dwellMs: ev.dwellMs ? Math.round(ev.dwellMs) : null,
      metadata: ev.metadata || null,
      createdAt: ev.timestamp ? new Date(ev.timestamp) : new Date(),
    }));

    await db.insert(telemetryEvents).values(insertPayload);

    // 2. Aggregate card updates (impressions & swipes)
    const cardDeltaMap = new Map<string, { impressions: number; swipes: number }>();
    for (const ev of batch) {
      if (!ev.cardId) continue;
      const current = cardDeltaMap.get(ev.cardId) || { impressions: 0, swipes: 0 };
      if (ev.eventType === 'IMPRESSION') {
        current.impressions += 1;
      } else if (ev.eventType === 'SWIPE') {
        current.swipes += 1;
      }
      cardDeltaMap.set(ev.cardId, current);
    }

    // 3. Update PostgreSQL cards table with refreshed Laplace & Decay scores
    for (const [cardId, delta] of cardDeltaMap.entries()) {
      try {
        const metric = getMetricRecord(cardId);
        const engagementScore = calculateEngagementScore(metric);
        const finalRankScore = calculateFinalRankScore(metric);

        await db
          .update(cards)
          .set({
            totalImpressions: metric.impressions,
            totalSwipes: metric.swipes,
            engagementScore,
            finalRankScore,
            updatedAt: new Date(),
          })
          .where(eq(cards.id, cardId));
      } catch (cardErr) {
        // Topic/card might not yet be persisted in relational table (e.g. dynamic live card)
      }
    }

    console.log(
      `[TelemetryQueue] 60s batch write: successfully flushed ${batch.length} events to Cloud SQL.`
    );
    return { flushedCount: batch.length, remainingCount: eventQueue.length };
  } catch (err) {
    console.error('[TelemetryQueue] Failed to flush telemetry batch to PostgreSQL:', err);
    // Restore events back to queue on transient failure
    eventQueue = [...batch, ...eventQueue];
    return { flushedCount: 0, remainingCount: eventQueue.length };
  } finally {
    isFlushing = false;
  }
}

/**
 * Initializes the 60-second periodic batch flush timer
 */
export function initTelemetryQueue(): void {
  const FLUSH_INTERVAL_MS = 60 * 1000; // 60s batch writes as required by PRD § 3.1
  const timer = setInterval(() => {
    flushTelemetryQueue().catch((err) =>
      console.error('[TelemetryQueue] Scheduled 60s flush error:', err)
    );
  }, FLUSH_INTERVAL_MS);

  timer.unref();

  // Flush on server shutdown
  process.on('SIGTERM', () => {
    flushTelemetryQueue();
  });
  process.on('SIGINT', () => {
    flushTelemetryQueue();
  });
}

/**
 * Computes live North Star Depth Conversion Rate (DCR)
 */
export function getDepthConversionRate(): {
  totalActiveSessions: number;
  depthConvertedSessions: number;
  dcrPercentage: number;
  queuedEventsCount: number;
} {
  const total = activeSessions.size;
  const converted = depthConvertedSessions.size;
  const dcr = total > 0 ? (converted / total) * 100 : 0;

  return {
    totalActiveSessions: total,
    depthConvertedSessions: converted,
    dcrPercentage: Number(dcr.toFixed(2)),
    queuedEventsCount: eventQueue.length,
  };
}
