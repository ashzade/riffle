/**
 * Coverage for src/services/mediaSuppression.ts.
 * localStorage/fetch shims follow the house pattern (tests/phase5.test.ts):
 * installed before any import that touches the DOM; node has no DOM.
 */
import test, { beforeEach } from 'node:test';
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
const storage = new MemoryStorage();
(globalThis as any).localStorage = storage;

let fetchImpl: (url: string, init?: any) => Promise<any> = async () => ({ ok: false, status: 503, json: async () => ({}) });
(globalThis as any).fetch = (url: string, init?: any) => fetchImpl(url, init);

import {
  canonicalMediaId,
  getSuppressedMedia,
  isMediaSuppressed,
  suppressMedia,
  mergeGlobalSuppressedMedia,
  initGlobalMediaSuppression,
  clearSuppressedMediaForTesting,
  subscribeToSuppressionChanges,
  getSuppressionVersion,
  stripSuppressedMedia,
  reportMediaToServer,
  fetchReplacementMedia,
  isReplacementUsable,
  type ReplacementMedia,
} from '../src/services/mediaSuppression.js';
import type { FeedCard } from '../src/types/index.js';

const STORAGE_KEY = 'riffle_suppressed_media';

function makeCard(overrides: Partial<FeedCard> = {}): FeedCard {
  return {
    id: 'c1',
    topicId: 'topic-1',
    topicSlug: 'topic-1',
    topicDisplayName: 'Topic One',
    cardType: 'narrative_hook',
    title: 'Title',
    focusTag: 'tag',
    extractText: 'text',
    mediaType: 'image',
    mediaTier: 2,
    mediaSource: 'commons',
    ...overrides,
  } as FeedCard;
}

const flush = () => new Promise((r) => setImmediate(r));

beforeEach(() => {
  storage.clear();
  delete (globalThis as any).window;
  fetchImpl = async () => ({ ok: false, status: 503, json: async () => ({}) });
  clearSuppressedMediaForTesting();
});

// ---------- canonicalMediaId ----------
test('canonicalMediaId: videoUrl wins over youtube and mediaUrl', () => {
  assert.equal(
    canonicalMediaId({ videoUrl: 'v.mp4', youtubeVideoId: 'abc123', mediaUrl: 'm.jpg' }),
    'v.mp4',
  );
});
test('canonicalMediaId: youtube id becomes yt: prefix when no videoUrl', () => {
  assert.equal(canonicalMediaId({ videoUrl: '', youtubeVideoId: 'abc123', mediaUrl: 'm.jpg' }), 'yt:abc123');
  assert.equal(canonicalMediaId({ youtubeVideoId: 'abc123' }), 'yt:abc123');
});
test('canonicalMediaId: falls back to mediaUrl, then empty string', () => {
  assert.equal(canonicalMediaId({ mediaUrl: 'm.jpg' }), 'm.jpg');
  assert.equal(canonicalMediaId({}), '');
  assert.equal(canonicalMediaId({ videoUrl: '', youtubeVideoId: '', mediaUrl: '' }), '');
});

// ---------- getSuppressedMedia / persistence ----------
test('getSuppressedMedia: empty store yields empty set; cached identity', () => {
  assert.equal(getSuppressedMedia().size, 0);
  assert.equal(getSuppressedMedia(), getSuppressedMedia());
});
test('getSuppressedMedia: loads persisted keys and expands variants', () => {
  storage.setItem(STORAGE_KEY, JSON.stringify(['https://example.com/a.jpg?utm_source=x']));
  const set = getSuppressedMedia();
  assert.ok(set.has('https://example.com/a.jpg?utm_source=x'));
  assert.ok(set.has('https://example.com/a.jpg'));
});
test('getSuppressedMedia: corrupt JSON, non-array, and non-string entries are tolerated', () => {
  storage.setItem(STORAGE_KEY, '{not json');
  assert.equal(getSuppressedMedia().size, 0);
  clearSuppressedMediaForTesting();
  storage.setItem(STORAGE_KEY, JSON.stringify({ a: 1 }));
  assert.equal(getSuppressedMedia().size, 0);
  clearSuppressedMediaForTesting();
  storage.setItem(STORAGE_KEY, JSON.stringify(['ok.jpg', '', 42, null]));
  assert.ok(getSuppressedMedia().has('ok.jpg'));
  assert.equal(getSuppressedMedia().has(''), false);
});
test('getSuppressedMedia: cached set ignores external storage edits until clear', () => {
  suppressMedia('a.jpg');
  storage.setItem(STORAGE_KEY, JSON.stringify(['other.jpg']));
  assert.equal(getSuppressedMedia().has('other.jpg'), false);
  // clear() wipes storage by design, so re-seed after clearing to prove reload reads storage.
  clearSuppressedMediaForTesting();
  storage.setItem(STORAGE_KEY, JSON.stringify(['other.jpg']));
  assert.ok(getSuppressedMedia().has('other.jpg'));
});
test('storage throwing: load returns [], suppress keeps in-memory set, clear does not throw', () => {
  const orig = { getItem: storage.getItem.bind(storage), setItem: storage.setItem.bind(storage), removeItem: storage.removeItem.bind(storage) };
  (storage as any).getItem = () => { throw new Error('denied'); };
  (storage as any).setItem = () => { throw new Error('denied'); };
  (storage as any).removeItem = () => { throw new Error('denied'); };
  try {
    assert.equal(getSuppressedMedia().size, 0);
    assert.equal(suppressMedia('x.jpg'), true);
    assert.equal(isMediaSuppressed('x.jpg'), true);
    assert.doesNotThrow(() => clearSuppressedMediaForTesting());
  } finally {
    (storage as any).getItem = orig.getItem;
    (storage as any).setItem = orig.setItem;
    (storage as any).removeItem = orig.removeItem;
  }
});

