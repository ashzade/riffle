import { describe, it, expect } from 'vitest';
import { isPageLoadRequest, limitMessage } from '../server/rateLimit';

const req = (path: string) => ({ path } as never);

describe('rate limit scope (server/rateLimit.ts)', () => {
  it('counts the requests a flood makes', () => {
    for (const path of ['/', '/api/feed', '/api/telemetry/batch', '/api/proxy-image', '/share/123']) {
      expect(isPageLoadRequest(req(path), 'development')).toBe(false);
    }
  });

  it('skips what one dev page load fetches', () => {
    const pageLoad = [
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
    ];
    for (const path of pageLoad) expect(isPageLoadRequest(req(path), 'development')).toBe(true);
  });

  it('still counts the document and the API in production', () => {
    expect(isPageLoadRequest(req('/'), 'production')).toBe(false);
    expect(isPageLoadRequest(req('/api/feed'), 'production')).toBe(false);
    expect(isPageLoadRequest(req('/assets/index-3f9a1b.js'), 'production')).toBe(true);
  });

  it('never skips an /api path, whatever it is named', () => {
    // The asset test must not leak into the API: /api/feed/refresh is expensive, not a stylesheet
    // that happens to end in a dot-extension.
    expect(isPageLoadRequest(req('/api/feed.json'), 'development')).toBe(false);
    expect(isPageLoadRequest(req('/api/media/gaps/run'), 'production')).toBe(false);
  });

  it('treats a missing path as the document, which is counted', () => {
    expect(isPageLoadRequest(req(''), 'development')).toBe(false);
  });

  it('names the limit that tripped, so a browser message is actionable', () => {
    expect(limitMessage('feed', 30, 60_000)).toContain('feed: 30 per 1 min');
    expect(limitMessage('global', 100, 300_000)).toContain('global: 100 per 5 min');
  });
});
