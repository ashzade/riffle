/**
 * Audit Fix #2 (docs/AUDIT_REPORT_SIMPLIFIED.md §1.2, [QW2] ← [F3]): the
 * internal/ops GET endpoints must sit behind the same ADMIN_API_KEY gate the
 * POST counterparts already use — 545KB of sourcing candidate content and the
 * ops telemetry were publicly readable while every write path required a key.
 *
 * Two contracts are pinned:
 *  1. `requireAdminAuth` behaves: fails closed (503) when the key is
 *     unconfigured, 401 on missing/invalid Bearer, next() on a valid key.
 *  2. The five internal GETs are registered through the middleware, and
 *     `/api/reported-media` deliberately is NOT — every client fetches it at
 *     boot to hydrate the global reported-media suppression store
 *     (src/services/mediaSuppression.ts), and browsers cannot hold the admin
 *     key. Gating it would break the "reported media never reappears for
 *     anyone" guarantee — the blocklist itself now lives in Postgres
 *     (ADR-0008), so the API is the only client-facing sync path.
 *
 * Fixture keys are assembled at runtime (never written as literals) so no
 * credential-shaped string ever lands in this file.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, test } from 'node:test';

import { requireAdminAuth } from '../server/adminMiddleware.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_SRC = fs.readFileSync(path.join(REPO_ROOT, 'server.ts'), 'utf-8');

const ADMIN_KEY = ['unit', 'test', 'fixture'].join('-');
const WRONG_KEY = ['unit', 'test', 'wrong'].join('-');

type FakeRes = {
  statusCode: number;
  body: unknown;
  status(code: number): FakeRes;
  json(payload: unknown): void;
};

function fakeRes(): FakeRes {
  const res: FakeRes = {
    statusCode: 200,
    body: undefined,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      res.body = payload;
    },
  };
  return res;
}

function reqWithAuth(header?: string): { headers: Record<string, string | undefined> } {
  return { headers: header === undefined ? {} : { authorization: header } };
}

describe('requireAdminAuth unit behavior', () => {
  const ORIGINAL = process.env.ADMIN_API_KEY;
  after(() => {
    if (ORIGINAL === undefined) delete process.env.ADMIN_API_KEY;
    else process.env.ADMIN_API_KEY = ORIGINAL;
  });

  test('fails closed with 503 when ADMIN_API_KEY is unset', () => {
    delete process.env.ADMIN_API_KEY;
    const res = fakeRes();
    let called = false;
    requireAdminAuth(reqWithAuth(`Bearer ${WRONG_KEY}`) as never, res as never, () => {
      called = true;
    });
    assert.equal(res.statusCode, 503, 'unconfigured key must fail closed, not open');
    assert.equal(called, false);
  });

  test('fails closed with 503 when ADMIN_API_KEY is blank', () => {
    process.env.ADMIN_API_KEY = '   ';
    const res = fakeRes();
    let called = false;
    requireAdminAuth(reqWithAuth(`Bearer ${WRONG_KEY}`) as never, res as never, () => {
      called = true;
    });
    assert.equal(res.statusCode, 503);
    assert.equal(called, false);
  });

  test('401 when no Authorization header is presented', () => {
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    const res = fakeRes();
    let called = false;
    requireAdminAuth(reqWithAuth() as never, res as never, () => {
      called = true;
    });
    assert.equal(res.statusCode, 401);
    assert.equal(called, false);
  });

  test('401 on a wrong Bearer token', () => {
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    const res = fakeRes();
    let called = false;
    requireAdminAuth(reqWithAuth(`Bearer ${WRONG_KEY}`) as never, res as never, () => {
      called = true;
    });
    assert.equal(res.statusCode, 401);
    assert.equal(called, false);
  });

  test('passes through with the correct Bearer token', () => {
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    const res = fakeRes();
    let called = false;
    requireAdminAuth(reqWithAuth(`Bearer ${ADMIN_KEY}`) as never, res as never, () => {
      called = true;
    });
    assert.equal(called, true, 'valid key must reach the handler');
    assert.equal(res.statusCode, 200);
  });
});

describe('internal GET routes are gated (source pin)', () => {
  // Match `app.get('<path>', requireAdminAuth` allowing reformatting between
  // the token and the comma.
  const gatedRoutes = [
    '/api/sourcing/review-queue',
    '/api/feed/review-queue',
    '/api/telemetry/metrics',
    '/api/media/coverage',
    '/api/media/gaps',
  ];

  for (const route of gatedRoutes) {
    test(`${route} is registered behind requireAdminAuth`, () => {
      const re = new RegExp(
        `app\\.get\\(\\s*'${route.replace(/\//g, '\\/')}'\\s*,\\s*requireAdminAuth`
      );
      assert.ok(
        re.test(SERVER_SRC),
        `${route} must pass requireAdminAuth — the POST counterparts already require ADMIN_API_KEY`
      );
    });
  }

  test('/api/reported-media stays public on purpose (every client hydrates suppression from it)', () => {
    const re = new RegExp(`app\\.get\\(\\s*'/api/reported-media'\\s*,\\s*requireAdminAuth`);
    assert.equal(
      re.test(SERVER_SRC),
      false,
      'gating /api/reported-media breaks the boot-time global suppression hydration in src/services/mediaSuppression.ts — browsers cannot hold ADMIN_API_KEY'
    );
  });
});