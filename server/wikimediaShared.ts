/**
 * Shared Wikimedia API constants & rate-limiting guard (docs/media-improvements.md).
 * One user agent and one pacing/429-cooldown gate for Wikimedia-family endpoints
 * so the app presents a single identity and stops hammering Wikipedia on HTTP 429.
 */
const DEFAULT_WIKIMEDIA_USER_AGENT =
  'Riffle/1.0 (Riffle; https://scrollriffle.com; mailto:ash@ashzade.com)';

import { recordUpstreamCall } from './upstreamMetrics.js';

export const WIKIMEDIA_USER_AGENT =
  process.env.WIKIMEDIA_USER_AGENT?.trim() || DEFAULT_WIKIMEDIA_USER_AGENT;

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_429_COOLDOWN_MS = 60_000;
const MAX_429_COOLDOWN_MS = 10 * 60_000;

function readDefaultMinIntervalMs(): number {
  const raw = process.env.WIKI_MIN_REQUEST_INTERVAL_MS;
  if (raw !== undefined) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  // Keep unit tests fast unless a test explicitly configures an interval.
  return process.env.NODE_TEST_CONTEXT ? 0 : 250;
}

let minIntervalMs = readDefaultMinIntervalMs();
let cooldownUntil = 0;
let nextAllowedAt = 0;
let pacingChain: Promise<void> = Promise.resolve();

/** Parse HTTP Retry-After header (seconds or HTTP date) into a bounded ms delay. */
export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  fallbackMs: number = DEFAULT_429_COOLDOWN_MS
): number {
  const trimmed = headerValue?.trim();
  if (!trimmed) return fallbackMs;
  if (/^\d+$/.test(trimmed)) {
    const secs = Number.parseInt(trimmed, 10);
    return Math.min(Math.max(secs * 1000, 1000), MAX_429_COOLDOWN_MS);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(delta, MAX_429_COOLDOWN_MS);
  }
  return fallbackMs;
}

export function isWikiRateLimited(now: number = Date.now()): boolean {
  return now < cooldownUntil;
}

export function getWikiCooldownUntil(): number {
  return cooldownUntil;
}

export function recordWikiRateLimit(retryAfterHeader?: string | null): number {
  const delayMs = parseRetryAfterMs(retryAfterHeader);
  const until = Date.now() + delayMs;
  if (until > cooldownUntil) {
    cooldownUntil = until;
    console.warn(
      `[Wikimedia] Rate-limited (429); pausing Wikimedia API calls for ${Math.round(delayMs / 1000)}s.`
    );
  }
  return delayMs;
}

/** Test helpers — reset pacing/cooldown state between isolated unit tests. */
export function resetWikiRateLimitForTesting(): void {
  cooldownUntil = 0;
  nextAllowedAt = 0;
  pacingChain = Promise.resolve();
  minIntervalMs = readDefaultMinIntervalMs();
}

export function setWikiMinIntervalForTesting(ms: number): void {
  minIntervalMs = Math.max(0, ms);
}

async function waitForWikiSlot(): Promise<void> {
  if (minIntervalMs <= 0) return;
  let release!: () => void;
  const prev = pacingChain;
  pacingChain = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    const waitMs = nextAllowedAt - Date.now();
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    nextAllowedAt = Date.now() + minIntervalMs;
  } finally {
    release();
  }
}

/**
 * Shared fetch wrapper for Wikimedia endpoints:
 * - Short-circuits with a synthetic 429 during an active cooldown window
 * - Spaces requests by `minIntervalMs` so loops don't burst
 * - Applies a default AbortSignal timeout when callers omit `init.signal`
 * - Records Retry-After cooldowns when upstream responds with HTTP 429
 */
export async function fetchWikimedia(
  url: string,
  init: RequestInit = {},
  opts: { timeoutMs?: number } = {}
): Promise<Response> {
  if (isWikiRateLimited()) {
    recordUpstreamCall('wikimedia', 'rate_limited');
    return new Response(null, {
      status: 429,
      statusText: 'Too Many Requests (local cooldown)',
    });
  }
  await waitForWikiSlot();
  if (isWikiRateLimited()) {
    recordUpstreamCall('wikimedia', 'rate_limited');
    return new Response(null, {
      status: 429,
      statusText: 'Too Many Requests (local cooldown)',
    });
  }
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    recordUpstreamCall('wikimedia', 'error');
    throw err;
  }
  if (res.status === 429) {
    recordWikiRateLimit(res.headers.get('retry-after'));
    recordUpstreamCall('wikimedia', 'rate_limited');
  } else {
    recordUpstreamCall('wikimedia', res.ok ? 'ok' : 'error');
  }
  return res;
}

