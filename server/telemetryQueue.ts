import { db } from '../src/db/index.ts';
import { telemetryEvents, cards } from '../src/db/schema.ts';
import { sql } from 'drizzle-orm';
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

type UserSignalEvent =
  | 'impression'
  | 'swipe'
  | 'visit'
  | 'completion'
  | 'goDeeper'
  | 'save'
  | 'share'
  | 'feedback'
  | 'sourceClick'
  | 'relatedTopicClick';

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
    | 'GESTURE_USED'
    | 'GESTURE_ERROR'
    // e12s04 topic selection onboarding (ADR-0013 §5.9). Stored like any
    // other funnel event; the metric/signal switches below intentionally do
    // not map them yet (no analytics definition in this story).
    | 'TOPIC_PICKER_SHOWN'
    | 'TOPICS_SAVED'
    // e12s05 end-of-picks (ADR-0013 §5.7): the exhaustion surface was shown.
    // Stored like the other topic-selection events; not mapped to a metric yet.
    | 'FEED_EXHAUSTED_SHOWN'
    // V1 funnel telemetry (docs/v2/phase_3): hook slide held >= 3s, deck
    // opened (first advance past the hook), related-topic trail click.
    | 'HOOK_VIEWED_3S'
    | 'DECK_OPENED'
    | 'RELATED_TOPIC_CLICK'
    | 'MEDIA_LOAD_FAILED'
    | 'MISSING_MEDIA_IMPRESSION';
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
}

// Telemetry event types that carry no real device identity (legacy / anon).
const ANON_DEVICE_IDS = new Set(['', 'anonymous_device', 'anonymous_legacy', 'anonymous_unknown', 'anonymous_client']);

/** Map a telemetry event to the global quality-signal it contributes.
 *
 * External source clicks (WIKI_CLICK, SOURCE_CLICK, CITATION_CLICK) carry a
 * small positive quality weight per ADR-0003 (weight 0.05), aggregated as
 * 'sourceClick' through the shouldCountEvent dedup/daily-cap gate. They remain
 * excluded from DCR and every analytics north-star metric.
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
    case 'WIKI_CLICK':
    case 'SOURCE_CLICK':
    case 'CITATION_CLICK':
      // ADR-0003: small positive quality weight (0.05); excluded from DCR.
      return 'sourceClick';
    case 'HOOK_VIEWED_3S':
      return 'hookViewed3s';
    // DECK_OPENED has no global quality weight (e02s02): it records that a reader
    // advanced past the hook slide, which is a funnel stage, not a deliberate
    // destination action. It previously mapped to 'deckOpened', which metricsStore
    // turned into record.goDeeper — 0.22 of the quality score.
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
    case 'RELATED_TOPIC_CLICK':
      return 'relatedTopicClick';
    case 'TOPIC_COMPLETE':
    case 'GO_DEEPER_COMPLETE':
      return 'completion';
    case 'TOPIC_SAVE':
      return 'save';
    case 'SHARE':
      return 'share';
    case 'WIKI_CLICK':
    case 'SOURCE_CLICK':
    case 'CITATION_CLICK':
      // Per-device gate (dedup/daily cap) for the global sourceClick signal.
      return 'sourceClick';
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
  // Fast flicks (< 1000ms) don't dilute or inflate global impression rates,
  // but short visibility (< quickSkipMaxMs) still records a per-device quick
  // skip so repeated skips in a category can gently dampen affinity.
  if (eventType === 'IMPRESSION') {
    const visibleMs =
      typeof event.metadata?.visibleMs === 'number'
        ? event.metadata.visibleMs
        : typeof event.dwellMs === 'number'
        ? event.dwellMs
        : undefined;
    if (hasDevice && visibleMs !== undefined && visibleMs > 0 && visibleMs < cfg.quickSkipMaxMs) {
      recordUserSignal(deviceId, cardId, 'quickSkip', now);
    }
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
  //    clamped at 45s in scoring. Long active reads (>= longDwellAffinityMs)
  //    also contribute a small per-device affinity signal (capped at 1/card).
  if (eventType === 'DWELL' && typeof event.dwellMs === 'number' && event.dwellMs > 0) {
    recordMetricEvent(cardId, 'activeDwell', { dwellMs: event.dwellMs });
    if (hasDevice && event.dwellMs >= cfg.longDwellAffinityMs) {
      recordUserSignal(deviceId, cardId, 'longDwell', now);
    }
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

// GA: hard caps so the in-memory queue and session sets can't grow without
// bound over a long-lived process. The oldest events are dropped first (the
// newest are the most representative of current behavior).
const MAX_QUEUE_EVENTS = 50_000;
const MAX_TRACKED_SESSIONS = 50_000;
/** Session ids older than this are swept from the DCR sets on each enqueue. */
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

