/**
 * Topic progress & engagement history state manager.
 *
 * Persists per-topic deck progress in localStorage so returning users resume
 * at their exact saved slide index and the feed engine can distinguish
 * skipped topics (eligible for 24h-cooled resurfacing) from engaged, shared,
 * saved, or permanently muted topics.
 */

import { FeedConfig, getFeedConfig } from '../config/feedConfig';

export interface TopicProgress {
  lastIndex: number;
  completed: boolean;
  updatedAt: string;
  cardId?: string;
  title?: string;
  resurfacedCount?: number;
  lastSeenAt?: number;
  seenInSessionId?: string;
  shared?: boolean;
}

export type ProgressMap = Record<string, TopicProgress>;

const STORAGE_KEY = 'riffle:topic_history';
const MAX_ENTRIES = 120;

let activeSessionId = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

export function getCurrentSessionId(): string {
  return activeSessionId;
}

export function resetSessionIdForTesting(nextId?: string): string {
  activeSessionId =
    nextId ?? `sess_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return activeSessionId;
}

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
 * it straight to setState and React bails out of the re-render.
 */
export function recordFactIndex(
  prev: ProgressMap,
  topicId: string,
  lastIndex: number,
  total: number,
  meta?: { cardId?: string; title?: string; now?: number; sessionId?: string }
): ProgressMap {
  if (!topicId) return prev;
  const existing = prev[topicId];
  const nextLastIndex = Math.max(existing?.lastIndex ?? 0, Math.max(0, lastIndex));
  const nextCompleted =
    Boolean(existing?.completed) || (total > 1 && lastIndex >= total - 1);

  if (
    existing &&
    existing.lastIndex === nextLastIndex &&
    existing.completed === nextCompleted &&
    (!meta?.cardId || existing.cardId === meta.cardId) &&
    (!meta?.title || existing.title === meta.title)
  ) {
    return prev;
  }

  const now = meta?.now ?? Date.now();
  const map: ProgressMap = {
    ...prev,
    [topicId]: {
      ...existing,
      lastIndex: nextLastIndex,
      completed: nextCompleted,
      cardId: meta?.cardId ?? existing?.cardId ?? topicId.replace(/^topic_/, ''),
      title: meta?.title ?? existing?.title,
      lastSeenAt: existing?.lastSeenAt ?? now,
      seenInSessionId: existing?.seenInSessionId ?? meta?.sessionId ?? activeSessionId,
      updatedAt: new Date(now).toISOString(),
    },
  };
  persist(map);
  return map;
}

/**
 * Records that a topic became active in the viewport. Updates `lastSeenAt`
 * and `seenInSessionId` (and increments `resurfacedCount` once per resurfaced
 * session appearance) so Section 1's 24h cooldown, same-session exclusion,
 * and 2-resurface cap are enforced deterministically.
 */
export function recordTopicSeen(
  prev: ProgressMap,
  params: {
    topicId: string;
    cardId?: string;
    title?: string;
    isResurfaced?: boolean;
    now?: number;
    sessionId?: string;
  }
): ProgressMap {
  const {
    topicId,
    cardId,
    title,
    isResurfaced = false,
    now = Date.now(),
    sessionId = activeSessionId,
  } = params;
  if (!topicId) return prev;

  const existing = prev[topicId];
  const alreadyRecordedThisSession = existing?.seenInSessionId === sessionId;
  const prevResurfacedCount = existing?.resurfacedCount ?? 0;
  const nextResurfacedCount =
    isResurfaced && !alreadyRecordedThisSession
      ? prevResurfacedCount + 1
      : prevResurfacedCount;

  const map: ProgressMap = {
    ...prev,
    [topicId]: {
      lastIndex: existing?.lastIndex ?? 0,
      completed: existing?.completed ?? false,
      shared: existing?.shared,
      cardId: cardId ?? existing?.cardId ?? topicId.replace(/^topic_/, ''),
      title: title ?? existing?.title,
      resurfacedCount: nextResurfacedCount,
      lastSeenAt: now,
      seenInSessionId: sessionId,
      updatedAt: new Date(now).toISOString(),
    },
  };
  persist(map);
  return map;
}

export function markTopicShared(prev: ProgressMap, topicId: string, now: number = Date.now()): ProgressMap {
  if (!topicId) return prev;
  const existing = prev[topicId];
  if (existing?.shared) return prev;
  const map: ProgressMap = {
    ...prev,
    [topicId]: {
      lastIndex: existing?.lastIndex ?? 0,
      completed: existing?.completed ?? false,
      cardId: existing?.cardId ?? topicId.replace(/^topic_/, ''),
      title: existing?.title,
      resurfacedCount: existing?.resurfacedCount,
      lastSeenAt: existing?.lastSeenAt ?? now,
      seenInSessionId: existing?.seenInSessionId ?? activeSessionId,
      shared: true,
      updatedAt: new Date(now).toISOString(),
    },
  };
  persist(map);
  return map;
}

export function loadSharedTopicIds(map: ProgressMap = loadProgress()): Set<string> {
  const ids = new Set<string>();
  for (const [topicId, entry] of Object.entries(map)) {
    if (entry.shared) {
      ids.add(topicId);
      if (entry.cardId) ids.add(entry.cardId);
    }
  }
  return ids;
}

/**
 * Categorizes local topic history into:
 *  - `seenIds` / `seenTitles`: hard-excluded from the fresh feed (completed,
 *    engaged past Slide 1, saved, shared, downvoted, retired after >=2 resurfaces,
 *    viewed in the current session, or still inside the 24h resurface cooldown).
 *  - `skippedIds` / `skippedTitles`: eligible for resurfaced mid-batch slots
 *    (lastIndex <= 1, not completed/saved/shared/downvoted, seen in a prior
 *    session >= 24h ago, and resurfaced < 2 times).
 */
export function categorizeTopicHistory(params: {
  progressMap: ProgressMap;
  savedCardIds?: Set<string>;
  downvotedCardIds?: Set<string>;
  sharedTopicIds?: Set<string>;
  now?: number;
  sessionId?: string;
  config?: FeedConfig;
}): {
  seenIds: string[];
  seenTitles: string[];
  skippedIds: string[];
  skippedTitles: string[];
} {
  const {
    progressMap,
    savedCardIds = new Set<string>(),
    downvotedCardIds = new Set<string>(),
    sharedTopicIds = new Set<string>(),
    now = Date.now(),
    sessionId = activeSessionId,
    config = getFeedConfig(),
  } = params;

  const seenIds = new Set<string>();
  const seenTitles = new Set<string>();
  const skippedIds = new Set<string>();
  const skippedTitles = new Set<string>();

  for (const [topicId, entry] of Object.entries(progressMap)) {
    const cardId = entry.cardId || topicId.replace(/^topic_/, '');
    const isMuted =
      downvotedCardIds.has(cardId) || downvotedCardIds.has(topicId);
    const isSaved =
      savedCardIds.has(cardId) || savedCardIds.has(topicId);
    const isShared =
      Boolean(entry.shared) ||
      sharedTopicIds.has(cardId) ||
      sharedTopicIds.has(topicId);
    const isEngaged =
      entry.completed || entry.lastIndex > config.skippedMaxLastIndex;
    const resurfacedCount = entry.resurfacedCount ?? 0;
    const isRetired = resurfacedCount >= config.maxResurfaceCount;

    if (isMuted || isSaved || isShared || isEngaged || isRetired) {
      seenIds.add(topicId);
      seenIds.add(cardId);
      if (entry.title) seenTitles.add(entry.title);
      continue;
    }

    // Topic was glimpsed on Slide 0 or 1 without deeper engagement.
    const sameSession =
      Boolean(entry.seenInSessionId) && entry.seenInSessionId === sessionId;
    const lastSeenAt = entry.lastSeenAt ?? (Date.parse(entry.updatedAt) || 0);
    const withinCooldown =
      lastSeenAt > 0 && now - lastSeenAt < config.resurfaceCooldownMs;

    if (!config.flags.poolsVarietyAndResurfacing || sameSession || withinCooldown) {
      seenIds.add(topicId);
      seenIds.add(cardId);
      if (entry.title) seenTitles.add(entry.title);
    } else {
      skippedIds.add(topicId);
      skippedIds.add(cardId);
      if (entry.title) skippedTitles.add(entry.title);
    }
  }

  return {
    seenIds: Array.from(seenIds),
    seenTitles: Array.from(seenTitles),
    skippedIds: Array.from(skippedIds),
    skippedTitles: Array.from(skippedTitles),
  };
}

/** Saved slide index for a topic, or 0 when none / completed. */
export function resumeIndexFor(topicId: string, map: ProgressMap): number {
  const p = map[topicId];
  if (!p || p.completed || p.lastIndex <= 0) return 0;
  return p.lastIndex;
}

/** Count distinct topics viewed since local midnight today. */
export function countTopicsReadToday(
  map: ProgressMap,
  now: number = Date.now()
): number {
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  const startMs = startOfDay.getTime();

  let count = 0;
  for (const entry of Object.values(map)) {
    const ts = entry.lastSeenAt ?? (entry.updatedAt ? Date.parse(entry.updatedAt) : 0);
    if (Number.isFinite(ts) && ts >= startMs) {
      count += 1;
    }
  }
  return count;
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
