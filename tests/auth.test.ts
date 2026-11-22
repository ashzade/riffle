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
} from '../server/auth.js';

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