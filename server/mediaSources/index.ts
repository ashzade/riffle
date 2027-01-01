/**
 * Media source adapter framework (specs/tech-architecture/media-video-policy.md Phase 6.0).
 *
 * Every media source implements MediaSourceAdapter. The cascade
 * (server/mediaResolver.ts) iterates the adapters whose `applies()` is true,
 * runs them in parallel under per-adapter rate limiters and timeouts,
 * collects MediaCandidate[], then gates + scores them in ONE place
 * (server/mediaScoring.ts). The expensive source (YouTube) is only called
 * conditionally.
 *
 * Shared safety properties:
 *   - per-adapter timeout (never blocks the resolution),
 *   - structured trace entries (Phase 0),
 *   - license normalization + hard gates (Phase 6.2),
 *   - source-level kill switch: MEDIA_SOURCE_<ID>=0.
 */

import { MediaCandidate, MediaOutcome, MediaTraceStep, RiffleMediaTier, TopicProfile } from '../types.js';
import { WIKIMEDIA_USER_AGENT } from '../wikimediaShared.js';
import { recordUpstreamCall } from '../upstreamMetrics.js';

export interface AdapterBudget {
  /** AbortSignal for the whole resolution (mode-dependent deadline). */
  signal: AbortSignal;
  /** Remaining per-source query rungs to spend (bounds latency/quota). */
  rungsLeft: number;
  /** Resolution mode — lets adapters attribute spend to the right budget
   *  slot (e.g. YouTube's ingest vs interactive daily split). */
  mode?: 'ingest' | 'interactive';
}

/**
 * Result of a single adapter search that also reports per-gate rejection
 * counters (BUG-2026-12-10T19-30-00Z). `rejections` entries use the trace
 * `rejected` shape: one entry per gate that fired, `id` = gate name, `count`
 * = how many candidates the gate dropped — so an all-dropped search says WHY.
 */
export interface AdapterSearchOutcome {
  candidates: MediaCandidate[];
  rejections?: MediaTraceStep['rejected'];
}

export interface MediaSourceAdapter {
  id: string;
  tier: RiffleMediaTier;
  kinds: ('video' | 'image')[];
  /** Routing by entity type, category, or text (Phase 6.0). */
  applies(topic: TopicProfile): boolean;
  search(topic: TopicProfile, ctx: AdapterBudget): Promise<MediaCandidate[]>;
  /**
   * Optional richer search. When present, runAdapter calls THIS instead of
   * `search` so the adapter can surface per-gate rejection counters on the
   * trace step. Adapters without it keep the plain array contract.
   */
  searchDetailed?(topic: TopicProfile, ctx: AdapterBudget): Promise<AdapterSearchOutcome>;
  rateLimit: { qps: number; dailyBudget?: number };
  /** Env vars the adapter needs; it skips silently when missing. */
  requiredEnv?: string[];
  /**
   * Conditional sources (YouTube, Pixabay): excluded from the parallel cheap
   * fan-out — the resolver calls them only when a video is wanted.
   */
  conditional?: boolean;
}

// ---------------------------------------------------------------------------
// Registry + kill switches
// ---------------------------------------------------------------------------

const registry = new Map<string, MediaSourceAdapter>();

export function registerAdapter(adapter: MediaSourceAdapter): void {
  registry.set(adapter.id, adapter);
}

/** Source-level kill switch: MEDIA_SOURCE_<ID>=0 disables an adapter. */
export function isAdapterEnabled(id: string): boolean {
  const raw = process.env[`MEDIA_SOURCE_${id.toUpperCase()}`];
  if (raw === undefined || raw === '') return true;
  return raw !== '0' && raw.toLowerCase() !== 'false';
}

/**
 * Chronically dead sources, out of the default cheap fan-out
 * (BUG-2026-12-11T04-22-00Z evidence): `loc` errored on 100% of resolutions
 * (1869/1869), `europeana` on 100% (1243/1243), `smithsonian` hit 0.4%
 * (7657/7693 empty), and `archive` scored 0 hits in 2373 resolutions — while
 * each still cost ~1–2 s inside every parallel fan-out. The adapters stay
 * registered; re-enabling one means removing its id from this list.
 */
