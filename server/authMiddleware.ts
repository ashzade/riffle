import type { Request, Response, NextFunction } from 'express';
import { verifyDeviceToken } from './auth.js';

/**
 * Express augmentation: routes protected by `requireDeviceAuth` can read the
 * verified device id from `req.deviceId`. Never trust a client-supplied
 * `deviceId` in the body/query once this middleware has run.
 */
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      deviceId?: string;
    }
  }
}

export interface AuthedRequest extends Request {
  deviceId: string;
}

/**
 * Requires a valid `Authorization: Bearer <deviceToken>` header.
 *
 * On success sets `req.deviceId` to the verified id from the JWT — callers
 * MUST use this instead of any `deviceId` from the request body/query. This
 * closes the IDOR where anyone could read or delete another device's
 * bookmarks by passing an arbitrary `deviceId`.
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