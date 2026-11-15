/**
 * Global & per-device media suppression store (docs/media-reporting.md §5.1).
 *
 * Reported media assets are keyed by ALL canonical representations (asset URL,
 * unwrapped proxy URL, URL without tracking params, Wikimedia file key
 * `commons-file:<filename>`, and `yt:<videoId>`), persisted locally in
 * localStorage AND globally via both the Riffle server (`/api/report`,
 * `/api/reported-media`) and Firestore (`reported_media`).
 *
 * This guarantees reported media disappears immediately in the active session
 * and NEVER reappears after a refresh — for the reporting user or anyone else.
 */
import { FeedCard } from '../types';
import { getDeviceId } from './telemetryService';
import { extractCardMediaKeys, extractMediaKeys } from '../utils/mediaIdentity';
import {
  fetchReportedMediaFromFirestore,
  subscribeToReportedMedia,
  testFirestoreConnection,
  writeReportedMediaToFirestore,
} from '../firebase';

const STORAGE_KEY = 'riffle_suppressed_media';
const MAX_ENTRIES = 2000;

/**
 * Canonical identity of a card's display media. Matches the dedup key used
 * by TopicRow: direct video file, else the YouTube embed id, else the image
 * URL. Empty string = no media (text-dominant card) — nothing to suppress.
 */
export function canonicalMediaId(
  card: Pick<FeedCard, 'videoUrl' | 'mediaUrl' | 'youtubeVideoId'>
): string {
  return (
    card.videoUrl ||
    (card.youtubeVideoId ? `yt:${card.youtubeVideoId}` : '') ||
    card.mediaUrl ||
    ''
  );
}

type Listener = () => void;

let version = 0;
const listeners = new Set<Listener>();
let cache: Set<string> | null = null;
const globalKeys = new Set<string>();
let globalSyncUnsubscribe: (() => void) | null = null;
let globalSyncInitialized = false;

function loadSuppressed(): string[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string' && x.length > 0)
      : [];
  } catch {
    // Storage unavailable (private mode / quota) — session-only suppression
    return [];
  }
}

function saveSuppressed(keys: string[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(keys.slice(0, MAX_ENTRIES)));
  } catch {
    // Storage unavailable — keep the in-memory set so this session still works
  }
}

function notifyListeners(): void {
  version += 1;
  listeners.forEach((fn) => fn());
}

/** All suppressed canonical media ids (cached Set; rebuild on mutation). */
export function getSuppressedMedia(): Set<string> {
  if (!cache) {
    const expanded = new Set<string>();
    for (const raw of loadSuppressed()) {
      for (const k of extractMediaKeys(raw)) {
        expanded.add(k);
      }
    }
    for (const k of globalKeys) {
      expanded.add(k);
    }
    cache = expanded;
  }
  return cache;
}

export function isMediaSuppressed(mediaId?: string | null): boolean {
  if (!mediaId || typeof mediaId !== 'string') return false;
  const suppressed = getSuppressedMedia();
  for (const key of extractMediaKeys(mediaId)) {
    if (suppressed.has(key) || globalKeys.has(key)) {
      return true;
    }
  }
  return false;
}

/**
 * Permanently suppresses one or more media identifiers/URLs on this device.
 * Expands every variant (proxy, tracking params, Wikimedia file key, YouTube id),
 * persists to localStorage synchronously, and notifies subscribers.
 */
export function suppressMedia(mediaIdOrList: string | string[]): boolean {
  const inputs = Array.isArray(mediaIdOrList) ? mediaIdOrList : [mediaIdOrList];
  const expandedToAdd: string[] = [];
  for (const raw of inputs) {
    for (const key of extractMediaKeys(raw)) {
      expandedToAdd.push(key);
    }
  }
  if (expandedToAdd.length === 0) return false;

  const currentSet = getSuppressedMedia();
  let changed = false;
  const newlyAdded: string[] = [];

  for (const key of expandedToAdd) {
    if (!currentSet.has(key)) {
      currentSet.add(key);
      newlyAdded.push(key);
      changed = true;
    }
    globalKeys.add(key);
  }

  if (!changed) return false;

  const stored = loadSuppressed();
  const merged = Array.from(new Set([...newlyAdded, ...stored])).slice(0, MAX_ENTRIES);
  saveSuppressed(merged);
  cache = new Set(currentSet);
  notifyListeners();
  return true;
}