const DISABLED_ADAPTER_IDS = new Set(['loc', 'europeana', 'archive', 'smithsonian']);

/** True when an adapter is off the default fan-out by code (see above). */
export function isAdapterDisabledByDefault(id: string): boolean {
  return DISABLED_ADAPTER_IDS.has(id);
}

export function getAdapter(id: string): MediaSourceAdapter | undefined {
  return registry.get(id);
}

/**
 * Adapters that apply to this topic and are enabled. `conditional` adapters
 * (YouTube, Pixabay) are excluded from the parallel cheap fan-out — the
 * resolver calls them conditionally.
 */
export function applicableAdapters(
  topic: TopicProfile,
  opts: { includeExpensive?: boolean } = {}
): MediaSourceAdapter[] {
  const out: MediaSourceAdapter[] = [];
  for (const a of registry.values()) {
    if (isAdapterDisabledByDefault(a.id)) continue;
    if (!isAdapterEnabled(a.id)) continue;
    if (!opts.includeExpensive && (a.conditional || a.id === 'youtube')) continue;
    if (a.requiredEnv?.some((env) => !process.env[env])) continue;
    let applies = false;
    try {
      applies = a.applies(topic);
    } catch {
      applies = false;
    }
    if (applies) out.push(a);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Per-adapter rate limiting (reuse the YouTube queue pattern: serialize calls,
// enforce a minimum spacing) and per-adapter timeout.
// ---------------------------------------------------------------------------

const adapterTails = new Map<string, Promise<unknown>>();
const adapterLastCallAt = new Map<string, number>();

function enqueueAdapterCall<T>(adapter: MediaSourceAdapter, fn: () => Promise<T>): Promise<T> {
  const minGapMs = Math.round(1000 / Math.max(0.1, adapter.rateLimit.qps));
  const prev = adapterTails.get(adapter.id) || Promise.resolve();
  const run = prev.then(async () => {
    const lastCallAt = adapterLastCallAt.get(adapter.id);
    if (lastCallAt !== undefined) {
      const wait = minGapMs - (Date.now() - lastCallAt);
      if (wait > 0) {
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
    adapterLastCallAt.set(adapter.id, Date.now());
    return fn();
  });
  adapterTails.set(adapter.id, run.catch(() => undefined));
  return run;
}

/**
 * Runs a single adapter with a timeout and returns a trace step + candidates.
 * Never throws: failures become `timeout`/`error` trace entries.
 */
export async function runAdapter(
  adapter: MediaSourceAdapter,
  topic: TopicProfile,
  ctx: AdapterBudget,
  timeoutMs: number
): Promise<{ step: MediaTraceStep; candidates: MediaCandidate[] }> {
  const t0 = Date.now();
  const rejected: MediaTraceStep['rejected'] = [];
  // AbortSignal has no abort(); link a fresh controller to the outer signal
  // so the per-adapter timeout can cancel the whole (possibly multi-request)
  // search without mutating the shared budget signal.
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  if (ctx.signal.aborted) controller.abort();
  else ctx.signal.addEventListener('abort', onOuterAbort);
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const result = await enqueueAdapterCall<MediaCandidate[] | AdapterSearchOutcome>(adapter, () =>
      adapter.searchDetailed
        ? adapter.searchDetailed(topic, { ...ctx, signal: controller.signal })
        : adapter.search(topic, { ...ctx, signal: controller.signal })
    );
    const outcome: AdapterSearchOutcome = Array.isArray(result) ? { candidates: result || [] } : result || { candidates: [] };
    const candidates = outcome.candidates || [];
    if (outcome.rejections) rejected.push(...outcome.rejections);
    const step: MediaTraceStep = {
      tier: adapter.tier,
      source: adapter.id,
      status: candidates.length > 0 ? 'hit' : 'empty',
      candidates: candidates.length,
      rejected,
      ms: Date.now() - t0,
    };
    recordUpstreamCall(`media:${adapter.id}`, 'ok');
    return { step, candidates };
  } catch (err: any) {
    recordUpstreamCall(`media:${adapter.id}`, 'error');
    const status: MediaOutcome = err?.name === 'AbortError' ? 'timeout' : 'error';
    return {
      step: { tier: adapter.tier, source: adapter.id, status, candidates: 0, rejected, ms: Date.now() - t0 },
      candidates: [],
    };
  } finally {
    clearTimeout(timeout);
    ctx.signal.removeEventListener('abort', onOuterAbort);
  }
}

// ---------------------------------------------------------------------------
// Shared helpers for adapters
// ---------------------------------------------------------------------------

/** Bounded fetch with the shared Wikimedia user agent (override for others). */
export async function fetchJson(
  url: string,
  opts: { signal: AbortSignal; userAgent?: string; timeoutMs?: number; headers?: Record<string, string> }
): Promise<any> {
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  opts.signal.addEventListener('abort', onOuterAbort);
  const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? 5000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': opts.userAgent || WIKIMEDIA_USER_AGENT, ...(opts.headers || {}) },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timeout);
    opts.signal.removeEventListener('abort', onOuterAbort);
  }
}

/** Canonical keys for a candidate URL (dead/reported checks + asset index). */
import { extractMediaKeys } from '../../src/utils/mediaIdentity.js';

export function keysFor(url: string, extra?: (string | null | undefined)[]): string[] {
  return Array.from(new Set([...extractMediaKeys(url), ...(extra || []).filter((x): x is string => Boolean(x))]));
}

/**
 * Route a topic to adapter ids by Wikidata type (Phase 6.0). Unknown types
 * get the general sources only.
 */
const TYPE_ROUTE: Record<string, string[]> = {
  // Space / Earth science
  'Q11425': ['nasa', 'esa', 'commons', 'wikipedia', 'openverse'], // astronomical body
  'Q1124921': ['nasa', 'esa', 'commons', 'wikipedia', 'openverse'], // planet
  'Q223410': ['nasa', 'esa', 'commons', 'wikipedia', 'openverse'], // star
  'Q18841613': ['nasa', 'esa', 'commons', 'wikipedia', 'openverse'], // exoplanet
  // Species / taxa
  'Q16621': ['inaturalist', 'commons', 'wikipedia', 'openverse'], // eukaryote
  'Q179029': ['inaturalist', 'commons', 'wikipedia', 'openverse'], // species
  // Art / culture
  'Q3305213': ['museums', 'smithsonian', 'commons', 'wikipedia', 'openverse'], // artwork
  'Q565': ['museums', 'smithsonian', 'commons', 'wikipedia', 'openverse'], // painting
  'Q3352372': ['museums', 'smithsonian', 'commons', 'wikipedia', 'openverse'], // sculpture
  // History / people / places
  'Q5': ['loc', 'archive', 'commons', 'wikipedia', 'openverse'], // human
  'Q8056': ['loc', 'archive', 'commons', 'wikipedia', 'openverse'], // place
  'Q105424': ['loc', 'archive', 'commons', 'wikipedia', 'openverse'], // event
  // Science / tech
  'Q11664': ['archive', 'commons', 'wikipedia', 'openverse'], // scientific work / technology-ish
};

const GENERAL_SOURCES = ['commons', 'nasa', 'smithsonian', 'wikipedia', 'openverse'];

export function routeByType(topic: TopicProfile): string[] {
  const qids = topic.instanceOf || [];
  const routed = new Set<string>();
  for (const qid of qids) {
    for (const id of TYPE_ROUTE[qid] || []) routed.add(id);
  }
  if (routed.size === 0) return [...GENERAL_SOURCES];
  // Always keep the general net as a floor; never route away from commons/wikipedia.
  for (const id of ['commons', 'wikipedia']) routed.add(id);
  return Array.from(routed);
}
