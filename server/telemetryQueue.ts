import { db } from '../src/db/index.ts';
import { telemetryEvents, cards, topics } from '../src/db/schema.ts';
import { sql, eq } from 'drizzle-orm';
import {
  recordMetricEvent,
  adjustFeedbackCount,
  calculateEngagementScore,
  calculateFinalRankScore,
  getMetricRecord,
  recordWeightedDownvote,
  removeWeightedDownvote,
  MetricEvent,
} from './metricsStore.js';
import {
  recordUserSignal,
  recordUserFeedback,
  getDeviceSignals,
  recordDeviceDownvoteContext,
  isCategoryBelowMedian,
} from './userSignals.js';
import { recordAnalyticsEvent } from './analyticsStore.js';
import { getCardById, getCardsInPool } from './contentPool.js';
import { extractTopicTags } from './thumbsDownAlgorithm.js';
import { getFeedConfig } from '../src/config/feedConfig.js';
import { DislikeReason } from './types.js';

type UserSignalEvent = 'impression' | 'swipe' | 'visit' | 'completion' | 'goDeeper' | 'save' | 'share' | 'feedback';

export interface RawTelemetryEvent {
  deviceId: string;
  cardId?: string;
  topicId?: string;
  eventType:
    | 'IMPRESSION'
    | 'SWIPE'
    | 'DWELL'
    | 'HOOK_VIEWED_3S'
    | 'DECK_OPENED'
    | 'DECK_COMPLETED'
    | 'DEEP_DIVE_EXPAND'
    | 'KEEP_READING'
    | 'RELATED_TOPIC_CLICK'
    | 'CITATION_CLICK'
    | 'TOPIC_SAVE'
    | 'GO_DEEPER_OPEN'
    | 'GO_DEEPER_COMPLETE'
    | 'MEDIA_REPORT'
    | 'MEDIA_FAIL'
    // Section 1, 4, & 5 events (docs/riffle-improvements.md)
    | 'SHARE'
    | 'MORE_LIKE_THIS'
    | 'LESS_LIKE_THIS'
    | 'FEEDBACK_CLEAR'
    | 'DISLIKE_REASON'
    | 'TOPIC_VIEW'
    | 'CARD_VIEW'
    | 'TOPIC_COMPLETE'
    | 'WIKI_CLICK'
    | 'SOURCE_CLICK'
    | 'FEED_REASON_SHOWN'
    | 'FEED_REASON_CLICKED'
    | 'ONBOARDING_COMPLETED'
    | 'INTRO_SHOWN'
    | 'INTRO_DISMISSED'
    | 'HELP_OPENED'
    | 'TIP_SHOWN'
    | 'TIP_DISMISSED'
    | 'GESTURE_USED'
    | 'GESTURE_ERROR'
    // Lowercase V1 funnel aliases
    | 'impression'
    | 'hook_viewed_3s'
    | 'deck_opened'
    | 'deck_completed'
    | 'keep_reading'
    | 'related_topic'
    | 'saved'
    | 'shared'
    | 'wiki_click'
    | 'source_click';
  dwellMs?: number;
  hookViewed3s?: boolean;
  sessionId?: string;
  refShare?: string | boolean;
  metadata?: Record<string, any>;
  // Direction for feedback events (MORE_LIKE_THIS = true, LESS_LIKE_THIS = false).
  positive?: boolean;
  timestamp?: string;
}

// Telemetry event types that carry no real device identity (legacy / anon).
const ANON_DEVICE_IDS = new Set(['', 'anonymous_device', 'anonymous_legacy', 'anonymous_unknown', 'anonymous_client']);

function normalizeTelemetryType(raw: RawTelemetryEvent['eventType']): RawTelemetryEvent['eventType'] {
  switch (raw) {
    case 'impression':
      return 'IMPRESSION';
    case 'hook_viewed_3s':
      return 'HOOK_VIEWED_3S';
    case 'deck_opened':
      return 'DECK_OPENED';
    case 'deck_completed':
      return 'TOPIC_COMPLETE';
    case 'DECK_COMPLETED':
      return 'TOPIC_COMPLETE';
    case 'keep_reading':
      return 'KEEP_READING';
    case 'related_topic':
      return 'RELATED_TOPIC_CLICK';
    case 'saved':
      return 'TOPIC_SAVE';
    case 'shared':
      return 'SHARE';
    case 'wiki_click':
      return 'WIKI_CLICK';
    case 'source_click':
      return 'SOURCE_CLICK';
    default:
      return raw;
  }
}

/** Map a telemetry event to the global quality-signal it contributes. */
function mapToGlobalEvent(eventType: RawTelemetryEvent['eventType']): MetricEvent | null {
  switch (normalizeTelemetryType(eventType)) {
    case 'IMPRESSION':
      return 'impression';
    case 'SWIPE':
      return 'swipe';
    case 'DWELL':
      return 'dwell';
    case 'HOOK_VIEWED_3S':
      return 'hookViewed3s';
    case 'DEEP_DIVE_EXPAND':
    case 'GO_DEEPER_OPEN':
    case 'KEEP_READING':
    case 'RELATED_TOPIC_CLICK':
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
    default:
      return null;
  }
}

