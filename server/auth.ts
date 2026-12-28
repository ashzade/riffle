import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { db } from '../src/db/index.ts';
import { users } from '../src/db/schema.ts';

/**
 * JWT signing secret for device tokens.
 *
 * GA safety: there is NO hardcoded fallback. In production a missing
 * JWT_SECRET is a fatal misconfiguration. The check runs at module load and
 * again explicitly at boot (see `assertAuthConfig`).
 *
 * Local development: when NODE_ENV !== 'production' and JWT_SECRET is unset,
 * an ephemeral random secret is generated for this process only.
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
  return crypto.randomBytes(32).toString('hex');
}

const JWT_SECRET = loadJwtSecret();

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

const TRANSIENT_DB_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ECONNREFUSED',
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
  '08000', // connection_exception
  '08003', // connection_does_not_exist
  '08006', // connection_failure
]);

const TRANSIENT_DB_MESSAGE =
  /connection terminated|connection timeout|timeout expired|server closed the connection|socket hang up|client has encountered a connection error/i;

/**
 * Returns true when `err` (or a wrapped `cause` in Drizzle / pg-pool errors)
 * looks like a transient connection drop or cold-connect timeout worth one retry.
 */
export function isTransientDbError(err: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = err;
  for (let depth = 0; depth < 6 && current && typeof current === 'object'; depth++) {
    if (seen.has(current)) break;
    seen.add(current);
    const record = current as { code?: unknown; message?: unknown; cause?: unknown };
    if (typeof record.code === 'string' && TRANSIENT_DB_CODES.has(record.code)) {
      return true;
    }
    if (typeof record.message === 'string' && TRANSIENT_DB_MESSAGE.test(record.message)) {
      return true;
    }
    current = record.cause;
  }
  return false;
}

async function upsertDeviceUser(deviceId: string, dbHandle: typeof db) {
  const now = new Date();
  const rows = await dbHandle
    .insert(users)
    .values({ deviceId, lastActiveAt: now })
    .onConflictDoUpdate({
      target: users.deviceId,
      set: { lastActiveAt: now },
    })
    .returning();

  return rows[0] ?? { deviceId, id: 0, createdAt: now, lastActiveAt: now };
}

/**
 * Ensures user record exists in PostgreSQL users table via a single atomic
 * upsert, retrying once on transient connection errors before falling back.
 */
export async function getOrCreateDeviceUser(deviceId: string, dbHandle: typeof db = db) {
  try {
    return await upsertDeviceUser(deviceId, dbHandle);
  } catch (err) {
    if (isTransientDbError(err)) {
      const reason = err instanceof Error ? err.message : String(err);
      console.warn('[Auth] Transient DB error in getOrCreateDeviceUser, retrying once:', reason);
      try {
        return await upsertDeviceUser(deviceId, dbHandle);
      } catch (retryErr) {
        console.error('[Auth] Database error in getOrCreateDeviceUser (after retry):', retryErr);
        return { deviceId, id: 0, createdAt: new Date() };
      }
    }
    console.error('[Auth] Database error in getOrCreateDeviceUser:', err);
    return { deviceId, id: 0, createdAt: new Date() };
  }
}