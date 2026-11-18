import { FeedConfig } from '../config/feedConfig';

export interface VisitMeta {
  introSeenAt: number | null;
  lastVisitAt: number | null;
  repeatVisitCount: number;
}

export interface IntroCadenceResult {
  shouldShowIntro: boolean;
  previousVisitAt: number | null;
  isRepeatVisit: boolean;
  repeatVisitCount: number;
}

const STORAGE_KEY = 'riffle:visit_meta';

const EMPTY_META: VisitMeta = {
  introSeenAt: null,
  lastVisitAt: null,
  repeatVisitCount: 0,
};

export function loadVisitMeta(): VisitMeta {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...EMPTY_META };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...EMPTY_META };
    return {
      introSeenAt: typeof parsed.introSeenAt === 'number' ? parsed.introSeenAt : null,
      lastVisitAt: typeof parsed.lastVisitAt === 'number' ? parsed.lastVisitAt : null,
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
    localStorage.setItem(STORAGE_KEY, JSON.stringify(meta));
  } catch {
    // Storage unavailable (private browsing / quota)
  }
}

/**
 * Pure cadence evaluator (V1, docs/v2/phase_4 task 1):
 * The Row 0 Intro card is FIRST-VISIT-ONLY — shown once when `introSeenAt` is
 * null, then permanently. There is no return timer (the old 14-day re-show
 * was removed: onboarding must never nag again). Deep links (`?t=`) always
 * bypass the intro row.
 */
export function evaluateIntroCadence(params: {
  meta: VisitMeta;
  hasDeepLink: boolean;
  now?: number;
  config?: FeedConfig;
}): IntroCadenceResult {
  const { meta, hasDeepLink } = params;
  const isRepeatVisit = meta.introSeenAt !== null;

  if (hasDeepLink) {
    return {
      shouldShowIntro: false,
      previousVisitAt: meta.lastVisitAt,
      isRepeatVisit,
      repeatVisitCount: meta.repeatVisitCount,
    };
  }

  // First visit only — permanently once `introSeenAt` is set.
  return {
    shouldShowIntro: meta.introSeenAt === null,
    previousVisitAt: meta.lastVisitAt,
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
    lastVisitAt: now,
    repeatVisitCount: current.introSeenAt !== null ? current.repeatVisitCount + 1 : current.repeatVisitCount,
  };
  saveVisitMeta(next);
  return next;
}

export function markIntroSeen(now: number = Date.now()): VisitMeta {
  const current = loadVisitMeta();
  const next: VisitMeta = {
    introSeenAt: now,
    lastVisitAt: current.lastVisitAt ?? now,
    repeatVisitCount: current.repeatVisitCount,
  };
  saveVisitMeta(next);
  return next;
}
