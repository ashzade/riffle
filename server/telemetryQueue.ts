import { db } from '../src/db/index.ts';
import { telemetryEvents, cards, topics } from '../src/db/schema.ts';
import { sql, eq } from 'drizzle-orm';
import { recordMetricEvent, calculateEngagementScore, calculateFinalRankScore, getMetricRecord, MetricEvent } from './metricsStore.js';
import { recordUserSignal, recordUserFeedback, getDeviceSignals } from './userSignals.js';

type UserSignalEvent = 'impression' | 'swipe' | 'visit' | 'completion' | 'goDeeper' | 'save' | 'share' | 'feedback';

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
    | 'GO_DEEPER_COMPLETE'
    // Forward-compatible (docs/smartscroll-improvements.md §4 / §1):
    | 'SHARE'
    | 'MORE_LIKE_THIS'
    | 'LESS_LIKE_THIS';
  dwellMs?: number;
  metadata?: Record<string, any>;
  // Direction for feedback events (MORE_LIKE_THIS = true, LESS_LIKE_THIS = false).
  positive?: boolean;
  timestamp?: string;
}

// Telemetry event types that carry no real device identity (legacy / anon).
const ANON_DEVICE_IDS = new Set(['', 'anonymous_device', 'anonymous_legacy', 'anonymous_unknown']);

/** Map a telemetry event to the global quality-signal it contributes. */
function mapToGlobalEvent(eventType: RawTelemetryEvent['eventType']): MetricEvent | null {
  switch (eventType) {
    case 'IMPRESSION':
      return 'impression';
    case 'SWIPE':
      return 'swipe';
    case 'DEEP_DIVE_EXPAND':
    case 'GO_DEEPER_OPEN':
      return 'goDeeper';
    case 'GO_DEEPER_COMPLETE':
      return 'completion';
    case 'TOPIC_SAVE':
      return 'save';
    case 'SHARE':
      return 'share';
    case 'MORE_LIKE_THIS':
      return 'positiveFeedback';
    case 'LESS_LIKE_THIS':
      return 'negativeFeedback';
    // DWELL (passive, weight 0) and CITATION_CLICK (source click) are tracked
    // for analytics (item 5) but are not quality inputs.
    default:
      return null;
  }
}

/** Map a telemetry event to the per-device personalization signal it contributes. */
function mapToUserEvent(eventType: RawTelemetryEvent['eventType']): UserSignalEvent | null {
  switch (eventType) {
    case 'IMPRESSION':
      return 'impression';
    case 'SWIPE':
      return 'swipe';
    case 'DEEP_DIVE_EXPAND':
    case 'GO_DEEPER_OPEN':
      return 'goDeeper';
    case 'GO_DEEPER_COMPLETE':
      return 'completion';
    case 'TOPIC_SAVE':
      return 'save';
    case 'SHARE':
      return 'share';
    case 'MORE_LIKE_THIS':
    case 'LESS_LIKE_THIS':
      return 'feedback';
    default:
      return null;
  }
}

/**
 * Apply one event to the in-memory stores that drive live ranking:
 *  - the per-device signal store (anti-gaming dedupe + per-day caps applied);
 *  - the global quality store, incremented only when the per-device anti-gaming
 *    allows it (so a single device cannot inflate a card's global quality).
 * Anonymous events (no real device identity) increment the global store directly.
 */
function applyEventToStores(event: RawTelemetryEvent): void {
  const { cardId, deviceId, eventType } = event;
  if (!cardId) return;

  const hasDevice = !ANON_DEVICE_IDS.has(deviceId);

  // Visitor transition for the return-visit quality input, read *before* the
  // per-device visit counter is incremented.
  let isNewVisitor = false;
  let isReturnVisit = false;
  if (eventType === 'IMPRESSION' && hasDevice) {
    const prev = getDeviceSignals(deviceId).get(cardId);
    const prevVisits = prev ? prev.visits : 0;
    if (prevVisits === 0) isNewVisitor = true;
    else if (prevVisits === 1) isReturnVisit = true;
  }

  // 1. Per-device signal (anti-gaming applied internally).
  let countedByUser = false;
  if (hasDevice) {
    const userEvent = mapToUserEvent(eventType);
    if (userEvent) {
      // Feedback direction: prefer an explicit `positive` field, else derive it
      // from the event type (the client encodes direction in MORE/LESS, not in
      // `positive`). Defaulting a LESS_LIKE_THIS to positive would be a bug.
      const positive = event.positive ?? eventType === 'MORE_LIKE_THIS';
      const rec =
        userEvent === 'feedback'
          ? recordUserFeedback(deviceId, cardId, positive)
          : recordUserSignal(deviceId, cardId, userEvent);
      countedByUser = rec !== null;
    }
  }

  // 2. Global quality counters — gated on per-device anti-gaming when a device
  //    is present, so one device can't dominate a card's global quality.
  const globalEvent = mapToGlobalEvent(eventType);
  if (globalEvent && (!hasDevice || countedByUser)) {
    recordMetricEvent(cardId, globalEvent, { isNewVisitor, isReturnVisit });
  }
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

  // Fast in-memory reflection for active recommendation scoring (global
  // quality store + per-device personalization store, anti-gaming applied).
  applyEventToStores(event);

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