// ---------- isMediaSuppressed ----------
test('isMediaSuppressed: empty/null/non-string inputs are false', () => {
  assert.equal(isMediaSuppressed(), false);
  assert.equal(isMediaSuppressed(null), false);
  assert.equal(isMediaSuppressed(''), false);
  assert.equal(isMediaSuppressed(42 as unknown as string), false);
  assert.equal(isMediaSuppressed('never-seen.jpg'), false);
});
test('isMediaSuppressed: variant matching via proxy unwrap and tracking params', () => {
  suppressMedia('/api/proxy-image?url=https%3A%2F%2Fexample.com%2Fpic.jpg');
  assert.equal(isMediaSuppressed('https://example.com/pic.jpg?utm_medium=email'), true);
  assert.equal(isMediaSuppressed('/api/proxy-image?url=https%3A%2F%2Fexample.com%2Fpic.jpg'), true);
  assert.equal(isMediaSuppressed('https://example.com/other.jpg'), false);
});
test('isMediaSuppressed: youtube id matches yt: and watch URL forms', () => {
  suppressMedia('yt:AbCdEf12');
  assert.equal(isMediaSuppressed('https://www.youtube.com/watch?v=AbCdEf12'), true);
  assert.equal(isMediaSuppressed('https://www.youtube.com/watch?v=ZzZzZz99'), false);
});

// ---------- suppressMedia ----------
test('suppressMedia: empty string and empty array add nothing', () => {
  assert.equal(suppressMedia(''), false);
  assert.equal(suppressMedia([]), false);
  assert.equal(getSuppressedMedia().size, 0);
});
test('suppressMedia: single + array inputs persist and return true', () => {
  assert.equal(suppressMedia('a.jpg'), true);
  assert.equal(suppressMedia(['b.jpg', 'c.jpg']), true);
  const stored = JSON.parse(storage.getItem(STORAGE_KEY)!);
  assert.ok(stored.includes('a.jpg') && stored.includes('b.jpg') && stored.includes('c.jpg'));
});
test('suppressMedia: duplicate suppress returns false and does not notify', () => {
  let calls = 0;
  const unsub = subscribeToSuppressionChanges(() => { calls += 1; });
  assert.equal(suppressMedia('a.jpg'), true);
  assert.equal(calls, 1);
  assert.equal(suppressMedia('a.jpg'), false);
  assert.equal(calls, 1);
  unsub();
});
test('suppressMedia: persists to localStorage (reload reads it back)', () => {
  suppressMedia('persist.jpg');
  assert.ok(JSON.parse(storage.getItem(STORAGE_KEY)!).includes('persist.jpg'));
  // Simulate reload: clear wipes storage by design, so re-seed from what was saved.
  const saved = storage.getItem(STORAGE_KEY)!;
  clearSuppressedMediaForTesting();
  storage.setItem(STORAGE_KEY, saved);
  assert.equal(isMediaSuppressed('persist.jpg'), true);
});
test('suppressMedia: stored list is capped at 2000 entries', () => {
  const ids = Array.from({ length: 2001 }, (_, i) => `img-${i}.jpg`);
  assert.equal(suppressMedia(ids), true);
  const stored: string[] = JSON.parse(storage.getItem(STORAGE_KEY)!);
  assert.equal(stored.length, 2000);
});

