/**
 * telemetryService: device-id/token reads, handshake (success/fallback/
 * shared-promise), user-session create/persist, pure event builders, and the
 * TelemetryClientQueue (payload shapes, refShare tagging, flush success +
 * network re-queue, attention velocity) with stubbed localStorage/fetch.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getDeviceId,
  getDeviceToken,
  initDeviceHandshake,
  getOrCreateUserSession,
  saveUserSession,
  shouldRecordDeckOpen,
  deckOpenTriggerForAdvance,
  buildDepthConversionEvent,
  buildDeckOpenEvent,
  markSessionFromShare,
  telemetryQueue,
} from '../src/services/telemetryService.js';
import type { FeedCard } from '../src/types';

const origLocalStorage = (globalThis as Record<string, unknown>).localStorage;
const origFetch = globalThis.fetch;

function installStorage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed));
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
  return map;
}

function restoreGlobals() {
  if (origLocalStorage === undefined) delete (globalThis as Record<string, unknown>).localStorage;
  else (globalThis as Record<string, unknown>).localStorage = origLocalStorage;
  globalThis.fetch = origFetch;
}

test.afterEach(() => restoreGlobals());

test('getDeviceId/getDeviceToken: stored values win (module cache set on first read)', () => {
  installStorage({ riffle_device_id: 'dev-1', riffle_device_jwt: 'tok-1' });
  assert.equal(getDeviceId(), 'dev-1');
  assert.equal(getDeviceToken(), 'tok-1');
  // Cached after first read — later storage changes do not displace it.
  installStorage();
  assert.equal(getDeviceId(), 'dev-1');
});

test('getDeviceId: cached value wins even when localStorage throws', () => {
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: () => {
      throw new Error('denied');
    },
  };
  assert.equal(getDeviceId(), 'dev-1');
  assert.equal(getDeviceToken(), 'tok-1');
});

test('handshake success: caches + persists token/deviceId, returns them', async () => {
  const map = installStorage();
  const calls: unknown[] = [];
  globalThis.fetch = (async (url: unknown, init?: Record<string, unknown>) => {
    calls.push({ url, init });
    return { ok: true, json: async () => ({ token: 'jwt-9', deviceId: 'dev-9' }) };
  }) as typeof fetch;

  assert.deepEqual(await initDeviceHandshake(), { deviceId: 'dev-9', token: 'jwt-9' });
  assert.equal(map.get('riffle_device_jwt'), 'jwt-9');
  assert.equal(map.get('riffle_device_id'), 'dev-9');
  assert.equal(calls.length, 1);
});

test('handshake: non-ok / bad payload / network error fall back to stored values', async () => {
  // The success test above cached dev-9/jwt-9 in the module; the fallback
  // path returns exactly those cached values.
  globalThis.fetch = (async () => ({ ok: false, json: async () => ({}) })) as unknown as typeof fetch;
  assert.deepEqual(await initDeviceHandshake(), { deviceId: 'dev-9', token: 'jwt-9' });

  globalThis.fetch = (async () => {
    throw new Error('offline');
  }) as typeof fetch;
  assert.deepEqual(await initDeviceHandshake(), { deviceId: 'dev-9', token: 'jwt-9' });
});

test('session: creates + persists a fresh session, reuses stored one, save round-trips', () => {
  installStorage();
  const fresh = getOrCreateUserSession();
  assert.equal(fresh.cardsViewed, 0);
  assert.ok(fresh.pseudonym.startsWith('Curator_'));
  const again = getOrCreateUserSession();
  assert.equal(again.pseudonym, fresh.pseudonym);

  saveUserSession({ ...fresh, cardsViewed: 7 });
  assert.equal(getOrCreateUserSession().cardsViewed, 7);

  installStorage({ riffle_user_session: '{not json' });
  assert.equal(getOrCreateUserSession().cardsViewed, 0);
});

test('deck-open helpers: only swipe/keyboard count; advance names keyboard', () => {
  assert.equal(shouldRecordDeckOpen('swipe'), true);
  assert.equal(shouldRecordDeckOpen('keyboard'), true);
  assert.equal(shouldRecordDeckOpen('button'), false);
  assert.equal(shouldRecordDeckOpen('report'), false);
  assert.equal(shouldRecordDeckOpen('restore'), false);
  assert.equal(deckOpenTriggerForAdvance('keyboard'), 'keyboard');
  assert.equal(deckOpenTriggerForAdvance(), 'button');
  assert.equal(deckOpenTriggerForAdvance(undefined), 'button');
});

test('builders: undefined fields are dropped, metadata omitted when empty', () => {
  assert.deepEqual(buildDepthConversionEvent({ cardId: 'c1' }), {
    cardId: 'c1',
    topicId: undefined,
    eventType: 'GO_DEEPER_OPEN',
    metadata: undefined,
  });
  assert.deepEqual(buildDepthConversionEvent({ cardId: 'c1', topicId: 't1', pool: 'deep' }), {
    cardId: 'c1',
    topicId: 't1',
    eventType: 'GO_DEEPER_OPEN',
    metadata: { pool: 'deep' },
  });
  assert.equal(buildDeckOpenEvent({ cardId: 'c1', isFirstVisit: true }).eventType, 'DECK_OPENED');
  assert.deepEqual(buildDeckOpenEvent({ cardId: 'c1', isFirstTopic: true }).metadata, {
    isFirstTopic: true,
  });
});

async function flushCapture(): Promise<{ calls: Array<{ url: unknown; body: string }>; restore: () => void }> {
  const calls: Array<{ url: unknown; body: string }> = [];
  globalThis.fetch = (async (url: unknown, init?: Record<string, unknown>) => {
    calls.push({ url, body: String(init?.body ?? '') });
    return { ok: true };
  }) as typeof fetch;
  await telemetryQueue.flush();
  return { calls, restore: () => (globalThis.fetch = origFetch) };
}

test('queue: record* methods enqueue shaped events with deviceId + timestamp', async () => {
  // Module-level device-id cache (set by the handshake tests) wins over storage.
  installStorage({ riffle_device_id: 'dev-q' });
  telemetryQueue.recordImpression('c1', 't1', 250);
  telemetryQueue.recordSwipe('c1', 't1');
  telemetryQueue.recordDwellTime('c1', 99); // capped at 30s
  telemetryQueue.recordDwellTime('c1', -5); // floored at 0.1s
  telemetryQueue.recordFeedback('c1', 't1', false);
  telemetryQueue.recordMissingMediaImpression('c1');
  telemetryQueue.recordFeedExhaustedShown({ groupsWithCards: 0 });
  const { calls } = await flushCapture();
  assert.equal(calls.length, 1);
  const events = JSON.parse(calls[0]!.body).events;
  assert.deepEqual(
    events.map((e: { eventType: string }) => e.eventType),
    ['IMPRESSION', 'SWIPE', 'DWELL', 'DWELL', 'LESS_LIKE_THIS', 'MISSING_MEDIA_IMPRESSION', 'FEED_EXHAUSTED_SHOWN']
  );
  assert.equal(events[0].deviceId, 'dev-9');
  assert.equal(events[0].metadata.visibleMs, 250);
  assert.equal(events[2].dwellMs, 30000);
  assert.equal(events[3].dwellMs, 100);
  assert.ok(events.every((e: { timestamp?: string }) => typeof e.timestamp === 'string'));
});

test('queue: flush on empty queue sends nothing; network error re-queues batch', async () => {
  installStorage();
  await telemetryQueue.flush();
  globalThis.fetch = (async () => {
    throw new Error('offline');
  }) as typeof fetch;
  telemetryQueue.recordSwipe('requeue-1');
  await telemetryQueue.flush(); // fails → re-queued
  const { calls } = await flushCapture(); // second attempt succeeds
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0]!.body).events[0].cardId, 'requeue-1');
});

test('queue: events after markSessionFromShare carry refShare', async () => {
  installStorage();
  markSessionFromShare();
  telemetryQueue.recordSwipe('share-1');
  const { calls } = await flushCapture();
  assert.equal(JSON.parse(calls[0]!.body).events[0].refShare, true);
});

test('queue: go-deeper + deck-open builders ride through record*', async () => {
  installStorage();
  telemetryQueue.recordGoDeeperOpen({ cardId: 'gd1', pool: 'deep' });
  telemetryQueue.recordDeckOpened({ cardId: 'do1', isFirstVisit: true });
  const { calls } = await flushCapture();
  const [a, b] = JSON.parse(calls[0]!.body).events;
  assert.equal(a.eventType, 'GO_DEEPER_OPEN');
  assert.deepEqual(a.metadata, { pool: 'deep' });
  assert.equal(b.eventType, 'DECK_OPENED');
  assert.deepEqual(b.metadata, { isFirstVisit: true });
});

test('queue: every record* method enqueues its event type', async () => {
  installStorage();
  telemetryQueue.recordHookViewed3s('c', 't');
  telemetryQueue.recordRelatedTopicClick('c', 't', { relatedTitle: 'X', relatedId: 'r1' });
  telemetryQueue.recordMediaLoadFailed('c', 't', 'video', 'timeout');
  telemetryQueue.recordDeepDive('c', 't');
  telemetryQueue.recordCitationClick('c', 't');
  telemetryQueue.recordWikiClick('c', 't');
  telemetryQueue.recordSourceClick('c', 't');
  telemetryQueue.recordTopicSave('c', 't');
  telemetryQueue.recordTopicView('c', 't', { pool: 'deep', ttfcMs: 120 });
  telemetryQueue.recordCardView('c', 't', 2);
  telemetryQueue.recordTopicComplete('c', 't', { pool: 'deep' });
  telemetryQueue.recordShare('c', 't', 'image');
  telemetryQueue.recordFeedReasonShown('c', 't', 'resurfaced', 'hook');
  telemetryQueue.recordFeedReasonClicked('c', 't', 'resurfaced', 'up_next');
  telemetryQueue.recordOnboardingCompleted('swipe');
  telemetryQueue.recordIntroShown();
  telemetryQueue.recordIntroDismissed('button');
  telemetryQueue.recordTopicPickerShown('editor');
  telemetryQueue.recordTopicsSaved({
    groupCount: 3,
    refinedGroupCount: 2,
    subtopicPickCount: 1,
    source: 'onboarding',
  });
  telemetryQueue.recordHelpOpened('keyboard');
  telemetryQueue.recordGestureUsed('down', 'c', 't');
  telemetryQueue.recordGestureError('left', 'c', 't');
  telemetryQueue.recordGoDeeperComplete('c', 't', 4);
  telemetryQueue.recordFeedback('c', 't', true, { pool: 'deep', score: 9 });
  telemetryQueue.recordDislikeReason('c', 't', 'low_quality');
  telemetryQueue.clearFeedback('c', 't');
  // The 20th enqueue fires an auto-flush (real fetch, rejected); let it settle
  // and re-queue before capturing with the stubbed fetch.
  await new Promise((resolve) => setTimeout(resolve, 10));
  const { calls } = await flushCapture();
  assert.equal(calls.length, 1);
  const events = JSON.parse(calls[0]!.body).events;
  assert.deepEqual(
    events.map((e: { eventType: string }) => e.eventType),
    [
      'HOOK_VIEWED_3S', 'RELATED_TOPIC_CLICK', 'MEDIA_LOAD_FAILED', 'DEEP_DIVE_EXPAND',
      'CITATION_CLICK', 'WIKI_CLICK', 'SOURCE_CLICK', 'TOPIC_SAVE', 'TOPIC_VIEW',
      'CARD_VIEW', 'TOPIC_COMPLETE', 'SHARE', 'FEED_REASON_SHOWN', 'FEED_REASON_CLICKED',
      'ONBOARDING_COMPLETED', 'INTRO_SHOWN', 'INTRO_DISMISSED', 'TOPIC_PICKER_SHOWN',
      'TOPICS_SAVED', 'HELP_OPENED', 'GESTURE_USED', 'GESTURE_ERROR', 'GO_DEEPER_COMPLETE',
      'MORE_LIKE_THIS', 'DISLIKE_REASON', 'FEEDBACK_CLEAR',
    ]
  );
  assert.deepEqual(events[1].metadata, { relatedTitle: 'X', relatedId: 'r1' });
  assert.deepEqual(events[2].metadata, { mediaKind: 'video', reason: 'timeout' });
  assert.deepEqual(events[22].metadata, { depth: 4 });
});

test('calculateAttentionVelocity: dwell weight + capped CTR terms', () => {
  const card = (over: Record<string, unknown>) =>
    ({ id: 'x', dwellTimeSeconds: 2, ...over }) as unknown as FeedCard;
  // 2000 readers → impressions floor(2000/1000)=2, min 10 → 10; ctr% = (0/(10*100))*100 = 0
  assert.equal(telemetryQueue.calculateAttentionVelocity(card({})), 3);
  // wikiClicks 100 → 10% ctr → normalized 1.0; citations 200 → 20% → capped 1.5*1.5=2.25
  assert.equal(
    telemetryQueue.calculateAttentionVelocity(
      card({ globalDailyReaders: 2000, wikipediaClicks: 100, citationClicks: 200 })
    ),
    6.25
  );
});