// Running session stats for Depth Conversion Rate (DCR) calculation.
// Map<deviceId, lastSeenAt> so we can TTL-sweep stale sessions.
const activeSessions = new Map<string, number>();
const depthConvertedSessions = new Set<string>();

function capQueue(): void {
  if (eventQueue.length > MAX_QUEUE_EVENTS) {
    eventQueue = eventQueue.slice(-MAX_QUEUE_EVENTS);
  }
}

function sweepSessions(now: number): void {
  if (activeSessions.size <= MAX_TRACKED_SESSIONS) return;
  for (const [id, lastSeen] of activeSessions) {
    if (now - lastSeen > SESSION_TTL_MS) {
      activeSessions.delete(id);
      depthConvertedSessions.delete(id);
    }
  }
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

  const now = Date.now();
  if (event.deviceId) {
    activeSessions.set(event.deviceId, now);
    sweepSessions(now);
    // Depth Conversion Rate (V1, docs/v2/phase_3): a session "converts" when
    // it takes a DELIBERATE destination action — deep dive, deck completion,
    // save, share. External source clicks are explicitly EXCLUDED from here:
    // they must never count toward DCR or engagement velocity (ADR-0003 does
    // give them a small 0.05 quality weight, but the north-star metric stays a
    // pure in-app depth measure). Deck open is also excluded (e02s02): advancing past the hook slide is measured in
    // the funnel, not credited as depth.
    if (
      event.eventType === 'DEEP_DIVE_EXPAND' ||
      event.eventType === 'GO_DEEPER_OPEN' ||
      event.eventType === 'RELATED_TOPIC_CLICK' ||
      event.eventType === 'TOPIC_COMPLETE' ||
      event.eventType === 'TOPIC_SAVE' ||
      event.eventType === 'SHARE'
    ) {
      depthConvertedSessions.add(event.deviceId);
    }
  }

  capQueue();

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
    // GA: a single batched UPDATE ... FROM (VALUES ...) instead of one round
    // trip per card. Cards that don't exist in the table are simply not matched
    // (the join drops them), preserving the old "dynamic live card" behaviour.
    const cardRows: { cardId: string; impressions: number; swipes: number; engagementScore: number; finalRankScore: number }[] = [];
    for (const [cardId] of cardDeltaMap.entries()) {
      try {
        const metric = getMetricRecord(cardId);
        cardRows.push({
          cardId,
          impressions: metric.impressions,
          swipes: metric.swipes,
          engagementScore: calculateEngagementScore(metric),
          finalRankScore: calculateFinalRankScore(metric),
        });
      } catch {
        // Topic/card might not yet be persisted — skip it.
      }
    }

    if (cardRows.length > 0) {
      const valuesSql = sql.join(
        cardRows.map(
          (r) =>
            sql`(${r.cardId}::text, ${r.impressions}::int, ${r.swipes}::int, ${r.engagementScore}::real, ${r.finalRankScore}::real)`
        ),
        sql`, `
      );
      await db.execute(sql`
        UPDATE ${cards} AS c
        SET total_impressions = v.impressions,
            total_swipes = v.swipes,
            engagement_score = v.engagement_score,
            final_rank_score = v.final_rank_score,
            updated_at = NOW()
        FROM (VALUES ${valuesSql}) AS v(id, impressions, swipes, engagement_score, final_rank_score)
        WHERE c.id = v.id
      `);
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
