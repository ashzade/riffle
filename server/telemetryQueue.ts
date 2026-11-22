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
    // V1 funnel telemetry (docs/v2/phase_3): hook slide held >= 3s, deck
    // opened (first advance past the hook), related-topic trail click.
    | 'HOOK_VIEWED_3S'
    | 'DECK_OPENED'
    | 'RELATED_TOPIC_CLICK';
  dwellMs?: number;
  metadata?: Record<string, any>;
  // V1 funnel telemetry (docs/v2/phase_3): hook dwell >= 3s, browser session
  // id, and whether the session was opened from a shared link.
  hookViewed3s?: boolean;
  sessionId?: string;
  refShare?: boolean;
  // Direction for feedback events (MORE_LIKE_THIS = true, LESS_LIKE_THIS = false).
  positive?: boolean;
  timestamp?: string;
  /** Internal: flush retry counter. Events dropped after MAX_RETRIES. */
  _retries?: number;
}

// Telemetry event types that carry no real device identity (legacy / anon).
const ANON_DEVICE_IDS = new Set(['', 'anonymous_device', 'anonymous_legacy', 'anonymous_unknown', 'anonymous_client']);

/** Map a telemetry event to the global quality-signal it contributes.
 *
 * V1 rule (docs/v2/phase_3): external source clicks (WIKI_CLICK,
 * CITATION_CLICK, SOURCE_CLICK) have ZERO quality weight — they are recorded
 * for debugging only and never mapped to a quality signal.
 */