// ---------- mergeGlobalSuppressedMedia ----------
test('mergeGlobalSuppressedMedia: invalid/empty inputs return false', () => {
  assert.equal(mergeGlobalSuppressedMedia([]), false);
  assert.equal(mergeGlobalSuppressedMedia('nope' as unknown as string[]), false);
  assert.equal(mergeGlobalSuppressedMedia(null as unknown as string[]), false);
});
test('mergeGlobalSuppressedMedia: adds new keys, persists, dedups on repeat', () => {
  assert.equal(mergeGlobalSuppressedMedia(['g1.jpg', 'g2.jpg']), true);
  assert.equal(isMediaSuppressed('g1.jpg'), true);
  assert.ok(JSON.parse(storage.getItem(STORAGE_KEY)!).includes('g1.jpg'));
  assert.equal(mergeGlobalSuppressedMedia(['g1.jpg']), false);
  assert.equal(mergeGlobalSuppressedMedia(['g1.jpg', 'g3.jpg']), true);
});

// ---------- subscriptions / version ----------
test('subscribeToSuppressionChanges: unsubscribe stops notifications', () => {
  let calls = 0;
  const unsub = subscribeToSuppressionChanges(() => { calls += 1; });
  suppressMedia('s.jpg');
  unsub();
  suppressMedia('t.jpg');
  assert.equal(calls, 1);
});
test('getSuppressionVersion: increases on mutation and on clear', () => {
  const v0 = getSuppressionVersion();
  suppressMedia('v.jpg');
  assert.ok(getSuppressionVersion() > v0);
  const v1 = getSuppressionVersion();
  clearSuppressedMediaForTesting();
  assert.ok(getSuppressionVersion() > v1);
});

// ---------- initGlobalMediaSuppression ----------
test('initGlobalMediaSuppression: no window returns noop cleanup, no fetch', () => {
  let fetched = false;
  fetchImpl = async () => { fetched = true; return { ok: true, json: async () => ({ keys: ['k.jpg'] }) }; };
  const cleanup = initGlobalMediaSuppression();
  cleanup();
  assert.equal(fetched, false);
});
test('initGlobalMediaSuppression: fetches once, merges keys; cleanup re-arms', async () => {
  (globalThis as any).window = {};
  const urls: string[] = [];
  fetchImpl = async (url: string) => { urls.push(url); return { ok: true, json: async () => ({ keys: ['global-1.jpg'] }) }; };
  const cleanup = initGlobalMediaSuppression();
  await flush(); await flush();
  assert.deepEqual(urls, ['/api/reported-media']);
  assert.equal(isMediaSuppressed('global-1.jpg'), true);
  // Second init while initialized must not refetch.
  initGlobalMediaSuppression();
  await flush(); await flush();
  assert.equal(urls.length, 1);
  cleanup();
  initGlobalMediaSuppression();
  await flush(); await flush();
  assert.equal(urls.length, 2);
});
test('initGlobalMediaSuppression: non-ok, empty, and rejecting fetches are tolerated', async () => {
  (globalThis as any).window = {};
  fetchImpl = async () => ({ ok: false, json: async () => ({ keys: ['x.jpg'] }) });
  initGlobalMediaSuppression(); await flush(); await flush();
  assert.equal(isMediaSuppressed('x.jpg'), false);
  clearSuppressedMediaForTesting(); // also re-arms? No: flag set; use a fresh module state via cleanup below
  // cleanup re-arms:
  const c2 = initGlobalMediaSuppression(); // still initialized, no fetch
  fetchImpl = async () => { throw new Error('offline'); };
  c2(); initGlobalMediaSuppression(); await flush(); await flush();
  assert.equal(getSuppressedMedia().size, 0);
  fetchImpl = async () => ({ ok: true, json: async () => ({ keys: [] }) });
  initGlobalMediaSuppression(); await flush(); await flush();
  assert.equal(getSuppressedMedia().size, 0);
});

