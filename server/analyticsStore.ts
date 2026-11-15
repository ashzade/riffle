import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { DATA_DIR } from './paths.js';
const ANALYTICS_FILE = path.resolve(DATA_DIR, 'analytics.json');

const SESSION_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 5000;
const ANON_IDS = new Set(['', 'anonymous_device', 'anonymous_legacy', 'anonymous_unknown', 'anonymous_client']);

export interface DeviceCohortRecord {
  firstSeenDay: string; // YYYY-MM-DD (UTC)
  activeDays: string[];
  usedFeedback: boolean;
  topicsViewed: number;
  topicsCompleted: number;
  saves: number;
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
  // W3.1: gesture count + per-tip snapshot (gestures before the tip was
  // shown) so the dashboard can measure gesture adoption before/after tips.
  gestureCount: number;
  tipSnapshots?: Record<string, number>;
}

interface PersistedAnalytics {
  eventCounts: Record<string, number>;
  gestureBreakdown: { up: number; down: number; left: number; button: number };
  devices: Record<string, DeviceCohortRecord>;
  sessions: SessionRecord[];
  // W3.1: pool-attributed event counts (metadata.pool on card-scoped events).
  poolEventCounts?: Record<string, Record<string, number>>;
  // W3.1: per-tip shown/dismissed counts.
  tipStats?: Record<string, { shown: number; dismissed: number }>;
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
  gesture_used: 0,
  gesture_error: 0,
  topic_skip: 0,
  // Feed-improvements plumbing (W0.4)
  meaningful_impression: 0,
  tip_shown: 0,
  tip_dismissed: 0,
  help_gesture_used: 0,
  intro_dismissed: 0,
};

let store: PersistedAnalytics = {
  eventCounts: { ...DEFAULT_EVENT_COUNTS },
  gestureBreakdown: { up: 0, down: 0, left: 0, button: 0 },
  devices: {},
  sessions: [],
  poolEventCounts: {},
  tipStats: {},
};

let isSaveScheduled = false;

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
        },
        devices: parsed.devices || {},
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions.slice(-MAX_SESSIONS) : [],
        poolEventCounts: parsed.poolEventCounts || {},
        tipStats: parsed.tipStats || {},
      };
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
    const tempFile = `${ANALYTICS_FILE}.tmp.${Date.now()}`;
    await fs.promises.writeFile(tempFile, JSON.stringify(store, null, 2), 'utf-8');
    await fs.promises.rename(tempFile, ANALYTICS_FILE);
  } catch (err) {
    console.error('[AnalyticsStore] Failed to persist:', err);
  }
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
    case 'TOPIC_SKIP':
      return 'topic_skip';
    case 'GESTURE_USED':
      return 'gesture_used';
    case 'GESTURE_ERROR':
      return 'gesture_error';
    case 'MEANINGFUL_IMPRESSION':
      return 'meaningful_impression';
    case 'TIP_SHOWN':
      return 'tip_shown';
    case 'TIP_DISMISSED':
      return 'tip_dismissed';
    case 'HELP_GESTURE_USED':
      return 'help_gesture_used';
    case 'INTRO_DISMISSED':
      return 'intro_dismissed';
    default:
      return null;
  }
}

