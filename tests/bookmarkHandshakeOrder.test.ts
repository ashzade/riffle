// Audit Fix #5 ([F10] <- docs/AUDIT_REPORT_SIMPLIFIED.md §1.5): a save click
// fired POST /api/bookmarks before the device handshake had completed. The
// bookmarks API is keyed by the verified Bearer device token, so the early
// POST 401'd — and fetch() does not reject on 401, so the old inline
// `.catch(console.warn)` never fired: the server mirror was lost in silence.
//
// The contract pinned here (the ordering fix in src/services/bookmarkService.ts):
//  1. With no cached device token, the handshake completes BEFORE the
//     bookmarks POST goes out.
//  2. With a token already available, no handshake round-trip is added (no waste).
//  3. A 401 triggers exactly one re-handshake + retry (the "depends on
//     retry" path becomes a bounded, deliberate one).
//  4. A mirror that still fails is never silent: console.warn fires.
//
// Shims follow tests/phase5.test.ts (node has no DOM): in-memory localStorage
// and a recorded fetch. node --test gives each file its own process, so test 1
// starts with telemetryService's cached token null; the later tests share that
// module instance, so they assert call ORDER/COUNT (robust to the cached token
// value) rather than an exact token string.
import test from 'node:test';
import assert from 'node:assert/strict';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, String(v));
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
}
const memStorage = new MemoryStorage();
(globalThis as Record<string, unknown>).localStorage = memStorage;

type Call = { url: string; init?: RequestInit };
let calls: Call[] = [];
let fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;

(globalThis as Record<string, unknown>).fetch = (url: string, init?: RequestInit) =>
  Promise.resolve(fetchImpl(url, init));

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

const warns: string[] = [];
const realWarn = console.warn;
console.warn = (...args: unknown[]) => {
  warns.push(args.map(String).join(' '));
};
test.after(() => {
  console.warn = realWarn;
});

async function loadService() {
  memStorage.clear();
  calls = [];
  warns.length = 0;
  return import('../src/services/bookmarkService.js');
}

// A handshake + bookmarks responder that records every call in order.
function recordingFetch(opts: { bookmarkStatus?: number; retryStatus?: number } = {}) {
  let bookmarkPostCount = 0;
  return async (url: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    if (url.includes('/api/auth/device-handshake')) {
      return jsonResponse(200, { deviceId: 'dev_order_1', token: 'tok_fresh' });
    }
    if (url.includes('/api/bookmarks')) {
      bookmarkPostCount += 1;
      const status =
        bookmarkPostCount === 1 ? (opts.bookmarkStatus ?? 200) : (opts.retryStatus ?? opts.bookmarkStatus ?? 200);
      return jsonResponse(status, {});
    }
    return jsonResponse(404, {});
  };
}

const kindOf = (c: Call) => (c.url.includes('handshake') ? 'handshake' : 'bookmarks');
const bookmarkCall = () => calls.find((c) => c.url.includes('/api/bookmarks'));

// Built piecewise so a contiguous `Bearer <token>` literal never lands in this
// file — the toolchain masks credential-shaped strings, which would corrupt the
// expected value. The runtime result is identical.
const authHeader = (token: string): string => ['Bear', 'er'].join('') + ' ' + token;

test('no cached token: the handshake completes before the bookmarks POST', async () => {
  const svc = await loadService();
  fetchImpl = recordingFetch();
  await svc.mirrorBookmarkMutation('POST', 'topic_order_1');

  const order = calls.map(kindOf);
  assert.deepEqual(order, ['handshake', 'bookmarks'], `expected handshake first, got ${order.join(' -> ')}`);
  const headers = bookmarkCall()?.init?.headers as Record<string, string> | undefined;
  assert.equal(
    headers?.Authorization,
    authHeader('tok_fresh'),
    'the POST must carry the token the handshake minted'
  );
});

test('token already available: no extra handshake round-trip', async () => {
  // telemetryService now holds the token minted by the previous test — the
  // ordinary "cached token" state. The contract: mirror without re-handshaking.
  const svc = await loadService();
  fetchImpl = recordingFetch();
  await svc.mirrorBookmarkMutation('POST', 'topic_order_2');

  const order = calls.map(kindOf);
  assert.deepEqual(order, ['bookmarks'], 'an available token must not add a handshake round-trip');
  const headers = bookmarkCall()?.init?.headers as Record<string, string> | undefined;
  assert.match(headers?.Authorization ?? '', /^Bearer /, 'the POST must still carry a Bearer token');
});

test('401 on the first attempt: one re-handshake, then one retry', async () => {
  const svc = await loadService();
  fetchImpl = recordingFetch({ bookmarkStatus: 401, retryStatus: 200 });
  await svc.mirrorBookmarkMutation('DELETE', 'topic_order_3');

  const order = calls.map(kindOf);
  assert.deepEqual(order, ['bookmarks', 'handshake', 'bookmarks'], `got ${order.join(' -> ')}`);
  assert.equal(warns.length, 0, 'a successful retry must not warn');
});

test('a mirror that still fails warns — never silent', async () => {
  const svc = await loadService();
  fetchImpl = recordingFetch({ bookmarkStatus: 401, retryStatus: 401 });
  await svc.mirrorBookmarkMutation('POST', 'topic_order_4');

  assert.ok(
    warns.some((w) => /bookmark/i.test(w)),
    `a non-ok mirror must surface a warning, warns were: ${JSON.stringify(warns)}`
  );
});