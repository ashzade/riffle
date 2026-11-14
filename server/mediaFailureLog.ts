import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

/**
 * Persistent media-failure log.
 *
 * Media URLs that fail *definitively* (upstream 404/410 from the proxy, or the
 * client reporting that both the proxied and direct URLs failed) are recorded
 * here. The content pool's re-resolution pass (contentPool.reresolveFailedMedia)
 * walks the pool, finds cards/facts whose media URLs appear in this log, and
 * re-runs the media cascade (Commons -> NASA -> YouTube -> Smithsonian ->
 * Wikipedia) so the card gets a live replacement instead of degrading to
 * text-only forever.
 *
 * Persisted to data/mediaFailures.json so a server restart doesn't lose the
 * queue. Entries older than FAILURE_TTL_MS are pruned (a URL that stopped
 * failing on its own — or whose card was evicted — is no longer worth keeping).
 */

export type MediaFailureSource = 'proxy' | 'client';

export interface MediaFailureEntry {
  count: number;
  firstAt: string; // ISO
  lastAt: string; // ISO
  sources: MediaFailureSource[];
}

const FAILURE_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data/mediaFailures.json');
const FAILURE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

const failures = new Map<string, MediaFailureEntry>();
let writeTimer: NodeJS.Timeout | null = null;

function load(): void {
  try {
    const raw = JSON.parse(fs.readFileSync(FAILURE_FILE, 'utf-8'));
    if (raw && typeof raw === 'object') {
      for (const [url, entry] of Object.entries(raw)) {
        if (entry && typeof entry === 'object') failures.set(url, entry as MediaFailureEntry);
      }
    }
  } catch {
    // First run or unreadable file — start empty.
  }
}

function persist(): void {
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    pruneStale();
    fs.mkdir(path.dirname(FAILURE_FILE), { recursive: true }, () => {
      fs.writeFile(FAILURE_FILE, JSON.stringify(Object.fromEntries(failures), null, 2), (err) => {
        if (err) console.warn('[MediaFailureLog] Persist failed:', err.message);
      });
    });
  }, 2000);
  writeTimer.unref?.();
}

/** Drops entries whose last failure is older than the TTL. */
export function pruneStale(): void {
  const cutoff = Date.now() - FAILURE_TTL_MS;
  for (const [url, entry] of failures) {
    if (Date.parse(entry.lastAt) < cutoff) failures.delete(url);
  }
}

/**
 * Records a definitive failure for a media URL. `url` must be non-empty;
 * transient failures (timeouts, 429 throttling) must NOT be recorded here —
 * only failures that mean the file is gone.
 */
export function recordMediaFailure(url: string, source: MediaFailureSource): void {
  if (!url || typeof url !== 'string' || (!url.startsWith('http') && !url.startsWith('yt:'))) return;
  const now = new Date().toISOString();
  const existing = failures.get(url);
  if (existing) {
    existing.count += 1;
    existing.lastAt = now;
    if (!existing.sources.includes(source)) existing.sources.push(source);
  } else {
    failures.set(url, { count: 1, firstAt: now, lastAt: now, sources: [source] });
    console.warn(`[MediaFailureLog] Queued dead media URL for replacement (${source}): ${url}`);
  }
  persist();
}

/** All URLs currently known-dead. */
export function getFailedUrls(): Set<string> {
  return new Set(failures.keys());
}

/** Removes URLs that have been replaced (or are no longer in the pool). */
export function clearFailedUrls(urls: Iterable<string>): void {
  let changed = false;
  for (const url of urls) {
    if (failures.delete(url)) changed = true;
  }
  if (changed) persist();
}

load();
pruneStale();
