import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');

/**
 * Central data/log directory resolution so every store agrees on one location.
 *
 * - Locally: the repo's `data/` and `logs/` directories (unchanged behavior).
 * - On Render: a Disk is mounted (e.g. `/opt/data`) and the DATA_DIR / LOG_DIR
 *   env vars point at it, so the JSON stores (content pool, metrics,
 *   analytics, signals, audit, media-failure log) survive redeploys — Render's
 *   filesystem is otherwise ephemeral.
 */
export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve(REPO_ROOT, 'data');

export const LOG_DIR = process.env.LOG_DIR
  ? path.resolve(process.env.LOG_DIR)
  : path.resolve(REPO_ROOT, 'logs');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(LOG_DIR, { recursive: true });

/**
 * First-run seeding: when DATA_DIR is external (a freshly mounted Render
 * disk) and a file is missing there, copy the committed repo snapshot so the
 * accumulated history (pool, metrics, analytics, signals, audit, failures)
 * carries over once. Files already present on the disk are NEVER overwritten
 * — after the first run the disk is the source of truth.
 */
const SEEDABLE_FILES = [
  'contentPool.json',
  'metrics.json',
  'analytics.json',
  'feedDecisions.json',
  'mediaFailures.json',
  'reportedMedia.json',
  'userSignals.json',
  'mediaIndex.json',
  'youtubeSources.json',
  'youtubeLocalIndex.json',
  'entityCache.json',
  // Content Sourcing pipeline (docs/content_sourcing_prd.md)
  'sourcingConfig.json',
  'sourcedItems.json',
  'reviewQueue.json',
];

// Never seed into a DATA_DIR under the OS temp dir: every test run uses a
// mktemp DATA_DIR, and seeding from a stale local repo data/ snapshot
// (contentPool.json) poisoned hookMediaParity in the primary checkout.
// Render's mounted disk is never under the temp dir, so first-run seeding
// there is unaffected. RIFFLE_NO_SEED=1 forces the same off.
const inTempDir = DATA_DIR === os.tmpdir() || DATA_DIR.startsWith(os.tmpdir() + path.sep);
if (process.env.RIFFLE_NO_SEED !== '1' && !inTempDir && path.resolve(DATA_DIR) !== path.resolve(REPO_ROOT, 'data')) {
  for (const name of SEEDABLE_FILES) {
    const dest = path.join(DATA_DIR, name);
    const src = path.join(REPO_ROOT, 'data', name);
    try {
      if (!fs.existsSync(dest) && fs.existsSync(src)) {
        fs.copyFileSync(src, dest);
        console.log(`[paths] seeded ${dest} from repo snapshot`);
      }
    } catch (err) {
      console.warn(`[paths] could not seed ${name}:`, err);
    }
  }
}