// ---------- stripSuppressedMedia ----------
test('stripSuppressedMedia: unsuppressed card returned by reference', () => {
  const card = makeCard({ mediaUrl: 'https://example.com/ok.jpg' });
  assert.equal(stripSuppressedMedia(card), card);
  const bare = makeCard();
  assert.equal(stripSuppressedMedia(bare), bare);
});
test('stripSuppressedMedia: suppressed mediaUrl strips all media fields', () => {
  suppressMedia('https://example.com/bad.jpg');
  const card = makeCard({
    mediaUrl: 'https://example.com/bad.jpg', mediaType: 'image', mediaTier: 1, mediaSource: 'x',
    videoUrl: 'v.mp4', videoThumbnailUrl: 't.jpg', youtubeVideoId: 'AbCdEf12',
    mediaAttribution: 'a', mediaCaption: 'cap',
  });
  const out = stripSuppressedMedia(card);
  assert.notEqual(out, card);
  assert.equal(out.mediaType, 'text_dominant');
  for (const k of ['mediaUrl', 'mediaTier', 'mediaSource', 'videoUrl', 'videoThumbnailUrl', 'youtubeVideoId', 'mediaAttribution', 'mediaCaption'] as const) {
    assert.equal(out[k], undefined, k);
  }
});
test('stripSuppressedMedia: suppressed videoUrl / youtube id also strip fully', () => {
  suppressMedia('v.mp4');
  const byVideo = stripSuppressedMedia(makeCard({ videoUrl: 'v.mp4', mediaUrl: 'ok.jpg' }));
  assert.equal(byVideo.mediaType, 'text_dominant');
  suppressMedia('yt:AbCdEf12');
  const byYt = stripSuppressedMedia(makeCard({ youtubeVideoId: 'AbCdEf12', mediaUrl: 'ok.jpg' }));
  assert.equal(byYt.youtubeVideoId, undefined);
  assert.equal(byYt.mediaUrl, undefined);
});
test('stripSuppressedMedia: wikimedia UI artifact mediaUrl strips even when unsuppressed', () => {
  const out = stripSuppressedMedia(makeCard({ mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/Commons-logo.svg' }));
  assert.equal(out.mediaType, 'text_dominant');
  assert.equal(out.mediaUrl, undefined);
});
test('stripSuppressedMedia: thumb-only suppression clears thumb, keeps remaining media', () => {
  suppressMedia('thumb-only.jpg');
  const card = makeCard({ videoUrl: 'keep.mp4', videoThumbnailUrl: 'thumb-only.jpg', mediaType: 'video' });
  const out = stripSuppressedMedia(card);
  assert.equal(out.videoThumbnailUrl, undefined);
  assert.equal(out.videoUrl, 'keep.mp4');
  assert.equal(out.mediaType, 'video');
});
test('stripSuppressedMedia: thumb-only with no remaining media becomes text_dominant', () => {
  suppressMedia('only-thumb.jpg');
  const out = stripSuppressedMedia(makeCard({ videoThumbnailUrl: 'only-thumb.jpg', mediaType: 'image' }));
  assert.equal(out.videoThumbnailUrl, undefined);
  assert.equal(out.mediaType, 'text_dominant');
});
test('stripSuppressedMedia: wikimedia artifact thumbnail only clears thumb', () => {
  const out = stripSuppressedMedia(makeCard({
    videoUrl: 'keep.mp4',
    videoThumbnailUrl: 'https://upload.wikimedia.org/wikipedia/commons/Question_book-new.svg',
  }));
  assert.equal(out.videoThumbnailUrl, undefined);
  assert.equal(out.videoUrl, 'keep.mp4');
});

// ---------- reportMediaToServer ----------
test('reportMediaToServer: no media id resolves without fetching', async () => {
  let called = false;
  fetchImpl = async () => { called = true; return { ok: true }; };
  await reportMediaToServer(makeCard());
  assert.equal(called, false);
});
test('reportMediaToServer: posts canonical payload with opts and card fallbacks', async () => {
  let seen: any;
  fetchImpl = async (url: string, init?: any) => { seen = { url, init }; return { ok: true }; };
  await reportMediaToServer(makeCard({ mediaUrl: 'm.jpg', topicId: 'card-topic', sourceUrl: 'card-src' }), 'str-topic');
  assert.equal(seen.url, '/api/report');
  assert.equal(seen.init.method, 'POST');
  const body = JSON.parse(seen.init.body);
  assert.equal(body.mediaId, 'm.jpg');
  assert.equal(body.mediaUrl, 'm.jpg');
  assert.equal(body.topicId, 'str-topic');
  assert.equal(body.sourceUrl, 'card-src');
  assert.equal(typeof body.deviceId, 'string');
  assert.ok(Array.isArray(body.mediaKeys) && body.mediaKeys.includes('m.jpg'));
});
test('reportMediaToServer: opts override mediaId/url/keys and card fallbacks apply', async () => {
  let seen: any;
  fetchImpl = async (_u: string, init?: any) => { seen = init; return { ok: true }; };
  await reportMediaToServer(
    makeCard({ videoUrl: 'v.mp4', topicId: 'ct', sourceUrl: 'cs' }),
    { mediaId: 'custom-id', mediaKeys: ['extra.jpg'] },
  );
  const body = JSON.parse(seen.body);
  assert.equal(body.mediaId, 'custom-id');
  assert.equal(body.mediaUrl, 'v.mp4');
  assert.equal(body.topicId, 'ct');
  assert.ok(body.mediaKeys.includes('extra.jpg') && body.mediaKeys.includes('v.mp4'));
});
test('reportMediaToServer: rejected and synchronously throwing fetch never reject', async () => {
  fetchImpl = async () => { throw new Error('offline'); };
  await assert.doesNotReject(() => reportMediaToServer(makeCard({ mediaUrl: 'm.jpg' })));
  fetchImpl = () => { throw new Error('sync'); };
  await assert.doesNotReject(() => reportMediaToServer(makeCard({ mediaUrl: 'm.jpg' })));
});

// ---------- fetchReplacementMedia ----------
test('fetchReplacementMedia: ok JSON returns payload; excludeKeys included when non-empty', async () => {
  let seen: any;
  const payload: ReplacementMedia = { mediaType: 'image', mediaTier: 1, mediaSource: 'x', mediaUrl: 'new.jpg' };
  fetchImpl = async (_u: string, init?: any) => { seen = init; return { ok: true, headers: { get: () => 'application/json; charset=utf-8' }, json: async () => payload }; };
  assert.deepEqual(await fetchReplacementMedia('T', 'cat', 'ctx', ['old.jpg']), payload);
  assert.deepEqual(JSON.parse(seen.body), { title: 'T', category: 'cat', context: 'ctx', excludeKeys: ['old.jpg'] });
});
test('fetchReplacementMedia: excludeKeys omitted when undefined or empty; context passthrough', async () => {
  let seen: any;
  fetchImpl = async (_u: string, init?: any) => { seen = init; return { ok: true, headers: { get: () => 'application/json' }, json: async () => ({}) }; };
  await fetchReplacementMedia('T', 'cat');
  assert.deepEqual(JSON.parse(seen.body), { title: 'T', category: 'cat' });
  await fetchReplacementMedia('T', 'cat', 'c', []);
  assert.deepEqual(JSON.parse(seen.body), { title: 'T', category: 'cat', context: 'c' });
});
test('fetchReplacementMedia: non-ok, non-JSON content type, and rejection return null', async () => {
  fetchImpl = async () => ({ ok: false, headers: { get: () => 'application/json' }, json: async () => ({}) });
  assert.equal(await fetchReplacementMedia('T', 'c'), null);
  fetchImpl = async () => ({ ok: true, headers: { get: () => 'text/html' }, json: async () => ({}) });
  assert.equal(await fetchReplacementMedia('T', 'c'), null);
  fetchImpl = async () => ({ ok: true, headers: { get: () => null }, json: async () => ({}) });
  assert.equal(await fetchReplacementMedia('T', 'c'), null);
  fetchImpl = async () => { throw new Error('down'); };
  assert.equal(await fetchReplacementMedia('T', 'c'), null);
});

// ---------- isReplacementUsable ----------
test('isReplacementUsable: no candidates is false', () => {
  assert.equal(isReplacementUsable({ mediaType: 'text_dominant', mediaTier: 1, mediaSource: 'x' }, 'reported.jpg'), false);
});
test('isReplacementUsable: fresh candidate (URL or youtube) is usable', () => {
  assert.equal(isReplacementUsable({ mediaType: 'image', mediaTier: 1, mediaSource: 'x', mediaUrl: 'fresh.jpg' }, 'reported.jpg'), true);
  assert.equal(isReplacementUsable({ mediaType: 'video', mediaTier: 1, mediaSource: 'x', youtubeVideoId: 'NewVid123' }, 'reported.jpg'), true);
});
test('isReplacementUsable: suppressed or reported-variant candidate is unusable', () => {
  suppressMedia('suppressed.jpg');
  assert.equal(isReplacementUsable({ mediaType: 'image', mediaTier: 1, mediaSource: 'x', mediaUrl: 'suppressed.jpg' }, 'other.jpg'), false);
  assert.equal(isReplacementUsable({ mediaType: 'image', mediaTier: 1, mediaSource: 'x', mediaUrl: 'https://example.com/a.jpg?utm_source=x' }, 'https://example.com/a.jpg'), false);
  assert.equal(isReplacementUsable({ mediaType: 'video', mediaTier: 1, mediaSource: 'x', youtubeVideoId: 'AbCdEf12' }, ['yt:AbCdEf12']), false);
  assert.equal(isReplacementUsable({ mediaType: 'video', mediaTier: 1, mediaSource: 'x', videoThumbnailUrl: 'suppressed.jpg' }, 'other.jpg'), false);
});
