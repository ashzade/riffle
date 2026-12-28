/**
 * YouTube Data API v3 adapter (Tier 3).
 *
 * Migrated from server/mediaResolver.ts (Phase 6.0) with the Phase 5 changes:
 *   - Embeddable YouTube search only (`videoEmbeddable=true`, no Creative
 *     Commons `videoLicense=creativeCommon` filter or fallback — CC-filtered
 *     results are consistently irrelevant and waste search quota; picks are
 *     labeled as non-CC embeds in attribution).
 *   - Selective spend (Phase 5.2): the resolver only calls this adapter when
 *     a video is wanted (video-first: no cheap video cleared the preference
 *     floor; legacy: no cheap candidate meets MEDIA_GOOD_ENOUGH) and the card
 *     has `youtubePriority` above the floor (or the resolution is a
 *     background ingest where the user is not waiting).
 *   - Budget shaping (Phase 5.2): the daily search budget is split into an
 *     ingest slot (~70%) and an interactive slot (~30%) so interactive
 *     scroll can't be starved by pool refreshes.
 *   - Phase 1.3 negative-cache hygiene: only TRUE empties are cached;
 *     timeouts / 5xx / quota results are never cached as misses.
 *   - Phase 4: strong candidates may be shorter than 60 s, and long videos
 *     get an embed start/end window so the interesting part plays.
 */

import fs from 'fs';
import path from 'path';
import { MediaCandidate, MediaRejectionReason, TopicProfile } from '../types.js';
import { AdapterBudget, AdapterSearchOutcome, keysFor, MediaSourceAdapter } from './index.js';
import { DATA_DIR } from '../paths.js';
import { getFailedUrls } from '../mediaFailureLog.js';
import { isMediaReported } from '../reportedMediaStore.js';
import { effectiveSearchQuery, nameCoverage, tokenizeTopic } from '../mediaQuery.js';
import { videoMaxDurationS, cardFriendlyStartSec, isAmbiguousVideoTopic } from '../mediaScoring.js';
import { judgeVideoCandidates } from '../videoJudge.js';
import { logger } from '../logger.js';

// ---------------------------------------------------------------------------
// Rate-limit / quota protection (unchanged safety properties)
// ---------------------------------------------------------------------------

const YT_QUOTA_FILE = path.resolve(DATA_DIR, 'youtubeQuota.json');

let ytDailyQuotaBlockedUntil = 0;
let ytRateLimitCooldownUntil = 0;

let ytQueueTail: Promise<unknown> = Promise.resolve();
export function enqueueYouTubeCall<T>(fn: () => Promise<T>): Promise<T> {
  const run = ytQueueTail.then(fn);
  ytQueueTail = run.catch(() => undefined);
  return run;
}

function msUntilNextMidnightUtc(): number {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime();
}

function isDailyQuotaExceeded(body: any): boolean {
  return Array.isArray(body?.error?.errors) && body.error.errors.some((e: any) => e?.reason === 'quotaExceeded');
}

// ---------------------------------------------------------------------------
// Daily search budget with slot shaping (Phase 5.2).
// ---------------------------------------------------------------------------

let ytBudget: { date: string; ingestUsed: number; interactiveUsed: number } | null = null;
/** Total daily search budget (each search.list = 1 search = 2 units). */
function ytBudgetTotal(): number {
  const raw = process.env.YOUTUBE_DAILY_SEARCH_BUDGET;
  const parsed = raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(100, Math.round(parsed))) : 100;
}

/** Fraction of the daily budget reserved for background ingest/upgrade work. */
function ytIngestShare(): number {
  const raw = process.env.YOUTUBE_INGEST_BUDGET_SHARE;
  const parsed = raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isFinite(parsed) ? Math.min(1, Math.max(0, parsed)) : 0.85;
}

function loadYtBudget(): { date: string; ingestUsed: number; interactiveUsed: number } {
  const today = new Date().toISOString().slice(0, 10);
  if (ytBudget?.date === today) return ytBudget;
  try {
    const saved = JSON.parse(fs.readFileSync(YT_QUOTA_FILE, 'utf-8'));
    if (saved?.date === today) {
      // Migrate the old single-counter format.
      ytBudget = {
        date: today,
        ingestUsed: Number(saved.ingestUsed) || (Number(saved.used) || 0) * ytIngestShare(),
        interactiveUsed: Number(saved.interactiveUsed) || 0,
      };
      return ytBudget;
    }
  } catch { /* first run or unreadable file */ }
  ytBudget = { date: today, ingestUsed: 0, interactiveUsed: 0 };
  return ytBudget;
}