/**
 * Merges globally reported media keys (from `/api/reported-media` or Firestore
 * `reported_media` snapshot) into the local & in-memory suppression store.
 */
export function mergeGlobalSuppressedMedia(keys: string[]): boolean {
  if (!Array.isArray(keys) || keys.length === 0) return false;
  const currentSet = getSuppressedMedia();
  let changed = false;
  const newlyAdded: string[] = [];

  for (const raw of keys) {
    for (const key of extractMediaKeys(raw)) {
      if (!globalKeys.has(key)) {
        globalKeys.add(key);
      }
      if (!currentSet.has(key)) {
        currentSet.add(key);
        newlyAdded.push(key);
        changed = true;
      }
    }
  }

  if (!changed) return false;

  const stored = loadSuppressed();
  const merged = Array.from(new Set([...newlyAdded, ...stored])).slice(0, MAX_ENTRIES);
  saveSuppressed(merged);
  cache = new Set(currentSet);
  notifyListeners();
  return true;
}

/**
 * Hydrates global reported media suppression from both the Riffle API and
 * Firestore, and attaches a real-time Firestore listener so reports from any
 * user propagate across all active sessions immediately.
 */
export function initGlobalMediaSuppression(): () => void {
  if (typeof window === 'undefined') return () => {};

  if (!globalSyncInitialized) {
    globalSyncInitialized = true;
    void testFirestoreConnection();

    void fetch('/api/reported-media', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { keys?: string[] } | null) => {
        if (Array.isArray(data?.keys) && data.keys.length > 0) {
          mergeGlobalSuppressedMedia(data.keys);
        }
      })
      .catch(() => {});

    void fetchReportedMediaFromFirestore()
      .then((keys) => {
        if (keys.length > 0) {
          mergeGlobalSuppressedMedia(keys);
        }
      })
      .catch(() => {});

    try {
      globalSyncUnsubscribe = subscribeToReportedMedia((keys) => {
        mergeGlobalSuppressedMedia(keys);
      });
    } catch {
      // Fallback to server + localStorage if Firestore listener cannot attach
    }
  }

  return () => {
    if (globalSyncUnsubscribe) {
      globalSyncUnsubscribe();
      globalSyncUnsubscribe = null;
      globalSyncInitialized = false;
    }
  };
}

export function clearSuppressedMediaForTesting(): void {
  cache = null;
  globalKeys.clear();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // ignore
  }
  notifyListeners();
}

