/**
 * In-memory upstream-call counters for hosting-cost visibility.
 *
 * Instrumented funnels: fetchWikimedia (all Wikipedia/Wikimedia REST),
 * Gemini generateJson, and runAdapter (per media source). Buckets are per
 * UTC day and pruned to the last 7 days; no URLs, titles, or payloads are
 * recorded — counts and outcomes only, safe to expose on /healthz.
 */

export type UpstreamOutcome = 'ok' | 'error' | 'rate_limited';

export interface UpstreamDayCounts {
  calls: number;
  errors: number;
  rateLimited: number;
}

export interface UpstreamSourceStats {
  today: UpstreamDayCounts;
  last7Days: UpstreamDayCounts;
  lastCallAt: number | null;
}

const RETAIN_DAYS = 7;
const days = new Map<string, Map<string, UpstreamDayCounts>>();
const lastCallBySource = new Map<string, number>();

function utcDayKey(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function prune(now: number): void {
  const cutoff = new Date(now - (RETAIN_DAYS - 1) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  for (const key of [...days.keys()]) {
    if (key < cutoff) days.delete(key);
  }
}

export function recordUpstreamCall(source: string, outcome: UpstreamOutcome, now = Date.now()): void {
  prune(now);
  const dayKey = utcDayKey(now);
  let day = days.get(dayKey);
  if (!day) {
    day = new Map();
    days.set(dayKey, day);
  }
  let counts = day.get(source);
  if (!counts) {
    counts = { calls: 0, errors: 0, rateLimited: 0 };
    day.set(source, counts);
  }
  counts.calls += 1;
  if (outcome === 'error') counts.errors += 1;
  if (outcome === 'rate_limited') counts.rateLimited += 1;
  lastCallBySource.set(source, now);
}

export function getUpstreamMetricsSnapshot(now = Date.now()): { generatedAt: number; today: string; sources: Record<string, UpstreamSourceStats> } {
  prune(now);
  const todayKey = utcDayKey(now);
  const sources: Record<string, UpstreamSourceStats> = {};
  const allSources = new Set<string>();
  for (const day of days.values()) {
    for (const source of day.keys()) allSources.add(source);
  }
  for (const source of allSources) {
    const today = days.get(todayKey)?.get(source) ?? { calls: 0, errors: 0, rateLimited: 0 };
    const last7Days = { calls: 0, errors: 0, rateLimited: 0 };
    for (const day of days.values()) {
      const c = day.get(source);
      if (c) {
        last7Days.calls += c.calls;
        last7Days.errors += c.errors;
        last7Days.rateLimited += c.rateLimited;
      }
    }
    sources[source] = { today, last7Days, lastCallAt: lastCallBySource.get(source) ?? null };
  }
  return { generatedAt: now, today: todayKey, sources };
}

export function resetUpstreamMetricsForTesting(): void {
  days.clear();
  lastCallBySource.clear();
}
