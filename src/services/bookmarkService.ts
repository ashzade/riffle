import { getDeviceId, getDeviceToken, initDeviceHandshake, invalidateDeviceToken } from './telemetryService';

/**
 * V1 device-only bookmarks (docs/v2/phase_5 tasks 2–3).
 *
 * Bookmarks are strictly anonymous and device-scoped. The optimistic source
 * of truth is the user session's `savedCards` list in `localStorage`
 * (updated synchronously by App before the UI re-renders — the ≤ 100ms
 * guarantee); this module adds the two things the session list cannot carry:
 *  - per-topic metadata (title / category / savedAt) for the Saved drawer;
 *  - the server durability mirror (`GET/POST/DELETE /api/bookmarks` keyed by
 *    the anonymous deviceId) so a saved list survives cache clears on the
 *    same device and rehydrates on load.
 * No accounts, no sync story, no collection/search bloat — and the UI always
 * stays honest: "Saved on this device only".
 */

const LS_KEY_METADATA = 'riffle_v2_bookmarks_meta';
const LS_KEY_FIRST_SAVE_SEEN = 'riffle_v2_first_save_seen';

export interface SavedTopicMeta {
  topicId: string;
  title: string;
  category: string | null;
  savedAt: number;
}

function readMetaMap(): Record<string, SavedTopicMeta> {
  try {
    const raw = localStorage.getItem(LS_KEY_METADATA);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeMetaMap(map: Record<string, SavedTopicMeta>): void {
  try {
    localStorage.setItem(LS_KEY_METADATA, JSON.stringify(map));
  } catch {
    // Storage unavailable — metadata degrades to "Saved story" in the drawer.
  }
}

/** Drawer metadata for one saved topic (falls back to a neutral entry). */
export function getSavedMeta(topicId: string, title?: string, category?: string | null): SavedTopicMeta {
  return readMetaMap()[topicId] ?? {
    topicId,
    title: title || 'Saved story',
    category: category ?? null,
    savedAt: Date.now(),
  };
}

/** Records/refreshes drawer metadata when a topic is saved. */
export function upsertSavedMeta(
  topicId: string,
  title: string,
  category: string | null,
  savedAt?: number,
): void {
  const map = readMetaMap();
  const existing = map[topicId];
  map[topicId] = existing && existing.savedAt
    ? { ...existing, title: title || existing.title, category: category ?? existing.category }
    : { topicId, title: title || 'Saved story', category: category ?? null, savedAt: savedAt ?? Date.now() };
  writeMetaMap(map);
}

/** Drops drawer metadata when a topic is un-saved. */
export function removeSavedMeta(topicId: string): void {
  const map = readMetaMap();
  if (!map[topicId]) return;
  delete map[topicId];
  writeMetaMap(map);
}

/** All known metadata entries (newest first) for the Saved drawer. */
export function getAllSavedMeta(): SavedTopicMeta[] {
  return Object.values(readMetaMap()).sort((a, b) => b.savedAt - a.savedAt);
}

/** First-save disclosure state (docs/v2/phase_5 task 2): one-time, per device. */
export function isFirstSaveUnseen(): boolean {
  try {
    return localStorage.getItem(LS_KEY_FIRST_SAVE_SEEN) !== '1';
  } catch {
    return true;
  }
}

export function markFirstSaveSeen(): void {
  try {
    localStorage.setItem(LS_KEY_FIRST_SAVE_SEEN, '1');
  } catch {
    // Non-fatal — the notice may show again next visit.
  }
}

/**
 * Rehydrates this device's saved list: the session's local ids ∪ server
 * mirror records (server rows may survive a local cache clear on the same
 * device). Returns the merged set; App folds it into `userSession.savedCards`.
 */
// e13s01: single-flight guard — boot runs two effects that both rehydrate
// saved ids; concurrent callers must share one /api/bookmarks round trip.
let loadDeviceSavedIdsPromise: Promise<Set<string>> | null = null;

export function loadDeviceSavedIds(localSavedIds: Iterable<string>): Promise<Set<string>> {
  if (loadDeviceSavedIdsPromise) return loadDeviceSavedIdsPromise;
  loadDeviceSavedIdsPromise = loadDeviceSavedIdsOnce(localSavedIds).finally(() => {
    loadDeviceSavedIdsPromise = null;
  });
  return loadDeviceSavedIdsPromise;
}

async function loadDeviceSavedIdsOnce(localSavedIds: Iterable<string>): Promise<Set<string>> {
  const merged = new Set(localSavedIds);
  try {
    let deviceId = getDeviceId();
    if (!deviceId || deviceId === 'anonymous_client') {
      const hs = await initDeviceHandshake();
      deviceId = hs.deviceId || getDeviceId();
    }
    if (!deviceId || deviceId === 'anonymous_client') return merged;
    // GA: bookmarks authenticate via the Bearer token; the server reads the
    // device identity from the verified JWT, not a query string.
    const token = getDeviceToken();
    const res = await fetch('/api/bookmarks', {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) return merged;
    const records: Array<{
      topicId?: string;
      createdAt?: string | number;
      topic?: { title?: string | null; category?: string | null } | null;
    }> = await res.json();
    if (!Array.isArray(records)) return merged;
    for (const rec of records) {
      if (!rec?.topicId) continue;
      merged.add(rec.topicId);
      // The drawer needs a title per saved topic: refresh metadata from the
      // server's joined topic row so rehydrated rows show the real title
      // instead of the neutral "Saved story" fallback. Empty server titles
      // keep whatever the local metadata already has.
      const savedAt = rec.createdAt ? Date.parse(String(rec.createdAt)) : NaN;
      upsertSavedMeta(
        rec.topicId,
        rec.topic?.title ?? '',
        rec.topic?.category ?? null,
        Number.isFinite(savedAt) ? savedAt : undefined,
      );
    }
    return merged;
  } catch {
    // Offline / server down — local list only.
    return merged;
  }
}

/**
 * Audit Fix #5 ([F10]): a save used to fire POST /api/bookmarks before the
 * device handshake had completed, so the request went out without a Bearer
 * token and 401'd — and because fetch() does not reject on a 401 response,
 * the old `.catch(console.warn)` never fired and the mirror was lost in
 * silence. This returns a usable device token, handshaking first only when no
 * token is cached (so the ordinary path adds no round-trip).
 */
export async function ensureDeviceToken(): Promise<string | null> {
  const cached = getDeviceToken();
  if (cached) return cached;
  const { token } = await initDeviceHandshake();
  return token || null;
}

function bookmarkFetch(
  method: 'POST' | 'DELETE',
  topicId: string,
  token: string | null,
): Promise<Response> {
  return fetch('/api/bookmarks', {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ topicId }),
  });
}

/**
 * Mirrors one bookmark mutation (save / un-save) to the server durability
 * store, in the right order: token first (handshaking only when none is
 * cached), then the write. A 401 — a token that expired between boot and the
 * tap — gets exactly one re-handshake and one retry. A mirror that still
 * fails warns rather than disappearing; the optimistic local update is
 * untouched and stays synchronous.
 */
export async function mirrorBookmarkMutation(
  method: 'POST' | 'DELETE',
  topicId: string,
): Promise<void> {
  try {
    let token = await ensureDeviceToken();
    let res = await bookmarkFetch(method, topicId, token);
    if (res.status === 401) {
      // e13s01: the token was rejected, so invalidate it first — the
      // handshake's cached-token fast path would otherwise return the
      // same stale token and the retry would 401 again.
      invalidateDeviceToken();
      const hs = await initDeviceHandshake();
      token = hs.token || null;
      res = await bookmarkFetch(method, topicId, token);
    }
    if (!res.ok) {
      console.warn(`Cloud bookmark ${method} not persisted (HTTP ${res.status}).`);
    }
  } catch (err) {
    console.warn('Cloud bookmark persist notice:', err);
  }
}
