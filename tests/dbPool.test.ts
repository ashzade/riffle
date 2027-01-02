/**
 * createPool (src/db/index.ts) SSL selection. Previously covered only as a
 * side effect of boot tests loading a developer's .env (real SQL_HOST), so
 * CI — no .env — measured the pool factory at ~59% and the coverage gate
 * swung with the checkout. These tests pin the branches directly.
 */
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../src/db/index.ts';

const KEYS = ['SQL_HOST', 'SQL_USER', 'SQL_PASSWORD', 'SQL_DB_NAME', 'SQL_SSL', 'SQL_SSL_CA', 'SQL_POOL_MAX'] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  global._postgresPool = undefined;
});

afterEach(async () => {
  if (global._postgresPool) await global._postgresPool.end().catch(() => {});
  global._postgresPool = undefined;
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test('createPool: a plain host gets no SSL and the configured connection fields', () => {
  process.env.SQL_HOST = 'db.example.internal';
  process.env.SQL_USER = 'riffle';
  process.env.SQL_PASSWORD = 'pw';
  process.env.SQL_DB_NAME = 'riffle';
  const pool = createPool();
  assert.equal(pool.options.host, 'db.example.internal');
  assert.equal(pool.options.user, 'riffle');
  assert.equal(pool.options.database, 'riffle');
  assert.equal(pool.options.ssl, undefined);
  // Second call returns the cached pool, not a new one.
  assert.equal(createPool(), pool);
});

test('createPool: a Supabase host enables TLS and merges the bundled CA', () => {
  process.env.SQL_HOST = 'aws-0-us-east-1.pooler.supabase.com';
  const pool = createPool();
  const ssl = pool.options.ssl as { rejectUnauthorized: boolean; ca?: string | string[] };
  assert.equal(ssl?.rejectUnauthorized, true);
  assert.ok(Array.isArray(ssl?.ca) && ssl.ca.length > 1, 'system roots plus bundled CA');
});

test('createPool: SQL_SSL=true forces TLS on a plain host; SQL_SSL=false disables it on Supabase', () => {
  process.env.SQL_HOST = 'db.example.internal';
  process.env.SQL_SSL = 'true';
  assert.equal((createPool().options.ssl as { rejectUnauthorized?: boolean })?.rejectUnauthorized, true);

  global._postgresPool = undefined;
  process.env.SQL_HOST = 'aws-0-us-east-1.pooler.supabase.com';
  process.env.SQL_SSL = 'false';
  assert.equal(createPool().options.ssl, undefined);
});
