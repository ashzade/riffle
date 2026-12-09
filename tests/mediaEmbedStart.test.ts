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
import { cardFriendlyStartSec } from '../server/mediaScoring.js';
import { deckExtrasFromCard, archiveDeckToCard } from '../server/archiveDeck.js';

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

// --- Task 8: the start window the resolver computes must reach the embed -----

test('cardFriendlyStartSec: the YouTube adapter\u0027s 10%-in window, shared', () => {
  assert.equal(cardFriendlyStartSec(60), undefined, 'short videos play from the top');
  assert.equal(cardFriendlyStartSec(120), undefined);
  assert.equal(cardFriendlyStartSec(600), 60, '10% of 600 = 60s');
  assert.equal(cardFriendlyStartSec(1000), 100);
  assert.equal(cardFriendlyStartSec(undefined), undefined);
  assert.equal(cardFriendlyStartSec(Number.NaN), undefined);
});

test('the embed URL is what the viewer builds — start rides through', () => {
  const start = cardFriendlyStartSec(1000);
  const url = buildYouTubeEmbedUrl('vid12345678', { startSec: start, origin: 'https://riffl.app' });
  assert.ok(url.includes('start=100'));
});

test('youtubeStart survives the archive deckExtras round-trip (e11s01-8)', () => {
  const card = {
    id: 'rt-topic',
    title: 'Round Trip',
    sourceUrl: 'https://en.wikipedia.org/wiki/X',
    mediaType: 'video' as const,
    youtubeVideoId: 'rtvid000001',
    youtubeStart: 120,
    hookSection: { title: 'Hook', rawText: 'hook text' },
    facts: Array.from({ length: 5 }, (_, i) => ({
      id: `f${i}`,
      title: `Fact ${i}`,
      text: `fact ${i} text`,
      mediaType: 'image' as const,
    })),
    metadata: { curationType: 'automatic' as const, slotIndex: 0 },
  };
  const extras = deckExtrasFromCard(card);
  assert.equal(extras.youtubeStart, 120, 'deckExtras must capture youtubeStart');
  assert.equal(extras.hook?.youtubeStart, 120);
  const rebuilt = archiveDeckToCard({
    topic: { id: 'rt-topic', title: 'Round Trip', extract: 'x', category: '', tags: [], sourceName: null, sourceLabel: null, sourceUrl: null },
    slides: [
      { slideIndex: 0, cardType: 'hook' as const, headline: 'Hook', body: 'hook text', mediaType: 'video' as const, mediaUrl: 'yt:rtvid000001', mediaAttribution: null, quote: null, sourceLabel: null, sourceUrl: null },
      ...card.facts.map((f: any, i: number) => ({ slideIndex: i + 1, cardType: 'fact' as const, headline: f.title, body: f.text, mediaType: 'image' as const, mediaUrl: `https://img/${i}.jpg`, mediaAttribution: null, quote: null, sourceLabel: null, sourceUrl: null })),
    ],
    metadata: { deckExtras: extras },
  });
  assert.ok(rebuilt, 'rebuilt card');
  assert.equal(rebuilt.youtubeStart, 120, 'rebuilt card must restore youtubeStart');
});
