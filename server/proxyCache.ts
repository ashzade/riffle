/**
 * Disk response cache for the media proxy (docs/media-improvements.md Phase 7).
 *
 * Proxied media (Wikimedia Commons, NASA, museum CDNs) is immutable public
 * domain and re-requested on every card view. Caching the fetched bytes on
 * disk means a repeat view is served instantly from local disk instead of
 * re-hitting the upstream CDN (which also reduces throttling / rate-limit
 * exposure).
 *
 * Layout: data/mediaProxyCache/<sha1(url)>.bin + .json (meta: at, contentType,
 * size). Stale entries are evicted on a timer. Writes are fire-and-forget and
 * never block the response.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DATA_DIR } from './paths.js';

const CACHE_DIR = path.resolve(DATA_DIR, 'mediaProxyCache');
const TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days — matches the proxy's Cache-Control
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MB
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024; // 100 MB

let ready = false;
function ensureDir(): void {
  if (ready) return;
  fs.mkdir(CACHE_DIR, { recursive: true }, () => {
    ready = true;
  });
}

function keyFor(url: string): string {
  return crypto.createHash('sha1').update(url).digest('hex');
}

interface CacheMeta {
  at: number;
  contentType: string;
  size: number;
}

/** Returns the cached bytes + content type, or null on miss / stale / corrupt. */
export async function getCachedMedia(url: string): Promise<{ buffer: Buffer; contentType: string } | null> {
  try {
    const key = keyFor(url);
    const meta = JSON.parse(await fs.promises.readFile(path.join(CACHE_DIR, `${key}.json`), 'utf-8')) as CacheMeta;
    if (Date.now() - meta.at > TTL_MS) return null;
    const buffer = await fs.promises.readFile(path.join(CACHE_DIR, `${key}.bin`));
    if (buffer.length !== meta.size) return null;
    return { buffer, contentType: meta.contentType };
  } catch {
    return null;
  }
}

/** Fire-and-forget write; skips files larger than maxBytes to bound disk. */
export function setCachedMedia(url: string, buffer: Buffer, contentType: string, maxBytes: number): void {
  if (buffer.length === 0 || buffer.length > maxBytes) return;
  ensureDir();
  const key = keyFor(url);
  const meta = JSON.stringify({ at: Date.now(), contentType, size: buffer.length } satisfies CacheMeta);
  fs.writeFile(path.join(CACHE_DIR, `${key}.bin`), buffer, (e1) => {
    fs.writeFile(path.join(CACHE_DIR, `${key}.json`), meta, (e2) => {
      if (e1 || e2) {
        // Non-fatal: a failed cache write just means a future miss.
      }
    });
  });
}

/** Evicts stale entries on an interval. Call once at startup. */
export function startCacheEviction(intervalMs = 6 * 60 * 60 * 1000): void {
  const evict = () => {
    fs.readdir(CACHE_DIR, { withFileTypes: true }, (err, entries) => {
      if (err) return;
      for (const e of entries) {
        if (!e.isFile() || !e.name.endsWith('.json')) continue;
        const metaPath = path.join(CACHE_DIR, e.name);
        fs.stat(metaPath, (se, st) => {
          if (se || Date.now() - st.mtimeMs <= TTL_MS) return;
          fs.unlink(metaPath, () => {});
          fs.unlink(path.join(CACHE_DIR, e.name.replace(/\.json$/, '.bin')), () => {});
        });
      }
    });
  };
  const t = setInterval(evict, intervalMs);
  if (typeof t.unref === 'function') t.unref();
}
