/**
 * story: ADR-0014 — GA4 funnel mirroring, env-gated.
 *
 * There is no DOM test harness in this repo (no jsdom, no React Testing
 * Library), so the GA module is exercised through its factory seam: a fake
 * globals object receives the dataLayer pushes and a fake injector records
 * script URLs. ZERO network in either half of the gate.
 *
 *  1. DISABLED (the shipped default): with no measurement ID nothing is
 *     injected, no dataLayer appears, and no event fires — byte-identical to
 *     a tree without GA.
 *  2. ENABLED: with an ID, init loads gtag.js once, runs the standard
 *     dataLayer + config sequence, and fires exactly one page_view.
 *  3. CONTRACT: the six telemetryService recorders mirror the funnel into
 *     GA with the pinned event names and parameters — topic_id/card_id plus
 *     channel (share) and gesture (deep_dive) — and nothing else (the free
 *     text a recorder carries first-party must not leak into GA).
 *  4. FIRST-PARTY PARITY: the same recorders produce the same first-party
 *     wire batch with GA on and with GA off (the fetch shim is the house
 *     pattern, tests/e12s04TopicPicker.test.ts).
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';

// ============================================================================
// localStorage + fetch shim (house pattern, tests/e12s04TopicPicker.test.ts):
// the recorders run for real and the first-party queue's flush is asserted on
// the wire; node has no DOM, and no test may touch the network.
// ============================================================================

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
}

(globalThis as any).localStorage = new MemoryStorage();

const realFetch = globalThis.fetch;
const fetchLog: Array<{ url: string; body: { events: Array<{ eventType: string }> } }> = [];
(globalThis as any).fetch = async (url: any, init?: any) => {
  fetchLog.push({
    url: String(url),
    body: init?.body ? JSON.parse(String(init.body)) : null,
  });
  return { ok: true, status: 200, json: async () => ({}) };
};

after(() => {
  if (realFetch) (globalThis as any).fetch = realFetch;
});

// ============================================================================
// Imports under test
// ============================================================================

import {
  createGaService,
  setGaServiceForTests,
  type GaGlobals,
  type GaService,
} from '../src/services/gaService';
import { telemetryQueue } from '../src/services/telemetryService';

interface FakeGa {
  globals: GaGlobals;
  injected: string[];
  service: GaService;
}

/** A service wired to fakes: no script element, no network, ever. */
function fakeGa(measurementId?: string): FakeGa {
  const globals: GaGlobals = {};
  const injected: string[] = [];
  const service = createGaService({
    measurementId,
    globals,
    injectScript: (src) => injected.push(src),
  });
  return { globals, injected, service };
}

function isArgumentsObject(value: unknown): value is IArguments {
  return Object.prototype.toString.call(value) === '[object Arguments]';
}

/** The dataLayer entries that are gtag('event', …) calls, in fire order. */
function firedEvents(globals: GaGlobals): unknown[][] {
  return (globals.dataLayer ?? [])
    .filter((entry): entry is IArguments => isArgumentsObject(entry) && entry[0] === 'event')
    .map((entry) => Array.from(entry));
}

/** The six recorders, in funnel order — the ADR-0014 contract surface. */
function fireFunnelRecorders(): void {
  telemetryQueue.recordTopicView('card-1', 'topic-1');
  telemetryQueue.recordCardView('card-2', 'topic-1');
  telemetryQueue.recordTopicComplete('card-3', 'topic-1');
  telemetryQueue.recordShare('card-4', 'topic-1', 'url');
  telemetryQueue.recordDeepDive('card-5', 'topic-1');
  // relatedTitle is free text: first-party only, must never reach GA.
  telemetryQueue.recordRelatedTopicClick('card-7', 'topic-1', {
    relatedTitle: 'Free text that must not leak into GA',
    relatedId: 'topic-9',
  });
}

// ============================================================================
// 1. The disabled half of the gate — the shipped default
// ============================================================================

