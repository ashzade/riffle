import fs from 'fs';
import path from 'path';
import { getDampeningStats } from './metricsStore.js';
import { getMediaReportCount } from './mediaReportLog.js';
import { getFailedUrls } from './mediaFailureLog.js';

import { DATA_DIR } from './paths.js';
const ANALYTICS_FILE = path.resolve(DATA_DIR, 'analytics.json');

/**
 * Metric-definition version (Audit Fix #1, [QW1] <- [F4]).
 *
 * Analytics rollups are persisted and cumulative, so a definition change silently
 * reinterprets every historical number. PRODUCT.md already admitted the gap: "there
 * is no metric-definition version to re-read them against, so pre-change and
 * post-change deckOpenRate are not comparable." This is that version. The dashboard
 * stamps `metricsVersion`, and `funnelCountersSpanVersions` flags a rollup whose
 * stored counters predate the current definition — the machine-readable boundary
 * that makes an era-mixed number (e.g. the pre-e02s02 deckCompleted/deckOpened
 * 624-vs-99 artifact) identifiable instead of quietly misleading.
 *
 * Changelog:
 *   1 — pre-versioning rollups (definition implicit; DO NOT compare across versions).
 *   2 — Audit Fix #1: share-landing "deep" split into an honest read-through rate
 *       (topicsViewed >= 3) and a depth-consistent rate (a deliberate depth action),
 *       so neither masquerades as the other next to deeperActionRate.
 */
export const METRICS_VERSION = 2;

const SESSION_TIMEOUT_MS = 30 * 60 * 60 * 1000;
const MAX_SESSIONS = 5000;
const ANON_IDS = new Set(['', 'anonymous_device', 'anonymous_legacy', 'anonymous_unknown', 'anonymous_client']);

export interface DeviceCohortRecord {
  firstSeenDay: string; // YYYY-MM-DD (UTC)
  activeDays: string[];
  usedFeedback: boolean;
  topicsViewed: number;
  topicsCompleted: number;
  saves: number;
  usedHelpGesture?: boolean;
}

export interface SessionRecord {
  deviceId: string;
  startedAt: number;
  lastEventAt: number;
  topicsViewed: number;
  topicsCompleted: number;
  saves: number;
  hasTopicInteraction: boolean;
  lastTopicId?: string;
  currentTopicCompleted: boolean;
  // V1 share-landing loop metric (docs/v2/phase_3): session opened from a
  // shared `?t=` link; deep when it reads >= 3 topics after landing.
  refShare: boolean;
  isFirstVisit?: boolean;
  recordedFirstVisitTopicView?: boolean;
  recordedFirstVisitDeckOpened?: boolean;
}

export interface PoolStatsBucket {
  views: number;
  completions: number;
  goDeeperOpens: number;
  thumbsDown: number;
}

export interface FeedbackFeatureEntry {
  timestamp: number;
  cardId: string;
  topicId?: string;
  vote: 'up' | 'down';
  score?: number;
  focusTag?: string;
  labelSource?: string;
  sourceLabel?: string;
  pool?: string;
  qualityVersion?: number;
  cardType?: string;
  dislikeReason?: string;
}

interface PersistedAnalytics {
  eventCounts: Record<string, number>;
  gestureBreakdown: { up: number; down: number; left: number; button: number; right_help: number };
  helpTriggers: { swipe: number; keyboard: number };
  poolStats: Record<string, PoolStatsBucket>;
  // V1 funnel (docs/v2/phase_3 task 4): impression → hook_viewed_3s →
  // deck_opened → deck_completed → deeper_action.
  funnel: {
    impressions: number;
    hookViewed3s: number;
    deckOpened: number;
    deckCompleted: number;
    deeperKeepReading: number;
    deeperRelatedTopic: number;
    deeperSaved: number;
    deeperShared: number;
    shareLandingSessions: number;
    firstVisitFirstTopicImpressions?: number;
    firstVisitFirstTopicDeckOpened?: number;
  };
  ttfcSamples?: number[];
  surfaceSkipStats: {
    resurfaced: { views: number; engaged: number; goDeeper?: number };
    firstTime: { views: number; engaged: number; goDeeper?: number };
  };
  /** Tracks (deviceId:topicId) pairs that achieved deep engagement so skip rate is accurate. */
  engagedPairs: string[];
  viewedPairs: Array<{ key: string; isResurfaced: boolean }>;
  devices: Record<string, DeviceCohortRecord>;
  sessions: SessionRecord[];
  feedbackFeatureLog?: FeedbackFeatureEntry[];
  /** Definition version these rollups were produced under (absent = pre-versioning, v1). */
  metricsVersion?: number;
}

const DEFAULT_EVENT_COUNTS: Record<string, number> = {
  topic_view: 0,
  card_view: 0,
  card_dwell: 0,
  topic_complete: 0,
  go_deeper_open: 0,
  go_deeper_complete: 0,
  save: 0,
  more_like_this: 0,
  less_like_this: 0,
  feedback_clear: 0,
  share: 0,
  wiki_click: 0,
  source_click: 0,
  feed_reason_shown: 0,
  feed_reason_clicked: 0,
  onboarding_completed: 0,
  intro_shown: 0,
  intro_dismissed: 0,
  help_opened: 0,
  gesture_used: 0,
  gesture_error: 0,
  hook_viewed_3s: 0,
  deck_opened: 0,
  related_topic_click: 0,
  media_load_failed: 0,
  media_load_failed_image: 0,
  media_load_failed_video: 0,
  missing_media_impression: 0,
};

