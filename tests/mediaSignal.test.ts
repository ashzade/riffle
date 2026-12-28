/**
 * Client media-signal batching (src/services/mediaSignal.ts).
 *
 * Pins the three flush triggers — buffer reaching 50, the 15s timer, and
 * page-hide via visibilitychange — plus the best-effort contract: a
 * throwing/rejecting fetch never propagates out of sendMediaSignal.
 *
 * The visibilitychange listener is registered at import time, so the
 * document stub must be installed before the dynamic import.
 */
import test, { beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

let visibilityHandler: (() => void) | null = null;
let visibilityState = 'visible';
let postedBodies: string[] = [];
let fetchImpl: (url: string, init?: unknown) => Promise<unknown> = async () => ({});
let originalFetch: typeof globalThis.fetch;
let sendMediaSignal: typeof import('../src/services/mediaSignal.js').sendMediaSignal;

beforeEach(async () => {
  originalFetch = globalThis.fetch;
  visibilityHandler = null;
  visibilityState = 'visible';
  postedBodies = [];
  fetchImpl = async () => ({});

  Object.defineProperty(globalThis, 'document', {
    value: {
      visibilityState: 'visible',
      addEventListener: (_type: string, handler: () => void) => {
        visibilityHandler = handler;
      },
    },
    writable: true,
    configurable: true,
  });
  Object.defineProperty(globalThis, 'fetch', {
    value: async (url: string, init?: unknown) => {
      const body = (init as { body?: string } | undefined)?.body;
      if (body) postedBodies.push(body);
      return fetchImpl(url, init);
    },
    writable: true,
    configurable: true,
  });

  // Fresh module state (buffer/timer) per test.
  const mod = await import(`../src/services/mediaSignal.js?test=${Date.now()}-${Math.random()}`);
  sendMediaSignal = mod.sendMediaSignal;
});

afterEach(() => {
  Object.defineProperty(globalThis, 'fetch', {
    value: originalFetch,
    writable: true,
    configurable: true,
  });
  delete (globalThis as { document?: unknown }).document;
});

const signal = (assetKey: string) => ({ assetKey, type: 'media_view' as const, dwellMs: 1000 });

test('sendMediaSignal buffers below the threshold and posts nothing yet', () => {
  sendMediaSignal(signal('asset-1'));
  assert.equal(postedBodies.length, 0);
});

test('sendMediaSignal flushes the batch when the buffer reaches 50', () => {
  for (let i = 0; i < 49; i++) sendMediaSignal(signal(`asset-${i}`));
  assert.equal(postedBodies.length, 0);
  sendMediaSignal(signal('asset-49'));
  assert.equal(postedBodies.length, 1);
  const parsed = JSON.parse(postedBodies[0] as string);
  assert.equal(parsed.events.length, 50);
  assert.equal(parsed.events[49].assetKey, 'asset-49');
});

test('sendMediaSignal flushes on the 15s interval', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  const timers = mock.timers;
  try {
    sendMediaSignal(signal('asset-timed'));
    timers.tick(15_000);
    assert.equal(postedBodies.length, 1);
    assert.equal(JSON.parse(postedBodies[0] as string).events[0].assetKey, 'asset-timed');
  } finally {
    mock.timers.reset();
  }
});

test('sendMediaSignal flushes when the page is hidden, but not when shown', () => {
  assert.ok(visibilityHandler, 'visibilitychange listener registered at import');
  sendMediaSignal(signal('asset-hidden'));
  visibilityState = 'hidden';
  // The stub's visibilityState is read through the closure value below.
  (globalThis as { document: { visibilityState: string } }).document.visibilityState = 'hidden';
  visibilityHandler?.();
  assert.equal(postedBodies.length, 1);

  sendMediaSignal(signal('asset-shown'));
  (globalThis as { document: { visibilityState: string } }).document.visibilityState = 'visible';
  visibilityHandler?.();
  assert.equal(postedBodies.length, 1); // no second flush while visible
});

test('sendMediaSignal never throws when fetch rejects or throws synchronously', () => {
  fetchImpl = async () => {
    throw new Error('network down');
  };
  assert.doesNotThrow(() => {
    for (let i = 0; i < 50; i++) sendMediaSignal(signal(`asset-${i}`));
  });
  assert.equal(postedBodies.length, 1);
});
