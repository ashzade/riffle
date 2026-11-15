import { db } from '../src/db/index.ts';
import { telemetryEvents, cards, topics } from '../src/db/schema.ts';
import { sql, eq } from 'drizzle-orm';
import { recordMetricEvent, adjustFeedbackCount, calculateEngagementScore, calculateFinalRankScore, getMetricRecord, MetricEvent } from './metricsStore.js';
import { recordUserSignal, recordUserFeedback, getDeviceSignals } from './userSignals.js';
import { muteCard, unmuteCard } from './muteStore.js';
import { recordDislikeVote, clearDislikeVote, maybeQueueForReview, getDislikeStats, getCatalogWeightedDislikeRate } from './dislikeStore.js';
import { recordDampen } from './sessionSkipStore.js';
import { getCardsInPool } from './contentPool.js';
import { isFeatureEnabled } from './featureFlags.js';
import { recordAnalyticsEvent } from './analyticsStore.js';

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
    // Section 1, 4, & 5 events (docs/riffle-improvements.md)
    | 'SHARE'
    | 'MORE_LIKE_THIS'
    | 'LESS_LIKE_THIS'
    | 'FEEDBACK_CLEAR'
    | 'TOPIC_VIEW'
    | 'CARD_VIEW'
    | 'TOPIC_COMPLETE'
    | 'WIKI_CLICK'
    | 'SOURCE_CLICK'
    | 'FEED_REASON_SHOWN'
    | 'FEED_REASON_CLICKED'
    | 'ONBOARDING_COMPLETED'
    | 'GESTURE_USED'
    | 'GESTURE_ERROR'
    // Feed-improvements plumbing (docs/feed-improvements-implementation-plan.md W0.4)
    | 'MEANINGFUL_IMPRESSION'
    | 'TIP_SHOWN'
    | 'TIP_DISMISSED'
    | 'HELP_GESTURE_USED'
    | 'INTRO_DISMISSED'
    | 'TOPIC_SKIP';
  dwellMs?: number;
  metadata?: Record<string, any>;
  // Direction for feedback events (MORE_LIKE_THIS = true, LESS_LIKE_THIS = false).
  positive?: boolean;
  timestamp?: string;
}

// Telemetry event types that carry no real device identity (legacy / anon).
const ANON_DEVICE_IDS = new Set(['', 'anonymous_device', 'anonymous_legacy', 'anonymous_unknown', 'anonymous_client']);

