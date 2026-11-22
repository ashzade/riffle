import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { db } from '../src/db/index.ts';
import { users } from '../src/db/schema.ts';
import { eq } from 'drizzle-orm';

/**
 * JWT signing secret for device tokens.
 *
 * GA safety: there is NO hardcoded fallback. In production a missing
 * JWT_SECRET is a fatal misconfiguration — anyone could otherwise mint a
 * token for any deviceId and read/write that device's bookmarks. The
 * check runs at module load and again explicitly at boot (see
 * `assertAuthConfig`), so a bad deploy fails fast before binding a port.
 *
 * Local development: when NODE_ENV !== 'production' and JWT_SECRET is unset,
 * an ephemeral random secret is generated for this process only. Tokens do
 * not survive a restart, which is the correct dev behavior.
 */
function loadJwtSecret(): string {
  const fromEnv = process.env.JWT_SECRET;
  if (fromEnv && fromEnv.trim().length > 0) return fromEnv;
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'JWT_SECRET is required in production. Set a strong random secret ' +
        '(e.g. `openssl rand -hex 32`) so device tokens cannot be forged.'
    );
  }
  // Dev-only ephemeral secret — never commit, never reuse across restarts.
  return crypto.randomBytes(32).toString('hex');
}

const JWT_SECRET = loadJwtSecret();

/** Token audience/issuer — bind tokens to this service. */
const JWT_OPTIONS: jwt.SignOptions = {
  expiresIn: '30d',
  issuer: 'riffle',
  audience: 'riffle-device',
};

const JWT_VERIFY_OPTIONS: jwt.VerifyOptions = {
  issuer: 'riffle',
  audience: 'riffle-device',
};

/**
 * Boot-time guard: re-checks that the auth config is valid. Called from
 * `startServer()` so a misconfigured production deploy fails before binding
 * a port rather than minting forgeable tokens at runtime.
 */
export function assertAuthConfig(): void {
  const secret = process.env.JWT_SECRET;
  if (process.env.NODE_ENV === 'production' && (!secret || secret.trim().length === 0)) {
    throw new Error('JWT_SECRET is required in production');
  }
}

export interface DeviceTokenPayload {
  deviceId: string;
  type: 'anonymous_device';
  iat?: number;
  exp?: number;
}

/**
 * Mints an anonymous JWT token valid for 30 days.
 */
export function mintDeviceToken(deviceId: string): string {
  return jwt.sign(
    { deviceId, type: 'anonymous_device' } as DeviceTokenPayload,
    JWT_SECRET,
    JWT_OPTIONS
  );
}

/**
 * Verifies and decodes a device JWT token. Returns null for expired,
 * tampered, or wrong-audience/issuer tokens.
 */
export function verifyDeviceToken(token: string): DeviceTokenPayload | null {
  try {
    const decoded = jwt.verify(token, JWT_SECRET, JWT_VERIFY_OPTIONS) as DeviceTokenPayload;
    if (decoded && decoded.deviceId) {
      return decoded;
    }
  } catch {
    // Expired or invalid token
  }
  return null;
}

/**
 * Ensures user record exists in PostgreSQL users table
 */
export async function getOrCreateDeviceUser(deviceId: string) {
  try {
    const existing = await db.select().from(users).where(eq(users.deviceId, deviceId)).limit(1);
    if (existing.length > 0) {
      // Touch last_active_at
      await db.update(users).set({ lastActiveAt: new Date() }).where(eq(users.deviceId, deviceId));
      return existing[0];
    }

    const inserted = await db
      .insert(users)
      .values({
        deviceId,
      })
      .onConflictDoNothing()
      .returning();

    return inserted[0] || (await db.select().from(users).where(eq(users.deviceId, deviceId)).limit(1))[0];
  } catch (err) {
    console.error('[Auth] Database error in getOrCreateDeviceUser:', err);
    return { deviceId, id: 0, createdAt: new Date() };
  }
}