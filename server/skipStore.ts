import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './paths';
import { getFeedConfig } from './feedConfig.js';

/**
 * Per-device skipped-topic ledger (docs/feed-improvements.md §1, W2.1).
 *
 * A skipped topic resurfaces only when ALL of:
 *   - `now - lastSeenAt >= resurfaceCooldownMs` (default 24h),
 *   - `resurfaceCount < resurfaceMaxAppearances` (default 2 — then retired),
 *   - `skippedSessionId !== currentSessionId` (never in the same session it
 *     was skipped).
 *
 * The client sends its skipped topics on every /api/feed request; the server
 * upserts them here so resurfaceCount survives across sessions/devices.
 */
export interface SkipRecord {
  lastSeenAt: number; // when the user last saw it (client-provided)
  skippedAt: number; // when it was classified as skipped (client-provided)
  resurfaceCount: number; // how many times it has resurfaced
  skippedSessionId: string | null; // session in which it was skipped
}

type SkipMap = Map<string, SkipRecord>;

const SKIPS_FILE = path.join(DATA_DIR, 'skips.json');
const store = new Map<string, SkipMap>();

let saveTimer: NodeJS.Timeout | null = null;

function persist(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const obj: Record<string, Record<string, SkipRecord>> = {};
      for (const [deviceId, skips] of store) {
        if (skips.size > 0) obj[deviceId] = Object.fromEntries(skips);
      }
      fs.writeFileSync(SKIPS_FILE, JSON.stringify(obj, null, 2));
    } catch (err) {
      console.warn('[SkipStore] Failed to persist skips:', err);
    }
  }, 250);
}

export function initSkipStore(): void {
  try {
    if (fs.existsSync(SKIPS_FILE)) {
      const raw = JSON.parse(fs.readFileSync(SKIPS_FILE, 'utf-8')) as Record<
        string,
        Record<string, Partial<SkipRecord>>
      >;
      for (const [deviceId, entries] of Object.entries(raw)) {
        const skips = new Map<string, SkipRecord>();
        for (const [cardId, rec] of Object.entries(entries)) {
          if (!rec || typeof rec !== 'object') continue;
          skips.set(cardId, {
            lastSeenAt: Number(rec.lastSeenAt) || 0,
            skippedAt: Number(rec.skippedAt) || 0,
            resurfaceCount: Math.max(0, Number(rec.resurfaceCount) || 0),
            skippedSessionId: typeof rec.skippedSessionId === 'string' ? rec.skippedSessionId : null,
          });
        }
        if (skips.size > 0) store.set(deviceId, skips);
      }
    }
  } catch (err) {
    console.warn('[SkipStore] Failed to load skips — starting empty:', err);
  }
}

/**
 * A skip is attributed to the requesting session only if it is recent — a
 * browser session realistically cannot be older than this, so an older skip
 * happened in a previous session (and may resurface in this one).
 */
const SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;

/**
 * Upsert skipped topics from a feed request. Existing resurfaceCount is
 * preserved (it is the server-side source of truth); timestamps take the
 * newer of the stored and provided values.
 */
export function recordSkipped(
  deviceId: string,
  skipped: Array<{ id: string; lastSeenAt?: number; skippedAt?: number }>,
  sessionId: string | null
): void {
  if (!deviceId || skipped.length === 0) return;
  const skips = store.get(deviceId) ?? new Map<string, SkipRecord>();
  const now = Date.now();
  let changed = false;
  for (const s of skipped) {
    if (!s?.id) continue;
    const cardId = s.id.startsWith('topic_') ? s.id.slice('topic_'.length) : s.id;
    const prev = skips.get(cardId);
    const skipAge = now - (s.skippedAt || s.lastSeenAt || 0);
    const next: SkipRecord = {
      lastSeenAt: Math.max(prev?.lastSeenAt || 0, s.lastSeenAt || 0, s.skippedAt || 0),
      skippedAt: Math.max(prev?.skippedAt || 0, s.skippedAt || 0, s.lastSeenAt || 0),
      resurfaceCount: prev?.resurfaceCount ?? 0,
      skippedSessionId:
        skipAge < SESSION_MAX_AGE_MS ? sessionId : (prev?.skippedSessionId ?? null),
    };
    if (
      !prev ||
      prev.lastSeenAt !== next.lastSeenAt ||
      prev.skippedAt !== next.skippedAt ||
      prev.skippedSessionId !== next.skippedSessionId
    ) {
      skips.set(cardId, next);
      changed = true;
    }
  }
  if (changed) {
    store.set(deviceId, skips);
    persist();
  }
}

/**
 * Eligibility of a skipped card (W2.1 rules). Returns the record when the
 * card may be served (resurfaced), or null when it must stay excluded.
 */
export function getEligibleSkipRecord(
  deviceId: string,
  cardId: string,
  sessionId: string | null,
  now: number = Date.now()
): SkipRecord | null {
  const rec = store.get(deviceId)?.get(cardId);
  if (!rec) return null;
  const cfg = getFeedConfig();
  if (now - rec.lastSeenAt < cfg.resurfaceCooldownMs) return null;
  if (rec.resurfaceCount >= cfg.resurfaceMaxAppearances) return null;
  if (sessionId && rec.skippedSessionId && rec.skippedSessionId === sessionId) return null;
  return rec;
}

/** All card ids the device skipped that are currently ineligible (excluded). */
export function getExcludedSkipIds(
  deviceId: string,
  sessionId: string | null,
  now: number = Date.now()
): Set<string> {
  const excluded = new Set<string>();
  const skips = store.get(deviceId);
  if (!skips) return excluded;
  for (const [cardId, rec] of skips) {
    if (!getEligibleSkipRecord(deviceId, cardId, sessionId, now)) excluded.add(cardId);
  }
  return excluded;
}

/** All card ids the device skipped that are eligible to resurface now. */
export function getResurfacedSkipIds(
  deviceId: string,
  sessionId: string | null,
  now: number = Date.now()
): Set<string> {
  const resurfaced = new Set<string>();
  const skips = store.get(deviceId);
  if (!skips) return resurfaced;
  for (const [cardId, rec] of skips) {
    if (getEligibleSkipRecord(deviceId, cardId, sessionId, now)) resurfaced.add(cardId);
  }
  return resurfaced;
}

/**
 * Record that a resurfaced card was served. At the cap the topic is retired
 * (deleted) — it will never resurface again.
 */
export function markResurfaced(deviceId: string, cardId: string): void {
  const skips = store.get(deviceId);
  if (!skips) return;
  const rec = skips.get(cardId);
  if (!rec) return;
  const cfg = getFeedConfig();
  rec.resurfaceCount += 1;
  if (rec.resurfaceCount >= cfg.resurfaceMaxAppearances) {
    skips.delete(cardId);
  }
  persist();
}

/** Test helper. */
export function _resetSkipStore(): void {
  store.clear();
}
