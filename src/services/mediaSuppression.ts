/**
 * Per-device media suppression store (docs/media-reporting.md §5.1).
 *
 * Reported media assets are keyed by their CANONICAL media id (the asset URL,
 * or `yt:<videoId>` for YouTube embeds) — never by topic or card instance —
 * and persisted to localStorage so a reported asset is permanently hidden
 * across ALL topics on this device, with no account required.
 *
 * The store is a tiny external store (version counter + subscribers) so
 * components can react to a new suppression via useSyncExternalStore and
 * rebuild decks immediately.
 */
import { FeedCard } from '../types';
import { getDeviceId } from './telemetryService';

const STORAGE_KEY = 'riffle_suppressed_media';
const MAX_ENTRIES = 500;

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

function loadSuppressed(): string[] {
  try {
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

/** All suppressed canonical media ids (cached Set; rebuild on mutation). */
export function getSuppressedMedia(): Set<string> {
  if (!cache) cache = new Set(loadSuppressed());
  return cache;
}

export function isMediaSuppressed(mediaId: string): boolean {
  return Boolean(mediaId) && getSuppressedMedia().has(mediaId);
}

/**
 * Permanently suppresses a media asset on this device. Persists to
 * localStorage synchronously (the PRD requires suppression to execute even
 * if the server report later fails) and notifies subscribers.
 * Returns true when the list actually changed.
 */
export function suppressMedia(mediaId: string): boolean {
  if (!mediaId) return false;
  const current = loadSuppressed();
  if (current.includes(mediaId)) return false;
  const updated = [mediaId, ...current].slice(0, MAX_ENTRIES);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // Storage unavailable — keep the in-memory set so this session still works
  }
  cache = new Set(updated);
  version += 1;
  listeners.forEach((fn) => fn());
  return true;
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
 * Returns the card with its media payload stripped (text-dominant) when its
 * canonical media id is suppressed; otherwise the same card reference
 * (so memoized consumers can bail out).
 */
export function stripSuppressedMedia(card: FeedCard): FeedCard {
  const canonicalId = canonicalMediaId(card);
  const mediaUrlSuppressed = Boolean(card.mediaUrl && isMediaSuppressed(card.mediaUrl));
  const thumbSuppressed = Boolean(card.videoThumbnailUrl && isMediaSuppressed(card.videoThumbnailUrl));

  if (!isMediaSuppressed(canonicalId) && !mediaUrlSuppressed && !thumbSuppressed) {
    return card;
  }

  if (isMediaSuppressed(canonicalId)) {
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

  const nextMediaUrl = mediaUrlSuppressed ? undefined : card.mediaUrl;
  const nextThumbUrl = thumbSuppressed ? undefined : card.videoThumbnailUrl;
  const hasRemainingMedia = Boolean(card.videoUrl || card.youtubeVideoId || nextMediaUrl);

  return {
    ...card,
    mediaUrl: nextMediaUrl,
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
}

/**
 * Fires the admin report (docs/media-reporting.md §4.2) fire-and-forget.
 * The client-side suppression has ALREADY executed before this is called; a
 * failed/offline request must never block or undo it.
 */
export function reportMediaToServer(
  card: FeedCard,
  topicIdOrOpts?: string | ReportMediaOptions
): Promise<void> {
  const opts: ReportMediaOptions =
    typeof topicIdOrOpts === 'string' ? { topicId: topicIdOrOpts } : (topicIdOrOpts ?? {});
  const mediaId = opts.mediaId || canonicalMediaId(card);
  if (!mediaId) return Promise.resolve();
  const body = JSON.stringify({
    mediaId,
    mediaUrl: opts.mediaUrl ?? card.videoUrl ?? card.mediaUrl ?? card.videoThumbnailUrl ?? '',
    topicId: opts.topicId || card.topicId || '',
    sourceUrl: opts.sourceUrl || card.sourceUrl || '',
    deviceId: getDeviceId(),
  });
  try {
    return fetch('/api/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    })
      .then(() => undefined)
      .catch(() => undefined);
  } catch {
    // Non-essential telemetry
    return Promise.resolve();
  }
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
 * and NONE of its URLs/ids is the reported asset or already suppressed
 * (the cascade can return the same Wikipedia lead image it was asked to
 * replace — applying that would just re-render the reported media).
 */
export function isReplacementUsable(media: ReplacementMedia, reportedId: string): boolean {
  const candidates = [media.mediaUrl, media.videoUrl, media.videoThumbnailUrl].filter(
    (u): u is string => Boolean(u)
  );
  if (media.youtubeVideoId) candidates.push(`yt:${media.youtubeVideoId}`);
  if (candidates.length === 0) return false;
  const suppressed = getSuppressedMedia();
  return !candidates.some((u) => u === reportedId || suppressed.has(u));
}
