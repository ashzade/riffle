import { FeedCard, UserSession } from '../types';
import { gaTrack } from './gaService';

const STORAGE_KEY_USER = 'riffle_user_session';
const STORAGE_KEY_TOKEN = 'riffle_device_jwt';
const STORAGE_KEY_DEVICE_ID = 'riffle_device_id';

let cachedToken: string | null = null;
let cachedDeviceId: string | null = null;
// GA: a single shared in-flight handshake promise so concurrent callers
// (bookmarks, telemetry, first paint) all await the SAME network round-trip
// and every one of them ends up with a real token, instead of the old
// boolean flag that returned an empty token to racing callers.
let handshakePromise: Promise<{ deviceId: string; token: string }> | null = null;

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
  if (handshakePromise) return handshakePromise;

  handshakePromise = (async () => {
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
    }

    return { deviceId: getDeviceId(), token: getDeviceToken() || '' };
  })();

  try {
    return await handshakePromise;
  } finally {
    handshakePromise = null;
  }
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

/** Telemetry source for the topic-selection events (ADR-0013 D-g). e12s05
 *  reuses TOPICS_SAVED with the other sources. */
export type TopicTelemetrySource = 'onboarding' | 'editor' | 'chrome';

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
    // e12s04 topic selection onboarding (ADR-0013 §5.9)
    | 'TOPIC_PICKER_SHOWN'
    | 'TOPICS_SAVED'
    // e12s05 end-of-picks (ADR-0013 §5.7): the exhaustion surface was shown.
    | 'FEED_EXHAUSTED_SHOWN'
    // V1 funnel telemetry (docs/v2/phase_3)
    | 'HOOK_VIEWED_3S'
    | 'DECK_OPENED'
    | 'RELATED_TOPIC_CLICK'
    | 'MEDIA_LOAD_FAILED'
    | 'MISSING_MEDIA_IMPRESSION';
  dwellMs?: number;
  metadata?: Record<string, any>;
  timestamp?: string;
  // Whether this session was opened from a shared `?t=` link (V1 share
  // landing loop metric — docs/v2/phase_3 task 4).
  refShare?: boolean;
}

/**
 * How the reader moved past the hook slide (e02s02). Only a deliberate act
 * counts as opening the deck: the next-arrow button, the media-report advance
 * and a programmatic restore move the carousel *for* the reader instead of
 * being a depth choice *by* them. Decision (ii), 2026-11-25.
 *
 * Revised 2026-12-05 (e07s03): 'keyboard' joins and counts — a keypress the
 * reader initiated is a deliberate act, the same class as a swipe, and the
 * 2026-11-25 exclusion rationale does not apply to it. Counting it makes
 * keyboard-versus-pointer deck-open rates comparable (ADR-0001 obligation 9).
 * DCR consequence: DCR rises when keyboard parity ships — attributable to the
 * modality becoming countable, not to a behavior change.
 */
export type DeckOpenTrigger = 'swipe' | 'button' | 'report' | 'restore' | 'keyboard';

export function shouldRecordDeckOpen(trigger: DeckOpenTrigger): boolean {
  return trigger === 'swipe' || trigger === 'keyboard';
}

/**
 * e07s03: names the deck-open trigger for a footer-next advance given its
 * origin. FeedContainer's keyboard dispatch passes 'keyboard' through the nav
 * map; every other caller (pointer footer taps — which hand the handler a
 * React event — or nothing) keeps 'button', the 2026-11-25 meaning.
 * DCR consequence: keyboard advances now count, so DCR rises once parity
 * ships — the rise is the modality becoming countable, not a behavior change,
 * and the first post-ship measurement is the baseline.
 */
export function deckOpenTriggerForAdvance(origin?: 'keyboard'): DeckOpenTrigger {
  return origin === 'keyboard' ? 'keyboard' : 'button';
}

/** story: e02s01 — input for the footer tap that is the moment DCR measures. */
export interface DepthConversionInput {
  cardId: string;
  topicId?: string;
  pool?: string;
  isResurfaced?: boolean;
}

/** Input for the deck-open funnel stage (e02s02). */
export interface DeckOpenInput extends DepthConversionInput {
  isFirstVisit?: boolean;
  isFirstTopic?: boolean;
}