let store: PersistedAnalytics = {
  eventCounts: { ...DEFAULT_EVENT_COUNTS },
  gestureBreakdown: { up: 0, down: 0, left: 0, button: 0, right_help: 0 },
  helpTriggers: { swipe: 0, keyboard: 0 },
  poolStats: {},
  funnel: {
    impressions: 0,
    hookViewed3s: 0,
    deckOpened: 0,
    deckCompleted: 0,
    deeperKeepReading: 0,
    deeperRelatedTopic: 0,
    deeperSaved: 0,
    deeperShared: 0,
    shareLandingSessions: 0,
    firstVisitFirstTopicImpressions: 0,
    firstVisitFirstTopicDeckOpened: 0,
  },
  ttfcSamples: [],
  surfaceSkipStats: {
    resurfaced: { views: 0, engaged: 0, goDeeper: 0 },
    firstTime: { views: 0, engaged: 0, goDeeper: 0 },
  },
  engagedPairs: [],
  viewedPairs: [],
  devices: {},
  sessions: [],
  feedbackFeatureLog: [],
  // A fresh store is born at the current definition version (no era mixing).
  // loadAnalytics preserves whatever a persisted file carried instead.
  metricsVersion: METRICS_VERSION,
};

const engagedPairSet = new Set<string>();
const goDeeperPairSet = new Set<string>();
const viewedPairMap = new Map<string, boolean>();
let isSaveScheduled = false;

// GA: bounded in-memory growth. The per-card pair set and device/session maps
// grow without limit over a long-lived process; cap them so heap and the
// persisted JSON file stay bounded.
const MAX_ENGAGED_PAIRS = 10_000;
const MAX_VIEWED_PAIRS = 10_000;
const MAX_DEVICES = 50_000;

function utcDayKey(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

function addDays(dayIso: string, days: number): string {
  const ms = Date.parse(`${dayIso}T00:00:00.000Z`);
  if (Number.isNaN(ms)) return dayIso;
  return new Date(ms + days * 86_400_000).toISOString().slice(0, 10);
}

export async function initAnalyticsStore(): Promise<void> {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      await fs.promises.mkdir(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(ANALYTICS_FILE)) {
      const raw = await fs.promises.readFile(ANALYTICS_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<PersistedAnalytics>;
      store = {
        eventCounts: { ...DEFAULT_EVENT_COUNTS, ...(parsed.eventCounts || {}) },
        gestureBreakdown: {
          up: parsed.gestureBreakdown?.up || 0,
          down: parsed.gestureBreakdown?.down || 0,
          left: parsed.gestureBreakdown?.left || 0,
          button: parsed.gestureBreakdown?.button || 0,
          right_help: parsed.gestureBreakdown?.right_help || 0,
        },
        helpTriggers: {
          swipe: parsed.helpTriggers?.swipe || 0,
          keyboard: parsed.helpTriggers?.keyboard || 0,
        },
        poolStats: parsed.poolStats || {},
        funnel: {
          impressions: parsed.funnel?.impressions || 0,
          hookViewed3s: parsed.funnel?.hookViewed3s || 0,
          deckOpened: parsed.funnel?.deckOpened || 0,
          deckCompleted: parsed.funnel?.deckCompleted || 0,
          deeperKeepReading: parsed.funnel?.deeperKeepReading || 0,
          deeperRelatedTopic: parsed.funnel?.deeperRelatedTopic || 0,
          deeperSaved: parsed.funnel?.deeperSaved || 0,
          deeperShared: parsed.funnel?.deeperShared || 0,
          shareLandingSessions: parsed.funnel?.shareLandingSessions || 0,
          firstVisitFirstTopicImpressions: parsed.funnel?.firstVisitFirstTopicImpressions || 0,
          firstVisitFirstTopicDeckOpened: parsed.funnel?.firstVisitFirstTopicDeckOpened || 0,
        },
        ttfcSamples: Array.isArray(parsed.ttfcSamples)
          ? parsed.ttfcSamples.filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 120_000).slice(-2000)
          : [],
        surfaceSkipStats: {
          resurfaced: {
            views: parsed.surfaceSkipStats?.resurfaced?.views || 0,
            engaged: parsed.surfaceSkipStats?.resurfaced?.engaged || 0,
            goDeeper: parsed.surfaceSkipStats?.resurfaced?.goDeeper || 0,
          },
          firstTime: {
            views: parsed.surfaceSkipStats?.firstTime?.views || 0,
            engaged: parsed.surfaceSkipStats?.firstTime?.engaged || 0,
            goDeeper: parsed.surfaceSkipStats?.firstTime?.goDeeper || 0,
          },
        },
        engagedPairs: Array.isArray(parsed.engagedPairs) ? parsed.engagedPairs.slice(-5000) : [],
        viewedPairs: Array.isArray(parsed.viewedPairs) ? parsed.viewedPairs.slice(-5000) : [],
        devices: parsed.devices || {},
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions.slice(-MAX_SESSIONS) : [],
        feedbackFeatureLog: Array.isArray(parsed.feedbackFeatureLog)
          ? parsed.feedbackFeatureLog.slice(-MAX_SESSIONS)
          : [],
        metricsVersion: typeof parsed.metricsVersion === 'number' ? parsed.metricsVersion : undefined,
      };
      engagedPairSet.clear();
      goDeeperPairSet.clear();
      for (const k of store.engagedPairs) engagedPairSet.add(k);
      viewedPairMap.clear();
      for (const entry of store.viewedPairs) viewedPairMap.set(entry.key, entry.isResurfaced);

      console.log(
        `[AnalyticsStore] Loaded ${Object.keys(store.devices).length} devices and ${store.sessions.length} sessions.`
      );
    }
  } catch (err) {
    console.error('[AnalyticsStore] Failed to initialize:', err);
  }
}

function schedulePersist(): void {
  if (isSaveScheduled) return;
  isSaveScheduled = true;
  setTimeout(async () => {
    isSaveScheduled = false;
    await persistAnalytics();
  }, 1500);
}