/** Map a telemetry event to the global quality-signal it contributes. */
function mapToGlobalEvent(eventType: RawTelemetryEvent['eventType']): MetricEvent | null {
  switch (eventType) {
    case 'IMPRESSION':
      return 'impression';
    case 'MEANINGFUL_IMPRESSION':
      // §4.1: the dislike-rate denominator. Not a quality input on its own —
      // the existing IMPRESSION keeps driving the quality prior.
      return 'impressionMeaningful';
    case 'SWIPE':
      return 'swipe';
    case 'DEEP_DIVE_EXPAND':
    case 'GO_DEEPER_OPEN':
      return 'goDeeper';
    case 'TOPIC_COMPLETE':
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
    // DWELL (passive, weight 0) and analytical-only events are tracked in
    // analyticsStore but are not quality inputs.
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
    case 'TOPIC_COMPLETE':
    case 'GO_DEEPER_COMPLETE':
      return 'completion';
    case 'TOPIC_SAVE':
      return 'save';
    case 'SHARE':
      return 'share';
    case 'MORE_LIKE_THIS':
    case 'LESS_LIKE_THIS':
    case 'FEEDBACK_CLEAR':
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

  // Feedback votes (including vote switches and vote clearing) use delta updates
  // so both per-device affinity and global counters stay accurate.
  if (eventType === 'MORE_LIKE_THIS' || eventType === 'LESS_LIKE_THIS' || eventType === 'FEEDBACK_CLEAR') {
    const action: 'up' | 'down' | 'clear' =
      eventType === 'FEEDBACK_CLEAR'
        ? 'clear'
        : event.positive ?? eventType === 'MORE_LIKE_THIS'
        ? 'up'
        : 'down';
    if (hasDevice) {
      const { posDelta, negDelta } = recordUserFeedback(deviceId, cardId, action);
      adjustFeedbackCount(cardId, posDelta, negDelta);
      // Permanent personal mute (docs/feed-improvements.md §4, W1.4): a
      // thumbs-down mutes the card for this user; switching to thumbs-up
      // (or clearing) releases the mute. Flag-gated: off = today's behavior.
      if (isFeatureEnabled('thumbs_down')) {
        if (action === 'down') {
          muteCard(deviceId, cardId);
          // Session dampening (W1.4): down-rank similar topics for the next
          // dampenSlots served slots. Tags come from the pool card when
          // available; a bare cardId matches nothing (safe no-op).
          const card = getCardsInPool().find((c) => c.id === cardId);
          const tags: string[] = [];
          if (card) {
            if (card.focusTag) tags.push(card.focusTag.toLowerCase());
            if (card.metadata.narrativeGroup) tags.push(card.metadata.narrativeGroup.toLowerCase());
            const parent = card.metadata.parentCategory?.replace(/^Category:\s*/i, '').trim();
            if (parent) tags.push(parent.toLowerCase());
            for (const rt of card.relatedTopics || []) tags.push(rt.toLowerCase());
          } else {
            tags.push(cardId.toLowerCase());
          }
          recordDampen(deviceId, cardId, tags);
        } else {
          unmuteCard(deviceId, cardId);
        }
      }
      // Global dislike algorithm (W2.3): votes are recorded in shadow mode
      // too, so the shadow data accumulates before promotion. The fit factor
      // uses the downed card's narrative group; `notForMe` comes from the
      // optional down-reason prompt (W3.2) via event metadata.
      if (isFeatureEnabled('thumbs_down_shadow') || isFeatureEnabled('thumbs_down')) {
        const card = getCardsInPool().find((c) => c.id === cardId);
        if (action === 'down') {
          recordDislikeVote(deviceId, cardId, {
            notForMe: event.metadata?.dislikeReason === 'not_for_me',
            cardGroup: card?.metadata.narrativeGroup,
          });
          if (isFeatureEnabled('thumbs_down')) {
            maybeQueueForReview(cardId, card?.title ?? cardId);
          }
        } else if (action === 'clear') {
          clearDislikeVote(deviceId, cardId);
        }
      }
    } else if (action !== 'clear') {
      recordMetricEvent(cardId, action === 'up' ? 'positiveFeedback' : 'negativeFeedback');
    }
    return;
  }

  // 1. Per-device signal (anti-gaming applied internally).
  let countedByUser = false;
  if (hasDevice) {
    const userEvent = mapToUserEvent(eventType);
    if (userEvent && userEvent !== 'feedback') {
      const rec = recordUserSignal(deviceId, cardId, userEvent);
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
  const stamped: RawTelemetryEvent = {
    ...event,
    timestamp: event.timestamp || new Date().toISOString(),
  };
  eventQueue.push(stamped);

  if (event.deviceId) {
    activeSessions.add(event.deviceId);
    if (
      event.eventType === 'DEEP_DIVE_EXPAND' ||
      event.eventType === 'GO_DEEPER_OPEN' ||
      event.eventType === 'CITATION_CLICK' ||
      event.eventType === 'WIKI_CLICK' ||
      event.eventType === 'SOURCE_CLICK' ||
      event.eventType === 'TOPIC_SAVE'
    ) {
      depthConvertedSessions.add(event.deviceId);
    }
  }

  // Fast in-memory reflection for active recommendation scoring (global
  // quality store + per-device personalization store, anti-gaming applied).
  applyEventToStores(stamped);

  // Analytics rollup for Section 5 metrics & retention diagnostics.
  recordAnalyticsEvent(stamped);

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