/** useSyncExternalStore subscribe/getSnapshot pair for suppression changes. */
export function subscribeToSuppressionChanges(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getSuppressionVersion(): number {
  return version;
}

/**
 * Returns the card with its media payload stripped (text-dominant) when any
 * of its media URLs/ids is suppressed; otherwise the same card reference
 * (so memoized consumers can bail out).
 */
export function stripSuppressedMedia(card: FeedCard): FeedCard {
  const canonicalId = canonicalMediaId(card);
  const videoSuppressed = Boolean(card.videoUrl && isMediaSuppressed(card.videoUrl));
  const ytSuppressed = Boolean(card.youtubeVideoId && isMediaSuppressed(`yt:${card.youtubeVideoId}`));
  const mediaUrlSuppressed = Boolean(card.mediaUrl && isMediaSuppressed(card.mediaUrl));
  const thumbSuppressed = Boolean(card.videoThumbnailUrl && isMediaSuppressed(card.videoThumbnailUrl));
  const canonicalSuppressed = isMediaSuppressed(canonicalId);

  if (
    !canonicalSuppressed &&
    !videoSuppressed &&
    !ytSuppressed &&
    !mediaUrlSuppressed &&
    !thumbSuppressed
  ) {
    return card;
  }

  if (canonicalSuppressed || videoSuppressed || ytSuppressed || mediaUrlSuppressed) {
    return {
      ...card,
      mediaUrl: undefined,
      mediaType: 'text_dominant',
      mediaTier: undefined,
      mediaSource: undefined,
      videoUrl: undefined,
      videoThumbnailUrl: undefined,
      youtubeVideoId: undefined,
      mediaAttribution: undefined,
      mediaCaption: undefined,
    };
  }

  const nextThumbUrl = thumbSuppressed ? undefined : card.videoThumbnailUrl;
  const hasRemainingMedia = Boolean(card.videoUrl || card.youtubeVideoId || card.mediaUrl);

  return {
    ...card,
    videoThumbnailUrl: nextThumbUrl,
    mediaType: hasRemainingMedia ? card.mediaType : 'text_dominant',
  };
}

/**
 * Server-side media resolution response shape (mirrors ResolvedMedia in
 * server/mediaResolver.ts).
 */
export interface ReplacementMedia {
  mediaType: 'video' | 'image' | 'text_dominant';
  mediaTier: 1 | 2 | 3 | 4;
  mediaSource: string;
  mediaUrl?: string;
  videoUrl?: string;
  videoThumbnailUrl?: string;
  youtubeVideoId?: string;
  attribution?: string;
  caption?: string;
}

export interface ReportMediaOptions {
  topicId?: string;
  sourceUrl?: string;
  mediaId?: string;
  mediaUrl?: string;
  mediaKeys?: string[];
}

/**
 * Persists a user media report globally to BOTH the Riffle backend (`/api/report`)
 * and Firestore (`/reported_media/{reportId}`). Client-side suppression has
 * ALREADY executed before this is called; a failed/offline request never
 * blocks or undoes local suppression.
 */
export function reportMediaToServer(
  card: FeedCard,
  topicIdOrOpts?: string | ReportMediaOptions
): Promise<void> {
  const opts: ReportMediaOptions =
    typeof topicIdOrOpts === 'string' ? { topicId: topicIdOrOpts } : (topicIdOrOpts ?? {});
  const mediaId = opts.mediaId || canonicalMediaId(card);
  if (!mediaId) return Promise.resolve();

  const mediaUrl =
    opts.mediaUrl ?? card.videoUrl ?? card.mediaUrl ?? card.videoThumbnailUrl ?? '';
  const mediaKeys = Array.from(
    new Set([
      ...extractCardMediaKeys(card),
      ...extractMediaKeys(mediaId),
      ...extractMediaKeys(mediaUrl),
      ...(opts.mediaKeys ? opts.mediaKeys.flatMap((k) => extractMediaKeys(k)) : []),
    ])
  );
  const topicId = opts.topicId || card.topicId || '';
  const sourceUrl = opts.sourceUrl || card.sourceUrl || '';
  const deviceId = getDeviceId();

  const serverPromise = (() => {
    try {
      return fetch('/api/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mediaId,
          mediaUrl,
          mediaKeys,
          topicId,
          sourceUrl,
          deviceId,
        }),
      })
        .then(() => undefined)
        .catch(() => undefined);
    } catch {
      return Promise.resolve();
    }
  })();

  const firestorePromise = writeReportedMediaToFirestore({
    mediaId,
    mediaUrl: mediaUrl || undefined,
    mediaKeys,
    topicId: topicId || undefined,
    sourceUrl: sourceUrl || undefined,
    deviceId: deviceId || undefined,
  }).catch(() => undefined);

  return Promise.all([serverPromise, firestorePromise]).then(() => undefined);
}

/**
 * Asks the server media cascade for a replacement asset for a reported
 * card (docs/media-reporting.md — the reported card should not stay blank).
 * Returns null on any failure so the caller keeps the text-dominant state.
 * No fallbackImageUrl is passed: we want a NEW asset, not the same one back.
 */
export async function fetchReplacementMedia(
  title: string,
  category: string,
  context?: string
): Promise<ReplacementMedia | null> {
  try {
    const res = await fetch('/api/media/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, category, context }),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('json')) return null;
    return (await res.json()) as ReplacementMedia;
  } catch {
    return null;
  }
}

/**
 * True when a resolved replacement is safe to apply: it carries real media
 * and NONE of its URLs/ids (or normalized variants) match the reported asset
 * or anything in the global/local suppression list.
 */
export function isReplacementUsable(
  media: ReplacementMedia,
  reportedIdOrList: string | string[]
): boolean {
  const candidates = [media.mediaUrl, media.videoUrl, media.videoThumbnailUrl].filter(
    (u): u is string => Boolean(u)
  );
  if (media.youtubeVideoId) candidates.push(`yt:${media.youtubeVideoId}`);
  if (candidates.length === 0) return false;

  const reportedInputs = Array.isArray(reportedIdOrList)
    ? reportedIdOrList
    : [reportedIdOrList];
  const reportedKeys = new Set(reportedInputs.flatMap((id) => extractMediaKeys(id)));

  for (const candidate of candidates) {
    if (isMediaSuppressed(candidate)) return false;
    for (const k of extractMediaKeys(candidate)) {
      if (reportedKeys.has(k)) return false;
    }
  }
  return true;
}
