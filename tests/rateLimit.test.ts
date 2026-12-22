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
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPageLoadRequest, limitMessage, LIMIT_POLICIES, resolveTrustProxy } from '../server/rateLimit';
import { runAdapter } from '../server/mediaSources/index';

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
    // The asset test must not leak into the API: /api/media/signal is an endpoint,
    // not a stylesheet that happens to end in a dotted extension.
    assert.equal(isPageLoadRequest(req('/api/feed.json'), 'development'), false);
    assert.equal(isPageLoadRequest(req('/api/media/signal'), 'production'), false);
  });

  it('treats a missing path as the document, which is counted', () => {
    assert.equal(isPageLoadRequest(req(''), 'development'), false);
  });

  it('names the limit that tripped, so a browser message is actionable', () => {
    assert.match(limitMessage('feed', 30, 60_000), /feed: 30 per 1 min/);
    assert.match(limitMessage('global', 100, 300_000), /global: 100 per 5 min/);
  });
});

describe('request budgets (server/rateLimit.ts LIMIT_POLICIES)', () => {
  /**
   * What the loudest legitimate client minute costs. The client's live discovery pass fans out to
   * dozens of proxied Wikipedia calls, a media resolution per card with an empty slot, an
   * eligibility batch per chunk of candidates and a telemetry flush or two — measured against a
   * real boot by `npm run deck:e2e`, which replays this shape and fails if the feed 429s during it.
   */
  const LOUDEST_LEGITIMATE_MINUTE = 100;

  it('counts everything in one minute, so a budget refills while a reader is still reading', () => {
    for (const [scope, policy] of Object.entries(LIMIT_POLICIES)) {
      assert.equal(policy.windowMs, 60_000, scope);
      assert.ok(Number.isInteger(policy.max) && policy.max > 0, `${scope}: ${policy.max}`);
    }
  });

  it('leaves the flood guard above the loudest minute a real session makes', () => {
    // The global bucket is shared by every /api path, so when it is smaller than a discovery pass
    // it refuses telemetry, eligibility and the feed at once — three endpoints 429ing together is
    // the signature of this bug, not of three separate ones.
    assert.ok(
      LIMIT_POLICIES.global.max > LOUDEST_LEGITIMATE_MINUTE,
      `global is ${LIMIT_POLICIES.global.max}; a discovery pass alone is ~${LOUDEST_LEGITIMATE_MINUTE} requests`
    );
  });

  it('does not let discovery spend the feed budget', () => {
    // /api/wikimedia used to sit in the feed's 30-per-minute bucket. One pass makes far more calls
    // than that, so the next /api/feed was refused and the reader saw no topics.
    assert.ok(LIMIT_POLICIES.wikimedia.max > LIMIT_POLICIES.feed.max, 'a pass must not starve the feed');
    assert.ok(LIMIT_POLICIES.media.max > LIMIT_POLICIES.feed.max, 'one resolution per card is not flooding');
    assert.ok(LIMIT_POLICIES.read.max > LIMIT_POLICIES.feed.max, 'turning the pages of a deck is not flooding');
  });

  it('prices the buckets in the order the requests cost', () => {
    const { admin, write, feed, eligibility, proxy, wikimedia, media, read, global } = LIMIT_POLICIES;
    assert.ok(admin.max < write.max, 'admin actions are typed, reader actions are not');
    assert.ok(write.max <= feed.max && feed.max <= eligibility.max);
    assert.ok(eligibility.max < proxy.max, 'a proxy call is cheaper than a gate run');
    // A media resolution can fan out upstream; a proxied JSON read cannot, but a discovery pass
    // issues dozens of them. So: media stays tighter than wikimedia, and both stay under paging.
    assert.ok(proxy.max < media.max && media.max < wikimedia.max && wikimedia.max < read.max);
    assert.ok(read.max < global.max);
    assert.ok(Object.keys(LIMIT_POLICIES).includes('global'));
  });
});

