import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '../data');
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
}

interface PersistedAnalytics {
  eventCounts: Record<string, number>;
  gestureBreakdown: { up: number; down: number; left: number; button: number };
  devices: Record<string, DeviceCohortRecord>;
  sessions: SessionRecord[];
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
};

let store: PersistedAnalytics = {
  eventCounts: { ...DEFAULT_EVENT_COUNTS },
  gestureBreakdown: { up: 0, down: 0, left: 0, button: 0 },
  devices: {},
  sessions: [],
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
    case 'GESTURE_USED':
      return 'gesture_used';
    case 'GESTURE_ERROR':
      return 'gesture_error';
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
      multiDayReturnRate: ratio(multiDayReturned, devices.length),
      savesPerSession: ratio(totalSessionSaves, engagedSessions.length),
      naturalStoppingPointRate: ratio(naturalStopSessions, engagedSessions.length),
      midTopicAbandonmentRate: engagedSessions.length > 0
        ? ratio(engagedSessions.length - naturalStopSessions, engagedSessions.length)
        : 0,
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
  };
}