function persistYtBudget(): void {
  const b = loadYtBudget();
  fs.mkdir(path.dirname(YT_QUOTA_FILE), { recursive: true }, () => {
    fs.writeFile(YT_QUOTA_FILE, JSON.stringify(b), (err) => {
      if (err) console.warn('[YouTube] Failed to persist budget:', err.message);
    });
  });
}

export type YtSlot = 'ingest' | 'interactive';

function slotLimit(slot: YtSlot): number {
  const total = ytBudgetTotal();
  return slot === 'ingest' ? Math.round(total * ytIngestShare()) : total - Math.round(total * ytIngestShare());
}

export function ytSlotAvailable(slot: YtSlot): boolean {
  const b = loadYtBudget();
  return (slot === 'ingest' ? b.ingestUsed : b.interactiveUsed) < slotLimit(slot);
}

/** Remaining search slots for `slot` (t_8005c6a8: the backfill's clean stop). */
export function ytSlotRemaining(slot: YtSlot): number {
  const b = loadYtBudget();
  return Math.max(0, slotLimit(slot) - (slot === 'ingest' ? b.ingestUsed : b.interactiveUsed));
}

function consumeYtSlot(slot: YtSlot): void {
  const b = loadYtBudget();
  if (slot === 'ingest') b.ingestUsed += 1;
  else b.interactiveUsed += 1;
  persistYtBudget();
}

/**
 * Phase 5.2 selective spend: only call search.list when the cheap sources
 * didn't produce something good enough AND the card is worth the units
 * (high expected impressions, or a background ingest where latency is free).
 */
/** True when YouTube calls are locally paused due to daily quota or 429 cooldown. */
export function isYouTubeApiPaused(): boolean {
  return Date.now() < ytDailyQuotaBlockedUntil || Date.now() < ytRateLimitCooldownUntil;
}

export function youtubeSpendAllowed(mode: 'ingest' | 'interactive', youtubePriority?: number): boolean {
  if (isYouTubeApiPaused()) return false;
  if (!ytSlotAvailable(mode)) return false;
  const floor = Number(process.env.YOUTUBE_PRIORITY_FLOOR || 0.5);
  if (mode === 'interactive' && (youtubePriority ?? 0) < floor) return false;
  return true;
}

// ---------------------------------------------------------------------------
// API fetch with bounded 429 cooldown + quota detection.
// Returns a status so the caller can distinguish true empties from failures
// (Phase 1.3: never negative-cache a timeout/5xx).
// ---------------------------------------------------------------------------

export type YtFetchStatus = 'ok' | 'quota' | 'rate_limited' | 'error' | 'timeout';

/** YouTube candidate with the internal ranking fields the resolver needs. */
export interface YouTubeCandidate extends MediaCandidate {
  _ytScore: number;
  _ytStart?: number;
  _ytViews: number;
  _ytLikes?: number;
  _ytChannelTitle?: string;
  _ytChannelId?: string;
}

