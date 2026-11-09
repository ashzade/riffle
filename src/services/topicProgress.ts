/**
 * Topic progress state manager (docs/smartscroll-v2.md §4.2).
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
}

export type ProgressMap = Record<string, TopicProgress>;

const STORAGE_KEY = 'smartscroll:topic_history';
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

/** Records the user's position in a topic deck and returns the updated map. */
export function recordFactIndex(topicId: string, lastIndex: number, total: number): ProgressMap {
  if (!topicId) return loadProgress();
  const map = loadProgress();
  map[topicId] = {
    lastIndex: Math.max(0, lastIndex),
    // Reaching the final card (the summary card) completes the deck
    completed: total > 1 && lastIndex >= total - 1,
    updatedAt: new Date().toISOString(),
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
