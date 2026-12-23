import test from 'node:test';
import assert from 'node:assert/strict';

const { isUpgradeCandidate, isStrictlyBetter } = await import('../server/contentPool.js');
import type { RiffleCard } from '../server/types.js';
import type { ResolvedMedia } from '../server/mediaResolver.js';

const base = { title: 'Zephyrmine Quartzport Lanternhill', addedAt: '2026-01-01T00:00:00Z' } as RiffleCard;
const goodVideo = { ...base, mediaType: 'video' as const, mediaTier: 2 as const, videoUrl: 'https://upload.wikimedia.org/x.webm' };
const now = Date.now();

test('ADR-0019: media-bearing card is re-evaluated once its clock expires', () => {
  assert.ok(isUpgradeCandidate({ ...goodVideo, nextUpgradeAt: now - 1 }, now), 'expired clock is due');
  assert.ok(isUpgradeCandidate({ ...goodVideo, nextUpgradeAt: undefined }, now), 'never evaluated is due once');
  assert.ok(!isUpgradeCandidate({ ...goodVideo, nextUpgradeAt: now + 60_000 }, now), 'cooldown holds it back');
});

test('ADR-0019: incumbent better than candidate keeps its media', () => {
  const weaker: ResolvedMedia = { mediaType: 'image', mediaTier: 4, mediaSource: 'Wikipedia', mediaUrl: 'https://example.org/x.jpg' };
  assert.ok(!isStrictlyBetter(goodVideo, weaker), 'tier-4 image must not replace a tier-2 video');
});

test('ADR-0019: strictly better candidate replaces the incumbent', () => {
  const better: ResolvedMedia = { mediaType: 'video', mediaTier: 1, mediaSource: 'Wikimedia Commons', videoUrl: 'https://upload.wikimedia.org/y.webm' };
  assert.ok(isStrictlyBetter(goodVideo, better), 'tier-1 video beats tier-2 video');
});
