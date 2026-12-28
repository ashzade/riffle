import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';

// Tests run with NODE_ENV unset (not production) so a missing JWT_SECRET uses
// the ephemeral dev secret. We set one explicitly so mint/verify are stable.
process.env.JWT_SECRET = 'test_secret_for_unit_tests_only';

import {
  mintDeviceToken,
  verifyDeviceToken,
  assertAuthConfig,
  isTransientDbError,
  getOrCreateDeviceUser,
} from '../server/auth.js';
import { readPoolTimeouts } from '../src/db/index.js';

test('auth: a freshly minted device token verifies back to the same deviceId', () => {
  const token = mintDeviceToken('device_abc123');
  const decoded = verifyDeviceToken(token);
  assert.ok(decoded, 'token should verify');
  assert.equal(decoded.deviceId, 'device_abc123');
  assert.equal(decoded.type, 'anonymous_device');
});

test('auth: a tampered token (changed payload) fails verification', () => {
  const token = mintDeviceToken('device_abc123');
  const [header, , sig] = token.split('.');
  // Forge a different deviceId but keep the original signature.
  const forgedPayload = Buffer.from(
    JSON.stringify({ deviceId: 'device_evil', type: 'anonymous_device' })
  ).toString('base64url');
  const forged = `${header}.${forgedPayload}.${sig}`;
  assert.equal(verifyDeviceToken(forged), null);
});

test('auth: an expired token is rejected', () => {
  const expired = jwt.sign(
    { deviceId: 'device_old', type: 'anonymous_device' },
    process.env.JWT_SECRET as string,
    { expiresIn: '-1s', issuer: 'riffle', audience: 'riffle-device' }
  );
  assert.equal(verifyDeviceToken(expired), null);
});

test('auth: a token with the wrong audience is rejected', () => {
  const wrongAud = jwt.sign(
    { deviceId: 'device_x', type: 'anonymous_device' },
    process.env.JWT_SECRET as string,
    { expiresIn: '1h', issuer: 'riffle', audience: 'some-other-audience' }
  );
  assert.equal(verifyDeviceToken(wrongAud), null);
});

test('auth: a token signed with a different secret is rejected', () => {
  const foreign = jwt.sign(
    { deviceId: 'device_x', type: 'anonymous_device' },
    'a_completely_different_secret',
    { expiresIn: '1h', issuer: 'riffle', audience: 'riffle-device' }
  );
  assert.equal(verifyDeviceToken(foreign), null);
});

test('auth: a garbage / malformed token returns null (never throws)', () => {
  assert.equal(verifyDeviceToken('not.a.jwt'), null);
  assert.equal(verifyDeviceToken(''), null);
  assert.equal(verifyDeviceToken('onlyonepart'), null);
});

test('auth: production boot requires JWT_SECRET (assertAuthConfig)', () => {
  const prev = process.env.NODE_ENV;
  const prevSecret = process.env.JWT_SECRET;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.JWT_SECRET;
    assert.throws(
      () => assertAuthConfig(),
      /JWT_SECRET is required in production/
    );
  } finally {
    process.env.NODE_ENV = prev;
    process.env.JWT_SECRET = prevSecret;
  }
});

function makeMockDb(behavior: () => Promise<unknown[]>) {
  let calls = 0;
  let usedUpsert = false;
  const mockDb = {
    insert() {
      return {
        values() {
          return {
            onConflictDoUpdate() {
              usedUpsert = true;
              return {
                returning() {
                  calls += 1;
                  return behavior();
                },
              };
            },
          };
        },
      };
    },
  };
  return {
    db: mockDb as unknown as Parameters<typeof getOrCreateDeviceUser>[1],
    getCalls: () => calls,
    usedUpsert: () => usedUpsert,
  };
}

