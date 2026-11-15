import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './paths.js';
import { RiffleCard, RiffleFact } from './types.js';
import {
  extractMediaKeys,
  mediaReportDocId,
  normalizeMediaUrl,
} from '../src/utils/mediaIdentity.js';

const REPORTED_MEDIA_FILE = path.resolve(DATA_DIR, 'reportedMedia.json');

interface FirebaseConfigShape {
  projectId?: string;
  apiKey?: string;
  firestoreDatabaseId?: string;
}

function loadFirebaseConfig(): FirebaseConfigShape {
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      return JSON.parse(fs.readFileSync(configPath, 'utf-8')) as FirebaseConfigShape;
    }
  } catch {
    // Fallback if config unavailable
  }
  return {};
}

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

function isRemoteFirestoreDisabled(): boolean {
  return (
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    process.env.DISABLE_REMOTE_FIRESTORE_SYNC === '1'
  );
}

async function syncFromFirestore(): Promise<void> {
  if (isRemoteFirestoreDisabled()) return;
  const cfg = loadFirebaseConfig();
  if (!cfg.projectId || !cfg.firestoreDatabaseId || !cfg.apiKey) return;

  const url =
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}` +
    `/databases/${encodeURIComponent(cfg.firestoreDatabaseId)}/documents:runQuery` +
    `?key=${encodeURIComponent(cfg.apiKey)}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'reported_media' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'active' },
              op: 'EQUAL',
              value: { booleanValue: true },
            },
          },
        },
      }),
    });
    if (!res.ok) return;
    const rows = (await res.json()) as Array<{ document?: { name?: string; fields?: Record<string, any> } }>;
    if (!Array.isArray(rows)) return;

    let mergedCount = 0;
    const beforeSize = reportedKeys.size;
    for (const row of rows) {
      const fields = row?.document?.fields;
      if (!fields) continue;
      const mediaId = fields.mediaId?.stringValue;
      const mediaUrl = fields.mediaUrl?.stringValue;
      const arrayValues: string[] = Array.isArray(fields.mediaKeys?.arrayValue?.values)
        ? fields.mediaKeys.arrayValue.values
            .map((v: any) => v?.stringValue)
            .filter((s: unknown): s is string => typeof s === 'string')
        : [];
      const extracted = addKeysToSet([mediaId, mediaUrl, ...arrayValues]);
      if (extracted.length > 0) mergedCount += 1;
    }

    if (reportedKeys.size > beforeSize) {
      persistToDiskSync();
      console.log(
        `[ReportedMediaStore] Synced ${mergedCount} global report(s) from Firestore (${reportedKeys.size} total keys).`
      );
    }
  } catch {
    // Non-fatal: disk store remains authoritative fallback when offline
  } finally {
    clearTimeout(timeout);
  }
}

async function pushReportToFirestore(report: StoredMediaReport): Promise<void> {
  if (isRemoteFirestoreDisabled()) return;
  const cfg = loadFirebaseConfig();
  if (!cfg.projectId || !cfg.firestoreDatabaseId || !cfg.apiKey) return;

  const docName = `projects/${cfg.projectId}/databases/${cfg.firestoreDatabaseId}/documents/reported_media/${report.reportId}`;
  const commitUrl =
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}` +
    `/databases/${encodeURIComponent(cfg.firestoreDatabaseId)}/documents:commit` +
    `?key=${encodeURIComponent(cfg.apiKey)}`;

  const boundedKeys = report.mediaKeys
    .map((k) => k.trim().slice(0, 1024))
    .filter(Boolean)
    .slice(0, 16);
  if (boundedKeys.length === 0) return;

  const fields: Record<string, unknown> = {
    mediaId: { stringValue: report.mediaId.slice(0, 1024) },
    mediaKeys: {
      arrayValue: {
        values: boundedKeys.map((k) => ({ stringValue: k })),
      },
    },
    active: { booleanValue: true },
  };
  if (report.mediaUrl) {
    fields.mediaUrl = { stringValue: report.mediaUrl.slice(0, 1024) };
  }
  if (report.topicId) {
    fields.topicId = { stringValue: report.topicId.slice(0, 256) };
  }
  if (report.sourceUrl) {
    fields.sourceUrl = { stringValue: report.sourceUrl.slice(0, 1024) };
  }
  if (report.deviceId) {
    fields.deviceId = { stringValue: report.deviceId.slice(0, 128) };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);
  try {
    await fetch(commitUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        writes: [
          {
            currentDocument: { exists: false },
            update: {
              name: docName,
              fields,
            },
            updateTransforms: [
              {
                fieldPath: 'createdAt',
                setToServerValue: 'REQUEST_TIME',
              },
            ],
          },
        ],
      }),
    });
  } catch {
    // Best-effort mirror to Firestore; disk store already persisted synchronously
  } finally {
    clearTimeout(timeout);
  }
}

export async function initReportedMediaStore(): Promise<void> {
  loadFromDisk();
  await syncFromFirestore();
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
 * persists synchronously to disk, and pushes to Firestore in the background.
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
  void pushReportToFirestore(record);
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
