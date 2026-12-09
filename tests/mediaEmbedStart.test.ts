/**
 * e11s01 — YouTube embed URL builder (R2: the trim window must be live).
 *
 * Spec: specs/tech-architecture/media-video-policy.md §3A R2. The resolver
 * computes a card-friendly start window (youtubeStart), but until now no code
 * emitted it: the embed URL was built inline with no start= param, so every
 * video played from 0:00.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildYouTubeEmbedUrl } from '../src/utils/youtubeEmbed.js';

test('emits the historical param set when no start is given', () => {
  const url = buildYouTubeEmbedUrl('dQw4w9WgXcQ', { origin: 'https://riffl.app' });
  assert.ok(url.startsWith('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?'));
  assert.ok(url.includes('autoplay=1'));
  assert.ok(url.includes('mute=1'));
  assert.ok(url.includes('loop=1'));
  assert.ok(url.includes('playlist=dQw4w9WgXcQ'));
  assert.ok(url.includes('playsinline=1'));
  assert.ok(url.includes('enablejsapi=1'));
  assert.ok(url.includes('origin=https%3A%2F%2Friffl.app'));
  assert.ok(!url.includes('start='), 'no start param when startSec is absent');
});

test('emits start= for a positive finite start', () => {
  const url = buildYouTubeEmbedUrl('abc123ABCDEF', { startSec: 61.7, origin: 'https://riffl.app' });
  assert.ok(url.includes('start=61'), 'fractional seconds floor to whole seconds');
});

test('omits start= for zero, negative, or non-finite values', () => {
  for (const startSec of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, undefined]) {
    const url = buildYouTubeEmbedUrl('abc123ABCDEF', { startSec, origin: 'https://riffl.app' });
    assert.ok(!url.includes('start='), `start=${String(startSec)} must not emit a start param`);
  }
});