export async function fetchYouTubeJson(url: string, label: string): Promise<{ data: any; status: YtFetchStatus }> {
  // Every failure return logs `yt_fetch_failed` (BUG-2026-12-10T16-35-00Z): the
  // adapter used to go silent on quota/cooldown/timeout, making "0 videos"
  // indistinguishable from "API broken" in production logs.
  const fail = (status: YtFetchStatus, reason?: string): { data: null; status: YtFetchStatus } => {
    logger.warn({ label, status, ...(reason ? { reason } : {}) }, 'yt_fetch_failed');
    return { data: null, status };
  };
  if (Date.now() < ytDailyQuotaBlockedUntil) {
    logger.debug({ label, status: 'quota' }, 'yt_fetch_skipped_paused');
    return { data: null, status: 'quota' };
  }
  if (Date.now() < ytRateLimitCooldownUntil) {
    logger.debug({ label, status: 'rate_limited' }, 'yt_fetch_skipped_paused');
    return { data: null, status: 'rate_limited' };
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    let res: Response;
    try {
      res = await fetch(url, { signal: controller.signal });
    } catch (err: any) {
      clearTimeout(timeout);
      return fail(err?.name === 'AbortError' ? 'timeout' : 'error');
    }
    clearTimeout(timeout);

    if (res.status === 429) {
      // Google returns 429 for BOTH transient rate limits and daily quota
      // exhaustion. The quota-exhausted body says "Quota exceeded ... per
      // day" — block until UTC midnight (like the 403 path) instead of
      // burning a 60 s cooldown loop all day.
      let body: any = null;
      try { body = await res.json(); } catch { /* non-JSON */ }
      const dailyQuota =
        /quota exceeded[\s\S]*per day/i.test(body?.error?.message || '') ||
        (body?.error?.errors || []).some((e: any) => e?.reason === 'dailyLimitExceeded');
      if (dailyQuota) {
        ytDailyQuotaBlockedUntil = Date.now() + msUntilNextMidnightUtc();
        console.warn('[YouTube] Daily quota exhausted (429); skipping YouTube until next UTC midnight.');
        return fail('quota');
      }
      if (attempt === 1) {
        console.warn(`[YouTube] ${label} rate-limited (429); retrying once in 1.5s`);
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      ytRateLimitCooldownUntil = Date.now() + 60 * 1000;
      console.warn(`[YouTube] ${label} rate-limited (429); pausing YouTube calls for 60s.`);
      return fail('rate_limited');
    }

    if (!res.ok) {
      let errorBody: any = null;
      try { errorBody = await res.json(); } catch { /* non-JSON */ }
      if (res.status === 403 && isDailyQuotaExceeded(errorBody)) {
        ytDailyQuotaBlockedUntil = Date.now() + msUntilNextMidnightUtc();
        console.warn('[YouTube] Daily quota exhausted; skipping YouTube until next UTC midnight.');
        return fail('quota');
      }
      if (res.status === 400) {
        const errorMsg = errorBody?.error?.message || res.statusText;
        const keyInvalid =
          errorMsg.toLowerCase().includes('api key not valid') ||
          errorBody?.error?.errors?.some((e: any) => e?.reason === 'API_KEY_INVALID' || e?.reason === 'keyInvalid');
        if (keyInvalid) {
          ytDailyQuotaBlockedUntil = Date.now() + 24 * 60 * 60 * 1000;
          console.warn('[YouTube] API key invalid; YouTube paused for this session.');
          return fail('quota', 'invalid_key');
        }
        console.warn(`[YouTube] ${label} skipped (${res.status}: ${errorMsg})`);
        return fail('error');
      }
      console.warn(`[YouTube] ${label} API response (${res.status}): ${res.statusText}`);
      return fail('error');
    }

    return { data: await res.json(), status: 'ok' };
  }
  return fail('error');
}

// ---------------------------------------------------------------------------
// Config, commercial blocklist, scoring (carried over from mediaResolver.ts)
// ---------------------------------------------------------------------------

const YT_STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'for', 'and', 'or', 'to', 'by', 'with', 'at', 'from',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'his', 'her', 'its', 'their', 'this',
  'that', 'these', 'those', 'as', 'but', 'not', 'no', 'how', 'why', 'what', 'when', 'where',
  'who', 'which', 'video', 'videos', 'explanation', 'explained', 'explainer', 'documentary',
  'history', 'historical', 'part', 'episode', 'full', 'watch', 'youtube', 'channel', 'official',
]);

function tokenizeYt(text: string): string[] {
  return (text || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !YT_STOPWORDS.has(w));
}

function computeTopicalPrecision(topicContext: string | undefined, videoTitle: string, videoDescription: string): number {
  const contextTokens = tokenizeYt(topicContext || '');
  if (contextTokens.length < 3) return 0;
  const contextSet = new Set(contextTokens);
  const videoTokens = tokenizeYt(`${videoTitle} ${videoDescription}`);
  if (videoTokens.length === 0) return 0;
  const matched = videoTokens.filter((t) => contextSet.has(t));
  return matched.length / videoTokens.length;
}

export function computeQualityScore(views: number, likes: number): number {
  const viewScore = Math.min(Math.log10(views + 1) / 8, 1);
  const likeRatio = views > 0 ? likes / views : 0;
  const likeScore = Math.min(likeRatio / 0.05, 1);
  return viewScore * 0.7 + likeScore * 0.3;
}

export function parseYouTubeIsoDuration(iso: string): number {
  if (!iso) return Infinity;
  const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return Infinity;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}

// --- R8 quality pre-gates (e11s03, media-video-policy.md §3C) ----------------

const URL_RE = /https?:\/\//gi;
const SHORTS_RE = /#shorts\b/i;
const CLICKBAIT_RE = /you\s*won'?t\s*believe/i;
// Pinned by the spec: `gone \w+` ("gone wrong", "gone mad", "gone forever" bait).
const GONE_RE = /\bgone\s+\w+/i;

/** True when ≥ 4 alphabetic words in the title and ≥ 70% of them are ALL-CAPS. */
function majorityCaps(title: string): boolean {
  const words = title.split(/\s+/).filter((w) => /[A-Za-z]/.test(w));
  if (words.length < 4) return false;
  const upper = words.filter((w) => {
    const letters = w.replace(/[^A-Za-z]/g, '');
    return letters.length > 0 && letters === letters.toUpperCase();
  }).length;
  return upper / words.length >= 0.7;
}