test('GA is fully inert without a measurement ID', () => {
  for (const measurementId of [undefined, '', '   ']) {
    const { globals, injected, service } = fakeGa(measurementId);
    assert.equal(
      service.enabled,
      false,
      `ID ${JSON.stringify(measurementId)} must disable GA`
    );
    service.init();
    service.track('topic_view', { card_id: 'card-1', topic_id: 'topic-1' });
    assert.deepEqual(globals, {}, 'no dataLayer, no gtag');
    assert.deepEqual(injected, [], 'no script injection');
    assert.deepEqual(firedEvents(globals), [], 'no events');
  }
});

// ============================================================================
// 2. The enabled half — loader, config, exactly one page_view
// ============================================================================

test('with an ID: gtag.js loads once, configures, and fires exactly one page_view', () => {
  const { globals, injected, service } = fakeGa('G-TESTID1');
  assert.equal(service.enabled, true);
  service.init();
  service.init(); // idempotent — a re-mount must not double-configure or double-fire

  assert.deepEqual(injected, [
    'https://www.googletagmanager.com/gtag/js?id=G-TESTID1',
  ]);
  const dataLayer = globals.dataLayer ?? [];
  // js + config + exactly one page_view; the config disables GA4's automatic
  // page_view so the explicit event below is the only one per load.
  assert.equal(dataLayer.length, 3, 'js + config + exactly one page_view');
  for (const entry of dataLayer) {
    assert.ok(
      isArgumentsObject(entry),
      'gtag.js ignores plain arrays — every dataLayer entry must be an Arguments object'
    );
  }
  assert.equal((dataLayer[0] as IArguments)[0], 'js');
  assert.equal((dataLayer[1] as IArguments)[0], 'config');
  assert.equal((dataLayer[1] as IArguments)[1], 'G-TESTID1');
  assert.deepEqual(
    (dataLayer[1] as IArguments)[2],
    { send_page_view: false },
    'GA4 auto page_view must stay off — the module fires it explicitly'
  );
  assert.deepEqual(Array.from(dataLayer[2] as IArguments), ['event', 'page_view']);
});

// ============================================================================
// 3. The contract — recorders mirror the funnel into GA, parameters pinned
// ============================================================================

test('the six recorders mirror the pinned funnel contract into GA', () => {
  const { globals, service } = fakeGa('G-TESTID1');
  service.init();
  setGaServiceForTests(service);
  try {
    const before = firedEvents(globals).length; // the page_view from init
    fireFunnelRecorders();
    assert.deepEqual(firedEvents(globals).slice(before), [
      ['event', 'topic_view', { card_id: 'card-1', topic_id: 'topic-1' }],
      ['event', 'card_view', { card_id: 'card-2', topic_id: 'topic-1' }],
      ['event', 'topic_complete', { card_id: 'card-3', topic_id: 'topic-1' }],
      ['event', 'share', { card_id: 'card-4', topic_id: 'topic-1', channel: 'url' }],
      ['event', 'deep_dive', { card_id: 'card-5', topic_id: 'topic-1', gesture: 'expand' }],
      ['event', 'deep_dive', { card_id: 'card-7', topic_id: 'topic-1', gesture: 'related_click' }],
    ]);
  } finally {
    setGaServiceForTests(null);
  }
});

// ============================================================================
// 4. First-party parity — the queue is identical with GA on and off
// ============================================================================

test('first-party telemetry is identical with GA on and with GA off', async () => {
  // Drain anything earlier tests queued (the queue only auto-flushes at 20).
  await telemetryQueue.flush();
  const drainCount = fetchLog.length;

  const { service } = fakeGa('G-TESTID1');
  service.init();
  setGaServiceForTests(service);
  fireFunnelRecorders();
  await telemetryQueue.flush();

  setGaServiceForTests(null);
  fireFunnelRecorders();
  await telemetryQueue.flush();

  const batches = fetchLog
    .slice(drainCount)
    .map((c) => c.body.events.map((e) => e.eventType));
  assert.equal(batches.length, 2, 'one batch per mode');
  assert.deepEqual(batches[0], batches[1], 'GA on vs off — first-party batch identical');
  assert.deepEqual(batches[0], [
    'TOPIC_VIEW',
    'CARD_VIEW',
    'TOPIC_COMPLETE',
    'SHARE',
    'DEEP_DIVE_EXPAND',
    'RELATED_TOPIC_CLICK',
  ]);
});
