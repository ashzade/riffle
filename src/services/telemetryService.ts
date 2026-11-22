import { FeedCard, UserSession } from '../types';

const STORAGE_KEY_USER = 'riffle_user_session';
const STORAGE_KEY_TOKEN = 'riffle_device_jwt';
const STORAGE_KEY_DEVICE_ID = 'riffle_device_id';

let cachedToken: string | null = null;
let cachedDeviceId: string | null = null;
let handshakingPromise: Promise<{ deviceId: string; token: string }> | null = null;

export function getDeviceId(): string {
  if (cachedDeviceId) return cachedDeviceId;
  try {
    const stored = localStorage.getItem(STORAGE_KEY_DEVICE_ID);
    if (stored) {
      cachedDeviceId = stored;
      return stored;
    }
  } catch {}
  return 'anonymous_client';
}

export function getDeviceToken(): string | null {
  if (cachedToken) return cachedToken;
  try {
    cachedToken = localStorage.getItem(STORAGE_KEY_TOKEN);
    return cachedToken;
  } catch {
    return null;
  }
}

/**
 * Initializes anonymous device JWT handshake with backend (PRD § 2 & § 3.1).
 *
 * GA: concurrent callers are queued on the in-flight handshake promise
 * instead of returning a stale token. The old `if (isHandshaking) return
 * oldToken` pattern raced — a second caller during the first handshake got
 * an empty/old token and could fail bookmark auth.
 */
export function initDeviceHandshake(): Promise<{ deviceId: string; token: string }> {
  if (handshakingPromise) return handshakingPromise;

  handshakingPromise = (async () => {
    const existingToken = getDeviceToken();
    const existingId = getDeviceId();

    try {
      const res = await fetch('/api/auth/device-handshake', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(existingToken ? { Authorization: `Bearer ${existingToken}` } : {}),
        },
        body: JSON.stringify({
          deviceToken: existingToken,
          deviceId: existingId !== 'anonymous_client' ? existingId : undefined,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        if (data.token && data.deviceId) {
          cachedToken = data.token;
          cachedDeviceId = data.deviceId;
          localStorage.setItem(STORAGE_KEY_TOKEN, data.token);
          localStorage.setItem(STORAGE_KEY_DEVICE_ID, data.deviceId);
          return { deviceId: data.deviceId, token: data.token };
        }
      }
    } catch (err) {
      console.warn('[Telemetry] Device handshake offline fallback:', err);
    }

    return { deviceId: getDeviceId(), token: getDeviceToken() || '' };
  })();

  // Clear the in-flight promise once settled so the next caller starts fresh
  // (e.g. after an offline period).
  handshakingPromise.finally(() => {
    handshakingPromise = null;
  });

  return handshakingPromise;
}

export function getOrCreateUserSession(): UserSession {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_USER);
    if (raw) {
      return JSON.parse(raw);
    }
  } catch {
    // fallback
  }

  const pseudonyms = [
    'Curator_Alexandria_108',
    'Curator_Syracuse_412',
    'Curator_Persepolis_204',
    'Curator_Nineveh_703',
    'Curator_Antikythera_088',
    'Curator_Babylon_519',
    'Curator_Cordoba_331',
    'Curator_Vostok_920',
  ];
  const chosen = pseudonyms[Math.floor(Math.random() * pseudonyms.length)];

  const newSession: UserSession = {
    pseudonym: chosen,
    savedCards: [],
    branchedTopics: [],
    cardsViewed: 0,
    totalDwellSeconds: 0,
    citationClicks: 0,
    wikiClicks: 0,
  };

  try {
    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(newSession));
  } catch {
    // ignore
  }

  return newSession;
}

export function saveUserSession(session: UserSession): void {
  try {
    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(session));
  } catch {
    // ignore
  }
}

export interface ClientQueuedEvent {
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
    | 'MORE_LIKE_THIS'
    | 'LESS_LIKE_THIS'
    | 'FEEDBACK_CLEAR'
    | 'DISLIKE_REASON'
    | 'SHARE'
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
    // V1 funnel telemetry (docs/v2/phase_3)
    | 'HOOK_VIEWED_3S'
    | 'DECK_OPENED'
    | 'RELATED_TOPIC_CLICK';
  dwellMs?: number;
  metadata?: Record<string, any>;
  timestamp?: string;
  // Whether this session was opened from a shared `?t=` link (V1 share
  // landing loop metric — docs/v2/phase_3 task 4).
  refShare?: boolean;
  /** Internal: flush retry counter. Events dropped after MAX_RETRIES. */
  _retries?: number;
}