/** Drop undefined keys so a payload never carries `{ pool: undefined }`. */
function definedFields(fields: Record<string, unknown>): Record<string, unknown> | undefined {
  const kept = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/**
 * The exact payload the footer CTA puts on the wire for a depth conversion.
 *
 * A pure function so tests/diveDeeperDcr.test.ts can hand it to the real server
 * intake. The client's event name and the server's switch statement are a
 * contract, and until e02s02 nothing in the suite crossed it — which is how
 * DECK_OPENED ended up inside the north-star numerator.
 */
export function buildDepthConversionEvent(input: DepthConversionInput): Omit<ClientQueuedEvent, 'deviceId'> {
  return {
    cardId: input.cardId,
    topicId: input.topicId,
    eventType: 'GO_DEEPER_OPEN',
    metadata: definedFields({ pool: input.pool, isResurfaced: input.isResurfaced }),
  };
}

/** story: e02s02 — the deck-open stage payload: measured, never credited as depth. */
export function buildDeckOpenEvent(input: DeckOpenInput): Omit<ClientQueuedEvent, 'deviceId'> {
  return {
    cardId: input.cardId,
    topicId: input.topicId,
    eventType: 'DECK_OPENED',
    metadata: definedFields({
      pool: input.pool,
      isResurfaced: input.isResurfaced,
      isFirstVisit: input.isFirstVisit,
      isFirstTopic: input.isFirstTopic,
    }),
  };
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
      // GA: a normal fetch in beforeunload is often cancelled by the browser.
      // Use the pagehide event + sendBeacon so the last batch survives nav.
      window.addEventListener('pagehide', () => this.flushOnUnload());
      window.addEventListener('beforeunload', () => this.flushOnUnload());
    }
  }

  /**
   * GA: unload-safe flush. `navigator.sendBeacon` posts the queued events with
   * the keep-alive guarantee the browser honours during page teardown, then
   * clears the queue (the server is idempotent / append-only for telemetry).
   */
  private flushOnUnload(): void {
    if (this.queue.length === 0) return;
    if (this.flushing) return;
    try {
      const token = getDeviceToken();
      const body = JSON.stringify({ events: this.queue });
      // sendBeacon can't set Authorization headers; the token rides as a
      // query param for the unload path only (the server also accepts the
      // device id from the event payloads).
      const url = token
        ? `/api/telemetry/batch?token=${encodeURIComponent(token)}`
        : '/api/telemetry/batch';
      const sent =
        typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function'
          ? navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }))
          : false;
      if (sent) {
        this.queue = [];
      }
    } catch {
      // Leave the queue intact; the next periodic flush will retry.
    }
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

  // V1 funnel: the deck opened — the first swipe past the hook slide. It is a
  // funnel stage, not a depth conversion (e02s02).
  recordDeckOpened(input: DeckOpenInput) {
    this.enqueue(buildDeckOpenEvent(input));
  }

  // V1 funnel: related-topic trail click (a destination/depth signal).
  recordRelatedTopicClick(cardId: string, topicId?: string, extra?: { relatedTitle?: string; relatedId?: string }) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'RELATED_TOPIC_CLICK',
      metadata: extra ? { ...extra } : undefined,
    });
    // ADR-0014: GA4 mirror. relatedTitle is free text — first-party only.
    gaTrack('deep_dive', { card_id: cardId, topic_id: topicId, gesture: 'related_click' });
  }

  /** Per-view broken media failure telemetry (image or video). */
  recordMediaLoadFailed(
    cardId: string,
    topicId: string | undefined,
    mediaKind: 'image' | 'video',
    reason?: string
  ) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'MEDIA_LOAD_FAILED',
      metadata: { mediaKind, ...(reason ? { reason } : {}) },
    });
  }

  /** Per-view missing/text-dominant hook impression telemetry. */
  recordMissingMediaImpression(cardId: string, topicId?: string, slideIndex = 0) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'MISSING_MEDIA_IMPRESSION',
      metadata: { slideIndex },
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
    gaTrack('deep_dive', { card_id: cardId, topic_id: topicId, gesture: 'expand' });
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
    gaTrack('topic_view', { card_id: cardId, topic_id: topicId });
  }

  recordCardView(cardId: string, topicId?: string, cardIndex?: number) {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'CARD_VIEW',
      metadata: cardIndex !== undefined ? { cardIndex } : undefined,
    });
    gaTrack('card_view', { card_id: cardId, topic_id: topicId });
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
    gaTrack('topic_complete', { card_id: cardId, topic_id: topicId });
  }

  recordShare(cardId: string, topicId?: string, channel?: 'url' | 'image') {
    this.enqueue({
      cardId,
      topicId,
      eventType: 'SHARE',
      metadata: channel ? { channel } : undefined,
    });
    gaTrack('share', { card_id: cardId, topic_id: topicId, channel });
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

  recordTopicPickerShown(source: TopicTelemetrySource) {
    this.enqueue({
      eventType: 'TOPIC_PICKER_SHOWN',
      metadata: { source },
    });
  }

  recordTopicsSaved(payload: {
    groupCount: number;
    refinedGroupCount: number;
    subtopicPickCount: number;
    source: TopicTelemetrySource;
  }) {
    this.enqueue({
      eventType: 'TOPICS_SAVED',
      metadata: { ...payload },
    });
  }

  /** e12s05 (ADR-0013 §5.7): the end-of-picks exhaustion surface was shown.
   *  `groupsWithCards` = how many quick-add broadening chips the reader was
   *  offered (0 = only the broaden / show-everything exits remain). */
  recordFeedExhaustedShown(payload: { groupsWithCards: number }) {
    this.enqueue({
      eventType: 'FEED_EXHAUSTED_SHOWN',
      metadata: { ...payload },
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
   * The depth conversion the north-star DCR measures (e02s01): the reader tapped
   * "Dive deeper" on the takeaways card and a chapter actually arrived. This used
   * to fire on the first carousel swipe, which is why deck open looked like depth.
   * Server side, telemetryQueue counts it into depthConvertedSessions.
   */
  recordGoDeeperOpen(input: DepthConversionInput) {
    this.enqueue(buildDepthConversionEvent(input));
    gaTrack('deep_dive', { card_id: input.cardId, topic_id: input.topicId, gesture: 'go_deeper_open' });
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
    } catch {
      // Re-queue on network error — bounded, oldest dropped.
      this.queue = [...batch, ...this.queue];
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