/** True when the same emoji appears ≥ 4 times in the text. */
function emojiBurst(text: string): boolean {
  const counts = new Map<string, number>();
  for (const ch of text) {
    if (/\p{Extended_Pictographic}/u.test(ch)) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  for (const n of counts.values()) if (n >= 4) return true;
  return false;
}

/** AI-slop / clickbait heuristics over title + description (spec-pinned regexes). */
function isSlop(title: string, desc: string): boolean {
  const text = `${title} ${desc}`;
  if (SHORTS_RE.test(text)) return true;
  if (majorityCaps(title)) return true;
  if (CLICKBAIT_RE.test(text)) return true;
  if (GONE_RE.test(desc)) return true;
  if ((desc.match(URL_RE) ?? []).length >= 5) return true;
  if (emojiBurst(text)) return true;
  return false;
}

/** Content-farm signal (D2): a channel in ≥ 3 raw results whose titles share a
 *  3-word prefix in ≥ 2 of them is templated — reject every result from it. */
function farmChannels(items: Array<{ title: string; channel: string }>): Set<string> {
  const byChannel = new Map<string, string[]>();
  for (const it of items) {
    const list = byChannel.get(it.channel);
    if (list) list.push(it.title);
    else byChannel.set(it.channel, [it.title]);
  }
  const farms = new Set<string>();
  for (const [channel, titles] of byChannel) {
    if (titles.length < 3) continue;
    const prefixes = new Map<string, number>();
    for (const t of titles) {
      const prefix = t.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 3).join(' ');
      prefixes.set(prefix, (prefixes.get(prefix) ?? 0) + 1);
    }
    for (const n of prefixes.values()) {
      if (n >= 2) {
        farms.add(channel);
        break;
      }
    }
  }
  return farms;
}

/**
 * R9 channel identity floor: ONE channels.list call per adapter search for the
 * top candidate's channel.
 * Rejects the channel's candidates when subscriberCount < floor or the channel
 * is younger than the age floor. Every failure mode fails OPEN (spec §3C):
 * API error, missing item, hidden subscriberCount, unparseable publishedAt.
 */
async function applyChannelFloor(
  candidates: YouTubeCandidate[],
  apiKey: string,
  cfg: ReturnType<typeof getYouTubeConfig>
): Promise<YouTubeCandidate[]> {
  if (candidates.length === 0) return candidates;
  const top = [...candidates].sort((a, b) => (b._ytScore ?? 0) - (a._ytScore ?? 0))[0];
  const channelId = top._ytChannelId;
  if (!channelId) return candidates;
  const url = `https://www.googleapis.com/youtube/v3/channels?part=statistics,snippet&id=${encodeURIComponent(channelId)}&key=${apiKey}`;
  const { data } = await enqueueYouTubeCall(() => fetchYouTubeJson(url, 'channels'));
  if (!data) return candidates; // quota/4xx/5xx/timeout: fail open
  const ch = data.items?.[0];
  if (!ch) return candidates;
  const subs = ch.statistics?.subscriberCount;
  const published = Date.parse(ch.snippet?.publishedAt ?? '');
  const ageDays = Number.isFinite(published) ? (Date.now() - published) / 864e5 : Infinity;
  const belowFloor = subs !== undefined && Number(subs) < cfg.minSubscribers; // hidden counts pass
  const tooYoung = ageDays < cfg.minChannelAgeDays;
  if (!belowFloor && !tooYoung) return candidates;
  return candidates.filter((c) => c._ytChannelId !== channelId);
}

export function getYouTubeConfig() {
  const num = (key: string, dflt: number): number => {
    const raw = process.env[key];
    const parsed = raw === undefined || raw === '' ? NaN : Number(raw);
    return Number.isFinite(parsed) ? parsed : dflt;
  };
  return {
    maxResults: Math.max(1, Math.min(50, Math.round(num('YOUTUBE_MAX_RESULTS', 20)))),
    minDurationS: num('YOUTUBE_MIN_DURATION_S', 60),
    // Canonical cap via the shared helper (media-video-policy.md R1): the
    // adapter pre-filter and the choke point can never read different caps.
    maxDurationS: videoMaxDurationS(),
    minRelevance: num('YOUTUBE_MIN_RELEVANCE', 0.5),
    minTopical: num('YOUTUBE_MIN_TOPICAL', 0.15),
    minJudgeWords: num('YOUTUBE_MIN_JUDGE_WORDS', 20),
    minViews: num('YOUTUBE_MIN_VIEWS', 10000),
    relevanceWeight: num('YOUTUBE_RELEVANCE_WEIGHT', 0.6),
    qualityWeight: num('YOUTUBE_QUALITY_WEIGHT', 0.3),
    rankWeight: num('YOUTUBE_RANK_WEIGHT', 0.1),
    blockCommercial: (process.env.YOUTUBE_BLOCK_COMMERCIAL ?? 'true').toLowerCase() !== 'false',
    // R9 (e11s03): channel identity floor knobs.
    minSubscribers: num('YOUTUBE_MIN_SUBSCRIBERS', 1000),
    minChannelAgeDays: num('YOUTUBE_MIN_CHANNEL_AGE_DAYS', 90),
    licenseMode: 'embeddable' as const,
  };
}

