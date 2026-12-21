import { FeedCard, TopicDirectoryItem } from '../types';
import { getProxiedImageUrl } from './imageProxy';
import { extractYouTubeVideoId, isImageUrl, isVideoFileUrl, unwrapProxyUrl } from './mediaIdentity';

/** Default number of upcoming cards whose media is warmed ahead of the active slide. */
export const DEFAULT_PREFETCH_COUNT = 2;

/** Bounded cache size so long reading sessions never retain unbounded URL strings. */
const MAX_PREFETCH_CACHE = 96;

const prefetchedUrls = new Map<string, 'loading' | 'loaded' | 'error'>();

/**
 * Identity key for deduplicating consecutive cards that share the same media.
 * Matches TopicRow's suppression rule so pre-fetching skips media that will not mount.
 */
export function getCardMediaKey(card: Pick<FeedCard, 'videoUrl' | 'youtubeVideoId' | 'mediaUrl'>): string {
  return card.videoUrl || (card.youtubeVideoId ? `yt:${card.youtubeVideoId}` : '') || card.mediaUrl || '';
}

function posterSlot(url?: string): string | undefined {
  return url && !isVideoFileUrl(url) ? url : undefined;
}

/**
 * Best still/poster URL for a card, mirroring RiffleMediaViewer's poster selection ladder.
 * Video binary URLs (.mp4/.webm/etc.) are intentionally excluded from Image() prefetching.
 */
export function resolveCardPrefetchUrl(
  card: FeedCard,
  topicLeadImage?: string,
): string | null {
  if (card.cardType === 'summary' || card.mediaType === 'text_dominant') {
    return null;
  }
  const declaredVideoUrl = card.videoUrl ? unwrapProxyUrl(card.videoUrl) : '';
  const stillEmbedId =
    declaredVideoUrl && !isVideoFileUrl(declaredVideoUrl)
      ? extractYouTubeVideoId(declaredVideoUrl)
      : null;
  const videoIsStill = Boolean(
    declaredVideoUrl &&
      !isVideoFileUrl(declaredVideoUrl) &&
      (isImageUrl(declaredVideoUrl) || stillEmbedId),
  );

  const rawPoster =
    posterSlot(card.videoThumbnailUrl) ||
    posterSlot(card.mediaUrl) ||
    (videoIsStill ? declaredVideoUrl : undefined) ||
    posterSlot(topicLeadImage);

  if (!rawPoster) return null;
  const proxied = getProxiedImageUrl(rawPoster);
  return proxied || null;
}

export interface CollectUpcomingMediaOptions {
  /** Number of upcoming slides to inspect / prefetch URLs to collect (default: 2). */
  count?: number;
  /** Topic lead image used as fallback poster when a card has no still of its own. */
  topicLeadImage?: string;
  /** Next topic in the vertical feed so the end of a deck warms the next hook. */
  nextTopic?: TopicDirectoryItem | null;
  /** Card ids whose media already failed at runtime. */
  failedIds?: ReadonlySet<string>;
}

/**
 * Collects proxied image/poster URLs for the next 1–2 slides after `activeIndex`.
 * If the current deck runs out before reaching `count`, spills over to `nextTopic`'s
 * hook card / lead image so vertical topic transitions paint immediately too.
 */
export function collectUpcomingMediaUrls(
  slides: ReadonlyArray<FeedCard>,
  activeIndex: number,
  options: CollectUpcomingMediaOptions = {},
): string[] {
  const count = Math.max(0, options.count ?? DEFAULT_PREFETCH_COUNT);
  if (count === 0) return [];

  const failedIds = options.failedIds;
  const urls: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (url: string | null) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    urls.push(url);
  };

  const maxIdx = Math.min(slides.length - 1, activeIndex + count);
  for (let i = Math.max(0, activeIndex + 1); i <= maxIdx; i += 1) {
    const card = slides[i];
    if (!card) continue;
    if (failedIds?.has(card.id)) continue;
    if (card.cardType === 'summary' || card.mediaType === 'text_dominant') continue;

    // Mirror TopicRow's consecutive-card duplicate media suppression.
    const prev = i > 0 ? slides[i - 1] : null;
    const prevKey = prev ? getCardMediaKey(prev) : '';
    const currKey = getCardMediaKey(card);
    const suppressed =
      Boolean(prevKey) &&
      currKey === prevKey &&
      (prev?.cardType === 'narrative' || prev?.cardType === 'statement');
    if (suppressed) continue;

    pushUnique(resolveCardPrefetchUrl(card, options.topicLeadImage));
  }

  // Warm the next topic's entry image when approaching the end of the current deck.
  const nextTopic = options.nextTopic;
  if (urls.length < count && nextTopic) {
    const hookCard = nextTopic.cards?.[0];
    const nextUrl = hookCard
      ? resolveCardPrefetchUrl(hookCard, nextTopic.leadImage)
      : (() => {
          const lead = posterSlot(nextTopic.leadImage);
          return lead ? getProxiedImageUrl(lead) || null : null;
        })();
    pushUnique(nextUrl);
  }

  return urls.slice(0, count);
}

/** Evicts oldest entries once the prefetch tracker exceeds its bound. */
function trimCache(): void {
  while (prefetchedUrls.size >= MAX_PREFETCH_CACHE) {
    const oldest = prefetchedUrls.keys().next().value;
    if (!oldest) break;
    prefetchedUrls.delete(oldest);
  }
}

/**
 * Warms the browser cache (and decoded bitmap cache when supported) for upcoming
 * media URLs using `new Image()`. Safe to call repeatedly: cached or in-flight
 * URLs are skipped. Returns the list of newly dispatched URLs.
 */
export function prefetchMediaUrls(urls: ReadonlyArray<string>): string[] {
  if (typeof Image === 'undefined' || urls.length === 0) return [];
  const dispatched: string[] = [];

  for (const url of urls) {
    if (!url || prefetchedUrls.has(url)) continue;
    trimCache();
    prefetchedUrls.set(url, 'loading');
    dispatched.push(url);

    const img = new Image();
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      prefetchedUrls.set(url, 'loaded');
      if (typeof img.decode === 'function') {
        img.decode().catch(() => {});
      }
    };
    img.onerror = () => {
      // Allow a later retry if the network recovered.
      prefetchedUrls.delete(url);
    };
    img.src = url;
  }

  return dispatched;
}

/** Clears the in-memory prefetch cache (exported for tests). */
export function clearPrefetchCache(): void {
  prefetchedUrls.clear();
}
