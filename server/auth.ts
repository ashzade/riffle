import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { db } from '../src/db/index.ts';
import { users } from '../src/db/schema.ts';
import { eq } from 'drizzle-orm';

const JWT_SECRET = process.env.JWT_SECRET || 'smartscroll_device_secret_salt_2026';

export interface DeviceTokenPayload {
  deviceId: string;
  type: 'anonymous_device';
  iat?: number;
  exp?: number;
}

/**
 * Mints an anonymous JWT token valid for 365 days
 */
export function mintDeviceToken(deviceId: string): string {
  return jwt.sign(
    { deviceId, type: 'anonymous_device' } as DeviceTokenPayload,
    JWT_SECRET,
    { expiresIn: '365d' }
  );
}

/**
 * Verifies and decodes device JWT token
 */
export function verifyDeviceToken(token: string): DeviceTokenPayload | null {
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as DeviceTokenPayload;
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
