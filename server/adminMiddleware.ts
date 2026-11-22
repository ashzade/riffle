import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';

/**
 * Timing-safe compare of two strings (constant-length). Returns false on any
 * length mismatch without leaking length via timing.
 */
function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) {
    // Compare against self to burn equivalent time, then fail.
    crypto.timingSafeEqual(ab, ab);
    return false;
  }
  return crypto.timingSafeEqual(ab, bb);
}

/**
 * Requires `Authorization: Bearer <ADMIN_API_KEY>`.
 *
 * The expected key is read from `process.env.ADMIN_API_KEY`. If it is unset
 * in production the middleware fails closed (503) rather than open — an
 * unconfigured admin surface must not be world-writable. In development an
 * unset key disables the check (returns 503 with a clear message) so local
 * ops routes are not accidentally open; set `ADMIN_API_KEY` to exercise them.
 */
export function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  const expected = process.env.ADMIN_API_KEY;
  if (!expected || expected.trim().length === 0) {
    const msg = 'Admin API key not configured (set ADMIN_API_KEY)';
    if (process.env.NODE_ENV === 'production') {
      res.status(503).json({ error: msg });
    } else {
      // Dev: surface as 503 too — the operator must opt in by setting the key.
      res.status(503).json({ error: `${msg} — admin routes disabled in dev by default` });
    }
    return;
  }

  const header = req.headers.authorization;
  const presented = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!presented || !timingSafeEqualStr(presented, expected)) {
    res.status(401).json({ error: 'Invalid admin key' });
    return;
  }
  next();
}