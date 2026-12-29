/**
 * BUG-2026-12-10T17-08-00Z — interactive resolve can never fetch YouTube or
 * Pixabay: both budget floors reject `(youtubePriority ?? 0) < 0.5` and no
 * caller ever set the priority, so every live-harvested topic and every
 * post-report replacement was image-only, deterministically.
 *
 * The fix: the /api/media/resolve entry passes a priority that satisfies the
 * floors, while the floor semantics themselves are preserved (an explicit
 * unset/zero priority is still skipped — the budget guard is not removed).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

process.env.MEDIA_FLAG_VIDEOS = 'true';
process.env.YOUTUBE_API_KEY = ['bug', 'interactive', 'priority', '0123456789'].join('-');
process.env.YOUTUBE_LICENSE_MODE = 'embeddable';

import { youtubeSpendAllowed } from '../server/mediaSources/youtube.js';
import { pixabaySpendAllowed } from '../server/mediaSources/pixabay.js';
import { INTERACTIVE_MEDIA_PRIORITY, resolveMediaForCard } from '../server/mediaResolver.js';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

test('interactive resolve priority satisfies both budget floors', () => {
  assert.ok(
    INTERACTIVE_MEDIA_PRIORITY >= 0.5,
    `INTERACTIVE_MEDIA_PRIORITY (${INTERACTIVE_MEDIA_PRIORITY}) must clear the default 0.5 floor`
  );
  assert.equal(youtubeSpendAllowed('interactive', INTERACTIVE_MEDIA_PRIORITY), true);
  assert.equal(pixabaySpendAllowed('interactive', INTERACTIVE_MEDIA_PRIORITY), true);
});

test('an unset priority is still floor-gated (budget guard preserved)', () => {
  // The floors must keep rejecting missing/zero priority — the fix wires a
  // producer, it does not delete the guard.
  assert.equal(youtubeSpendAllowed('interactive'), false);
  assert.equal(youtubeSpendAllowed('interactive', 0), false);
  assert.equal(pixabaySpendAllowed('interactive'), false);
  assert.equal(pixabaySpendAllowed('interactive', 0), false);
});

test('/api/media/resolve passes the priority into interactive resolves', async () => {
  // server.ts starts listening on import, so the handler is pinned by
  // source contract: the interactive resolve call must carry the priority.
  const src = readFileSync(new URL('../server.ts', import.meta.url), 'utf-8');
  const routeStart = src.indexOf("'/api/media/resolve'");
  assert.ok(routeStart > 0, 'server.ts must define the /api/media/resolve route');
  const handler = src.slice(routeStart, routeStart + 3000);
  const callSite = handler.match(/resolveMediaForCard\([\s\S]*?\);/)?.[0] ?? '';
  assert.ok(callSite, '/api/media/resolve must call resolveMediaForCard');
  assert.match(
    callSite,
    /mode:\s*'interactive'[\s\S]*youtubePriority:\s*INTERACTIVE_MEDIA_PRIORITY/,
    '/api/media/resolve must call resolveMediaForCard with mode interactive AND youtubePriority'
  );
  assert.match(src, /INTERACTIVE_MEDIA_PRIORITY/, 'server.ts must import the constant');
});

test('interactive resolve with priority attempts the YouTube search', async () => {
  const calls: string[] = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('/youtube/v3/search')) return json({ items: [] });
    // Everything else in the cascade: benign empty.
    return new Response('', { status: 404 });
  }) as typeof fetch;
  try {
    await resolveMediaForCard(
      'Kola Superdeep Borehole',
      '',
      false,
      undefined,
      'Soviet ultra-deep scientific drilling project in the Urals',
      { mode: 'interactive', youtubePriority: INTERACTIVE_MEDIA_PRIORITY }
    );
  } finally {
    globalThis.fetch = origFetch;
  }
  assert.ok(
    calls.some((u) => u.includes('/youtube/v3/search')),
    'interactive resolve with a valid priority must reach the YouTube search endpoint'
  );
});

test('interactive resolve without priority never reaches YouTube (regression pin)', async () => {
  const calls: string[] = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('/youtube/v3/search')) return json({ items: [] });
    return new Response('', { status: 404 });
  }) as typeof fetch;
  try {
    await resolveMediaForCard(
      'Kola Superdeep Borehole',
      '',
      false,
      undefined,
      'Soviet ultra-deep scientific drilling project in the Urals',
      { mode: 'interactive' } // no youtubePriority — the exact bug shape
    );
  } finally {
    globalThis.fetch = origFetch;
  }
  assert.ok(
    !calls.some((u) => u.includes('/youtube/v3/search')),
    'interactive resolve without priority must stay floor-gated (no YouTube spend)'
  );
});