function findOrCreateActiveSession(deviceId: string, now: number): SessionRecord {
  for (let i = store.sessions.length - 1; i >= 0; i--) {
    const s = store.sessions[i];
    if (s.deviceId === deviceId && now - s.lastEventAt <= SESSION_TIMEOUT_MS) {
      s.lastEventAt = now;
      return s;
    }
    // Sessions are appended roughly chronologically; stop scanning once too old.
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
    gestureCount: 0,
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
}): void {
  const canonical = mapEventName(input.eventType);
  if (!canonical) return;

  const now = input.timestamp ? Date.parse(input.timestamp) || Date.now() : Date.now();
  store.eventCounts[canonical] = (store.eventCounts[canonical] || 0) + 1;

  // W3.1: pool-attributed outcomes (completion / thumbs-down / skip by pool).
  const pool: unknown = input.metadata?.pool;
  if (typeof pool === 'string' && pool) {
    const pools = (store.poolEventCounts ??= {});
    const counts = (pools[pool] ??= {});
    counts[canonical] = (counts[canonical] || 0) + 1;
  }

  // W3.1: per-tip shown / dismissed.
  if (canonical === 'tip_shown' || canonical === 'tip_dismissed') {
    const tipId: unknown = input.metadata?.tipId;
    if (typeof tipId === 'string' && tipId) {
      const tips = (store.tipStats ??= {});
      const t = (tips[tipId] ??= { shown: 0, dismissed: 0 });
      if (canonical === 'tip_shown') t.shown += 1;
      else t.dismissed += 1;
    }
  }

  if (canonical === 'gesture_used') {
    const dir: unknown = input.metadata?.gesture;
    if (dir === 'up' || dir === 'down' || dir === 'left' || dir === 'button') {
      store.gestureBreakdown[dir] += 1;
    }
  }

  const deviceId = input.deviceId || '';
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
      store.devices[deviceId] = dev;
    } else if (!dev.activeDays.includes(day)) {
      dev.activeDays.push(day);
    }

    const session = findOrCreateActiveSession(deviceId, now);

    if (canonical === 'gesture_used') {
      session.gestureCount = (session.gestureCount || 0) + 1;
    } else if (canonical === 'tip_shown') {
      // Snapshot the session's gesture count so the dashboard can compare
      // adoption before vs after this tip.
      const tipId: unknown = input.metadata?.tipId;
      if (typeof tipId === 'string' && tipId) {
        session.tipSnapshots = session.tipSnapshots || {};
        session.tipSnapshots[tipId] = session.gestureCount || 0;
      }
    }

    if (canonical === 'topic_view') {
      dev.topicsViewed += 1;
      session.topicsViewed += 1;
      session.hasTopicInteraction = true;
      session.lastTopicId = input.topicId || input.cardId;
      session.currentTopicCompleted = false;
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

  const withFeedback = { devices: 0, multiDay: 0, topicsViewed: 0, topicsCompleted: 0 };
  const withoutFeedback = { devices: 0, multiDay: 0, topicsViewed: 0, topicsCompleted: 0 };

  for (const dev of devices) {
    const activeSet = new Set(dev.activeDays);
    const d1Day = addDays(dev.firstSeenDay, 1);
    const d7Day = addDays(dev.firstSeenDay, 7);

    if (today >= d1Day) {
      d1Eligible += 1;
      if (activeSet.has(d1Day)) d1Returned += 1;
    }
    if (today >= d7Day) {
      d7Eligible += 1;
      if (activeSet.has(d7Day)) d7Returned += 1;
    }
    const d30Day = addDays(dev.firstSeenDay, 30);
    if (today >= d30Day) {
      d30Eligible += 1;
      if (activeSet.has(d30Day)) d30Returned += 1;
    }
    const isMultiDay = dev.activeDays.length >= 2;
    if (isMultiDay) multiDayReturned += 1;

    const bucket = dev.usedFeedback ? withFeedback : withoutFeedback;
    bucket.devices += 1;
    if (isMultiDay) bucket.multiDay += 1;
    bucket.topicsViewed += dev.topicsViewed;
    bucket.topicsCompleted += dev.topicsCompleted;
  }

  const engagedSessions = store.sessions.filter((s) => s.hasTopicInteraction);
  const naturalStopSessions = engagedSessions.filter((s) => s.currentTopicCompleted).length;
  const totalSessionSaves = engagedSessions.reduce((acc, s) => acc + s.saves, 0);

  const topicViews = store.eventCounts.topic_view || 0;
  const topicCompletes = store.eventCounts.topic_complete || 0;
  const goDeeperOpens = store.eventCounts.go_deeper_open || 0;
  const goDeeperCompletes = store.eventCounts.go_deeper_complete || 0;

  // W3.1: pool-attributed outcomes (five-pool engine, W2.2).
  const poolOutcomes: Record<string, {
    views: number; completions: number; completionRate: number;
    skips: number; skipRate: number; thumbsDown: number; thumbsDownRate: number;
  }> = {};
  for (const [pool, counts] of Object.entries(store.poolEventCounts || {})) {
    const views = counts.topic_view || 0;
    const completions = counts.topic_complete || 0;
    const skips = counts.topic_skip || 0;
    const thumbsDown = counts.less_like_this || 0;
    poolOutcomes[pool] = {
      views,
      completions,
      completionRate: ratio(completions, views),
      skips,
      skipRate: ratio(skips, views),
      thumbsDown,
      thumbsDownRate: ratio(thumbsDown, views),
    };
  }

  // W3.1: gesture adoption before vs after each tip.
  const tipAdoption: Record<string, {
    shown: number; dismissed: number; sessionsWithTip: number; adoptedSessions: number; adoptionRate: number;
  }> = {};
  for (const [tipId, t] of Object.entries(store.tipStats || {})) {
    let sessionsWithTip = 0;
    let adoptedSessions = 0;
    for (const s of store.sessions) {
      const before = s.tipSnapshots?.[tipId];
      if (before === undefined) continue;
      sessionsWithTip += 1;
      if ((s.gestureCount || 0) > before) adoptedSessions += 1;
    }
    tipAdoption[tipId] = {
      shown: t.shown,
      dismissed: t.dismissed,
      sessionsWithTip,
      adoptedSessions,
      adoptionRate: ratio(adoptedSessions, sessionsWithTip),
    };
  }

  const onboardingCompleted = store.eventCounts.onboarding_completed || 0;
  const introDismissed = store.eventCounts.intro_dismissed || 0;
  const helpGestureUsed = store.eventCounts.help_gesture_used || 0;

  return {
    generatedAt: new Date(now).toISOString(),
    totals: {
      trackedDevices: devices.length,
      totalSessions: store.sessions.length,
      topicEngagedSessions: engagedSessions.length,
    },
    rates: {
      topicCompletionRate: ratio(topicCompletes, topicViews),
      deepDiveRate: ratio(goDeeperOpens, topicViews),
      deepDiveCompletionRate: ratio(goDeeperCompletes, goDeeperOpens),
      d1ReturnRate: ratio(d1Returned, d1Eligible),
      d1EligibleDevices: d1Eligible,
      d7ReturnRate: ratio(d7Returned, d7Eligible),
      d7EligibleDevices: d7Eligible,
      d30ReturnRate: ratio(d30Returned, d30Eligible),
      d30EligibleDevices: d30Eligible,
      multiDayReturnRate: ratio(multiDayReturned, devices.length),
      savesPerSession: ratio(totalSessionSaves, engagedSessions.length),
      naturalStoppingPointRate: ratio(naturalStopSessions, engagedSessions.length),
      midTopicAbandonmentRate: engagedSessions.length > 0
        ? ratio(engagedSessions.length - naturalStopSessions, engagedSessions.length)
        : 0,
      // W3.1: onboarding & help.
      introDismissalRate: ratio(introDismissed, onboardingCompleted + introDismissed),
      helpGestureUsageRate: ratio(helpGestureUsed, topicViews),
      helpGestureUsed,
    },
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
    // W3.1: pool-attributed outcomes + per-tip gesture adoption.
    poolOutcomes,
    tipAdoption,
  };
}