async function persistAnalytics(): Promise<void> {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      await fs.promises.mkdir(DATA_DIR, { recursive: true });
    }
    // GA: cap in-memory collections before persisting so the file and heap stay
    // bounded no matter how long the process runs.
    if (engagedPairSet.size > MAX_ENGAGED_PAIRS) {
      store.engagedPairs = Array.from(engagedPairSet).slice(-MAX_ENGAGED_PAIRS);
    } else {
      store.engagedPairs = Array.from(engagedPairSet);
    }
    store.viewedPairs = Array.from(viewedPairMap.entries())
      .slice(-MAX_VIEWED_PAIRS)
      .map(([key, isResurfaced]) => ({ key, isResurfaced }));
    const tempFile = `${ANALYTICS_FILE}.tmp.${Date.now()}`;
    await fs.promises.writeFile(tempFile, JSON.stringify(store, null, 2), 'utf-8');
    await fs.promises.rename(tempFile, ANALYTICS_FILE);
  } catch (err) {
    console.error('[AnalyticsStore] Failed to persist:', err);
  }
}

/**
 * Forces an immediate flush of any pending analytics to disk. Called from the
 * graceful-shutdown path so a SIGTERM doesn't drop the last debounced window.
 */
export async function flushAnalyticsStore(): Promise<void> {
  await persistAnalytics();
}

function mapEventName(eventType: string): string | null {
  switch (eventType) {
    case 'TOPIC_VIEW':
      return 'topic_view';
    case 'CARD_VIEW':
    case 'IMPRESSION':
      return 'card_view';
    case 'DWELL':
      return 'card_dwell';
    case 'HOOK_VIEWED_3S':
      return 'hook_viewed_3s';
    case 'RELATED_TOPIC_CLICK':
      return 'related_topic_click';
    case 'DECK_OPENED':
      // Deck open is its own funnel stage (e02s02). It used to alias 'go_deeper_open',
      // which made one deck open also count as a keep-reading expansion, a pool
      // go-deeper, and a surface-skip engagement.
      return 'deck_opened';
    case 'TOPIC_COMPLETE':
      return 'topic_complete';
    case 'GO_DEEPER_OPEN':
    case 'DEEP_DIVE_EXPAND':
      return 'go_deeper_open';
    case 'GO_DEEPER_COMPLETE':
      return 'go_deeper_complete';
    case 'TOPIC_SAVE':
      return 'save';
    case 'MORE_LIKE_THIS':
      return 'more_like_this';
    case 'LESS_LIKE_THIS':
      return 'less_like_this';
    case 'FEEDBACK_CLEAR':
      return 'feedback_clear';
    case 'SHARE':
      return 'share';
    case 'WIKI_CLICK':
    case 'CITATION_CLICK':
      return 'wiki_click';
    case 'SOURCE_CLICK':
      return 'source_click';
    case 'FEED_REASON_SHOWN':
      return 'feed_reason_shown';
    case 'FEED_REASON_CLICKED':
      return 'feed_reason_clicked';
    case 'ONBOARDING_COMPLETED':
      return 'onboarding_completed';
    case 'INTRO_SHOWN':
      return 'intro_shown';
    case 'INTRO_DISMISSED':
      return 'intro_dismissed';
    case 'HELP_OPENED':
      return 'help_opened';
    case 'GESTURE_USED':
      return 'gesture_used';
    case 'GESTURE_ERROR':
      return 'gesture_error';
    case 'MEDIA_LOAD_FAILED':
      return 'media_load_failed';
    case 'MISSING_MEDIA_IMPRESSION':
      return 'missing_media_impression';
    default:
      return null;
  }
}

function ensurePoolBucket(pool: string): PoolStatsBucket {
  if (!store.poolStats[pool]) {
    store.poolStats[pool] = { views: 0, completions: 0, goDeeperOpens: 0, thumbsDown: 0 };
  }
  return store.poolStats[pool];
}

function findOrCreateActiveSession(deviceId: string, now: number): SessionRecord {
  for (let i = store.sessions.length - 1; i >= 0; i--) {
    const s = store.sessions[i];
    if (s.deviceId === deviceId && now - s.lastEventAt <= SESSION_TIMEOUT_MS) {
      s.lastEventAt = now;
      return s;
    }
    if (now - s.lastEventAt > SESSION_TIMEOUT_MS * 2 && i < store.sessions.length - 200) {
      break;
    }
  }
  const session: SessionRecord = {
    deviceId,
    startedAt: now,
    lastEventAt: now,
    topicsViewed: 0,
    topicsCompleted: 0,
    saves: 0,
    hasTopicInteraction: false,
    currentTopicCompleted: false,
    refShare: false,
  };
  store.sessions.push(session);
  if (store.sessions.length > MAX_SESSIONS) {
    store.sessions = store.sessions.slice(-MAX_SESSIONS);
  }
  return session;
}