test('auth: isTransientDbError detects wrapped pg-pool timeout and transient codes', () => {
  const inner = new Error('Connection terminated unexpectedly');
  const poolErr = new Error('Connection terminated due to connection timeout', { cause: inner });
  const drizzleErr = new Error('Failed query: select ...', { cause: poolErr });
  assert.equal(isTransientDbError(drizzleErr), true);

  assert.equal(isTransientDbError({ code: 'ECONNRESET', message: 'read ECONNRESET' }), true);
  assert.equal(isTransientDbError({ code: '57P01', message: 'terminating connection' }), true);
  assert.equal(isTransientDbError(new Error('syntax error at or near "FROM"')), false);
  assert.equal(isTransientDbError({ code: '23505', message: 'duplicate key value' }), false);

  const cycle: { message: string; cause?: unknown } = { message: 'boom' };
  cycle.cause = cycle;
  assert.equal(isTransientDbError(cycle), false);
});

test('auth: getOrCreateDeviceUser uses a single atomic upsert', async () => {
  const expected = { id: 42, deviceId: 'dev_1', createdAt: new Date(), lastActiveAt: new Date() };
  const mock = makeMockDb(async () => [expected]);
  const user = await getOrCreateDeviceUser('dev_1', mock.db);
  assert.equal(mock.usedUpsert(), true);
  assert.equal(mock.getCalls(), 1);
  assert.deepEqual(user, expected);
});

test('auth: getOrCreateDeviceUser retries once on transient connection timeout and succeeds', async () => {
  const expected = { id: 7, deviceId: 'dev_retry', createdAt: new Date(), lastActiveAt: new Date() };
  let attempt = 0;
  const mock = makeMockDb(async () => {
    attempt += 1;
    if (attempt === 1) {
      throw new Error('Failed query', {
        cause: new Error('Connection terminated due to connection timeout'),
      });
    }
    return [expected];
  });
  const user = await getOrCreateDeviceUser('dev_retry', mock.db);
  assert.equal(mock.getCalls(), 2);
  assert.deepEqual(user, expected);
});

test('auth: getOrCreateDeviceUser falls back after two transient failures', async () => {
  const mock = makeMockDb(async () => {
    throw new Error('Connection terminated unexpectedly');
  });
  const user = await getOrCreateDeviceUser('dev_down', mock.db);
  assert.equal(mock.getCalls(), 2);
  assert.equal(user.deviceId, 'dev_down');
  assert.equal(user.id, 0);
});

test('auth: getOrCreateDeviceUser does not retry non-transient errors', async () => {
  const mock = makeMockDb(async () => {
    throw Object.assign(new Error('invalid input syntax'), { code: '22P02' });
  });
  const user = await getOrCreateDeviceUser('dev_bad', mock.db);
  assert.equal(mock.getCalls(), 1);
  assert.equal(user.deviceId, 'dev_bad');
  assert.equal(user.id, 0);
});

test('db: readPoolTimeouts uses tuned defaults and respects valid env overrides', () => {
  assert.deepEqual(readPoolTimeouts({}), {
    queryTimeoutMs: 30_000,
    connectionTimeoutMs: 20_000,
    idleTimeoutMs: 30_000,
  });
  assert.deepEqual(
    readPoolTimeouts({
      SQL_QUERY_TIMEOUT_MS: '45000',
      SQL_CONNECTION_TIMEOUT_MS: '15000',
      SQL_IDLE_TIMEOUT_MS: '60000',
    }),
    {
      queryTimeoutMs: 45_000,
      connectionTimeoutMs: 15_000,
      idleTimeoutMs: 60_000,
    }
  );
  assert.deepEqual(
    readPoolTimeouts({
      SQL_QUERY_TIMEOUT_MS: 'not-a-number',
      SQL_CONNECTION_TIMEOUT_MS: '250',
      SQL_IDLE_TIMEOUT_MS: '-1000',
    }),
    {
      queryTimeoutMs: 30_000,
      connectionTimeoutMs: 20_000,
      idleTimeoutMs: 30_000,
    }
  );
});