/** Map a telemetry event to the per-device personalization signal it contributes. */
function mapToUserEvent(eventType: RawTelemetryEvent['eventType']): UserSignalEvent | null {
  switch (normalizeTelemetryType(eventType)) {
    case 'IMPRESSION':
      return 'impression';
    case 'SWIPE':
      return 'swipe';
    case 'DEEP_DIVE_EXPAND':
    case 'GO_DEEPER_OPEN':
    case 'KEEP_READING':
    case 'RELATED_TOPIC_CLICK':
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

function resolveFitFactorForVote(
  deviceId: string,
  cardId: string,
  reason?: DislikeReason
): { fitFactor: number; category: string; tags: string[] } {
  const cfg = getFeedConfig();
  const card = getCardById(cardId);
  const category = card?.metadata?.narrativeGroup || 'UNKNOWN';
  const tags = card ? extractTopicTags(card) : [];

  if (reason === 'not_for_me') {
    return { fitFactor: cfg.fitFactorPromptNotForMe, category, tags };
  }
  if (reason === 'low_quality') {
    return { fitFactor: cfg.fitFactorPromptLowQuality, category, tags };
  }

  const pool = getCardsInPool();
  const groupLookup = new Map<string, string>();
  for (const c of pool) {
    groupLookup.set(c.id, c.metadata?.narrativeGroup || 'UNKNOWN');
  }
  const belowMedian = isCategoryBelowMedian(deviceId, category, (id) => groupLookup.get(id));
  return {
    fitFactor: belowMedian ? cfg.fitFactorLowAffinity : cfg.fitFactorNormal,
    category,
    tags,
  };
}

/**
 * Apply one event to the in-memory stores that drive live ranking:
 *  - the per-device signal store (anti-gaming dedupe + per-day caps applied);
 *  - the global quality store, incremented only when the per-device anti-gaming
 *    allows it (so a single device cannot inflate a card's global quality).
 */
function applyEventToStores(event: RawTelemetryEvent): void {
  const { cardId, deviceId, eventType } = event;
  if (!cardId) return;

  const cfg = getFeedConfig();
  const hasDevice = !ANON_DEVICE_IDS.has(deviceId);
  const now = event.timestamp ? Date.parse(event.timestamp) || Date.now() : Date.now();

  // Layer B #1: Only count meaningful impressions (>= 1 second visibility).
  // Fast flicks (< 1000ms) don't dilute or inflate the dislike rate.
  if (eventType === 'IMPRESSION') {
    const visibleMs =
      typeof event.metadata?.visibleMs === 'number'
        ? event.metadata.visibleMs
        : typeof event.dwellMs === 'number'
        ? event.dwellMs
        : undefined;
    if (visibleMs !== undefined && visibleMs < cfg.meaningfulImpressionMinMs) {
      return;
    }
  }

  // Optional follow-up reason prompt ("Not for me" vs "Inaccurate or low quality")
  if (eventType === 'DISLIKE_REASON' && hasDevice) {
    const reason = event.metadata?.reason as DislikeReason | undefined;
    if (reason === 'not_for_me' || reason === 'low_quality') {
      const { fitFactor } = resolveFitFactorForVote(deviceId, cardId, reason);
      recordWeightedDownvote(cardId, deviceId, fitFactor, now, reason);
    }
    return;
  }

  // Visitor transition for the return-visit quality input
  let isNewVisitor = false;
  let isReturnVisit = false;
  if (eventType === 'IMPRESSION' && hasDevice) {
    const prev = getDeviceSignals(deviceId).get(cardId);
    const prevVisits = prev ? prev.visits : 0;
    if (prevVisits === 0) isNewVisitor = true;
    else if (prevVisits === 1) isReturnVisit = true;
  }

  // Feedback votes (including vote switches and vote clearing)
  if (eventType === 'MORE_LIKE_THIS' || eventType === 'LESS_LIKE_THIS' || eventType === 'FEEDBACK_CLEAR') {
    const action: 'up' | 'down' | 'clear' =
      eventType === 'FEEDBACK_CLEAR'
        ? 'clear'
        : event.positive ?? eventType === 'MORE_LIKE_THIS'
        ? 'up'
        : 'down';
    if (hasDevice) {
      const { posDelta, negDelta } = recordUserFeedback(deviceId, cardId, action, now);
      adjustFeedbackCount(cardId, posDelta, negDelta);

      if (action === 'down') {
        const reason = event.metadata?.reason as DislikeReason | undefined;
        const { fitFactor, category, tags } = resolveFitFactorForVote(deviceId, cardId, reason);
        recordWeightedDownvote(cardId, deviceId, fitFactor, now, reason);
        recordDeviceDownvoteContext(deviceId, cardId, category, tags, now);
      } else {
        removeWeightedDownvote(cardId, deviceId);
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
      const rec = recordUserSignal(deviceId, cardId, userEvent, now);
      countedByUser = rec !== null;
    }
  }

  // 2. Global quality counters — gated on per-device anti-gaming when a device
  //    is present, so one device can't dominate a card's global quality.
  const normType = normalizeTelemetryType(eventType);
  const dwellVal = typeof event.dwellMs === 'number' ? event.dwellMs : event.metadata?.dwellMs;
  const globalEvent = mapToGlobalEvent(normType);
  if (globalEvent && (globalEvent === 'dwell' || globalEvent === 'hookViewed3s' || !hasDevice || countedByUser)) {
    recordMetricEvent(cardId, globalEvent, {
      isNewVisitor,
      isReturnVisit,
      dwellMs: dwellVal,
    });
    if (
      globalEvent === 'dwell' &&
      (event.hookViewed3s === true ||
        ((event.metadata?.slideIndex === 0 || event.metadata?.cardIndex === 0) &&
          typeof dwellVal === 'number' &&
          dwellVal >= 3000))
    ) {
      recordMetricEvent(cardId, 'hookViewed3s');
    }
  }
}

// In-Memory Telemetry Ingestion Buffer
let eventQueue: RawTelemetryEvent[] = [];
let isFlushing = false;

// Running session stats for Depth Conversion Rate (DCR) calculation
const activeSessions = new Set<string>();
const depthConvertedSessions = new Set<string>();

/**
 * Enqueue an event into the high-throughput 60-second in-memory buffer.
 * Note: outbound source links (WIKI_CLICK / CITATION_CLICK / SOURCE_CLICK) stay
 * tracked in analyticsStore for attribution auditing but do NOT count toward
 * DCR conversion or ranking velocity.
 */
export function enqueueTelemetryEvent(event: RawTelemetryEvent): void {
  const stamped: RawTelemetryEvent = {
    ...event,
    timestamp: event.timestamp || new Date().toISOString(),
  };
  eventQueue.push(stamped);

  const normType = normalizeTelemetryType(event.eventType);
  if (event.deviceId) {
    activeSessions.add(event.deviceId);
    if (
      normType === 'DEEP_DIVE_EXPAND' ||
      normType === 'GO_DEEPER_OPEN' ||
      normType === 'KEEP_READING' ||
      normType === 'TOPIC_SAVE' ||
      normType === 'SHARE' ||
      normType === 'RELATED_TOPIC_CLICK'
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
 * Flushes in-memory events to PostgreSQL, retrying once on failure.
 *
 * The database sits behind the Supabase connection pooler, which kills idle
 * TCP connections after a few minutes. The first flush after an idle period
 * can therefore land on a dead or stalling connection ("Connection
 * terminated ..." errors). pg-pool drops the dead client as part of the
 * failed attempt, so a single retry a moment later runs on a fresh
 * connection and succeeds. Without the retry the batch is only restored to
 * the queue and waits up to 60s for the next timer tick.
 */
export async function flushTelemetryQueue(): Promise<{
  flushedCount: number;
  remainingCount: number;
}> {
  const first = await flushTelemetryQueueOnce();
  if (first.flushedCount > 0 || first.remainingCount === 0) return first;

  // First attempt failed and its batch was restored to the queue: retry once
  // after a short backoff so the pool can establish a fresh connection.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  return flushTelemetryQueueOnce();
}

/**
 * One flush attempt: moves the queue into a batch and writes it to PostgreSQL.
 * On failure the batch is restored to the front of the queue (no data loss).
 */
async function flushTelemetryQueueOnce(): Promise<{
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
      dwellMs: typeof ev.dwellMs === 'number' ? Math.round(ev.dwellMs) : null,
      hookViewed3s:
        typeof ev.hookViewed3s === 'boolean'
          ? ev.hookViewed3s
          : ev.eventType === 'HOOK_VIEWED_3S'
          ? true
          : null,
      sessionId:
        typeof ev.sessionId === 'string'
          ? ev.sessionId
          : typeof ev.metadata?.sessionId === 'string'
          ? ev.metadata.sessionId
          : null,
      refShare:
        typeof ev.refShare === 'string'
          ? ev.refShare
          : typeof ev.refShare === 'boolean'
          ? ev.refShare
            ? 'true'
            : null
          : typeof ev.metadata?.refShare === 'string'
          ? ev.metadata.refShare
          : ev.metadata?.refShare === true
          ? 'true'
          : null,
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

export function resetTelemetryStatsForTesting(): void {
  activeSessions.clear();
  depthConvertedSessions.clear();
  eventQueue = [];
}
