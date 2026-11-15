import { FeedCard, UserSession } from '../types';

const STORAGE_KEY_USER = 'riffle_user_session';
const STORAGE_KEY_TOKEN = 'riffle_device_jwt';
const STORAGE_KEY_DEVICE_ID = 'riffle_device_id';

let cachedToken: string | null = null;
let cachedDeviceId: string | null = null;
let isHandshaking = false;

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
 * Initializes anonymous device JWT handshake with backend (PRD § 2 & § 3.1)
 */
export async function initDeviceHandshake(): Promise<{ deviceId: string; token: string }> {
  if (isHandshaking) {
    return { deviceId: getDeviceId(), token: getDeviceToken() || '' };
  }

  isHandshaking = true;
  try {
    const existingToken = getDeviceToken();
    const existingId = getDeviceId();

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
  } finally {
    isHandshaking = false;
  }

  return { deviceId: getDeviceId(), token: getDeviceToken() || '' };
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
    | 'SHARE'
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
  timestamp?: string;
}

// Client-Side Telemetry Queue with automatic periodic batching
class TelemetryClientQueue {
  private queue: ClientQueuedEvent[] = [];
  private flushTimer: any = null;
  /** cardId → feed pool (W3.1 pool-attributed outcomes). */
  private cardPools: Record<string, string> = {};

  constructor() {
    // Periodically flush events to the backend buffer
    if (typeof window !== 'undefined') {
      this.flushTimer = setInterval(() => this.flush(), 15000);
      window.addEventListener('beforeunload', () => this.flush());
    }
  }

  private enqueue(event: Omit<ClientQueuedEvent, 'deviceId'>) {
    const deviceId = getDeviceId();
    // W3.1: attach the card's feed pool (five-pool engine, W2.2) so the
    // dashboard can compare completion / thumbs-down / skip rates by pool.
    const pool = event.cardId ? this.cardPools[event.cardId] : undefined;
    this.queue.push({
      ...event,
      deviceId,
      timestamp: new Date().toISOString(),
      metadata: pool ? { pool, ...event.metadata } : event.metadata,
    });

    if (this.queue.length >= 20) {
      this.flush();
    }
  }

  /**
   * Register cardId → pool for the current feed batch (W3.1). Called by App
   * whenever feed cards load; card-scoped events then carry `metadata.pool`.
   */
  registerCardPools(entries: Array<{ id: string; pool?: string }>): void {
    for (const e of entries) {
      if (e.id && e.pool) this.cardPools[e.id] = e.pool;
    }
  }

  recordImpression(cardId: string, topicId?: string) {
    this.enqueue({ cardId, topicId, eventType: 'IMPRESSION' });
  }

  /**
   * Meaningful impression (docs/feed-improvements.md §4.1): the hook card was
   * visible for at least the configured minimum (default 1s). Feeds the
   * dislike-rate denominator; fast flicks never send this.
   */
  recordMeaningfulImpression(cardId: string, topicId?: string) {
    this.enqueue({ cardId, topicId, eventType: 'MEANINGFUL_IMPRESSION' });
  }

  recordSwipe(cardId: string, topicId?: string) {
    this.enqueue({ cardId, topicId, eventType: 'SWIPE' });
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

  recordTopicSkip(cardId: string, topicId?: string) {
    this.enqueue({ cardId, topicId, eventType: 'TOPIC_SKIP' });
  }

  recordTopicView(cardId: string, topicId?: string) {
    this.enqueue({ cardId, topicId, eventType: 'TOPIC_VIEW' });
  }

  recordCardView(cardId: string, topicId?: string, cardIndex?: number) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'CARD_VIEW',
      metadata: cardIndex !== undefined ? { cardIndex } : undefined,
    });
  }

  recordTopicComplete(cardId: string, topicId?: string) {
    this.enqueue({ cardId, topicId, eventType: 'TOPIC_COMPLETE' });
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

  /** Intro dismissed (docs/feed-improvements.md §6): CTA tap or swipe past. */
  recordIntroDismissed(method: 'button' | 'swipe') {
    this.enqueue({
      eventType: 'INTRO_DISMISSED',
      metadata: { method },
    });
  }

  /** A contextual tip was shown (docs/feed-improvements.md §6). */
  recordTipShown(tipId: string, metadata?: Record<string, any>) {
    this.enqueue({
      eventType: 'TIP_SHOWN',
      metadata: { tipId, ...metadata },
    });
  }

  /** A contextual tip was dismissed (dismissal is permanent for that tip). */
  recordTipDismissed(tipId: string, metadata?: Record<string, any>) {
    this.enqueue({
      eventType: 'TIP_DISMISSED',
      metadata: { tipId, ...metadata },
    });
  }

  /** Help gesture used (docs/feed-improvements.md §7): swipe-right on Slide 0. */
  recordHelpGestureUsed(cardId?: string, topicId?: string) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'HELP_GESTURE_USED',
    });
  }

  recordGestureUsed(
    gesture: 'up' | 'down' | 'left' | 'button',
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
  recordGoDeeperOpen(cardId: string, topicId?: string) {
    this.enqueue({ cardId, topicId, eventType: 'GO_DEEPER_OPEN' });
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
  recordFeedback(cardId: string, topicId: string | undefined, helpful: boolean) {
    this.enqueue({
      cardId,
      topicId,
      eventType: helpful ? 'MORE_LIKE_THIS' : 'LESS_LIKE_THIS',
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
    if (this.queue.length === 0) return;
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
    } catch {
      // Re-queue on network error
      this.queue = [...batch, ...this.queue];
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