const BUILTIN_COMMERCIAL_PATTERNS: RegExp[] = [
  /use (my )?code/i, /promo code/i, /discount code/i, /coupon code/i, /\b\d{1,3}\s?% off\b/i,
  /\bbuy now\b/i, /\bshop now\b/i, /\bshop the\b/i, /\bshop online\b/i, /\border now\b/i,
  /\bpre-?order\b/i, /\bavailable for (purchase|pre-?order)\b/i, /\bget yours\b/i, /\bgrab yours\b/i,
  /\bsponsored by\b/i, /this video is sponsored/i, /\bthis (video|episode) is (an? )?ad\b/i,
  /\badvertis(ement|ing)\b/i, /\bunpaid ad\b/i, /\bpaid (promotion|ad)\b/i, /in partnership with/i,
  /\bbrand (deal|partnership|collaboration)\b/i, /\baffiliate (link|commission)\b/i, /amazon affiliate/i,
  /\bonly \$\d/i, /\bnow (at|from) \$\d/i, /\bstarting at \$\d/i, /\bmoney-?back guarantee\b/i,
  /\bfree (trial|shipping|sample|consultation)\b/i, /\blimited (time )?offer/i, /\bact now\b/i,
];

function getCommercialPatterns(): RegExp[] {
  const extra = (process.env.YOUTUBE_COMMERCIAL_BLOCKLIST || '')
    .split(',').map((s) => s.trim()).filter(Boolean)
    .map((s) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  return [...BUILTIN_COMMERCIAL_PATTERNS, ...extra];
}

function isCommercialVideo(videoTitle: string, videoDescription: string, patterns: RegExp[]): boolean {
  return patterns.some((re) => re.test(`${videoTitle}\n${videoDescription}`));
}

function getBlockedYouTubeIds(): Set<string> {
  return new Set((process.env.YOUTUBE_BLOCKED_IDS || '').split(',').map((s) => s.trim()).filter(Boolean));
}

// ---------------------------------------------------------------------------
// Result cache (Phase 1.3: true empties only)
// ---------------------------------------------------------------------------

const YT_HIT_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const YT_MISS_CACHE_TTL_MS = 2 * 60 * 60 * 1000;
const ytResultCache = new Map<string, { at: number; value: MediaCandidate[]; wasTrueEmpty: boolean }>();

// ---------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Per-gate rejection counters (BUG-2026-12-10T19-30-00Z).
//
// Every silent `continue` in the candidate loop (plus the channel floor and
// the R10 judge) bumps a gate counter; searchDetailed() surfaces the counts
// on the media-resolution trace's `rejected` array so an all-dropped search
// says WHICH gate emptied it instead of a bare `candidates: 0`.
// ---------------------------------------------------------------------------

/** Gate names the adapter can drop a candidate at (trace `id`s). */
type YtGate =
  | 'blocked_id' | 'farm_channel' | 'reported' | 'dead' | 'missing_detail'
  | 'max_duration' | 'commercial' | 'min_relevance' | 'audio_language'
  | 'embeddable' | 'region_restricted'
  | 'slop' | 'min_views' | 'min_duration'
  | 'channel_floor' | 'judge';

/** Gate → trace rejection reason (reuses existing reasons where they fit). */
const YT_GATE_REASONS: Record<YtGate, MediaRejectionReason> = {
  blocked_id: 'blocked',
  farm_channel: 'farm',
  reported: 'reported',
  dead: 'dead',
  missing_detail: 'missing_detail',
  max_duration: 'duration',
  commercial: 'commercial',
  min_relevance: 'relevance_name',
  audio_language: 'audio_language',
  embeddable: 'embeddable',
  region_restricted: 'region_restricted',
  slop: 'slop',
  min_views: 'min_views',
  min_duration: 'duration',
  channel_floor: 'channel_floor',
  judge: 'judge',
};

/** Per-search counter mutator; a no-op on the plain search() path. */
type GateBump = (gate: YtGate, n?: number) => void;

async function ytSearch(topic: TopicProfile, ctx: AdapterBudget, bump: GateBump): Promise<YouTubeCandidate[]> {
    const cfg = getYouTubeConfig();
    const apiKey = (process.env.YOUTUBE_API_KEY || process.env.VITE_YOUTUBE_API_KEY || '').trim().replace(/^['"]|['"]$/g, '');
    if (!apiKey || apiKey === 'MY_YOUTUBE_API_KEY' || apiKey.length < 10) {
      // Silent "0 videos" here was half of BUG-2026-12-10T16-35-00Z: the
      // adapter never reached the API and nothing was logged.
      logger.warn({ reason: apiKey ? 'placeholder_or_short_key' : 'missing_key' }, 'yt_no_api_key');
      return [];
    }

    const cleanTitle = effectiveSearchQuery(topic) || topic.title;
    if (!cleanTitle.trim()) {
      logger.warn({ topic: topic.title }, 'yt_empty_term');
      return [];
    }
    const cacheKey = `${cleanTitle}\u0000${topic.summary ? 'ctx' : 'plain'}\u0000${cfg.licenseMode}`;
    const deadUrls = getFailedUrls();
    const cached = ytResultCache.get(cacheKey);
    if (cached && Date.now() - cached.at < (cached.value.length > 0 ? YT_HIT_CACHE_TTL_MS : YT_MISS_CACHE_TTL_MS)) {
      // Revalidate against dead/reported keys (as the in-memory cache did).
      // The cache stores the YouTubeCandidates verbatim (type-erased to
      // MediaCandidate[]), so the ranking fields survive the round trip.
      return cached.value.filter((c) => !c.keys.some((k) => deadUrls.has(k) || isMediaReported(k))) as YouTubeCandidate[];
    }

    const commercialPatterns = cfg.blockCommercial ? getCommercialPatterns() : [];
    const blocked = getBlockedYouTubeIds();
    const hasContext = tokenizeYt(topic.summary || '').length >= 3;

    const runSearch = async (): Promise<{ candidates: YouTubeCandidate[]; trueEmpty: boolean }> => {
      // Per-round funnel counters — logged as ONE summary line so production
      // logs show exactly where raw results die (BUG-2026-12-10T16-35-00Z).
      const rejected = {
        blocked: 0, farm: 0, reported: 0, missing_detail: 0, duration_over_cap: 0,
        commercial: 0, relevance: 0, audio_language: 0, embeddable: 0, region_restricted: 0,
        slop: 0, min_views: 0,
        min_duration: 0,
      };
      const logRound = (rawItems: number, survivors: number, trueEmpty: boolean): void => {
        logger.info(
          { term: cleanTitle, license_mode: 'embeddable', raw_items: rawItems, rejected, survivors, true_empty: trueEmpty },
          'yt_search_round'
        );
      };
      const searchUrl =
        `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&relevanceLanguage=en&videoDefinition=high&safeSearch=strict&maxResults=${cfg.maxResults}&q=${encodeURIComponent(cleanTitle)}&key=${apiKey}`;
      const { data, status, skipped } = await enqueueYouTubeCall(async () => {
        if (Date.now() < ytDailyQuotaBlockedUntil) {
          return { data: null, status: 'quota' as YtFetchStatus, skipped: true };
        }
        if (Date.now() < ytRateLimitCooldownUntil) {
          return { data: null, status: 'rate_limited' as YtFetchStatus, skipped: true };
        }
        const res = await fetchYouTubeJson(searchUrl, 'search');
        return { ...res, skipped: false };
      });
      // Count every search.list call actually issued against the daily budget
      // (skip local pause returns, rate-limit retries, and quota rejections).
      // Without this the budget file never advanced and the daily cap was never enforced.
      if (!skipped && status !== 'rate_limited' && status !== 'quota') consumeYtSlot(ctx.mode ?? 'ingest');
      if (!data) { logRound(0, 0, false); return { candidates: [], trueEmpty: false }; } // timeout/5xx/quota: NOT a miss

      const items: any[] = data.items || [];
      const videoIds = items.map((i: any) => i.id?.videoId).filter(Boolean);
      if (videoIds.length === 0) { logRound(0, 0, true); return { candidates: [], trueEmpty: true }; }

      const detailsUrl =
        `https://www.googleapis.com/youtube/v3/videos?part=contentDetails,statistics,snippet,topicDetails,status&id=${encodeURIComponent(videoIds.join(','))}&key=${apiKey}`;
      const details = await enqueueYouTubeCall(() => fetchYouTubeJson(detailsUrl, 'details'));
      if (!details.data) { logRound(videoIds.length, 0, false); return { candidates: [], trueEmpty: false }; }
      const detailsById = new Map<string, any>();
      for (const v of details.data.items || []) detailsById.set(v.id, v);
      const snippetById = new Map<string, any>();
      for (const i of items) if (i.id?.videoId) snippetById.set(i.id.videoId, i.snippet || {});

      // R8 (D2): farm detection runs over ALL raw results before per-item gates.
      const farms = farmChannels(
        items
          .map((i: any) => ({ title: i.snippet?.title ?? '', channel: i.snippet?.channelTitle ?? '' }))
          .filter((it: { title: string; channel: string }) => it.channel !== '')
      );

      const candidates: YouTubeCandidate[] = [];
      for (let idx = 0; idx < videoIds.length; idx++) {
        const videoId = videoIds[idx];
        if (blocked.has(videoId)) { bump('blocked_id'); rejected.blocked++; continue; }
        if (farms.has(snippetById.get(videoId)?.channelTitle ?? '')) { bump('farm_channel'); rejected.farm++; continue; }
        if (isMediaReported(`yt:${videoId}`)) { bump('reported'); rejected.reported++; continue; }
        if (deadUrls.has(`yt:${videoId}`)) { bump('dead'); rejected.reported++; continue; }
        const detail = detailsById.get(videoId);
        if (!detail) { bump('missing_detail'); rejected.missing_detail++; continue; }
        // Status gates (t_8005c6a8): belt-and-braces over the search's
        // videoEmbeddable=true, since status can change between search and detail.
        // Data API v3 has no age-restricted flag; embeddable=false is the
        // documented proxy for "cannot be shown" (media-video-policy.md).
        // Region restriction in ANY shape (allowed or blacklist) risks a
        // region-blocked embed for readers. Absent status passes (D4 posture,
        // same as audio language).
        const status = detail.status;
        if (status?.embeddable === false) { bump('embeddable'); rejected.embeddable++; continue; }
        if (status?.regionRestriction) { bump('region_restricted'); rejected.region_restricted++; continue; }
        const snippet = snippetById.get(videoId) || detail.snippet || {};
        const videoTitle = snippet.title || detail.snippet?.title || '';
        const videoDescription = snippet.description || detail.snippet?.description || '';

        const durationSec = parseYouTubeIsoDuration(detail.contentDetails?.duration || '');
        if (!Number.isFinite(durationSec) || durationSec > cfg.maxDurationS) { bump('max_duration'); rejected.duration_over_cap++; continue; }

        if (commercialPatterns.length > 0 && isCommercialVideo(videoTitle, videoDescription, commercialPatterns)) { bump('commercial'); rejected.commercial++; continue; }

        const { coverage } = nameCoverage(videoTitle + ' ' + videoDescription, topic.tokens, topic.disambiguator ? tokenizeTopic(topic.disambiguator) : []);
        if (coverage < cfg.minRelevance) { bump('min_relevance'); rejected.relevance++; continue; }

        const topPrec = computeTopicalPrecision(topic.summary, videoTitle, videoDescription);
        const canJudge = hasContext && tokenizeYt(`${videoTitle} ${videoDescription}`).length >= cfg.minJudgeWords;
        const strictPass = !canJudge || topPrec >= cfg.minTopical;

        const views = Number(detail.statistics?.viewCount) || 0;
        const likes = Number(detail.statistics?.likeCount) || 0;

        // R8: quality pre-gates. defaultAudioLanguage is documented on the
        // videos.list Snippet (critic B2) — read it from `detail` only; absent
        // passes (D4), 'en*' passes.
        const audioLang = String(detail.snippet?.defaultAudioLanguage ?? '').toLowerCase();
        if (audioLang !== '' && !audioLang.startsWith('en')) { bump('audio_language'); rejected.audio_language++; continue; }
        if (isSlop(videoTitle, videoDescription)) { bump('slop'); rejected.slop++; continue; }
        // R8: YOUTUBE_MIN_VIEWS was dead until e11s03 — the knob now bites.
        if (views < cfg.minViews) { bump('min_views'); rejected.min_views++; continue; }

        // BUG-2026-12-10T16-35-00Z: the lexical topicCategories overlap gate
        // is REMOVED. YouTube populates topicCategories with top-level
        // Wikipedia slugs (Society, Knowledge, Film, …) that can never
        // lexically overlap a specific topic like "Chernobyl disaster", so
        // the gate rejected 100% of categorized videos. Relevance, audio,
        // slop, views, duration, and the channel floor still gate quality.
        const quality = computeQualityScore(views, likes);

        // Phase 4: loosen the 60 s minimum for STRONG candidates (high
        // relevance + quality) so a great 40 s clip is not dropped.
        const strong = coverage >= 0.8 && quality >= 0.5;
        const minDur = strong ? Math.min(30, cfg.minDurationS) : cfg.minDurationS;
        if (durationSec < minDur) { bump('min_duration'); rejected.min_duration++; continue; }

        // Phase 4: long videos play an interesting window via embed start
        // (shared helper — the resolver's winner path uses the same rule).
        const start = cardFriendlyStartSec(durationSec);

        const relevance = strictPass ? coverage : Math.min(coverage, topPrec);
        const rankBonus = 1 - idx / Math.max(videoIds.length, 1);
        const score = cfg.relevanceWeight * relevance + cfg.qualityWeight * quality + cfg.rankWeight * rankBonus;

        const thumbnail = snippet.thumbnails?.high?.url || detail.snippet?.thumbnails?.high?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
        const channel = snippet.channelTitle || detail.snippet?.channelTitle || 'YouTube Educator';

        candidates.push({
          source: 'youtube',
          tier: 3,
          kind: 'video',
          url: thumbnail,
          thumbnailUrl: thumbnail,
          durationSec,
          title: videoTitle,
          description: videoDescription.slice(0, 500),
          license: 'YouTube embed (non-CC)',
          attribution: `${channel} · embeddable (not CC)`,
          features: { relevance, quality, visual: 0.5 },
          provenance: { query: cleanTitle, rung: 0, rank: idx },
          keys: keysFor(thumbnail, [`yt:${videoId}`]),
          youtubeVideoId: videoId,
          licenseMode: 'embeddable',
          // internal ranking, carried on the candidate for the resolver
          _ytScore: score,
          _ytStart: start,
          _ytViews: views,
          _ytLikes: likes,
          _ytChannelTitle: channel,
          _ytChannelId: String(detail.snippet?.channelId ?? ''),
        });
      }
      logRound(videoIds.length, candidates.length, true);
      return { candidates, trueEmpty: true };
    };

    const { candidates: rawCandidates, trueEmpty } = await runSearch();
    let candidates = rawCandidates;
    // R9: channel floor runs once per search.
    const beforeFloor = candidates.length;
    candidates = await applyChannelFloor(candidates, apiKey, cfg);
    const channelFloorDropped = beforeFloor - candidates.length;
    if (channelFloorDropped > 0) bump('channel_floor', channelFloorDropped);

    // R10 (D6): one judge call per search, BEFORE the cache write — the cache
    // stores final, judged candidates.
    const preJudge = candidates.length;
    const judgeInput = candidates.map((c) => ({
      ref: c,
      title: c.title,
      description: c.description,
      channelTitle: c._ytChannelTitle,
      durationSec: c.durationSec,
      views: c._ytViews,
      likes: c._ytLikes,
    }));
    const judged = await judgeVideoCandidates(judgeInput, {
      topicTitle: topic.title,
      topicSummary: topic.summary,
    });
    const judgeFailedClosed = Boolean(judged.fallbackReason && isAmbiguousVideoTopic(topic));
    if (judgeFailedClosed) {
      if (preJudge > 0) bump('judge', preJudge);
      candidates = [];
    } else {
      const judgeDropped = preJudge - judged.candidates.length;
      if (judgeDropped > 0) bump('judge', judgeDropped);
      candidates = judged.candidates.map((item, rank) => {
        const s = judged.scores?.get(item);
        const next = { ...item.ref, provenance: { ...item.ref.provenance, rank } };
        if (s !== undefined) next.judgeScore = s;
        return next;
      });
    }

    const willCache = !judgeFailedClosed && (trueEmpty || candidates.length > 0); // D6: transient/fail-closed empties are never cached
    logger.info(
      {
        term: cleanTitle,
        license_mode: cfg.licenseMode,
        survivors: candidates.length,
        channel_floor_dropped: channelFloorDropped,
        judge_dropped: preJudge - candidates.length,
        cached: willCache,
      },
      'yt_search_final'
    );

    if (ytResultCache.size > 500) ytResultCache.clear();
    // D6 cache hygiene (critic B1): a TRANSIENT empty (network/quota/5xx, not
    // a true empty) must not poison the miss cache — never write it.
    if (willCache) {
      ytResultCache.set(cacheKey, { at: Date.now(), value: candidates, wasTrueEmpty: trueEmpty });
    }
    return candidates;
}

export const youtubeAdapter: MediaSourceAdapter = {
  id: 'youtube',
  tier: 3,
  kinds: ['video'] as ('video' | 'image')[],
  applies: () => true, // called conditionally by the resolver, never in the cheap fan-out
  conditional: true,
  rateLimit: { qps: 1 },

  async search(topic: TopicProfile, ctx: AdapterBudget): Promise<MediaCandidate[]> {
    return ytSearch(topic, ctx, () => {});
  },

  async searchDetailed(topic: TopicProfile, ctx: AdapterBudget): Promise<AdapterSearchOutcome> {
    const counts = new Map<YtGate, number>();
    const bump: GateBump = (gate, n = 1) => counts.set(gate, (counts.get(gate) ?? 0) + n);
    const candidates = await ytSearch(topic, ctx, bump);
    return {
      candidates,
      rejections: [...counts.entries()].map(([gate, count]) => ({
        reason: YT_GATE_REASONS[gate],
        id: gate,
        count,
      })),
    };
  },
};
