import type { Request, Response, NextFunction } from 'express';
import { verifyDeviceToken } from './auth.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      deviceId?: string;
    }
  }
}

/**
 * Requires a valid `Authorization: Bearer <deviceToken>` header.
 *
 * On success sets `req.deviceId` to the verified id from the JWT — callers
 * MUST use this instead of any `deviceId` from the request body/query.
 */
export function requireDeviceAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Missing Bearer token' });
    return;
  }
  const decoded = verifyDeviceToken(token);
  if (!decoded?.deviceId) {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }
  req.deviceId = decoded.deviceId;
  next();
}

/**
 * Optionally resolves `req.deviceId` from a valid Bearer JWT. Anonymous or
 * invalid-token requests proceed cleanly with `req.deviceId` unset.
 */
export function optionalDeviceAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (token) {
    const decoded = verifyDeviceToken(token);
    if (decoded?.deviceId) req.deviceId = decoded.deviceId;
  }
  next();
}