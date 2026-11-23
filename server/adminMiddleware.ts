import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';

function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) {
    crypto.timingSafeEqual(ab, ab);
    return false;
  }
  return crypto.timingSafeEqual(ab, bb);
}

/**
 * Requires `Authorization: Bearer <ADMIN_API_KEY>`.
 *
 * The expected key is read from `process.env.ADMIN_API_KEY`. If it is unset
 * the middleware fails closed (503) rather than open.
 */
export function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  const expected = process.env.ADMIN_API_KEY;
  if (!expected || expected.trim().length === 0) {
    const msg = 'Admin API key not configured (set ADMIN_API_KEY)';
    res.status(503).json({ error: msg });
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