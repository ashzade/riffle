import fs from 'fs';
import path from 'path';
import { eq } from 'drizzle-orm';
import { DATA_DIR } from './paths.js';
import { RiffleCard, RiffleFact } from './types.js';
import { reportedMedia } from '../src/db/schema.ts';
import { db } from '../src/db/index.js';
import {
  extractMediaKeys,
  mediaReportDocId,
  normalizeMediaUrl,
} from '../src/utils/mediaIdentity.js';

const REPORTED_MEDIA_FILE = path.resolve(DATA_DIR, 'reportedMedia.json');

export interface StoredMediaReport {
  reportId: string;
  mediaId: string;
  mediaUrl?: string;
  mediaKeys: string[];
  topicId?: string;
  sourceUrl?: string;
  deviceId?: string;
  reportedAt: string;
}

interface PersistedReportedMediaFile {
  keys: string[];
  reports: Record<string, StoredMediaReport>;
}

const reportedKeys = new Set<string>();
const reportedRecords = new Map<string, StoredMediaReport>();

function addKeysToSet(rawValues: Array<string | undefined | null>): string[] {
  const added = new Set<string>();
  for (const val of rawValues) {
    for (const k of extractMediaKeys(val)) {
      reportedKeys.add(k);
      added.add(k);
    }
  }
  return Array.from(added);
}