export function recordAnalyticsEvent(input: {
  deviceId: string;
  cardId?: string;
  topicId?: string;
  eventType: string;
  metadata?: Record<string, any>;
  timestamp?: string;
  // V1 funnel extras (docs/v2/phase_3 task 4).
  hookViewed3s?: boolean;
  sessionId?: string;
  refShare?: boolean;
}): void {
  if (input.eventType === 'DISLIKE_REASON') {
    if (input.cardId && store.feedbackFeatureLog?.length) {
      const reason = typeof input.metadata?.reason === 'string' ? input.metadata.reason : undefined;
      if (reason) {
        for (let i = store.feedbackFeatureLog.length - 1; i >= 0; i--) {
          const entry = store.feedbackFeatureLog[i];
          if (entry.cardId === input.cardId && entry.vote === 'down') {
            entry.dislikeReason = reason;
            schedulePersist();
            break;
          }
        }
      }
    }
    return;
  }

  const canonical = mapEventName(input.eventType);
  if (!canonical) return;

  const now = input.timestamp ? Date.parse(input.timestamp) || Date.now() : Date.now();
  store.eventCounts[canonical] = (store.eventCounts[canonical] || 0) + 1;

  if (canonical === 'media_load_failed') {
    const kind = input.metadata?.mediaKind === 'video' ? 'video' : 'image';
    const subKey = kind === 'video' ? 'media_load_failed_video' : 'media_load_failed_image';
    store.eventCounts[subKey] = (store.eventCounts[subKey] || 0) + 1;
  }

  // V1 topic funnel (docs/v2/phase_3 task 4):
  //   impression → hook_viewed_3s → deck_opened → deck_completed → deeper_action
  //
  // Audit Fix #1 ([QW1] <- [F4]) root cause of the deckCompleted(624) >
  // deckOpened(99) artifact, two compounding causes — neither is a counting bug:
  //   1. Era mixing (dominant). DECK_OPENED was emitted only from dead code until
  //      e02s02, so `deckOpened` began accumulating recently while `deckCompleted`
  //      (fed by topic_complete) accumulated over the whole lifetime. Rollups are
  //      cumulative, so the ratio compares two different eras. The metric-version
  //      stamp on the dashboard (metricsVersion / funnelCountersSpanVersions) is the
  //      reconciliation mechanism: it flags these counters as era-mixed instead of
  //      letting the 6.3x ratio read as a real funnel.
  //   2. Intentional but inconsistent gating. deck_opened is recorded only for
  //      swipe/keyboard (shouldRecordDeckOpen — a tested, deliberate contract: a
  //      footer-button tap is not an "open"), while topic_complete fires on EVERY
  //      path to the summary card. A deck navigated entirely by footer button can
  //      therefore complete without ever "opening".
  // Fully nesting deck_completed under deck_opened requires per-deck event
  // correlation (the telemetry-queue re-architecture the audit's assumption A1
  // flags as raising effort) or a destructive counter reset; both are owner
  // decisions, so this block documents the tension rather than guessing. The
  // version boundary keeps the numbers honest in the meantime.
  if (canonical === 'topic_view') store.funnel.impressions += 1;
  if (canonical === 'hook_viewed_3s' || input.hookViewed3s === true) {
    store.funnel.hookViewed3s += 1;
  }
  if (canonical === 'deck_opened') store.funnel.deckOpened += 1;
  if (canonical === 'topic_complete') store.funnel.deckCompleted += 1;
  switch (canonical) {
    case 'go_deeper_open':
      // DEEP_DIVE_EXPAND / GO_DEEPER_OPEN = keep-reading expansion. DECK_OPENED has its
      // own stage and is deliberately not credited here (e02s02).
      store.funnel.deeperKeepReading += 1;
      break;
    case 'related_topic_click':
      store.funnel.deeperRelatedTopic += 1;
      break;
    case 'save':
      store.funnel.deeperSaved += 1;
      break;
    case 'share':
      store.funnel.deeperShared += 1;
      break;
  }

  if (canonical === 'gesture_used') {
    const dir: unknown = input.metadata?.gesture;
    if (dir === 'up' || dir === 'down' || dir === 'left' || dir === 'button' || dir === 'right_help') {
      store.gestureBreakdown[dir] += 1;
    }
  }

  if (canonical === 'help_opened') {
    const trigger = input.metadata?.trigger;
    if (trigger === 'swipe') store.helpTriggers.swipe += 1;
    else if (trigger === 'keyboard') store.helpTriggers.keyboard += 1;
  }

  // Pool tracking (Section 6 metrics)
  const pool = typeof input.metadata?.pool === 'string' ? input.metadata.pool : null;
  if (pool) {
    const bucket = ensurePoolBucket(pool);
    if (canonical === 'topic_view') bucket.views += 1;
    else if (canonical === 'topic_complete') bucket.completions += 1;
    else if (canonical === 'go_deeper_open' || canonical === 'related_topic_click') {
      bucket.goDeeperOpens += 1;
    }
    else if (canonical === 'less_like_this') bucket.thumbsDown += 1;
  }

  // Quality feature logging alongside thumbs-up / thumbs-down feedback (Decision 10)
  if (canonical === 'more_like_this' || canonical === 'less_like_this') {
    if (!store.feedbackFeatureLog) store.feedbackFeatureLog = [];
    const meta = input.metadata || {};
    store.feedbackFeatureLog.push({
      timestamp: now,
      cardId: input.cardId || '',
      topicId: input.topicId,
      vote: canonical === 'more_like_this' ? 'up' : 'down',
      score: typeof meta.score === 'number' && Number.isFinite(meta.score) ? meta.score : undefined,
      focusTag: typeof meta.focusTag === 'string' ? meta.focusTag : undefined,
      labelSource: typeof meta.labelSource === 'string' ? meta.labelSource : undefined,
      sourceLabel: typeof meta.sourceLabel === 'string' ? meta.sourceLabel : undefined,
      pool: typeof meta.pool === 'string' ? meta.pool : undefined,
      qualityVersion:
        typeof meta.qualityVersion === 'number' && Number.isFinite(meta.qualityVersion)
          ? meta.qualityVersion
          : undefined,
      cardType: typeof meta.cardType === 'string' ? meta.cardType : undefined,
    });
    if (store.feedbackFeatureLog.length > MAX_SESSIONS) {
      store.feedbackFeatureLog = store.feedbackFeatureLog.slice(-MAX_SESSIONS);
    }
  }

  const deviceId = input.deviceId || '';
  const topicKey = input.topicId || input.cardId || '';
  if (!ANON_IDS.has(deviceId)) {
    const day = utcDayKey(now);
    let dev = store.devices[deviceId];
    if (!dev) {
      dev = {
        firstSeenDay: day,
        activeDays: [day],
        usedFeedback: false,
        topicsViewed: 0,
        topicsCompleted: 0,
        saves: 0,
      };
      // GA: cap the device map so a long-lived process can't grow it without
      // bound. When at the cap, this event's device still gets a throwaway
      // record (kept local, never persisted) so the rest of the pipeline runs.
      if (Object.keys(store.devices).length < MAX_DEVICES) {
        store.devices[deviceId] = dev;
      }
    } else if (!dev.activeDays.includes(day)) {
      dev.activeDays.push(day);
    }

    if (canonical === 'help_opened' || (canonical === 'gesture_used' && input.metadata?.gesture === 'right_help')) {
      dev.usedHelpGesture = true;
    }

    // Resurfaced vs first-time skip & go-deeper tracking
    if (topicKey) {
      const pairKey = `${deviceId}:${topicKey}`;
      if (canonical === 'topic_view' && !viewedPairMap.has(pairKey)) {
        const isResurfaced = Boolean(input.metadata?.isResurfaced);
        viewedPairMap.set(pairKey, isResurfaced);
        if (isResurfaced) store.surfaceSkipStats.resurfaced.views += 1;
        else store.surfaceSkipStats.firstTime.views += 1;
      } else if (viewedPairMap.has(pairKey)) {
        const isResurfaced = viewedPairMap.get(pairKey);
        const isGoDeeper = canonical === 'go_deeper_open' || canonical === 'related_topic_click';
        if (isGoDeeper && !goDeeperPairSet.has(pairKey)) {
          goDeeperPairSet.add(pairKey);
          const bucket = isResurfaced
            ? store.surfaceSkipStats.resurfaced
            : store.surfaceSkipStats.firstTime;
          bucket.goDeeper = (bucket.goDeeper || 0) + 1;
        }
        if (
          (isGoDeeper ||
            canonical === 'topic_complete' ||
            canonical === 'save' ||
            canonical === 'share' ||
            canonical === 'more_like_this') &&
          !engagedPairSet.has(pairKey)
        ) {
          engagedPairSet.add(pairKey);
          if (isResurfaced) store.surfaceSkipStats.resurfaced.engaged += 1;
          else store.surfaceSkipStats.firstTime.engaged += 1;
        }
      }
    }

    const session = findOrCreateActiveSession(deviceId, now);
    if (input.refShare === true) {
      // Mark the session as share-landing; depth (>= 3 topics read) is
      // evaluated at dashboard read time on the session record.
      session.refShare = true;
    }
    if (input.metadata?.isFirstVisit === true) {
      session.isFirstVisit = true;
    }

    if (canonical === 'topic_view') {
      dev.topicsViewed += 1;
      session.topicsViewed += 1;
      session.hasTopicInteraction = true;
      session.lastTopicId = input.topicId || input.cardId;
      session.currentTopicCompleted = false;

      const ttfcMs = input.metadata?.ttfcMs;
      if (typeof ttfcMs === 'number' && Number.isFinite(ttfcMs) && ttfcMs >= 0 && ttfcMs <= 120_000) {
        if (!store.ttfcSamples) store.ttfcSamples = [];
        store.ttfcSamples.push(Math.round(ttfcMs));
        if (store.ttfcSamples.length > 2000) {
          store.ttfcSamples = store.ttfcSamples.slice(-2000);
        }
      }

      if (
        input.metadata?.isFirstVisit === true &&
        input.metadata?.isFirstTopic === true &&
        !session.recordedFirstVisitTopicView
      ) {
        session.recordedFirstVisitTopicView = true;
        store.funnel.firstVisitFirstTopicImpressions =
          (store.funnel.firstVisitFirstTopicImpressions || 0) + 1;
      }
    } else if (
      input.eventType === 'DECK_OPENED' &&
      input.metadata?.isFirstVisit === true &&
      input.metadata?.isFirstTopic === true &&
      !session.recordedFirstVisitDeckOpened
    ) {
      session.recordedFirstVisitDeckOpened = true;
      store.funnel.firstVisitFirstTopicDeckOpened =
        (store.funnel.firstVisitFirstTopicDeckOpened || 0) + 1;
    } else if (canonical === 'card_view') {
      session.hasTopicInteraction = true;
      if (input.topicId && input.topicId !== session.lastTopicId) {
        session.lastTopicId = input.topicId;
        session.currentTopicCompleted = false;
      }
    } else if (canonical === 'topic_complete') {
      dev.topicsCompleted += 1;
      session.topicsCompleted += 1;
      session.hasTopicInteraction = true;
      session.currentTopicCompleted = true;
    } else if (canonical === 'go_deeper_complete') {
      session.currentTopicCompleted = true;
    } else if (canonical === 'save') {
      dev.saves += 1;
      session.saves += 1;
    } else if (canonical === 'more_like_this' || canonical === 'less_like_this') {
      dev.usedFeedback = true;
    }
  }

  schedulePersist();
}

