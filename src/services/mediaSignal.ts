/**
 * Client media-engagement signal batching (docs/media-improvements.md Phase 8).
 *
 * Buffers media_view (with dwell) / media_complete / media_report events and
 * flushes them to POST /api/media/signal in batches —
 * on reaching a threshold, on a timer, or when the page is hidden — so the
 * server can rank, demote, and prioritize media by real engagement.
 *
 * Best-effort: never throws, never blocks the UI.
 */

export interface MediaSignal {
  assetKey: string;
  source?: string;
  tier?: number;
  kind?: 'video' | 'image';
  // Only events the client actually emits. Load failures go through
  // /api/media/failure (reportMediaFailure); media_fail/media_retry were
  // declared but never sent (BUG-2026-11-27T13-18-08Z).
  type: 'media_view' | 'media_report' | 'media_complete';
  dwellMs?: number;
  completed?: boolean;
  loopCount?: number;
  cardId?: string;
  title?: string;
  deviceId?: string;
}

const MAX_BUFFER = 50;
const FLUSH_INTERVAL_MS = 15000;

let buffer: MediaSignal[] = [];
let timer: ReturnType<typeof setInterval> | null = null;

function flush(): void {
  if (buffer.length === 0) return;
  const batch = buffer;
  buffer = [];
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  try {
    void fetch('/api/media/signal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: batch }),
    }).catch(() => {});
  } catch {
    // Non-essential telemetry — drop on failure.
  }
}

function ensureTimer(): void {
  if (timer) return;
  timer = setInterval(flush, FLUSH_INTERVAL_MS);
}

/** Queue a media-engagement signal for batched delivery. */
export function sendMediaSignal(signal: MediaSignal): void {
  buffer.push(signal);
  if (buffer.length >= MAX_BUFFER) {
    flush();
    return;
  }
  ensureTimer();
}

// Flush on page hide so signals aren't lost when the tab closes.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
}
