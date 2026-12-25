import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  _clearLiveEditStateForTesting,
  buildLiveEditSnapshot,
  computeLiveBoost,
  getCachedLiveSnapshot,
  getLiveBoostMaxMultiplier,
  isEligibleLiveEdit,
  recordLiveEdit,
  type LiveEditEvent,
} from '../server/liveEditBooster.js';
import { applyFeedConfigEnvOverrides, getFeedConfig, resetFeedConfig } from '../src/config/feedConfig.js';

const NOW = Date.parse('2026-12-25T16:00:00Z');
const SEC = (ms: number) => Math.floor(ms / 1000);

function edit(over: Partial<LiveEditEvent> = {}): LiveEditEvent {
  return { wiki: 'enwiki', namespace: 0, type: 'edit', title: 'Ada Lovelace', user: 'Editor1', bot: false, timestamp: SEC(NOW - 5 * 60_000), ...over };
}
const at = (event: LiveEditEvent, now = NOW) => ({ event, at: eventTime(event, now) });
const eventTime = (event: LiveEditEvent, now: number) => (typeof event.timestamp === 'number' ? event.timestamp * 1000 : now);
const card = { title: 'Ada Lovelace', relatedTopics: [] as string[], metadata: {} as Record<string, never> };

beforeEach(() => {
  _clearLiveEditStateForTesting();
  resetFeedConfig();
});

test('one editor making many edits gives no boost', () => {
  const events = [0, 1, 2, 3].map((i) => at(edit({ user: 'Solo', timestamp: SEC(NOW - (5 + i) * 60_000) })));
  assert.equal(buildLiveEditSnapshot(events, NOW), null);
  assert.deepEqual(computeLiveBoost(card, null, 1.35), { multiplier: 1, matched: false });
});

test('three distinct editors give a boost with sustainedSince', () => {
  const events = [
    at(edit({ user: 'A', timestamp: SEC(NOW - 30 * 60_000) })),
    at(edit({ user: 'B', timestamp: SEC(NOW - 20 * 60_000) })),
    at(edit({ user: 'C', timestamp: SEC(NOW - 10 * 60_000) })),
  ];
  const snap = buildLiveEditSnapshot(events, NOW);
  assert.ok(snap);
  const entry = snap.entries.get('adalovelace');
  assert.ok(entry);
  assert.equal(entry.sustainedSince, NOW - 10 * 60_000);
  assert.ok(Math.abs(entry.news - Math.log2(3)) < 1e-9);
  const boost = computeLiveBoost(card, snap, 1.35);
  assert.equal(boost.matched, true);
  assert.ok(boost.multiplier > 1 && boost.multiplier <= 1.35);
});

test('related-topic match boosts; single theme token does not', () => {
  const events = ['A', 'B', 'C'].map((u) => at(edit({ user: u, title: 'Ada Lovelace' })));
  const snap = buildLiveEditSnapshot(events, NOW)!;
  const rel = computeLiveBoost({ title: 'Analytical Engine', relatedTopics: ['Ada Lovelace'] }, snap, 1.35);
  assert.equal(rel.matched, true);
  const single = computeLiveBoost({ title: 'Ada', relatedTopics: [] }, snap, 1.35);
  assert.equal(single.matched, false);
});

test('window expiry: edits older than 60 minutes are pruned', () => {
  const events = [
    at(edit({ user: 'A', timestamp: SEC(NOW - 70 * 60_000) })),
    at(edit({ user: 'B', timestamp: SEC(NOW - 65 * 60_000) })),
    at(edit({ user: 'C', timestamp: SEC(NOW - 61 * 60_000) })),
  ];
  assert.equal(buildLiveEditSnapshot(events, NOW), null);
});

test('filters bot / non-enwiki / namespace / empty-title / bad type', () => {
  assert.equal(isEligibleLiveEdit(edit({ bot: true })), false);
  assert.equal(isEligibleLiveEdit(edit({ wiki: 'frwiki' })), false);
  assert.equal(isEligibleLiveEdit(edit({ namespace: 1 })), false);
  assert.equal(isEligibleLiveEdit(edit({ title: '  ' })), false);
  assert.equal(isEligibleLiveEdit(edit({ type: 'categorize' })), false);
  assert.equal(isEligibleLiveEdit(edit({ type: 'new' })), true);
  assert.equal(isEligibleLiveEdit(edit()), true);
});

test('stream-down (null snapshot) is fail-open trend-only', () => {
  _clearLiveEditStateForTesting();
  assert.equal(getCachedLiveSnapshot(NOW), null);
  assert.deepEqual(computeLiveBoost(card, null), { multiplier: 1, matched: false });
  recordLiveEdit(edit({ bot: true }), NOW);
  assert.equal(getCachedLiveSnapshot(NOW), null);
});

test('recordLiveEdit + cached snapshot round trip', () => {
  for (const u of ['A', 'B', 'C']) recordLiveEdit(edit({ user: u }), NOW);
  assert.ok(getCachedLiveSnapshot(NOW));
});

test('LIVE_BOOST_MAX_MULTIPLIER clamps to [1.0, 2.0], default 1.35', () => {
  assert.equal(getLiveBoostMaxMultiplier(), 1.35);
  process.env.LIVE_BOOST_MAX_MULTIPLIER = '5';
  assert.equal(getLiveBoostMaxMultiplier(), 2);
  process.env.LIVE_BOOST_MAX_MULTIPLIER = '0.5';
  assert.equal(getLiveBoostMaxMultiplier(), 1);
  delete process.env.LIVE_BOOST_MAX_MULTIPLIER;
});

test('flag defaults ON and env override works', () => {
  assert.equal(getFeedConfig().flags.wikimediaLiveBoost, true);
  applyFeedConfigEnvOverrides({ FF_WIKIMEDIA_LIVE_BOOST: 'false' });
  assert.equal(getFeedConfig().flags.wikimediaLiveBoost, false);
});
