/**
 * Session identity + visit stats (docs/feed-improvements.md §3, W1.2/W1.6).
 *
 * - `sessionId` is fresh per browser session (sessionStorage) — the feed
 *   engine uses it to never resurface a skipped topic within the same
 *   session it was skipped.
 * - Repeat-visit count (localStorage, calendar-day based) feeds the
 *   help-gesture contextual tip.
 */

const SESSION_KEY = 'riffle:session_id';
const VISITS_KEY = 'riffle:visit_stats';

let cachedSessionId: string | null = null;

function randomId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Stable per browser-session id (survives reloads, resets on restart). */
export function getSessionId(): string {
  if (cachedSessionId) return cachedSessionId;
  try {
    const existing = sessionStorage.getItem(SESSION_KEY);
    if (existing) {
      cachedSessionId = existing;
      return existing;
    }
  } catch {
    // sessionStorage unavailable — fall through to a per-load id.
  }
  cachedSessionId = randomId();
  try {
    sessionStorage.setItem(SESSION_KEY, cachedSessionId);
  } catch {
    // ignore
  }
  return cachedSessionId;
}

interface VisitStats {
  lastVisitDate: string; // YYYY-MM-DD
  repeatVisits: number;
}

function dayKey(now: number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * Increment the repeat-visit counter if this is a new calendar day since the
 * last visit, and return the updated count. Call once at boot.
 */
export function recordVisitAndGetRepeatCount(now: number = Date.now()): number {
  let stats: VisitStats = { lastVisitDate: '', repeatVisits: 0 };
  try {
    const raw = localStorage.getItem(VISITS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<VisitStats>;
      stats = {
        lastVisitDate: typeof parsed.lastVisitDate === 'string' ? parsed.lastVisitDate : '',
        repeatVisits: typeof parsed.repeatVisits === 'number' ? parsed.repeatVisits : 0,
      };
    }
  } catch {
    // corrupt — start fresh
  }
  const today = dayKey(now);
  if (stats.lastVisitDate !== today) {
    if (stats.lastVisitDate) stats.repeatVisits += 1;
    stats.lastVisitDate = today;
    try {
      localStorage.setItem(VISITS_KEY, JSON.stringify(stats));
    } catch {
      // ignore
    }
  }
  return stats.repeatVisits;
}

/** Test helper. */
export function _resetSessionState(): void {
  cachedSessionId = null;
  try {
    sessionStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(VISITS_KEY);
    sessionStorage.removeItem(BATCH_KEY);
  } catch {
    // ignore
  }
}

const BATCH_KEY = 'riffle:batch_index';

/**
 * Sequential feed-batch index for the browser session (W2.4): seeds the
 * server's placement PRNG so a batch's ordering is stable across re-requests.
 */
export function nextBatchIndex(): number {
  let n = 0;
  try {
    const raw = sessionStorage.getItem(BATCH_KEY);
    n = raw ? parseInt(raw, 10) || 0 : 0;
    sessionStorage.setItem(BATCH_KEY, String(n + 1));
  } catch {
    // sessionStorage unavailable — per-load counter is fine.
  }
  return n;
}
