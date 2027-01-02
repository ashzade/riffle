import { TopicDirectoryItem } from '../types';
import { FeedConfig, getFeedConfig } from '../config/feedConfig';
import { normalizeTopicKey } from '../utils/textCleaner';
import { isMediaSuppressed, stripSuppressedMedia } from './mediaSuppression';

export function stripSuppressedTopicMedia(topic: TopicDirectoryItem): TopicDirectoryItem {
  const nextCards = (topic.cards || []).map((c) => stripSuppressedMedia(c));
  const hookCard = nextCards[0];
  const leadSuppressed = Boolean(topic.leadImage && isMediaSuppressed(topic.leadImage));
  const videoSuppressed = Boolean(topic.videoUrl && isMediaSuppressed(topic.videoUrl));
  const ytSuppressed = Boolean(topic.youtubeVideoId && isMediaSuppressed(`yt:${topic.youtubeVideoId}`));

  if (
    !leadSuppressed &&
    !videoSuppressed &&
    !ytSuppressed &&
    nextCards.every((c, idx) => c === topic.cards[idx])
  ) {
    return topic;
  }

  return {
    ...topic,
    leadImage: leadSuppressed ? (hookCard?.mediaUrl || '') : topic.leadImage,
    leadAttribution: hookCard?.mediaAttribution ?? (leadSuppressed ? '' : topic.leadAttribution),
    videoUrl: videoSuppressed ? undefined : topic.videoUrl,
    youtubeVideoId: ytSuppressed ? undefined : topic.youtubeVideoId,
    mediaType:
      videoSuppressed || ytSuppressed || leadSuppressed
        ? hookCard?.mediaType || 'text_dominant'
        : topic.mediaType,
    cards: nextCards,
  };
}

export interface CachedFreshTopic {
  topic: TopicDirectoryItem;
  cachedAt: number;
}

const STORAGE_KEY = 'riffle:fresh_cache';
const FEEDBACK_STORAGE_KEY = 'riffle_feedback';

export function loadLocalDownvotedCardIds(): Set<string> {
  try {
    const raw = localStorage.getItem(FEEDBACK_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as Record<string, string>;
    if (!parsed || typeof parsed !== 'object') return new Set();
    const ids = new Set<string>();
    for (const [cardId, vote] of Object.entries(parsed)) {
      if (vote === 'down') {
        ids.add(cardId);
        ids.add(`topic_${cardId}`);
      }
    }
    return ids;
  } catch {
    return new Set();
  }
}

export function loadFreshCache(): CachedFreshTopic[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CachedFreshTopic =>
        Boolean(item) &&
        typeof item.cachedAt === 'number' &&
        Boolean(item.topic) &&
        typeof item.topic.id === 'string'
    );
  } catch {
    return [];
  }
}

function saveFreshCache(entries: CachedFreshTopic[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Storage unavailable (private mode / quota)
  }
}

export function pruneFreshCache(
  entries: CachedFreshTopic[],
  opts: {
    now?: number;
    excludedIds?: Set<string>;
    excludedTitles?: Set<string>;
    config?: FeedConfig;
  } = {}
): CachedFreshTopic[] {
  const {
    now = Date.now(),
    excludedIds = new Set<string>(),
    excludedTitles = new Set<string>(),
    config = getFeedConfig(),
  } = opts;
  const downvoted = loadLocalDownvotedCardIds();
  const excludedTitleKeys = new Set(
    Array.from(excludedTitles).map((t) => normalizeTopicKey(t)).filter(Boolean)
  );
  const seenInList = new Set<string>();
  const kept: CachedFreshTopic[] = [];

  for (const entry of entries) {
    if (now - entry.cachedAt >= config.freshCacheTtlMs) continue;
    const t = entry.topic;
    if (t.isResurfaced) continue;
    const canonicalId = t.cardId || t.id.replace(/^topic_/, '');
    if (
      excludedIds.has(t.id) ||
      excludedIds.has(canonicalId) ||
      downvoted.has(t.id) ||
      downvoted.has(canonicalId)
    ) {
      continue;
    }
    const titleKey = normalizeTopicKey(t.displayName);
    const slugKey = normalizeTopicKey(t.slug);
    if (
      (titleKey && excludedTitleKeys.has(titleKey)) ||
      (slugKey && excludedTitleKeys.has(slugKey))
    ) {
      continue;
    }
    if (seenInList.has(canonicalId) || (titleKey && seenInList.has(titleKey))) {
      continue;
    }
    seenInList.add(canonicalId);
    if (titleKey) seenInList.add(titleKey);
    kept.push({ ...entry, topic: stripSuppressedTopicMedia(t) });
  }

  return kept.slice(0, config.freshCacheMaxItems);
}