// V1 share-landing loop metric (docs/v2/phase_3 task 4): set once when the
// app opens from a `/?t=<cardId>` link; every event from this session is
// tagged so the server can measure share → 3+ topic read-through.
let sessionFromShare = false;
export function markSessionFromShare(): void {
  sessionFromShare = true;
}

// Client-Side Telemetry Queue with automatic periodic batching
//
// Hard cap on pending events. Without it a flaky/slow network turned the
// retry path ("re-queue on error") into unbounded growth: every failed flush
// put the whole batch back, and the 15s timer kept enqueueing on top of it,
// so the array — and the JSON.stringify of an ever-larger payload on the main
// thread — grew until the tab was killed.
const MAX_QUEUED_EVENTS = 200;

class TelemetryClientQueue {
  private queue: ClientQueuedEvent[] = [];
  private flushTimer: any = null;
  private flushing = false;

  constructor() {
    // Periodically flush events to the backend buffer
    if (typeof window !== 'undefined') {
      this.flushTimer = setInterval(() => this.flush(), 15000);
      // GA: use sendBeacon on unload so the flush actually completes — a
      // regular fetch during beforeunload is often killed by the browser.
      window.addEventListener('beforeunload', () => this.flushOnUnload());
    }
  }

  /**
   * GA: best-effort flush during unload using navigator.sendBeacon, which
   * the browser guarantees to deliver even as the page tears down. Falls
   * back to a fire-and-forget fetch when sendBeacon is unavailable.
   */
  private flushOnUnload(): void {
    if (this.queue.length === 0 || this.flushing) return;
    const batch = this.queue.splice(0, this.queue.length);
    const token = getDeviceToken();
    const body = JSON.stringify({ events: batch });
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        const blob = new Blob([body], { type: 'application/json' });
        navigator.sendBeacon('/api/telemetry/batch', blob);
        return;
      }
    } catch {
      // fall through to fetch
    }
    // Fallback: fire-and-forget (may not complete, but better than nothing).
    void fetch('/api/telemetry/batch', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body,
      keepalive: true,
    }).catch(() => {});
  }

  private enqueue(event: Omit<ClientQueuedEvent, 'deviceId'>) {
    const deviceId = getDeviceId();
    this.queue.push({
      ...event,
      deviceId,
      timestamp: new Date().toISOString(),
      ...(sessionFromShare ? { refShare: true } : {}),
    });

    // Oldest events are dropped first: bound memory, never the feed itself.
    if (this.queue.length > MAX_QUEUED_EVENTS) {
      this.queue.splice(0, this.queue.length - MAX_QUEUED_EVENTS);
    }

    if (this.queue.length >= 20) {
      this.flush();
    }
  }

  recordImpression(cardId: string, topicId?: string, visibleMs?: number) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'IMPRESSION',
      ...(typeof visibleMs === 'number'
        ? { dwellMs: visibleMs, metadata: { visibleMs } }
        : {}),
    });
  }

  recordSwipe(cardId: string, topicId?: string) {
    this.enqueue({ cardId, topicId, eventType: 'SWIPE' });
  }

  // V1 funnel (docs/v2/phase_3 task 4): the hook slide was held for >= 3s —
  // the first funnel conversion after impression.
  recordHookViewed3s(cardId: string, topicId?: string) {
    this.enqueue({ cardId, topicId, eventType: 'HOOK_VIEWED_3S' });
  }

  // V1 funnel: the deck opened (first advance past the hook slide).
  recordDeckOpened(
    cardId: string,
    topicId?: string,
    extra?: { pool?: string; isResurfaced?: boolean; isFirstVisit?: boolean; isFirstTopic?: boolean }
  ) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'DECK_OPENED',
      metadata: extra ? { ...extra } : undefined,
    });
  }

  // V1 funnel: related-topic trail click (a destination/depth signal).
  recordRelatedTopicClick(cardId: string, topicId?: string, extra?: { relatedTitle?: string; relatedId?: string }) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'RELATED_TOPIC_CLICK',
      metadata: extra ? { ...extra } : undefined,
    });
  }

  recordDwellTime(cardId: string, seconds: number, topicId?: string) {
    const capped = Math.min(Math.max(seconds, 0.1), 30.0);
    this.enqueue({
      cardId,
      topicId,
      eventType: 'DWELL',
      dwellMs: Math.round(capped * 1000),
    });
  }

  recordDeepDive(cardId: string, topicId?: string) {
    this.enqueue({ cardId, topicId, eventType: 'DEEP_DIVE_EXPAND' });
  }

  recordCitationClick(cardId: string, topicId?: string) {
    this.enqueue({ cardId, topicId, eventType: 'CITATION_CLICK' });
  }

  recordWikiClick(cardId: string, topicId?: string) {
    this.enqueue({ cardId, topicId, eventType: 'WIKI_CLICK' });
  }

  recordSourceClick(cardId: string, topicId?: string) {
    this.enqueue({ cardId, topicId, eventType: 'SOURCE_CLICK' });
  }

  recordTopicSave(cardId: string, topicId?: string) {
    this.enqueue({ cardId, topicId, eventType: 'TOPIC_SAVE' });
  }

  recordTopicView(
    cardId: string,
    topicId?: string,
    extra?: {
      pool?: string;
      isResurfaced?: boolean;
      ttfcMs?: number;
      isFirstVisit?: boolean;
      isFirstTopic?: boolean;
    }
  ) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'TOPIC_VIEW',
      metadata: extra ? { ...extra } : undefined,
    });
  }

  recordCardView(cardId: string, topicId?: string, cardIndex?: number) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'CARD_VIEW',
      metadata: cardIndex !== undefined ? { cardIndex } : undefined,
    });
  }

  recordTopicComplete(
    cardId: string,
    topicId?: string,
    extra?: { pool?: string; isResurfaced?: boolean }
  ) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'TOPIC_COMPLETE',
      metadata: extra ? { ...extra } : undefined,
    });
  }

  recordShare(cardId: string, topicId?: string, channel?: 'url' | 'image') {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'SHARE',
      metadata: channel ? { channel } : undefined,
    });
  }

  recordFeedReasonShown(
    cardId: string,
    topicId: string | undefined,
    reason: string,
    surface: 'hook' | 'up_next'
  ) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'FEED_REASON_SHOWN',
      metadata: { reason, surface },
    });
  }

  recordFeedReasonClicked(
    cardId: string,
    topicId: string | undefined,
    reason: string,
    surface: 'hook' | 'up_next'
  ) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'FEED_REASON_CLICKED',
      metadata: { reason, surface },
    });
  }

  recordOnboardingCompleted(method: 'button' | 'swipe') {
    this.enqueue({
      eventType: 'ONBOARDING_COMPLETED',
      metadata: { method },
    });
  }

  recordIntroShown() {
    this.enqueue({ eventType: 'INTRO_SHOWN' });
  }

  recordIntroDismissed(method: 'button' | 'swipe') {
    this.enqueue({
      eventType: 'INTRO_DISMISSED',
      metadata: { method },
    });
  }

  recordHelpOpened(trigger: 'swipe' | 'keyboard' | 'a11y') {
    this.enqueue({
      eventType: 'HELP_OPENED',
      metadata: { trigger },
    });
  }

  recordTipShown(tipId: string) {
    this.enqueue({
      eventType: 'TIP_SHOWN',
      metadata: { tipId },
    });
  }

  recordTipDismissed(tipId: string) {
    this.enqueue({
      eventType: 'TIP_DISMISSED',
      metadata: { tipId },
    });
  }

  recordGestureUsed(
    gesture: 'up' | 'down' | 'left' | 'button' | 'right_help',
    cardId?: string,
    topicId?: string
  ) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'GESTURE_USED',
      metadata: { gesture },
    });
  }

  recordGestureError(
    direction: 'up' | 'down' | 'left' | 'right',
    cardId?: string,
    topicId?: string
  ) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'GESTURE_ERROR',
      metadata: { direction },
    });
  }

  /**
   * Go Deeper open (docs/riffle-improvements.md §3): the first horizontal
   * swipe into the fact track — the deep dive begins.
   */
  recordGoDeeperOpen(
    cardId: string,
    topicId?: string,
    extra?: { pool?: string; isResurfaced?: boolean }
  ) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'GO_DEEPER_OPEN',
      metadata: extra ? { ...extra } : undefined,
    });
  }

  /**
   * Go Deeper complete (docs/riffle-improvements.md §3): the user reached
   * the takeaways card. `depth` is the furthest slide index reached
   * (0 = hook, so depth equals the number of fact slides traversed).
   */
  recordGoDeeperComplete(cardId: string, topicId: string | undefined, depth: number) {
    this.enqueue({ cardId, topicId, eventType: 'GO_DEEPER_COMPLETE', metadata: { depth } });
  }

  /**
   * Explicit feedback (docs/riffle-improvements.md §2): thumbs up =
   * "more like this", thumbs down = "less like this". A deliberate, high-weight
   * quality signal that also drives personalization. `helpful` is true for a
   * thumbs-up, false for a thumbs-down.
   */
  recordFeedback(
    cardId: string,
    topicId: string | undefined,
    helpful: boolean,
    extra?: {
      pool?: string;
      isResurfaced?: boolean;
      score?: number;
      focusTag?: string;
      labelSource?: string;
      sourceLabel?: string;
      qualityVersion?: number;
      cardType?: string;
    }
  ) {
    this.enqueue({
      cardId,
      topicId,
      eventType: helpful ? 'MORE_LIKE_THIS' : 'LESS_LIKE_THIS',
      metadata: extra ? { ...extra } : undefined,
    });
  }

  recordDislikeReason(
    cardId: string,
    topicId: string | undefined,
    reason: 'not_for_me' | 'low_quality'
  ) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'DISLIKE_REASON',
      metadata: { reason },
    });
  }

  clearFeedback(cardId: string, topicId?: string) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'FEEDBACK_CLEAR',
    });
  }

  async flush(): Promise<void> {
    if (this.queue.length === 0 || this.flushing) return;
    this.flushing = true;
    const batch = this.queue.splice(0, this.queue.length);

    try {
      const token = getDeviceToken();
      await fetch('/api/telemetry/batch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ events: batch }),
      });
      // Success — events are sent, don't re-queue.
    } catch {
      // GA: only re-queue events that haven't exceeded the retry limit.
      // The old code re-queued the entire batch unconditionally, which
      // caused duplicate events on partial success and an ever-growing
      // queue on persistent failure. Each event carries a _retries counter.
      const MAX_RETRIES = 5;
      const requeue: ClientQueuedEvent[] = [];
      for (const ev of batch) {
        const retries = (ev._retries ?? 0) + 1;
        if (retries > MAX_RETRIES) {
          // Drop — log to console so it's visible in dev.
          console.warn('[Telemetry] Dropping event after max retries:', ev.eventType);
        } else {
          requeue.push({ ...ev, _retries: retries });
        }
      }
      this.queue = [...requeue, ...this.queue];
      if (this.queue.length > MAX_QUEUED_EVENTS) {
        this.queue.splice(0, this.queue.length - MAX_QUEUED_EVENTS);
      }
    } finally {
      this.flushing = false;
    }
  }

  calculateAttentionVelocity(card: FeedCard): number {
    const dwell = card.dwellTimeSeconds || 1.8;
    const impressions = Math.max(card.globalDailyReaders ? Math.floor(card.globalDailyReaders / 1000) : 10, 10);
    const wikiClicks = card.wikipediaClicks || 0;
    const citationClicks = card.citationClicks || 0;

    const wikiCtrPercent = (wikiClicks / (impressions * 100)) * 100;
    const citationCtrPercent = (citationClicks / (impressions * 100)) * 100;

    const normalizedWikiCtr = Math.min(wikiCtrPercent / 10, 1.5);
    const normalizedCitationCtr = Math.min(citationCtrPercent / 10, 1.5);

    const score = dwell * 1.5 + normalizedWikiCtr * 1.0 + normalizedCitationCtr * 1.5;
    return Number(score.toFixed(2));
  }
}

export const telemetryQueue = new TelemetryClientQueue();