function ratio(num: number, den: number): number {
  if (den <= 0) return 0;
  return Number((num / den).toFixed(4));
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

function medianNumber(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const raw = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Number(raw.toFixed(2));
}

export function getAnalyticsDashboardMetrics(now: number = Date.now()) {
  const today = utcDayKey(now);
  const devices = Object.values(store.devices);

  let d1Eligible = 0;
  let d1Returned = 0;
  let d7Eligible = 0;
  let d7Returned = 0;
  let d30Eligible = 0;
  let d30Returned = 0;
  let multiDayReturned = 0;
  let helpGestureDevices = 0;

  const withFeedback = { devices: 0, multiDay: 0, topicsViewed: 0, topicsCompleted: 0 };
  const withoutFeedback = { devices: 0, multiDay: 0, topicsViewed: 0, topicsCompleted: 0 };

  for (const dev of devices) {
    const activeSet = new Set(dev.activeDays);
    const d1Day = addDays(dev.firstSeenDay, 1);
    const d7Day = addDays(dev.firstSeenDay, 7);
    const d30Day = addDays(dev.firstSeenDay, 30);

    if (today >= d1Day) {
      d1Eligible += 1;
      if (activeSet.has(d1Day)) d1Returned += 1;
    }
    if (today >= d7Day) {
      d7Eligible += 1;
      if (activeSet.has(d7Day)) d7Returned += 1;
    }
    if (today >= d30Day) {
      d30Eligible += 1;
      if (activeSet.has(d30Day)) d30Returned += 1;
    }
    const isMultiDay = dev.activeDays.length >= 2;
    if (isMultiDay) multiDayReturned += 1;
    if (dev.usedHelpGesture) helpGestureDevices += 1;

    const bucket = dev.usedFeedback ? withFeedback : withoutFeedback;
    bucket.devices += 1;
    if (isMultiDay) bucket.multiDay += 1;
    bucket.topicsViewed += dev.topicsViewed;
    bucket.topicsCompleted += dev.topicsCompleted;
  }

  const engagedSessions = store.sessions.filter((s) => s.hasTopicInteraction);
  const naturalStopSessions = engagedSessions.filter((s) => s.currentTopicCompleted).length;
  const totalSessionSaves = engagedSessions.reduce((acc, s) => acc + s.saves, 0);

  // V1 share-landing loop metric (docs/v2/phase_3 task 4): sessions opened
  // from a shared `?t=` link. Audit Fix #1 ([QW1] <- [F4]) reconciles the
  // "deep" anomaly: the old single rate counted read-through (>= 3 topics),
  // which sat at ~0.98 right beside deeperActionRate (~0.013) and read like a
  // contradiction because the two measured different things. They are now
  // separate, honestly-named metrics: read-through (stayed and kept scrolling)
  // and depth (took a deliberate depth action — completed a topic or saved),
  // the latter consistent with what "depth" means everywhere else in this store.
  const shareLandingSessions = store.sessions.filter((s) => s.refShare);
  const shareLandingReadThroughSessions = shareLandingSessions.filter((s) => s.topicsViewed >= 3);
  const shareLandingDeepSessions = shareLandingSessions.filter((s) => s.topicsCompleted >= 1 || s.saves >= 1);

  const topicViews = store.eventCounts.topic_view || 0;
  const topicCompletes = store.eventCounts.topic_complete || 0;
  const goDeeperOpens = store.eventCounts.go_deeper_open || 0;
  const goDeeperCompletes = store.eventCounts.go_deeper_complete || 0;

  const introShown = store.eventCounts.intro_shown || 0;
  const introDismissed = store.eventCounts.intro_dismissed || store.eventCounts.onboarding_completed || 0;

  const resurfacedViews = store.surfaceSkipStats.resurfaced.views;
  const resurfacedSkips = Math.max(0, resurfacedViews - store.surfaceSkipStats.resurfaced.engaged);
  const resurfacedGoDeeper = store.surfaceSkipStats.resurfaced.goDeeper || 0;
  const firstTimeViews = store.surfaceSkipStats.firstTime.views;
  const firstTimeSkips = Math.max(0, firstTimeViews - store.surfaceSkipStats.firstTime.engaged);
  const firstTimeGoDeeper = store.surfaceSkipStats.firstTime.goDeeper || 0;

  const poolMetrics: Record<
    string,
    {
      views: number;
      completionRate: number;
      goDeeperRate: number;
      thumbsDownRate: number;
    }
  > = {};
  for (const [poolName, b] of Object.entries(store.poolStats)) {
    poolMetrics[poolName] = {
      views: b.views,
      completionRate: ratio(b.completions, b.views),
      goDeeperRate: ratio(b.goDeeperOpens, b.views),
      thumbsDownRate: ratio(b.thumbsDown, b.views),
    };
  }

  const sessionsWithViews = store.sessions.filter((s) => s.topicsViewed > 0);
  const topicViewCounts = sessionsWithViews.map((s) => s.topicsViewed);
  const topicsPerSessionAvg =
    topicViewCounts.length > 0
      ? Number((topicViewCounts.reduce((a, b) => a + b, 0) / topicViewCounts.length).toFixed(2))
      : 0;
  const topicsPerSessionMedian = medianNumber(topicViewCounts);

  const sessionsByDevice = new Map<string, number>();
  for (const s of store.sessions) {
    sessionsByDevice.set(s.deviceId, (sessionsByDevice.get(s.deviceId) || 0) + 1);
  }
  const returningRates: number[] = [];
  for (const [devId, dev] of Object.entries(store.devices)) {
    if (dev.activeDays.length >= 2) {
      const firstMs = Date.parse(`${dev.firstSeenDay}T00:00:00.000Z`);
      const weeksObserved = Number.isFinite(firstMs)
        ? Math.max(1, (Math.max(now, firstMs) - firstMs) / (7 * 86_400_000))
        : 1;
      const devSessions = sessionsByDevice.get(devId) || dev.activeDays.length;
      returningRates.push(devSessions / weeksObserved);
    }
  }
  const sessionsPerWeek =
    returningRates.length > 0
      ? Number((returningRates.reduce((a, b) => a + b, 0) / returningRates.length).toFixed(2))
      : 0;

  const ttfcSorted = [...(store.ttfcSamples || [])].sort((a, b) => a - b);
  const ttfcStats = {
    count: ttfcSorted.length,
    avgMs:
      ttfcSorted.length > 0
        ? Math.round(ttfcSorted.reduce((a, b) => a + b, 0) / ttfcSorted.length)
        : 0,
    p50Ms: Math.round(medianNumber(ttfcSorted)),
    p95Ms: Math.round(percentile(ttfcSorted, 0.95)),
  };

  const firstVisitFirstTopicImpressions = store.funnel.firstVisitFirstTopicImpressions || 0;
  const firstVisitFirstTopicDeckOpened = store.funnel.firstVisitFirstTopicDeckOpened || 0;

  return {
    generatedAt: new Date(now).toISOString(),
    // Audit Fix #1 ([QW1] <- [F4]): metric-definition versioning. `metricsVersion`
    // is the definition in force for the derived rates in this payload;
    // `funnelCountersSpanVersions` is true when the cumulative funnel counters
    // were established under an older definition (e.g. rollups that predate e02s02,
    // where DECK_OPENED was dead code) — those counters are era-mixed and their
    // ratios (deckCompletionRate above all) must not be read as a clean funnel.
    metricsVersion: METRICS_VERSION,
    funnelCountersSpanVersions: (store.metricsVersion ?? 1) < METRICS_VERSION,
    totals: {
      trackedDevices: devices.length,
      totalSessions: store.sessions.length,
      topicEngagedSessions: engagedSessions.length,
    },
    ttfc: ttfcStats,
    // V1 funnel (docs/v2/phase_3 task 4): impression → hook_viewed_3s →
    // deck_opened → deck_completed → deeper_action.
    funnel: {
      ...store.funnel,
      firstVisitFirstTopicImpressions,
      firstVisitFirstTopicDeckOpened,
      firstVisitDeckOpenRate: ratio(firstVisitFirstTopicDeckOpened, firstVisitFirstTopicImpressions),
      hookViewed3sRate: ratio(store.funnel.hookViewed3s, store.funnel.impressions),
      deckOpenRate: ratio(store.funnel.deckOpened, store.funnel.hookViewed3s),
      deckCompletionRate: ratio(store.funnel.deckCompleted, store.funnel.deckOpened),
      deeperActionRate: ratio(
        store.funnel.deeperKeepReading +
          store.funnel.deeperRelatedTopic +
          store.funnel.deeperSaved +
          store.funnel.deeperShared,
        store.funnel.deckCompleted
      ),
      shareLandingSessions: shareLandingSessions.length,
      // Audit Fix #1: read-through and depth are separate, honest metrics now
      // (see the computation above) — neither masquerades as the other.
      shareLandingReadThroughSessions: shareLandingReadThroughSessions.length,
      shareLandingReadThroughRate: ratio(shareLandingReadThroughSessions.length, shareLandingSessions.length),
      shareLandingDeepSessions: shareLandingDeepSessions.length,
      shareLandingDeepRate: ratio(shareLandingDeepSessions.length, shareLandingSessions.length),
    },
    // V1 quality guardrails (docs/v2/phase_3 task 4): per-1,000-view rates.
    // Source clicks are tracked but NEVER included in these guardrails.
    qualityGuardrails: (() => {
      const brokenImagesTotal = store.eventCounts.media_load_failed_image || 0;
      const brokenVideosTotal = store.eventCounts.media_load_failed_video || 0;
      const missingMediaTotal = store.eventCounts.missing_media_impression || 0;
      return {
        thumbsDownPer1kViews: ratio(store.eventCounts.less_like_this || 0, topicViews) * 1000,
        mediaReportsPer1kViews: ratio(getMediaReportCount(), topicViews) * 1000,
        brokenImagesPer1kViews: ratio(brokenImagesTotal, topicViews) * 1000,
        brokenVideosPer1kViews: ratio(brokenVideosTotal, topicViews) * 1000,
        missingMediaPer1kViews: ratio(missingMediaTotal, topicViews) * 1000,
        brokenMediaPer1kViews: ratio(brokenImagesTotal + brokenVideosTotal, topicViews) * 1000,
        thumbsDownTotal: store.eventCounts.less_like_this || 0,
        mediaReportsTotal: getMediaReportCount(),
        brokenImagesTotal,
        brokenVideosTotal,
        missingMediaTotal,
        uniqueFailedMediaUrlsTotal: getFailedUrls().size,
        topicViewsTotal: topicViews,
      };
    })(),
    rates: {
      topicCompletionRate: ratio(topicCompletes, topicViews),
      deepDiveRate: ratio(goDeeperOpens, topicViews),
      deepDiveCompletionRate: ratio(goDeeperCompletes, goDeeperOpens),
      topicsPerSessionAvg,
      topicsPerSessionMedian,
      sessionsPerWeek,
      returningDevicesCount: returningRates.length,
      d1ReturnRate: ratio(d1Returned, d1Eligible),
      d1EligibleDevices: d1Eligible,
      d7ReturnRate: ratio(d7Returned, d7Eligible),
      d7EligibleDevices: d7Eligible,
      d30ReturnRate: ratio(d30Returned, d30Eligible),
      d30EligibleDevices: d30Eligible,
      multiDayReturnRate: ratio(multiDayReturned, devices.length),
      savesPerSession: ratio(totalSessionSaves, engagedSessions.length),
      naturalStoppingPointRate: ratio(naturalStopSessions, engagedSessions.length),
      midTopicAbandonmentRate:
        engagedSessions.length > 0
          ? ratio(engagedSessions.length - naturalStopSessions, engagedSessions.length)
          : 0,
      introDismissalRate: ratio(introDismissed, Math.max(introShown, introDismissed)),
      helpGestureUsageRate: ratio(helpGestureDevices, devices.length),
      resurfacedSkipRate: ratio(resurfacedSkips, resurfacedViews),
      firstTimeSkipRate: ratio(firstTimeSkips, firstTimeViews),
      resurfacedGoDeeperRate: ratio(resurfacedGoDeeper, resurfacedViews),
      firstTimeGoDeeperRate: ratio(firstTimeGoDeeper, firstTimeViews),
      resurfacedSampleSize: resurfacedViews,
      firstTimeSampleSize: firstTimeViews,
    },
    helpTriggers: { ...store.helpTriggers },
    poolMetrics,
    dampening: getDampeningStats(now),
    feedbackRetentionCorrelation: {
      withFeedback: {
        deviceCount: withFeedback.devices,
        multiDayReturnRate: ratio(withFeedback.multiDay, withFeedback.devices),
        topicCompletionRate: ratio(withFeedback.topicsCompleted, withFeedback.topicsViewed),
      },
      withoutFeedback: {
        deviceCount: withoutFeedback.devices,
        multiDayReturnRate: ratio(withoutFeedback.multiDay, withoutFeedback.devices),
        topicCompletionRate: ratio(withoutFeedback.topicsCompleted, withoutFeedback.topicsViewed),
      },
    },
    eventCounts: { ...store.eventCounts },
    gestureBreakdown: { ...store.gestureBreakdown },
    qualityFeedback: getFeedbackQualityBreakdown(),
  };
}

export function getFeedbackFeatureLog(): FeedbackFeatureEntry[] {
  return [...(store.feedbackFeatureLog || [])];
}

export function getFeedbackQualityBreakdown(): {
  totalVotes: number;
  thumbsUp: number;
  thumbsDown: number;
  thumbsDownRate: number;
  bySource: Record<string, { up: number; down: number; downRate: number }>;
  byQualityVersion: Record<string, { up: number; down: number; downRate: number }>;
  byLabel: Record<string, { up: number; down: number; downRate: number }>;
} {
  const entries = store.feedbackFeatureLog || [];
  let thumbsUp = 0;
  let thumbsDown = 0;
  const bySource: Record<string, { up: number; down: number; downRate: number }> = {};
  const byQualityVersion: Record<string, { up: number; down: number; downRate: number }> = {};
  const byLabel: Record<string, { up: number; down: number; downRate: number }> = {};

  const bump = (
    map: Record<string, { up: number; down: number; downRate: number }>,
    key: string,
    vote: 'up' | 'down'
  ) => {
    if (!map[key]) map[key] = { up: 0, down: 0, downRate: 0 };
    if (vote === 'up') map[key].up += 1;
    else map[key].down += 1;
    const tot = map[key].up + map[key].down;
    map[key].downRate = ratio(map[key].down, tot);
  };

  for (const e of entries) {
    if (e.vote === 'up') thumbsUp += 1;
    else thumbsDown += 1;
    bump(bySource, e.sourceLabel || 'unknown', e.vote);
    bump(byQualityVersion, e.qualityVersion ? `v${e.qualityVersion}` : 'unversioned', e.vote);
    bump(byLabel, e.focusTag || 'unlabeled', e.vote);
  }

  return {
    totalVotes: entries.length,
    thumbsUp,
    thumbsDown,
    thumbsDownRate: ratio(thumbsDown, entries.length),
    bySource,
    byQualityVersion,
    byLabel,
  };
}

/**
 * Compares go-deeper conversion rates between resurfaced and first-time topics.
 * `lagging` only turns true once both cohorts have at least `minSampleViews`
 * views AND resurfaced go-deeper rate falls below `firstTime * lagRatio`.
 */
export function getResurfacedGoDeeperComparison(
  minSampleViews = 30,
  lagRatio = 0.8
): {
  resurfacedViews: number;
  resurfacedGoDeeperRate: number;
  firstTimeViews: number;
  firstTimeGoDeeperRate: number;
  lagging: boolean;
} {
  const resurfacedViews = store.surfaceSkipStats.resurfaced.views;
  const resurfacedGoDeeper = store.surfaceSkipStats.resurfaced.goDeeper || 0;
  const firstTimeViews = store.surfaceSkipStats.firstTime.views;
  const firstTimeGoDeeper = store.surfaceSkipStats.firstTime.goDeeper || 0;
  const resurfacedGoDeeperRate = ratio(resurfacedGoDeeper, resurfacedViews);
  const firstTimeGoDeeperRate = ratio(firstTimeGoDeeper, firstTimeViews);
  const sampleSufficient = resurfacedViews >= minSampleViews && firstTimeViews >= minSampleViews;
  const lagging =
    sampleSufficient && firstTimeGoDeeperRate > 0 && resurfacedGoDeeperRate < firstTimeGoDeeperRate * lagRatio;
  return {
    resurfacedViews,
    resurfacedGoDeeperRate,
    firstTimeViews,
    firstTimeGoDeeperRate,
    lagging,
  };
}

/** Exposed for unit tests to reset in-memory analytics state safely. */
export function resetAnalyticsStoreForTesting(): void {
  store.eventCounts = { ...DEFAULT_EVENT_COUNTS };
  store.gestureBreakdown = { up: 0, down: 0, left: 0, button: 0, right_help: 0 };
  store.helpTriggers = { swipe: 0, keyboard: 0 };
  store.poolStats = {};
  store.funnel = {
    impressions: 0,
    hookViewed3s: 0,
    deckOpened: 0,
    deckCompleted: 0,
    deeperKeepReading: 0,
    deeperRelatedTopic: 0,
    deeperSaved: 0,
    deeperShared: 0,
    shareLandingSessions: 0,
    firstVisitFirstTopicImpressions: 0,
    firstVisitFirstTopicDeckOpened: 0,
  };
  store.ttfcSamples = [];
  store.surfaceSkipStats = {
    resurfaced: { views: 0, engaged: 0, goDeeper: 0 },
    firstTime: { views: 0, engaged: 0, goDeeper: 0 },
  };
  store.engagedPairs = [];
  store.viewedPairs = [];
  store.devices = {};
  store.sessions = [];
  store.feedbackFeatureLog = [];
  engagedPairSet.clear();
  goDeeperPairSet.clear();
  viewedPairMap.clear();
}
