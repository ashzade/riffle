import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

/**
 * User media-report log (docs/media-reporting.md §2 & §7).
 *
 * Every one-tap REPORT from the media info overlay appends a single
 * timestamped, human-readable line to logs/reported_media.log for admin
 * review (`tail -f logs/reported_media.log`). The file is append-only and
 * persists across server restarts; `*.log` is gitignored.
 *
 * Deliberately a plain-text log (not JSON/DB) per the PRD: the admin
 * workflow is inspection + batch cleanup of source datasets, and a
 * greppable line format is the simplest durable record for that.
 */

import { LOG_DIR } from './paths.js';
const REPORT_LOG_FILE = path.resolve(LOG_DIR, 'reported_media.log');

export interface MediaReportEntry {
  /** Canonical media id (asset URL, or `yt:<videoId>` for YouTube embeds) */
  mediaId: string;
  /** The asset URL itself when the canonical id is an http(s) URL */
  mediaUrl?: string;
  /** Topic (deck) the report was filed from */
  topicId?: string;
  /** Upstream source page (e.g. the Wikipedia article) */
  sourceUrl?: string;
  /** Reporting device (anonymous device token id) */
  deviceId?: string;
}

/** Keeps one report on exactly one log line and fields grep-friendly. */
function field(value?: string): string {
  const clean = (value ?? '').replace(/[\s]+/g, ' ').trim();
  return clean || 'unknown';
}

/**
 * Appends one report to the log. Fire-and-forget: a disk failure must never
 * affect the HTTP response — the client's localStorage suppression has
 * already executed before this is called.
 */
export function logMediaReport(entry: MediaReportEntry): void {
  // GA: hash the device id (SHA-256) so the append-only admin log can't be
  // used to correlate a real device across reports, while still allowing
  // duplicate-report detection by the same reporter.
  const deviceHash = entry.deviceId
    ? crypto.createHash('sha256').update(entry.deviceId).digest('hex').slice(0, 16)
    : 'unknown';
  const line = [
    new Date().toISOString(),
    `media_id=${field(entry.mediaId)}`,
    `media_url=${field(entry.mediaUrl)}`,
    `topic=${field(entry.topicId)}`,
    `source_url=${field(entry.sourceUrl)}`,
    `device=${deviceHash}`,
  ].join(' ');

  fs.mkdir(LOG_DIR, { recursive: true }, () => {
    fs.appendFile(REPORT_LOG_FILE, `${line}\n`, (err) => {
      if (err) console.warn('[MediaReportLog] Append failed:', err.message);
    });
  });
}

// Report count cache for the V1 quality guardrails (docs/v2/phase_3 task 4).
// The log is append-only, so the count only grows; a short TTL keeps the
// dashboard endpoint cheap without re-reading the file on every request.
let cachedCount: { count: number; at: number } = { count: 0, at: 0 };
const COUNT_TTL_MS = 30_000;

/** Total user media reports on file (one per log line). */
export function getMediaReportCount(): number {
  const now = Date.now();
  if (now - cachedCount.at < COUNT_TTL_MS) return cachedCount.count;
  try {
    const raw = fs.readFileSync(REPORT_LOG_FILE, 'utf8');
    const count = raw.split('\n').filter((l) => l.trim().length > 0).length;
    cachedCount = { count, at: now };
    return count;
  } catch {
    return cachedCount.count; // log file missing → keep last known count
  }
}
