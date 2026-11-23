/**
 * What the request budget is for.
 *
 * The limits were written to protect endpoints that cost the server something. They must not
 * count the requests a browser makes to draw the app — in development that is roughly a hundred
 * per page load, because Vite's middleware mode serves every source module through the same
 * Express app the global limiter is mounted on. See docs/v2/riffle-deck-app-bridge.md ("Too many
 * requests") for what the user saw when it did.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isPageLoadRequest, limitMessage } from '../server/rateLimit';

const req = (path: string) => ({ path } as never);

describe('rate limit scope (server/rateLimit.ts)', () => {
  it('counts the requests a flood makes', () => {
    for (const path of ['/', '/api/feed', '/api/telemetry/batch', '/api/proxy-image', '/share/123']) {
      assert.equal(isPageLoadRequest(req(path), 'development'), false, path);
    }
  });

  it('skips what one dev page load fetches', () => {
    for (const path of [
      '/src/main.tsx',
      '/src/App.tsx',
      '/src/index.css',
      '/@vite/client',
      '/@react-refresh',
      '/@fs/Users/someone/project/src/App.tsx',
      '/node_modules/.vite/deps/react.js',
      '/favicon.svg',
      '/assets/index-3f9a1b.js',
      '/assets/index-3f9a1b.js.map',
    ]) {
      assert.equal(isPageLoadRequest(req(path), 'development'), true, path);
    }
  });

  it('still counts the document and the API in production', () => {
    assert.equal(isPageLoadRequest(req('/'), 'production'), false);
    assert.equal(isPageLoadRequest(req('/api/feed'), 'production'), false);
    assert.equal(isPageLoadRequest(req('/assets/index-3f9a1b.js'), 'production'), true);
  });

  it('never skips an /api path, whatever it is named', () => {
    // The asset test must not leak into the API: /api/feed/refresh is expensive, not a
    // stylesheet that happens to end in a dotted extension.
    assert.equal(isPageLoadRequest(req('/api/feed.json'), 'development'), false);
    assert.equal(isPageLoadRequest(req('/api/media/gaps/run'), 'production'), false);
  });

  it('treats a missing path as the document, which is counted', () => {
    assert.equal(isPageLoadRequest(req(''), 'development'), false);
  });

  it('names the limit that tripped, so a browser message is actionable', () => {
    assert.match(limitMessage('feed', 30, 60_000), /feed: 30 per 1 min/);
    assert.match(limitMessage('global', 100, 300_000), /global: 100 per 5 min/);
  });
});
