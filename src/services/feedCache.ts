import { TopicDirectoryItem } from '../types';

/**
 * Fresh-feed cache (docs/feed-improvements.md §2, W1.3).
 *
 * The last delivered feed batch is cached in sessionStorage so that a page
 * reload (or back/forward navigation that re-enters the app) restores the
 * undelivered remainder of the batch instead of refetching — the feed never
 * reshuffles mid-session. sessionStorage is deliberate: a brand-new browser
 * session gets a brand-new batch from the server ("fresh-first feed").
 *
 * Eviction: thumbs-down mutes remove the topic from the cache (W1.4).
 */
const STORAGE_KEY = 'riffle:feed_cache';

interface FeedCacheEntry {
  fetchedAt: number;
  topics: TopicDirectoryItem[];
}

function read(): FeedCacheEntry | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as FeedCacheEntry;
    if (!Array.isArray(parsed.topics)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function write(entry: FeedCacheEntry | null): void {
  try {
    if (entry) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(entry));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage full — drop the cache; the feed simply refetches.
  }
}

/** Cache a freshly delivered batch (replaces any previous one). */
export function saveFeedBatch(topics: TopicDirectoryItem[]): void {
  if (topics.length === 0) return;
  write({ fetchedAt: Date.now(), topics });
}

/** The undelivered remainder of the cached batch, or []. */
export function loadFeedBatch(): TopicDirectoryItem[] {
  return read()?.topics ?? [];
}

/** Remove topics from the cache (mute / eviction). */
export function evictFeedTopics(topicIds: string[]): void {
  const entry = read();
  if (!entry || topicIds.length === 0) return;
  const drop = new Set(topicIds);
  entry.topics = entry.topics.filter((t) => !drop.has(t.id));
  write(entry.topics.length > 0 ? entry : null);
}

export function clearFeedCache(): void {
  write(null);
}

/** Test helper. */
export function _resetFeedCache(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
