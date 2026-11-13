import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { FeedDecisionRecord } from './types.js';
import { db } from '../src/db/index.js';
import { feedDecisions } from '../src/db/schema.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '../data');
const AUDIT_FILE = path.resolve(DATA_DIR, 'feedDecisions.json');

/**
 * Ranking audit trail (docs/smartscroll-improvements.md §2: "Log ranking
 * inputs and outcomes so results can be audited").
 *
 * Every feed decision (which cards were returned, at which slot, with what
 * global/personal/final scores and reason) is appended to a bounded ring
 * buffer persisted to data/feedDecisions.json, and — when the database layer
 * is enabled — mirrored to the `feed_decisions` table for dashboards.
 *
 * The JSON buffer is the source of truth that works in all deployment modes
 * (including the no-DB local dev mode); the table is a best-effort mirror.
 */
const MAX_BUFFER = 5000;
let buffer: FeedDecisionRecord[] = [];
let isSaveScheduled = false;

export async function initAuditLog(): Promise<void> {
  try {
    if (fs.existsSync(AUDIT_FILE)) {
      const raw = await fs.promises.readFile(AUDIT_FILE, 'utf-8');
      const data = JSON.parse(raw);
      if (Array.isArray(data)) buffer = data.slice(-MAX_BUFFER);
    }
  } catch (err) {
    console.error('[AuditLog] Failed to load audit buffer:', err);
  }
}

function schedulePersist(): void {
  if (isSaveScheduled) return;
  isSaveScheduled = true;
  setTimeout(async () => {
    isSaveScheduled = false;
    await persist();
  }, 1000);
}

async function persist(): Promise<void> {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      await fs.promises.mkdir(DATA_DIR, { recursive: true });
    }
    const tempFile = `${AUDIT_FILE}.tmp.${Date.now()}`;
    await fs.promises.writeFile(tempFile, JSON.stringify(buffer.slice(-MAX_BUFFER), null, 2), 'utf-8');
    await fs.promises.rename(tempFile, AUDIT_FILE);
  } catch (err) {
    console.error('[AuditLog] Failed to persist:', err);
  }
}

/**
 * Record the decisions for one generated feed. Synchronous in-memory append
 * (so it never blocks the feed response); disk + DB writes are debounced /
 * fire-and-forget.
 */
export function logFeedDecisions(records: FeedDecisionRecord[]): void {
  if (records.length === 0) return;
  buffer.push(...records);
  if (buffer.length > MAX_BUFFER * 2) {
    buffer = buffer.slice(-MAX_BUFFER);
  }
  schedulePersist();

  // Best-effort DB mirror (no-op when the DB layer is disabled).
  void (async () => {
    try {
      await db
        .insert(feedDecisions)
        .values(
          records.map((r) => ({
            deviceId: r.deviceId,
            cardId: r.cardId,
            title: r.title,
            slotIndex: r.slotIndex,
            globalQuality: r.globalQuality,
            personalRelevance: r.personalRelevance,
            finalScore: r.finalScore,
            reason: r.reason,
            coldStart: r.coldStart,
            createdAt: new Date(r.createdAt),
          }))
        );
    } catch {
      // Non-fatal: the JSON buffer is the durable audit trail.
    }
  })();
}

/** Return the most recent audit records (newest last), capped. */
export function getRecentDecisions(limit = 200): FeedDecisionRecord[] {
  return buffer.slice(-limit);
}
