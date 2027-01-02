import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  peekWarmStartTopics,
  topUpFreshCache,
  evictFromFreshCache,
  clearFreshCache,
} from '../src/services/freshFeedCache.ts';
import type { TopicDirectoryItem } from '../src/types/index.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

function withMockLocalStorage(fn: () => void): void {
  const store = new Map<string, string>();
  const prev = (globalThis as { localStorage?: Storage }).localStorage;
  (globalThis as { localStorage: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(k: string) {
      return store.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(store.keys())[i] ?? null;
    },
    removeItem(k: string) {
      store.delete(k);
    },
    setItem(k: string, v: string) {
      store.set(k, v);
    },
  };
  try {
    fn();
  } finally {
    if (prev === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage: Storage }).localStorage = prev;
    }
  }
}

function makeTopic(id: string, displayName: string): TopicDirectoryItem {
  return {
    id,
    cardId: id,
    slug: displayName.toLowerCase().replace(/\s+/g, '-'),
    displayName,
    category: 'History',
    leadImage: '',
    leadAttribution: '',
    cards: [],
  } as unknown as TopicDirectoryItem;
}

test('peekWarmStartTopics retains cached topics across repeated opens until evicted', () => {
  withMockLocalStorage(() => {
    clearFreshCache();
    topUpFreshCache([
      makeTopic('db_1', 'Topic One'),
      makeTopic('db_2', 'Topic Two'),
      makeTopic('db_3', 'Topic Three'),
    ]);

    const firstOpen = peekWarmStartTopics(2);
    assert.deepEqual(firstOpen.map((t) => t.id), ['db_1', 'db_2']);

    // Abandoned tab reopened before /api/feed finishes: entries remain intact.
    const secondOpen = peekWarmStartTopics(2);
    assert.deepEqual(secondOpen.map((t) => t.id), ['db_1', 'db_2']);

    // Viewing a topic evicts it cleanly so the next entry rotates in.
    evictFromFreshCache('db_1');
    const afterView = peekWarmStartTopics(2);
    assert.deepEqual(afterView.map((t) => t.id), ['db_2', 'db_3']);
  });
});

test('server defines stateless edge-cacheable GET /api/feed/starter backed by the serving set', () => {
  const srv = read('server.ts');
  const start = srv.indexOf("app.get('/api/feed/starter'");
  assert.ok(start >= 0, 'GET /api/feed/starter route must exist');
  const end = srv.indexOf("app.post('/api/feed'", start);
  assert.ok(end > start);
  const route = srv.slice(start, end);

  assert.ok(route.includes('Cache-Control'), 'sets CDN cache headers');
  assert.ok(route.includes('public, max-age=300, stale-while-revalidate=86400'));
  assert.ok(route.includes('parseTopicFilter'), 'validates groups via canonical parser');
  assert.ok(route.includes('hydrateServingCards'), 'hydrates full decks from DB');
  assert.ok(route.includes('starterFeedCache'), 'caches responses hourly in memory');
  assert.ok(!route.includes('noteServedCardsForMedia'), 'stays side-effect free');
});

test('onboarding prefetches starter DB topics without invoking POST /api/feed', () => {
  const picker = read('src/components/TopicPicker.tsx');
  assert.ok(picker.includes('onSelectionChange?:'), 'TopicPicker exposes onSelectionChange');
  assert.ok(picker.includes("mode !== 'onboarding' || !onSelectionChange"));

  const app = read('src/App.tsx');
  assert.ok(app.includes('fetchStarterFeed({ limit: 12 })'), 'cold boot warms cache from starter');
  assert.ok(app.includes('peekWarmStartTopics('), 'boot reads warm cache non-destructively');
  assert.ok(app.includes('onSelectionChange={handleOnboardingSelectionChange}'));
  assert.ok(app.includes('getCachedStarterTopics('), 'picker done seeds from prefetched starter');
});