function mapToGlobalEvent(eventType: RawTelemetryEvent['eventType']): MetricEvent | null {
  switch (eventType) {
    case 'IMPRESSION':
      return 'impression';
    case 'SWIPE':
      return 'swipe';
    case 'DEEP_DIVE_EXPAND':
    case 'GO_DEEPER_OPEN':
      return 'goDeeper';
    case 'RELATED_TOPIC_CLICK':
      // Related-topic trail clicks are destination (depth) signals — V1 rule.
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
    case 'HOOK_VIEWED_3S':
      return 'hookViewed3s';
    case 'DECK_OPENED':
      return 'deckOpened';
    // 'DWELL' is applied as activeDwell in applyEventToStores (carries dwellMs).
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

  // 2. Active reading dwell (docs/v2/phase_3 task 1): accumulated per-sample,
  //    clamped at 45s in scoring. Logged outside anti-gaming — dwell is an
  //    engagement measurement, not a deliberate action.
  if (eventType === 'DWELL' && typeof event.dwellMs === 'number' && event.dwellMs > 0) {
    recordMetricEvent(cardId, 'activeDwell', { dwellMs: event.dwellMs });
  }

  // 3. Hook-viewed-3s conversion carried on the impression itself.
  if (eventType === 'IMPRESSION' && event.hookViewed3s === true) {
    recordMetricEvent(cardId, 'hookViewed3s');
  }

  // 4. Global quality counters — gated on per-device anti-gaming when a device
  //    is present, so one device can't dominate a card's global quality.
  const globalEvent = mapToGlobalEvent(eventType);
  if (globalEvent && (!hasDevice || countedByUser)) {
    recordMetricEvent(cardId, globalEvent, { isNewVisitor, isReturnVisit });
  }
}

// In-Memory Telemetry Ingestion Buffer
let eventQueue: RawTelemetryEvent[] = [];
let isFlushing = false;

// Running session stats for Depth Conversion Rate (DCR) calculation.
// GA: bounded — these Sets would otherwise grow unbounded over a long-lived
// server process. A cap drops the oldest entries; a periodic sweep clears
// sessions idle longer than the TTL.
const MAX_TRACKED_SESSIONS = 50_000;
const SESSION_IDLE_TTL_MS = 24 * 60 * 60 * 1000; // 24h
const activeSessions = new Set<string>();
const depthConvertedSessions = new Set<string>();
// Insertion-order Map is not available on Set; track last-seen time separately.
const sessionLastSeen = new Map<string, number>();

let lastSessionSweepAt = Date.now();
function sweepIdleSessions(): void {
  const now = Date.now();
  for (const [id, seen] of sessionLastSeen) {
    if (now - seen > SESSION_IDLE_TTL_MS) {
      sessionLastSeen.delete(id);
      activeSessions.delete(id);
      depthConvertedSessions.delete(id);
    }
  }
  lastSessionSweepAt = now;
}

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
    // GA: bound the session sets — sweep idle sessions hourly, and if the
    // set is still over cap after sweeping, drop the oldest (Map iterates
    // in insertion order, so the first entries are the oldest).
    if (Date.now() - lastSessionSweepAt > 60 * 60 * 1000) {
      sweepIdleSessions();
    }
    if (activeSessions.size >= MAX_TRACKED_SESSIONS) {
      const oldest = activeSessions.values().next().value;
      if (oldest) activeSessions.delete(oldest);
    }
    if (depthConvertedSessions.size >= MAX_TRACKED_SESSIONS) {
      const oldest = depthConvertedSessions.values().next().value;
      if (oldest) depthConvertedSessions.delete(oldest);
    }
    activeSessions.add(event.deviceId);
    sessionLastSeen.set(event.deviceId, Date.now());
    if (sessionLastSeen.size > MAX_TRACKED_SESSIONS) {
      const oldest = sessionLastSeen.keys().next().value;
      if (oldest) sessionLastSeen.delete(oldest);
    }
    // Depth Conversion Rate (V1, docs/v2/phase_3): a session "converts" when
    // it takes a DELIBERATE destination action — deep dive, deck completion,
    // save, share. External source clicks are explicitly EXCLUDED: they must
    // never count toward DCR, engagement velocity, or quality.
    if (
      event.eventType === 'DEEP_DIVE_EXPAND' ||
      event.eventType === 'GO_DEEPER_OPEN' ||
      event.eventType === 'DECK_OPENED' ||
      event.eventType === 'RELATED_TOPIC_CLICK' ||
      event.eventType === 'TOPIC_COMPLETE' ||
      event.eventType === 'TOPIC_SAVE' ||
      event.eventType === 'SHARE'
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
      dwellMs: ev.dwellMs ? Math.round(ev.dwellMs) : null,
      hookViewed3s: typeof ev.hookViewed3s === 'boolean' ? ev.hookViewed3s : null,
      sessionId: typeof ev.sessionId === 'string' && ev.sessionId ? ev.sessionId : null,
      refShare: typeof ev.refShare === 'boolean' ? ev.refShare : null,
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

    // 3. Update PostgreSQL cards table with refreshed Laplace & Decay scores.
    // GA: batch update — a single INSERT ... ON CONFLICT DO UPDATE for all
    // cards in this flush instead of one UPDATE per card (was N+1).
    const cardRows: Array<typeof cards.$inferInsert> = [];
    for (const [cardId, delta] of cardDeltaMap.entries()) {
      try {
        const metric = getMetricRecord(cardId);
        const engagementScore = calculateEngagementScore(metric);
        const finalRankScore = calculateFinalRankScore(metric);
        cardRows.push({
          id: cardId,
          topicId: '',
          cardType: 'statement_twist',
          content: {},
          totalImpressions: metric.impressions,
          totalSwipes: metric.swipes,
          engagementScore,
          finalRankScore,
          updatedAt: new Date(),
        });
      } catch {
        // Card metric lookup failed — skip this card's update.
      }
    }
    if (cardRows.length > 0) {
      await db
        .insert(cards)
        .values(cardRows)
        .onConflictDoUpdate({
          target: cards.id,
          set: {
            totalImpressions: sql`excluded.total_impressions`,
            totalSwipes: sql`excluded.total_swipes`,
            engagementScore: sql`excluded.engagement_score`,
            finalRankScore: sql`excluded.final_rank_score`,
            updatedAt: sql`excluded.updated_at`,
          },
        });
    }

    console.log(
      `[TelemetryQueue] 60s batch write: successfully flushed ${batch.length} events to Cloud SQL.`
    );
    return { flushedCount: batch.length, remainingCount: eventQueue.length };
  } catch (err) {
    console.error('[TelemetryQueue] Failed to flush telemetry batch to PostgreSQL:', err);
    // Restore unsent events to the queue on transient failure, with a retry
    // counter. Events that exceed MAX_RETRIES are dropped to a dead-letter
    // log instead of re-queued forever (infinite retry loop risk).
    const MAX_RETRIES = 5;
    const deadLetter: RawTelemetryEvent[] = [];
    const requeue: RawTelemetryEvent[] = [];
    for (const ev of batch) {
      const retries = (ev._retries ?? 0) + 1;
      if (retries > MAX_RETRIES) {
        deadLetter.push({ ...ev, _retries: retries });
      } else {
        requeue.push({ ...ev, _retries: retries });
      }
    }
    if (deadLetter.length > 0) {
      console.error(
        `[TelemetryQueue] Dropping ${deadLetter.length} event(s) after ${MAX_RETRIES} failed flushes:`,
        deadLetter.map((e) => e.eventType).join(', '),
      );
    }
    eventQueue = [...requeue, ...eventQueue];
    return { flushedCount: 0, remainingCount: eventQueue.length };
  } finally {
    isFlushing = false;
  }
}

/**
 * Initializes the 60-second periodic batch flush timer.
 *
 * GA: shutdown-time flush is handled by the central graceful-shutdown module
 * (server/shutdown.ts) which calls `flushTelemetryQueue` as a registered
 * hook. The old per-module SIGTERM/SIGINT handlers here duplicated that and
 * could race the central drain — removed.
 */
export function initTelemetryQueue(): void {
  const FLUSH_INTERVAL_MS = 60 * 1000; // 60s batch writes as required by PRD § 3.1
  const timer = setInterval(() => {
    flushTelemetryQueue().catch((err) =>
      console.error('[TelemetryQueue] Scheduled 60s flush error:', err)
    );
  }, FLUSH_INTERVAL_MS);

  timer.unref();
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
