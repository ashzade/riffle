import { FeedConfig } from '../config/feedConfig';

export interface VisitMeta {
  introSeenAt: string | number | null;
  lastVisitAt: string | number | null;
  repeatVisitCount: number;
}

export interface IntroCadenceResult {
  shouldShowIntro: boolean;
  previousVisitAt: number | null;
  previousVisitAtIso: string | null;
  isRepeatVisit: boolean;
  repeatVisitCount: number;
}

const STORAGE_KEY = 'riffle:visit_meta';

const EMPTY_META: VisitMeta = {
  introSeenAt: null,
  lastVisitAt: null,
  repeatVisitCount: 0,
};

function parseTimestampValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normalizeTimestampField(value: unknown): string | number | null {
  if (typeof value === 'string' && value.trim() && Number.isFinite(Date.parse(value))) {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  return null;
}

export function loadVisitMeta(): VisitMeta {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...EMPTY_META };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...EMPTY_META };
    return {
      introSeenAt: normalizeTimestampField(parsed.introSeenAt),
      lastVisitAt: normalizeTimestampField(parsed.lastVisitAt),
      repeatVisitCount:
        typeof parsed.repeatVisitCount === 'number' && parsed.repeatVisitCount >= 0
          ? parsed.repeatVisitCount
          : 0,
    };
  } catch {
    return { ...EMPTY_META };
  }
}

export function saveVisitMeta(meta: VisitMeta): void {
  try {
    const normalized: VisitMeta = {
      introSeenAt: normalizeTimestampField(meta.introSeenAt),
      lastVisitAt: normalizeTimestampField(meta.lastVisitAt),
      repeatVisitCount: meta.repeatVisitCount,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Storage unavailable (private browsing / quota)
  }
}

/**
 * First-visit-only intro evaluator:
 * Show the full-screen Intro Card automatically ONLY on a visitor's first visit
 * (`introSeenAt === null`). Deep links (`?t=`) and all returning visitors bypass it.
 */
export function evaluateIntroCadence(params: {
  meta: VisitMeta;
  hasDeepLink: boolean;
  now?: number;
  config?: FeedConfig;
}): IntroCadenceResult {
  const { meta, hasDeepLink } = params;
  const isRepeatVisit = meta.introSeenAt !== null;
  const previousVisitMs = parseTimestampValue(meta.lastVisitAt);
  const previousVisitAtIso =
    previousVisitMs !== null ? new Date(previousVisitMs).toISOString() : null;

  if (hasDeepLink || isRepeatVisit) {
    return {
      shouldShowIntro: false,
      previousVisitAt: previousVisitMs,
      previousVisitAtIso,
      isRepeatVisit,
      repeatVisitCount: meta.repeatVisitCount,
    };
  }

  return {
    shouldShowIntro: true,
    previousVisitAt: previousVisitMs,
    previousVisitAtIso,
    isRepeatVisit,
    repeatVisitCount: meta.repeatVisitCount,
  };
}

/**
 * Call once at startup AFTER `evaluateIntroCadence` so `lastVisitAt` and
 * `repeatVisitCount` reflect the new visit without hiding the initial check.
 */
export function recordSessionVisitStart(now: number = Date.now()): VisitMeta {
  const current = loadVisitMeta();
  const next: VisitMeta = {
    introSeenAt: current.introSeenAt,
    lastVisitAt: new Date(now).toISOString(),
    repeatVisitCount: current.introSeenAt !== null ? current.repeatVisitCount + 1 : current.repeatVisitCount,
  };
  saveVisitMeta(next);
  return next;
}

export function markIntroSeen(now: number = Date.now()): VisitMeta {
  const current = loadVisitMeta();
  const iso = new Date(now).toISOString();
  const next: VisitMeta = {
    introSeenAt: iso,
    lastVisitAt: current.lastVisitAt ?? iso,
    repeatVisitCount: current.repeatVisitCount,
  };
  saveVisitMeta(next);
  return next;
}