function loadFromDisk(): void {
  reportedKeys.clear();
  reportedRecords.clear();
  try {
    if (!fs.existsSync(REPORTED_MEDIA_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(REPORTED_MEDIA_FILE, 'utf-8')) as Partial<PersistedReportedMediaFile>;
    if (Array.isArray(raw?.keys)) {
      addKeysToSet(raw.keys.filter((k): k is string => typeof k === 'string'));
    }
    if (raw?.reports && typeof raw.reports === 'object') {
      for (const [id, rec] of Object.entries(raw.reports)) {
        if (!rec || typeof rec !== 'object') continue;
        reportedRecords.set(id, rec as StoredMediaReport);
        addKeysToSet([
          rec.mediaId,
          rec.mediaUrl,
          ...(Array.isArray(rec.mediaKeys) ? rec.mediaKeys : []),
        ]);
      }
    }
  } catch (err) {
    console.warn('[ReportedMediaStore] Failed to load reportedMedia.json:', err);
  }
}

function persistToDiskSync(): void {
  try {
    fs.mkdirSync(path.dirname(REPORTED_MEDIA_FILE), { recursive: true });
    const payload: PersistedReportedMediaFile = {
      keys: Array.from(reportedKeys),
      reports: Object.fromEntries(reportedRecords),
    };
    fs.writeFileSync(REPORTED_MEDIA_FILE, JSON.stringify(payload, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[ReportedMediaStore] Failed to persist reportedMedia.json:', err);
  }
}

/**
 * Kill switch for remote (Postgres) blocklist sync. Honors the test context,
 * the new `DISABLE_REMOTE_SYNC=1`, and the legacy
 * `DISABLE_REMOTE_FIRESTORE_SYNC=1` (a Render dashboard kill switch may still
 * be set under the old name from the Firestore era).
 */
function isRemoteSyncDisabled(): boolean {
  return (
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    process.env.DISABLE_REMOTE_SYNC === '1' ||
    process.env.DISABLE_REMOTE_FIRESTORE_SYNC === '1'
  );
}

/**
 * Loads active rows from the Postgres `reported_media` table (ADR-0008) and
 * merges their keys into the in-memory set + disk mirror. Best-effort: on any
 * failure the disk store remains the authoritative fallback.
 */
async function loadFromDb(): Promise<void> {
  if (isRemoteSyncDisabled()) return;
  try {
    const rows = await db
      .select({
        mediaId: reportedMedia.mediaId,
        mediaUrl: reportedMedia.mediaUrl,
        mediaKeys: reportedMedia.mediaKeys,
      })
      .from(reportedMedia)
      .where(eq(reportedMedia.active, true));

    let mergedCount = 0;
    const beforeSize = reportedKeys.size;
    for (const row of rows) {
      const extracted = addKeysToSet([
        row.mediaId,
        row.mediaUrl,
        ...(Array.isArray(row.mediaKeys) ? row.mediaKeys : []),
      ]);
      if (extracted.length > 0) mergedCount += 1;
    }

    if (reportedKeys.size > beforeSize) {
      persistToDiskSync();
      console.log(
        `[ReportedMediaStore] Synced ${mergedCount} global report(s) from Postgres (${reportedKeys.size} total keys).`
      );
    }
  } catch (err) {
    // Non-fatal: disk store remains authoritative fallback when the DB is down
    console.warn('[ReportedMediaStore] loadFromDb failed; continuing with disk store:', err);
  }
}

/**
 * Best-effort idempotent background upsert of a new report into Postgres.
 * Never throws into the request path: the synchronous disk persist has
 * already happened by the time this runs.
 */
async function upsertReportInDb(report: StoredMediaReport): Promise<void> {
  if (isRemoteSyncDisabled()) return;
  try {
    await db
      .insert(reportedMedia)
      .values({
        reportId: report.reportId,
        mediaId: report.mediaId.slice(0, 1024),
        mediaUrl: report.mediaUrl?.slice(0, 1024),
        mediaKeys: report.mediaKeys.map((k) => k.trim().slice(0, 1024)).filter(Boolean).slice(0, 16),
        topicId: report.topicId?.slice(0, 256),
        sourceUrl: report.sourceUrl?.slice(0, 1024),
        deviceId: report.deviceId?.slice(0, 128),
        active: true,
        reportedAt: new Date(report.reportedAt),
      })
      .onConflictDoNothing({ target: reportedMedia.reportId });
  } catch (err) {
    console.warn('[ReportedMediaStore] background DB upsert failed (disk mirror intact):', err);
  }
}

export async function initReportedMediaStore(): Promise<void> {
  loadFromDisk();
  await loadFromDb();
}

export interface RecordReportedMediaInput {
  mediaId: string;
  mediaUrl?: string;
  mediaKeys?: string[];
  topicId?: string;
  sourceUrl?: string;
  deviceId?: string;
}

/**
 * Permanently records a user-reported media asset across all normalized keys,
 * persists synchronously to disk, and upserts into Postgres in the background
 * (ADR-0008; idempotent on report_id, failures are logged, never thrown).
 */
export function recordReportedMedia(input: RecordReportedMediaInput): string[] {
  const cleanMediaId = (input.mediaId || '').trim().slice(0, 1024);
  if (!cleanMediaId) return [];

  const keys = addKeysToSet([
    cleanMediaId,
    input.mediaUrl,
    ...(Array.isArray(input.mediaKeys) ? input.mediaKeys : []),
  ]);

  const reportId = mediaReportDocId(cleanMediaId);
  const record: StoredMediaReport = {
    reportId,
    mediaId: cleanMediaId,
    mediaUrl: input.mediaUrl ? normalizeMediaUrl(input.mediaUrl).slice(0, 1024) : undefined,
    mediaKeys: keys.slice(0, 16),
    topicId: input.topicId?.trim().slice(0, 256) || undefined,
    sourceUrl: input.sourceUrl?.trim().slice(0, 1024) || undefined,
    deviceId: input.deviceId?.trim().slice(0, 128) || undefined,
    reportedAt: new Date().toISOString(),
  };

  reportedRecords.set(reportId, record);
  persistToDiskSync();
  void upsertReportInDb(record);
  return keys;
}

export function isMediaReported(value?: string | null): boolean {
  if (!value || typeof value !== 'string') return false;
  for (const key of extractMediaKeys(value)) {
    if (reportedKeys.has(key)) return true;
  }
  return false;
}

export function getReportedMediaKeys(): string[] {
  return Array.from(reportedKeys);
}

export function clearReportedMediaForTesting(opts: { removeFile?: boolean } = {}): void {
  reportedKeys.clear();
  reportedRecords.clear();
  if (opts.removeFile && fs.existsSync(REPORTED_MEDIA_FILE)) {
    try {
      fs.unlinkSync(REPORTED_MEDIA_FILE);
    } catch {
      // ignore
    }
  }
}

export function reloadReportedMediaFromDiskForTesting(): void {
  loadFromDisk();
}

function isFactMediaReported(fact: RiffleFact): boolean {
  return Boolean(
    isMediaReported(fact.mediaUrl) ||
      isMediaReported(fact.videoUrl) ||
      isMediaReported(fact.videoThumbnailUrl) ||
      (fact.youtubeVideoId && isMediaReported(`yt:${fact.youtubeVideoId}`))
  );
}

function isHookMediaReported(card: RiffleCard): boolean {
  return Boolean(
    isMediaReported(card.imageUrl) ||
      isMediaReported(card.videoUrl) ||
      isMediaReported(card.videoThumbnailUrl) ||
      (card.youtubeVideoId && isMediaReported(`yt:${card.youtubeVideoId}`))
  );
}

/**
 * Strips any reported media from a RiffleCard (both hook media and per-fact media),
 * degrading affected slots cleanly to `text_dominant` without dropping the topic.
 */
export function stripReportedMediaFromCard(card: RiffleCard): {
  card: RiffleCard;
  changed: boolean;
} {
  let changed = false;
  let nextCard = card;

  if (isHookMediaReported(card)) {
    changed = true;
    nextCard = {
      ...nextCard,
      imageUrl: undefined,
      videoUrl: undefined,
      videoThumbnailUrl: undefined,
      youtubeVideoId: undefined,
      mediaType: 'text_dominant',
      mediaTier: undefined,
      mediaSource: undefined,
      leadAttribution: undefined,
    };
  }

  let factsChanged = false;
  const nextFacts = (nextCard.facts || []).map((fact) => {
    if (!isFactMediaReported(fact)) return fact;
    factsChanged = true;
    return {
      ...fact,
      mediaUrl: undefined,
      videoUrl: undefined,
      videoThumbnailUrl: undefined,
      youtubeVideoId: undefined,
      mediaType: 'text_dominant' as const,
      mediaTier: undefined,
      mediaSource: undefined,
      mediaAttribution: undefined,
      mediaCaption: undefined,
    };
  });

  if (factsChanged) {
    changed = true;
    nextCard = {
      ...nextCard,
      facts: nextFacts,
    };
  }

  return { card: nextCard, changed };
}

// Hydrate synchronously from disk at import time so even callers before async init
// (or tests importing modules directly) have disk-persisted reports loaded.
loadFromDisk();
