import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { NextFunction, Request, Response } from 'express';
import { pool } from '../src/db/index.ts';
import { DATA_DIR } from './paths.ts';
import type { EvalAuthStatus } from '../src/types/eval.ts';

const SETTINGS_FILE = path.join(DATA_DIR, 'evalSettings.json');
const PASSWORD_KEY = 'studio_password_hash';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * Ephemeral fallback signing key when JWT_SECRET is unset (never persisted).
 * Tokens remain strictly in browser React memory — never in localStorage.
 */
const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getSigningSecret(): string {
  const configured = (process.env.JWT_SECRET || '').trim();
  return configured.length >= 16 ? configured : EPHEMERAL_SECRET;
}

function getEnvAdminKey(): string | null {
  const key = (process.env.ADMIN_API_KEY || '').trim();
  return key.length > 0 ? key : null;
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) {
    crypto.timingSafeEqual(ab, ab);
    return false;
  }
  return crypto.timingSafeEqual(ab, bb);
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  if (!salt || !hex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function mintEvalSessionToken(): { token: string; expiresAt: string } {
  const exp = Date.now() + SESSION_TTL_MS;
  const nonce = crypto.randomBytes(12).toString('hex');
  const payload = Buffer.from(JSON.stringify({ scope: 'eval_studio', exp, nonce })).toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(payload).digest('base64url');
  return {
    token: `${payload}.${sig}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

export function verifyEvalSessionToken(token: string): boolean {
  if (!token || typeof token !== 'string') return false;
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!payload || !sig) return false;
  const expectedSig = crypto.createHmac('sha256', getSigningSecret()).update(payload).digest('base64url');
  if (!timingSafeEqualStr(sig, expectedSig)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      scope?: string;
      exp?: number;
    };
    return parsed.scope === 'eval_studio' && typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

let dbSettingsMode: 'unknown' | 'pg' | 'file' = 'unknown';

function isMissingOrDeniedTableError(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  return code === '42501' || code === '42P01';
}

async function resolveSettingsBackend(): Promise<'pg' | 'file'> {
  if (!pool) return 'file';
  if (dbSettingsMode !== 'unknown') return dbSettingsMode;
  try {
    const check = await pool.query(`SELECT to_regclass('public.eval_settings') AS tbl`);
    if (check.rows[0]?.tbl) {
      dbSettingsMode = 'pg';
      return 'pg';
    }
    await pool.query(`
      CREATE TABLE IF NOT EXISTS eval_settings (
        key text PRIMARY KEY,
        value jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    dbSettingsMode = 'pg';
    return 'pg';
  } catch (err) {
    if (isMissingOrDeniedTableError(err)) {
      console.warn('[EvalAuth] eval_settings table unavailable (run db:migrate to enable Postgres storage); using DATA_DIR/evalSettings.json.');
      dbSettingsMode = 'file';
      return 'file';
    }
    throw err;
  }
}

function readLocalSettings(): Record<string, unknown> {
  try {
    if (!fs.existsSync(SETTINGS_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function writeLocalSettings(settings: Record<string, unknown>): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${SETTINGS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2), 'utf8');
  fs.renameSync(tmp, SETTINGS_FILE);
}

export async function readEvalSetting<T>(key: string): Promise<T | null> {
  if ((await resolveSettingsBackend()) === 'pg' && pool) {
    const result = await pool.query('SELECT value FROM eval_settings WHERE key = $1 LIMIT 1', [key]);
    if (result.rows.length > 0) {
      return result.rows[0].value as T;
    }
    return null;
  }
  const local = readLocalSettings();
  return key in local ? (local[key] as T) : null;
}

export async function writeEvalSetting(key: string, value: unknown): Promise<void> {
  if ((await resolveSettingsBackend()) === 'pg' && pool) {
    await pool.query(
      `INSERT INTO eval_settings (key, value, updated_at)
       VALUES ($1, $2::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, JSON.stringify(value)],
    );
    return;
  }
  const local = readLocalSettings();
  local[key] = value;
  writeLocalSettings(local);
}

async function getStoredPasswordHash(): Promise<string | null> {
  const val = await readEvalSetting<{ hash?: string }>(PASSWORD_KEY);
  return typeof val?.hash === 'string' && val.hash.startsWith('scrypt:') ? val.hash : null;
}

function extractBearerToken(req: Request): string {
  const header = req.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

export function isEvalRequestAuthorized(req: Request): boolean {
  const presented = extractBearerToken(req);
  if (!presented) return false;
  if (verifyEvalSessionToken(presented)) return true;
  const envKey = getEnvAdminKey();
  if (envKey && timingSafeEqualStr(presented, envKey)) return true;
  return false;
}

export async function getEvalAuthStatus(req: Request): Promise<EvalAuthStatus> {
  const envKey = getEnvAdminKey();
  if (envKey) {
    return {
      authenticated: isEvalRequestAuthorized(req),
      needsSetup: false,
      mode: 'env_key',
    };
  }
  const existingHash = await getStoredPasswordHash();
  return {
    authenticated: isEvalRequestAuthorized(req),
    needsSetup: existingHash === null,
    mode: 'password',
  };
}

/**
 * One-time studio password setup. Atomically inserts only when no password hash
 * exists yet and ADMIN_API_KEY is unset.
 */
export async function claimEvalStudioPassword(password: string): Promise<{ ok: true; token: string; expiresAt: string } | { ok: false; status: number; error: string }> {
  if (getEnvAdminKey()) {
    return { ok: false, status: 409, error: 'ADMIN_API_KEY is configured; sign in with that key instead.' };
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
    return { ok: false, status: 400, error: 'Password must be between 8 and 200 characters.' };
  }

  const hash = hashPassword(password);
  const payload = { hash, createdAt: new Date().toISOString() };

  if ((await resolveSettingsBackend()) === 'pg' && pool) {
    const inserted = await pool.query(
      `INSERT INTO eval_settings (key, value, updated_at)
       VALUES ($1, $2::jsonb, now())
       ON CONFLICT (key) DO NOTHING
       RETURNING key`,
      [PASSWORD_KEY, JSON.stringify(payload)],
    );
    if (inserted.rows.length === 0) {
      return { ok: false, status: 409, error: 'Studio password is already set. Sign in to continue.' };
    }
  } else {
    const local = readLocalSettings();
    if (PASSWORD_KEY in local) {
      return { ok: false, status: 409, error: 'Studio password is already set. Sign in to continue.' };
    }
    local[PASSWORD_KEY] = payload;
    writeLocalSettings(local);
  }

  const session = mintEvalSessionToken();
  return { ok: true, ...session };
}

export async function loginEvalStudio(secret: string): Promise<{ ok: true; token: string; expiresAt: string } | { ok: false; status: number; error: string }> {
  if (typeof secret !== 'string' || secret.length === 0 || secret.length > 500) {
    return { ok: false, status: 400, error: 'Enter your password or admin key.' };
  }
  const envKey = getEnvAdminKey();
  if (envKey) {
    if (!timingSafeEqualStr(secret.trim(), envKey)) {
      return { ok: false, status: 401, error: 'Invalid admin key.' };
    }
    const session = mintEvalSessionToken();
    return { ok: true, ...session };
  }
  const storedHash = await getStoredPasswordHash();
  if (!storedHash) {
    return { ok: false, status: 409, error: 'Studio password is not set yet. Complete initial setup first.' };
  }
  if (!verifyPassword(secret, storedHash)) {
    return { ok: false, status: 401, error: 'Incorrect password.' };
  }
  const session = mintEvalSessionToken();
  return { ok: true, ...session };
}

export function requireEvalAuth(req: Request, res: Response, next: NextFunction): void {
  if (!isEvalRequestAuthorized(req)) {
    res.status(401).json({ error: 'Eval Studio sign-in required' });
    return;
  }
  next();
}