describe('reverse proxy trust (resolveTrustProxy)', () => {
  it('defaults to 1 hop and avoids permissive boolean true', () => {
    assert.equal(resolveTrustProxy(undefined), 1);
    assert.equal(resolveTrustProxy(''), 1);
    assert.equal(resolveTrustProxy('true'), 1);
    assert.equal(resolveTrustProxy('false'), false);
    assert.equal(resolveTrustProxy('2'), 2);
    assert.equal(resolveTrustProxy('0'), 0);
    assert.equal(resolveTrustProxy('loopback'), 'loopback');
  });

  it('handles X-Forwarded-For cleanly in express-rate-limit without ValidationError', async () => {
    const errors: unknown[] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
    let server: http.Server | undefined;
    try {
      const app = express();
      app.set('trust proxy', resolveTrustProxy(undefined));
      app.use(
        rateLimit({
          windowMs: 60_000,
          max: 2,
          standardHeaders: true,
          legacyHeaders: false,
        })
      );
      app.get('/api/ping', (_req, res) => res.json({ ok: true }));

      server = http.createServer(app);
      await new Promise<void>((resolve) => {
        server!.listen(0, '127.0.0.1', () => resolve());
      });
      const { port } = server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${port}/api/ping`;

      const r1 = await fetch(baseUrl, { headers: { 'X-Forwarded-For': '203.0.113.10' } });
      const r2 = await fetch(baseUrl, { headers: { 'X-Forwarded-For': '203.0.113.10' } });
      const r3 = await fetch(baseUrl, { headers: { 'X-Forwarded-For': '203.0.113.10' } });
      const otherClient = await fetch(baseUrl, { headers: { 'X-Forwarded-For': '198.51.100.77' } });

      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      assert.equal(r3.status, 429);
      assert.equal(otherClient.status, 200);
      assert.equal(errors.length, 0);
    } finally {
      if (server) {
        await new Promise<void>((resolve, reject) => {
          server!.close((err) => (err ? reject(err) : resolve()));
        });
      }
      console.error = origError;
    }
  });
});

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

function adapterForTest(
  id: string,
  search: (...args: unknown[]) => Promise<unknown>,
  qps = 1000
): never {
  return {
    id,
    tier: 'free',
    kinds: ['video'],
    applies: () => true,
    search: (...args: unknown[]) => search(...args),
    rateLimit: { qps },
  } as never;
}

function adapterBudget(): { signal: AbortSignal; rungsLeft: number } {
  return { signal: new AbortController().signal, rungsLeft: 1 };
}

describe('media adapter timing (server/mediaSources/index.ts)', () => {
  it('starts the first call immediately and preserves spacing for later calls', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const calls: number[] = [];
    const adapter = adapterForTest('timing-regression', () => {
      calls.push(Date.now());
      return Promise.resolve([]);
    }, 2);

    try {
      const first = runAdapter(adapter, {} as never, adapterBudget(), 1000);
      const second = runAdapter(adapter, {} as never, adapterBudget(), 1000);
      await flushMicrotasks();
      assert.deepEqual(calls, [0]);

      t.mock.timers.tick(499);
      await flushMicrotasks();
      assert.deepEqual(calls, [0]);

      t.mock.timers.tick(1);
      await flushMicrotasks();
      assert.deepEqual(calls, [0, 500]);
      await Promise.all([first, second]);
    } finally {
      t.mock.timers.reset();
    }
  });

  it('clears the timeout when an adapter search rejects', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    let searchSignal: AbortSignal | undefined;
    const adapter = adapterForTest('cleanup-regression', (...args: unknown[]) => {
      searchSignal = (args[1] as { signal: AbortSignal }).signal;
      return Promise.reject(new Error('boom'));
    });

    try {
      const pending = runAdapter(adapter, {} as never, adapterBudget(), 1000);
      await flushMicrotasks();
      // The old queue waited one millisecond before the first call; advancing
      // one tick keeps this regression test from hanging on that implementation.
      t.mock.timers.tick(1);
      const result = await pending;
      assert.equal(result.step.status, 'error');
      assert.ok(searchSignal);

      t.mock.timers.tick(1000);
      assert.equal(searchSignal?.aborted, false);
    } finally {
      t.mock.timers.reset();
    }
  });
});


describe('readLimiter registration (server.ts)', () => {
  const serverSource = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'server.ts'), 'utf8');

  function registrationSignature(route: string): string {
    const needle = `app.get('${route}'`;
    const start = serverSource.indexOf(needle);
    assert.notEqual(start, -1, `route not found in server.ts: ${route}`);
    const end = serverSource.indexOf('=>', start);
    assert.notEqual(end, -1, `handler arrow not found for route: ${route}`);
    return serverSource.slice(start, end);
  }

  it('guards each pool-read route with readLimiter before its handler', () => {
    for (const route of [
      '/api/topics/serving-groups',
      '/api/topics/curated',
      '/api/share/topic',
      '/api/topics/:id/chapters',
    ]) {
      assert.match(
        registrationSignature(route),
        /app\.get\('[^']+',\s*readLimiter,/,
        `${route} must register readLimiter before its handler`
      );
    }
  });
});