/**
 * Non-destructively reads up to `count` valid, unseen, non-downvoted topics
 * from the local warm-start cache. Only expired/downvoted/excluded entries are
 * pruned; returned topics stay cached until viewed (evictFromFreshCache) or
 * downvoted so abandoned tabs do not collapse back to static seeds.
 */
export function peekWarmStartTopics(
  count?: number,
  opts: {
    excludedIds?: Set<string>;
    excludedTitles?: Set<string>;
    now?: number;
    config?: FeedConfig;
  } = {}
): TopicDirectoryItem[] {
  const cfg = opts.config ?? getFeedConfig();
  if (!cfg.flags.freshFeedCache) return [];

  const targetCount = count ?? cfg.warmStartTopicCount;
  const valid = pruneFreshCache(loadFreshCache(), { ...opts, config: cfg });
  saveFreshCache(valid);
  return valid.slice(0, targetCount).map((e) => stripSuppressedTopicMedia(e.topic));
}

/**
 * Pops up to `count` valid, unseen, non-downvoted topics from the local warm-start
 * cache so repeat opens land immediately on fresh varied content.
 */
export function popWarmStartTopics(
  count?: number,
  opts: {
    excludedIds?: Set<string>;
    excludedTitles?: Set<string>;
    now?: number;
    config?: FeedConfig;
  } = {}
): TopicDirectoryItem[] {
  const cfg = opts.config ?? getFeedConfig();
  if (!cfg.flags.freshFeedCache) return [];

  const targetCount = count ?? cfg.warmStartTopicCount;
  const valid = pruneFreshCache(loadFreshCache(), { ...opts, config: cfg });
  const popped = valid.slice(0, targetCount).map((e) => stripSuppressedTopicMedia(e.topic));
  const remaining = valid.slice(targetCount);
  saveFreshCache(remaining);
  return popped;
}

/**
 * Tops up the warm-start cache with fresh (non-skipped), unseen topics returned
 * by `/api/feed`.
 */
export function topUpFreshCache(
  topics: TopicDirectoryItem[],
  opts: {
    excludedIds?: Set<string>;
    excludedTitles?: Set<string>;
    now?: number;
    config?: FeedConfig;
  } = {}
): void {
  const cfg = opts.config ?? getFeedConfig();
  if (!cfg.flags.freshFeedCache || topics.length === 0) return;

  const now = opts.now ?? Date.now();
  const existing = pruneFreshCache(loadFreshCache(), { ...opts, now, config: cfg });
  const additions: CachedFreshTopic[] = topics
    .filter((t) => !t.isResurfaced)
    .map((topic) => ({ topic, cachedAt: now }));

  const merged = pruneFreshCache([...existing, ...additions], { ...opts, now, config: cfg });
  saveFreshCache(merged);
}

export function evictFromFreshCache(idOrCardId: string): void {
  if (!idOrCardId) return;
  const normalized = idOrCardId.replace(/^topic_/, '');
  const current = loadFreshCache();
  const next = current.filter((entry) => {
    const t = entry.topic;
    const tCanonical = t.cardId || t.id.replace(/^topic_/, '');
    return t.id !== idOrCardId && t.id !== `topic_${normalized}` && tCanonical !== normalized;
  });
  if (next.length !== current.length) {
    saveFreshCache(next);
  }
}

export function clearFreshCache(): void {
  saveFreshCache([]);
}
