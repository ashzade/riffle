// story: e13s01 — boot must fetch /api/bookmarks exactly once and must not
// gate the first /api/feed batch on the device handshake settling.
//  - loadDeviceSavedIds is single-flight: concurrent callers share one fetch.
//  - App.tsx no longer fetches /api/bookmarks inline in its boot effect.
//  - App.tsx does not `await initDeviceHandshake()` before the feed fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, String(v)); }
  removeItem(k: string) { this.map.delete(k); }
  clear() { this.map.clear(); }
}
const memStorage = new MemoryStorage();
(globalThis as Record<string, unknown>).localStorage = memStorage;

const bookmarkCalls: string[] = [];
let bookmarkImpl: () => Promise<Response> = async () => ({ ok: true, status: 200, json: async () => [] } as Response);
(globalThis as Record<string, unknown>).fetch = (url: string) => {
  if (String(url).includes('/api/bookmarks')) {
    bookmarkCalls.push(String(url));
    return bookmarkImpl();
  }
  return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
};

const { loadDeviceSavedIds } = await import('../src/services/bookmarkService.ts');

test('loadDeviceSavedIds is single-flight across concurrent callers', async () => {
  memStorage.setItem('riffle_device_id', 'dev-1');
  memStorage.setItem('riffle_device_jwt', 'tok-1');
  bookmarkCalls.length = 0;
  let resolveFetch: ((r: Response) => void) | null = null;
  bookmarkImpl = () => new Promise<Response>((resolve) => { resolveFetch = resolve; });
  const p1 = loadDeviceSavedIds([]);
  const p2 = loadDeviceSavedIds([]);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(bookmarkCalls.length, 1, 'concurrent loads must share one /api/bookmarks fetch');
  resolveFetch!({ ok: true, status: 200, json: async () => [{ topicId: 'topic-1', createdAt: '2026-01-01T00:00:00Z' }] } as Response);
  const [a, b] = await Promise.all([p1, p2]);
  assert.ok(a.has('topic-1') && b.has('topic-1'));
});

test('App.tsx has no inline /api/bookmarks fetch in its boot effect', () => {
  const app = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'App.tsx'), 'utf8');
  assert.ok(!app.includes("fetch('/api/bookmarks'"), 'bookmarks must load only through loadDeviceSavedIds');
  assert.ok(!app.includes('fetch("/api/bookmarks"'));
});

test('App.tsx does not await the handshake before fetching the feed', () => {
  const app = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'App.tsx'), 'utf8');
  assert.ok(!app.includes('const { deviceId, token } = await initDeviceHandshake();'),
    'the boot effect must not serialize the feed fetch behind the handshake');
});
