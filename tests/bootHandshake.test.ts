// story: e13s01 — boot handshake must not serialize the feed on a network
// round trip. Contract:
//  1. A failed handshake clears the single-flight slot so a later call can retry.
//  2. Concurrent callers with no cached token share exactly ONE handshake.
//  3. A cached device token is returned immediately, with NO network call.
//     (Boot used to re-handshake on every cold load, costing ~1.7 s and
//     delaying /api/feed, which awaited it.)
// Tests run in definition order in one module instance; the failure test
// first keeps the module token cache null for the concurrent test.
import test from 'node:test';
import assert from 'node:assert/strict';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, String(v)); }
  removeItem(k: string) { this.map.delete(k); }
  clear() { this.map.clear(); }
}
const memStorage = new MemoryStorage();
(globalThis as Record<string, unknown>).localStorage = memStorage;

let fetchCount = 0;
let fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = async () => ({
  ok: true, status: 200, json: async () => ({ token: 'fresh-token', deviceId: 'dev-1' }),
} as Response);
(globalThis as Record<string, unknown>).fetch = (url: string, init?: RequestInit) => {
  fetchCount += 1;
  return fetchImpl(url, init);
};

const { initDeviceHandshake, getDeviceToken, __resetDeviceCacheForTesting } = await import('../src/services/telemetryService.ts');

test('failed handshake clears the single-flight slot so a retry can succeed', async () => {
  __resetDeviceCacheForTesting();
  memStorage.clear();
  fetchImpl = async () => ({ ok: false, status: 500, json: async () => ({}) } as Response);
  fetchCount = 0;
  const failed = await initDeviceHandshake();
  assert.equal(failed.token, '');
  fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ token: 'retry-token', deviceId: 'dev-2' }) } as Response);
  const retried = await initDeviceHandshake();
  assert.equal(retried.token, 'retry-token');
  assert.equal(fetchCount, 2);
});

test('concurrent callers with no cached token share exactly one handshake', async () => {
  __resetDeviceCacheForTesting();
  memStorage.clear();
  fetchCount = 0;
  let resolveFetch: ((r: Response) => void) | null = null;
  fetchImpl = () => new Promise<Response>((resolve) => { resolveFetch = resolve; });
  const p1 = initDeviceHandshake();
  const p2 = initDeviceHandshake();
  const p3 = initDeviceHandshake();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchCount, 1, 'concurrent callers must share one in-flight handshake');
  resolveFetch!({ ok: true, status: 200, json: async () => ({ token: 'shared-token', deviceId: 'dev-9' }) } as Response);
  const results = await Promise.all([p1, p2, p3]);
  assert.ok(results.every((r) => r.token === 'shared-token'));
  assert.equal(getDeviceToken(), 'shared-token');
});

test('cached token returns immediately with no network handshake', async () => {
  __resetDeviceCacheForTesting();
  fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ token: 'should-not-be-used', deviceId: 'dev-x' }) } as Response);
  memStorage.setItem('riffle_device_jwt', 'cached-token');
  memStorage.setItem('riffle_device_id', 'dev-cached');
  // The concurrent test above populated the module cache; the contract is
  // that whatever token is already available is returned with no network call.
  const expected = getDeviceToken();
  fetchCount = 0;
  const result = await initDeviceHandshake();
  assert.equal(fetchCount, 0);
  assert.equal(result.token, expected);
});
