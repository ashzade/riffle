/**
 * BUG-2026-12-11T15-00-00Z (Part B) — the chronically dead sources are out of
 * the cheap fan-out.
 *
 * Evidence (BUG-2026-12-11T04-22-00Z): `loc` errored on 100% of resolutions
 * (1869/1869), `europeana` on 100% (1243/1243), `smithsonian` hit 0.4%
 * (7657/7693 empty), and `archive` scored 0 hits in 2373 resolutions — while
 * each still cost ~1–2 s inside every parallel fan-out. The adapters stay
 * registered (code path intact); only the default fan-out excludes them.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import type { MediaCandidate, TopicProfile } from '../server/types.ts';
import type { MediaSourceAdapter } from '../server/mediaSources/index.ts';

const { registerAdapter, applicableAdapters, getAdapter } = await import(
  '../server/mediaSources/index.ts'
);

function fakeAdapter(id: string): MediaSourceAdapter {
  return {
    id,
    tier: 2,
    kinds: ['image'],
    applies: () => true,
    search: async (): Promise<MediaCandidate[]> => [],
    rateLimit: { qps: 1 },
  };
}

const DEAD_IDS = ['loc', 'europeana', 'archive', 'smithsonian'];
for (const id of DEAD_IDS) registerAdapter(fakeAdapter(id));
registerAdapter(fakeAdapter('control-source'));

test('the four dead adapters are excluded from the default cheap fan-out', () => {
  const profile = { title: 'Some topic', category: 'Science' } as TopicProfile;
  const ids = applicableAdapters(profile).map((a) => a.id);
  for (const id of DEAD_IDS) {
    assert.ok(!ids.includes(id), `${id} must not run in the default fan-out`);
  }
  assert.ok(ids.includes('control-source'), 'healthy adapters still run');
});

test('the dead adapters stay registered so they can be re-enabled', () => {
  for (const id of DEAD_IDS) {
    assert.ok(getAdapter(id), `${id} remains in the registry (re-enable by removing it from the disabled list)`);
  }
});