/**
 * Topic progress state manager (docs/riffle-v2.md §4.2).
 *
 * Persists per-topic deck progress in localStorage so returning users resume
 * at their exact saved slide index:
 *   { "topic_id_101": { "lastIndex": 3, "completed": false }, ... }
 *
 * Capped at MAX_ENTRIES (oldest `updatedAt` evicted first) so the store
 * never grows unbounded across sessions.
 */

export interface TopicProgress {
  lastIndex: number;
  completed: boolean;
  updatedAt: string;
  /**
   * Skipped-topic classification (docs/feed-improvements.md §1, W1.2):
   * set when the user left the topic having seen only the hook card
   * (lastIndex <= 1) without completing, saving, or voting. The feed engine
   * cools the topic down (24h) and may resurface it in a later session.
   */
  skippedAt?: string;
  /** How many times the feed engine has resurfaced this skipped topic. */
  resurfaceCount: number;
}

export type ProgressMap = Record<string, TopicProgress>;

const STORAGE_KEY = 'riffle:topic_history';
const MAX_ENTRIES = 100;

export function loadProgress(): ProgressMap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as ProgressMap;
  } catch {
    return {};
  }
}

function persist(map: ProgressMap): void {
  try {
    const entries = Object.entries(map).sort(
      (a, b) => (a[1].updatedAt < b[1].updatedAt ? 1 : -1)
    );
    const pruned = Object.fromEntries(entries.slice(0, MAX_ENTRIES));
    localStorage.setItem(STORAGE_KEY, JSON.stringify(pruned));
  } catch {
    // Storage unavailable (private mode / quota) — progress is session-only
  }
}

/**
 * Records the user's position in a topic deck and returns the updated map.
 * Returns the SAME map reference when nothing changed, so callers can pass
 * it straight to setState and React bails out of the re-render (prevents
 * report-loop render storms).
 */
export function recordFactIndex(prev: ProgressMap, topicId: string, lastIndex: number, total: number): ProgressMap {
  if (!topicId) return prev;
  const existing = prev[topicId];
  const entry = {
    lastIndex: Math.max(0, lastIndex),
    // Reaching the final card (the summary card) completes the deck
    completed: total > 1 && lastIndex >= total - 1,
    // Completing a deck voids any earlier skip classification.
    skippedAt: existing?.skippedAt && (total > 1 && lastIndex >= total - 1) ? undefined : existing?.skippedAt,
    resurfaceCount: existing?.resurfaceCount ?? 0,
  };
  if (
    existing &&
    existing.lastIndex === entry.lastIndex &&
    existing.completed === entry.completed &&
    (existing.skippedAt ?? null) === (entry.skippedAt ?? null) &&
    existing.resurfaceCount === entry.resurfaceCount
  ) {
    return prev;
  }
  const map: ProgressMap = {
    ...prev,
    [topicId]: { ...entry, updatedAt: new Date().toISOString() },
  };
  persist(map);
  return map;
}

/** Saved slide index for a topic, or 0 when none / completed. */
export function resumeIndexFor(topicId: string, map: ProgressMap): number {
  const p = map[topicId];
  if (!p || p.completed || p.lastIndex <= 0) return 0;
  return p.lastIndex;
}

/**
 * Classify a topic the user is leaving (docs/feed-improvements.md §1, W1.2).
 *   - completed: reached the summary card → never a skip.
 *   - skipped:   lastIndex <= 1 (hook card only) AND not saved AND no vote.
 *   - engaged:   anything else (swiped into facts, saved, or voted).
 */
export function classifyTopicExit(
  map: ProgressMap,
  topicId: string,
  opts: { isSaved: boolean; hasFeedback: boolean }
): 'completed' | 'skipped' | 'engaged' {
  const p = map[topicId];
  if (!p) return 'engaged';
  if (p.completed) return 'completed';
  if (opts.isSaved || opts.hasFeedback) return 'engaged';
  if (p.lastIndex <= 1) return 'skipped';
  return 'engaged';
}

/** Record the skip classification on the topic's progress entry. */
export function recordSkip(prev: ProgressMap, topicId: string, now: string = new Date().toISOString()): ProgressMap {
  const existing = prev[topicId];
  if (!existing) return prev;
  if (existing.skippedAt && !existing.completed) return prev; // already classified
  const map: ProgressMap = {
    ...prev,
    [topicId]: {
      ...existing,
      skippedAt: now,
      resurfaceCount: existing.resurfaceCount ?? 0,
      updatedAt: now,
    },
  };
  persist(map);
  return map;
}

/** All topics classified as skipped (not since completed) — sent to the feed. */
export function getSkippedTopicIds(map: ProgressMap): string[] {
  return Object.entries(map)
    .filter(([, p]) => p.skippedAt && !p.completed)
    .map(([id]) => id);
}

/**
 * Skipped topics with their skip timestamps, for the feed request
 * (W1.2): the server's 24h resurface cooldown keys off `lastSeenAt`.
 */
export function getSkippedTopicsForFeed(map: ProgressMap): Array<{ id: string; lastSeenAt: number }> {
  return Object.entries(map)
    .filter(([, p]) => p.skippedAt && !p.completed)
    .map(([id, p]) => ({
      id,
      lastSeenAt: Date.parse(p.skippedAt as string) || 0,
    }));
}

/** Test hook: clear all persisted progress. */
export function _resetProgress(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

const RECENT_TOPICS_KEY = 'riffle:recent_topics';
const MAX_RECENT_TOPICS = 45;

/**
 * Rolling list of recently viewed topic titles across sessions so page reloads
 * surface fresh topics instead of repeating the same lead items.
 */
export function loadRecentTopicTitles(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_TOPICS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  } catch {
    return [];
  }
}

export function recordRecentTopicTitle(title: string): void {
  const clean = (title || '').trim();
  if (!clean) return;
  try {
    const existing = loadRecentTopicTitles().filter(
      (t) => t.toLowerCase() !== clean.toLowerCase()
    );
    const updated = [clean, ...existing].slice(0, MAX_RECENT_TOPICS);
    localStorage.setItem(RECENT_TOPICS_KEY, JSON.stringify(updated));
  } catch {
    // Storage unavailable — session-only
  }
}
