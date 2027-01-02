// story: e13s01 — warm-start rows must paint at first render so "Start
// scrolling" targets a real topic instead of the loader slide. The previous
// bootFeedPending gate rendered NO_TOPICS until the first /api/feed settled,
// which made scrollToTopic(0) take the loader branch (FeedContainer).
// The warmStartTouchedRef swap guard must survive: the live batch may still
// replace untouched warm rows, but never swap under a touched feed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (rel: string) => fs.readFileSync(path.resolve(import.meta.dirname, '..', rel), 'utf8');

test('App.tsx no longer gates the feed on bootFeedPending / NO_TOPICS', () => {
  const app = read('src/App.tsx');
  assert.ok(!app.includes('bootFeedPending'), 'bootFeedPending gate must be removed');
  assert.ok(!app.includes('NO_TOPICS'), 'NO_TOPICS placeholder must be removed');
  assert.ok(!app.includes('BOOT_FEED_REVEAL_GRACE_MS'), 'reveal grace timer must be removed');
});

test('warm-start swap guard (warmStartTouchedRef) is preserved', () => {
  const app = read('src/App.tsx');
  assert.ok(app.includes('warmStartTouchedRef.current'));
  assert.ok(app.includes('return [...prev, ...unseen];'), 'touched feeds must append, not swap');
});

test('warm buffer deepened: WARM_START_TOPIC_COUNT=4, FRESH_CACHE_MAX_ITEMS=16', () => {
  const cfg = read('src/config/feedConfig.ts');
  assert.match(cfg, /export const WARM_START_TOPIC_COUNT = 4;/);
  assert.match(cfg, /export const FRESH_CACHE_MAX_ITEMS = 16;/);
  assert.match(cfg, /export const FRESH_CACHE_TTL_MS = 24 \* 60 \* 60 \* 1000;/, 'TTL unchanged');
});
