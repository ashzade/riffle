/**
 * Central configuration, feature flags (MEDIA_FLAG_*), per-source kill switches
 * (MEDIA_SOURCE_*), scoring weights, resolution floors, and A/B variants for the
 * Riffle media fetching pipeline.
 *
 * Values are read dynamically from process.env on call so dotenv overrides and
 * unit-test overrides take effect immediately without restarting.
 */

export type YouTubeLicenseMode = 'embeddable';

export type ScoringVariant = 'control' | 'visual_boost';

export interface MediaFlags {
  trace: boolean;
  serveTimePacing: boolean;
  upgradePass: boolean;
  negativeCacheHygiene: boolean;
  nasaExpanded: boolean;
  unifiedScoring: boolean;
  semanticJudge: boolean;
  semanticJudgeLlm: boolean;
  wikidata: boolean;
  articleMedia: boolean;
  factSectionMatch: boolean;
  visualFilters: boolean;
  ambientBg: boolean;
  youtubeLocalIndex: boolean;
  youtubeQuotaSplit: boolean;
  mediaIndex: boolean;
  adapters: boolean;
  proxyCache: boolean;
  learningLoop: boolean;
  videos: boolean;
}

export interface ScoringWeights {
  relevance: number;
  quality: number;
  visual: number;
  freshness: number;
  kindVideo: number;
}

export interface ResolutionFloors {
  imageMinWidth: number;
  imageMinHeight: number;
  videoMinWidth: number;
  videoMinHeight: number;
}

function getEnvValue(key: string): string | undefined {
  if (typeof process === 'undefined' || !process.env) return undefined;
  return process.env[key];
}

function readBoolEnv(key: string, defaultValue: boolean): boolean {
  const raw = getEnvValue(key);
  if (raw === undefined || raw.trim() === '') return defaultValue;
  const v = raw.trim().toLowerCase();
  if (v === '0' || v === 'false' || v === 'off' || v === 'no') return false;
  if (v === '1' || v === 'true' || v === 'on' || v === 'yes') return true;
  return defaultValue;
}

function readNumEnv(key: string, defaultValue: number): number {
  const raw = getEnvValue(key);
  if (raw === undefined || raw.trim() === '') return defaultValue;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : defaultValue;
}

export function getMediaFlags(): MediaFlags {
  const hasAmbientKey = Boolean(
    (getEnvValue('PEXELS_API_KEY') || '').trim() ||
    (getEnvValue('PIXABAY_API_KEY') || '').trim()
  );

  return {
    trace: readBoolEnv('MEDIA_FLAG_TRACE', true),
    serveTimePacing: readBoolEnv('MEDIA_FLAG_SERVE_TIME_PACING', true),
    upgradePass: readBoolEnv('MEDIA_FLAG_UPGRADE_PASS', true),
    negativeCacheHygiene: readBoolEnv('MEDIA_FLAG_NEGATIVE_CACHE_HYGIENE', true),
    nasaExpanded: readBoolEnv('MEDIA_FLAG_NASA_EXPANDED', true),
    unifiedScoring: readBoolEnv('MEDIA_FLAG_UNIFIED_SCORING', true),
    // Must mirror mediaScoring.isSemanticJudgeEnabled(), which gates on the
    // raw env with a false default — this echo is diagnostics, not behaviour.
    semanticJudge: readBoolEnv('MEDIA_FLAG_SEMANTIC_JUDGE', false),
    // Reserved: no call site implements an LLM judge (the removed
    // mediaJudge.ts was its unrealised draft).
    semanticJudgeLlm: readBoolEnv('MEDIA_FLAG_SEMANTIC_LLM', false),
    wikidata: readBoolEnv('MEDIA_FLAG_WIKIDATA', true),
    articleMedia: readBoolEnv('MEDIA_FLAG_ARTICLE_MEDIA', true),
    factSectionMatch: readBoolEnv('MEDIA_FLAG_FACT_SECTION_MATCH', true),
    visualFilters: readBoolEnv('MEDIA_FLAG_VISUAL_FILTERS', true),
    ambientBg: readBoolEnv('MEDIA_FLAG_AMBIENT_BG', hasAmbientKey),
    youtubeLocalIndex: readBoolEnv('MEDIA_FLAG_YOUTUBE_LOCAL_INDEX', true),
    youtubeQuotaSplit: readBoolEnv('MEDIA_FLAG_YOUTUBE_QUOTA_SPLIT', true),
    mediaIndex: readBoolEnv('MEDIA_FLAG_MEDIA_INDEX', true),
    adapters: readBoolEnv('MEDIA_FLAG_ADAPTERS', true),
    proxyCache: readBoolEnv('MEDIA_FLAG_PROXY_CACHE', true),
    learningLoop: readBoolEnv('MEDIA_FLAG_LEARNING_LOOP', true),
    videos: readBoolEnv('MEDIA_FLAG_VIDEOS', false),
  };
}

/**
 * Global video kill switch (MEDIA_FLAG_VIDEOS). Off by default while video
 * quality is poor and `/api/proxy-video` drives container memory pressure.
 * Set `MEDIA_FLAG_VIDEOS=true` to re-enable video resolution, serving, and proxying.
 */
export function isVideosEnabled(): boolean {
  return readBoolEnv('MEDIA_FLAG_VIDEOS', false);
}

/**
 * Source-level kill switch (`MEDIA_SOURCE_<ID>=0` disables a source immediately).
 */
export function isMediaSourceEnabled(sourceId: string): boolean {
  const envKey = `MEDIA_SOURCE_${sourceId.replace(/[^a-zA-Z0-9]+/g, '_').toUpperCase()}`;
  return readBoolEnv(envKey, true);
}

/**
 * Creative Commons YouTube video filtering was removed; YouTube always searches
 * embeddable videos (non-CC explicitly labeled in attribution).
 */
export function getYouTubeLicenseMode(): YouTubeLicenseMode {
  return 'embeddable';
}

export function getMediaGoodEnoughThreshold(): number {
  return Math.max(0.1, Math.min(1.0, readNumEnv('MEDIA_GOOD_ENOUGH', 0.62)));
}

export function getMediaUpgradeBudget(): number {
  return Math.max(0, Math.round(readNumEnv('MEDIA_UPGRADE_BUDGET', 120)));
}

export function getMediaUpgradeMaxAttempts(): number {
  return Math.max(1, Math.round(readNumEnv('MEDIA_UPGRADE_MAX_ATTEMPTS', 6)));
}

/**
 * A topic that exhausted its attempt budget used to be dropped from the
 * upgrade pass for ever ("terminal"), which froze the media coverage figure
 * even after a source came back or a new adapter shipped. Instead of never
 * again, it is re-opened on a slow clock (default monthly).
 */
export function getMediaTerminalRecheckMs(): number {
  const days = Math.max(1, readNumEnv('MEDIA_TERMINAL_RECHECK_DAYS', 30));
  return days * 24 * 60 * 60 * 1000;
}

// ---------------------------------------------------------------------------
// Media-gap engine (docs/media-fetching.md)
//
// The pool-only maintenance passes run once a day with a small budget, and
// they never look at the permanent archive, whose decks are what the feed
// actually serves for most topics. The gap engine runs on a much shorter
// clock and is additionally driven by demand (a batch that ships a media-less
// card queues that card for filling).
// ---------------------------------------------------------------------------

/** Minutes between media-gap passes (MEDIA_GAP_INTERVAL_MIN). */
export function getMediaGapIntervalMs(): number {
  const minutes = Math.max(1, readNumEnv('MEDIA_GAP_INTERVAL_MIN', 15));
  return minutes * 60 * 1000;
}

/** Hours between archive sweeps when the demand queue is empty (MEDIA_GAP_SWEEP_INTERVAL_HOURS). */
export function getMediaGapSweepIntervalMs(): number {
  const hours = Math.max(1, readNumEnv('MEDIA_GAP_SWEEP_INTERVAL_HOURS', 8));
  return hours * 60 * 60 * 1000;
}

/**
 * Demand-driven gate for the scheduled media-gap tick: a non-empty queue
 * always runs; an empty queue only runs to re-sweep the archive on the
 * sweep cadence, so idle clocks stop scanning archive gaps.
 */
export function shouldRunMediaGapTick(queued: number, sinceLastSweepMs: number, sweepIntervalMs: number): boolean {
  return queued > 0 || sinceLastSweepMs >= sweepIntervalMs;
}

/** Concurrent resolutions inside one gap pass (MEDIA_GAP_CONCURRENCY). */
/**
 * How many TOPICS one gap pass may touch. The pass budget is expressed in
 * topics, not slots: spreading the same work over more topics is what moves
 * the coverage metric, while ten slots on one topic is invisible to readers.
 */
export function getMaxTopicsPerPass(): number {
  return Math.max(1, Math.round(readNumEnv('MEDIA_GAP_TOPICS_PER_PASS', 12)));
}

/** How many slots one topic may take from a single pass. */
export function getMediaSlotsPerTopic(): number {
  return Math.max(1, Math.round(readNumEnv('MEDIA_GAP_SLOTS_PER_TOPIC', 6)));
}

export function getMediaGapConcurrency(): number {
  return Math.max(1, Math.round(readNumEnv('MEDIA_GAP_CONCURRENCY', 3)));
}

/** Hours before the same gap may be attempted again (MEDIA_GAP_COOLDOWN_HOURS). */
export function getMediaGapCooldownMs(): number {
  const hours = Math.max(0.1, readNumEnv('MEDIA_GAP_COOLDOWN_HOURS', 12));
  return hours * 60 * 60 * 1000;
}

/** Hard cap on queued demand-driven gaps (MEDIA_GAP_QUEUE_CAP). */
export function getMediaGapQueueCap(): number {
  return Math.max(1, Math.round(readNumEnv('MEDIA_GAP_QUEUE_CAP', 400)));
}

/** How many media-less facts of a served deck to queue per card (MEDIA_GAP_FACT_SLOTS). */
export function getMediaGapFactSlots(): number {
  return Math.max(0, Math.round(readNumEnv('MEDIA_GAP_FACT_SLOTS', 6)));
}

/**
 * How many media-less "Dive deeper" chapters one swept topic adds to the queue.
 * Chapters are the archive's largest media desert (0 of 2 648 stored chapter
 * rows had an asset), and they are cheap to fill: one candidate search per
 * topic serves the whole batch.
 */
export function getMediaGapChapterSlots(): number {
  return Math.max(0, Math.round(readNumEnv('MEDIA_GAP_CHAPTER_SLOTS', 2)));
}

/**
 * Chapter media kill switch (MEDIA_FLAG_CHAPTER_MEDIA). Chapters are the most
 * expensive surface to fill (one search per chapter) and the least visited, so
 * it needs its own switch: turning it off stops the in-request enrichment AND
 * the gap engine's chapter sweep.
 */
export function isMediaChapterMediaEnabled(): boolean {
  return readBoolEnv('MEDIA_FLAG_CHAPTER_MEDIA', true);
}

/**
 * How often the pool re-verifies its safety signals (MEDIA_POOL_SAFETY_SWEEP_HOURS).
 * Once it has run, the pool is quiet (only cards without stored signals are
 * touched), so a daily cadence is cheap and catches harvesters that started
 * emitting the `Category:Living people` verdict late.
 */
export function getPoolSafetySweepMs(): number {
  const hours = Math.max(1, readNumEnv('MEDIA_POOL_SAFETY_SWEEP_HOURS', 24));
  return hours * 60 * 60 * 1000;
}

/**
 * Per-cardType weights for `rankDeckMediaGap` (MEDIA_DECK_GAP_WEIGHTS), e.g.
 * "fact:3,summary:1,hook:4". A malformed entry falls back to its default; the
 * function never throws on config input.
 */
export function getMediaDeckGapWeights(): Record<string, number> {
  const defaults: Record<string, number> = { fact: 3, summary: 1, hook: 4 };
  const raw = (process.env.MEDIA_DECK_GAP_WEIGHTS || '').trim();
  if (!raw) return defaults;
  const out: Record<string, number> = { ...defaults };
  for (const pair of raw.split(',')) {
    const [k, v] = pair.split(':').map((x) => (x || '').trim());
    const n = Number(v);
    if (k && Number.isFinite(n) && n >= 0) out[k] = n;
  }
  return out;
}

/**
 * Per-fact media backfill switch (MEDIA_FLAG_FACT_UPGRADES). Default on: the gap
 * engine deliberately skips pool cards (the pool passes own them), so turning
 * this off leaves the hot ~100 cards' fact slides un-backfilled.
 */
export function isMediaFactUpgradesEnabled(): boolean {
  return readBoolEnv('MEDIA_FLAG_FACT_UPGRADES', true);
}

export function isMediaGapPassEnabled(): boolean {
  return readBoolEnv('MEDIA_FLAG_MEDIA_GAPS', true);
}

/**
 * Kill switch for the pool-side maintenance passes (MEDIA_FLAG_UPGRADE_PASS):
 * `upgradeWeakMedia` + `backfillFactMedia`. The gap engine covers the same slots
 * on a faster clock and looks at the archive too, so this path is now optional;
 * switching it off removes a second writer to the same cards.
 */
export function isMediaUpgradePassEnabled(): boolean {
  return readBoolEnv('MEDIA_FLAG_UPGRADE_PASS', true);
}

/**
 * Shadow-run switch for the pool passes (MEDIA_FLAG_UPGRADE_PERSIST). Off = the
 * pass runs and logs what it WOULD change but writes nothing (no pool file, no
 * archive rows), so a cadence/budget change can be measured on production data
 * before it is allowed to touch it.
 */
export function isMediaUpgradePersistEnabled(): boolean {
  return readBoolEnv('MEDIA_FLAG_UPGRADE_PERSIST', true);
}

/** Shadow-run switch for the gap engine (MEDIA_FLAG_MEDIA_GAPS_PERSIST). */
export function isMediaGapPersistEnabled(): boolean {
  return readBoolEnv('MEDIA_FLAG_MEDIA_GAPS_PERSIST', true);
}

export function getMediaIndexPromoteImpressions(): number {
  return Math.max(1, Math.round(readNumEnv('MEDIA_INDEX_PROMOTE_IMPRESSIONS', 25)));
}

export function getResolutionFloors(): ResolutionFloors {
  const legacyW = readNumEnv('MIN_MEDIA_WIDTH', 800);
  const legacyH = readNumEnv('MIN_MEDIA_HEIGHT', 600);
  return {
    imageMinWidth: readNumEnv('MIN_IMAGE_WIDTH', legacyW),
    imageMinHeight: readNumEnv('MIN_IMAGE_HEIGHT', legacyH),
    videoMinWidth: readNumEnv('MIN_VIDEO_WIDTH', 640),
    videoMinHeight: readNumEnv('MIN_VIDEO_HEIGHT', 360),
  };
}

export function getScoringVariant(userKey?: string): ScoringVariant {
  const override = (process.env.MEDIA_AB_VARIANT || '').trim().toLowerCase();
  if (override === 'control' || override === 'visual_boost') {
    return override;
  }
  if (!userKey) return 'control';
  let hash = 0;
  for (let i = 0; i < userKey.length; i++) {
    hash = ((hash << 5) - hash + userKey.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % 2 === 0 ? 'control' : 'visual_boost';
}

export function getScoringWeights(variant: ScoringVariant = 'control'): ScoringWeights {
  if (variant === 'visual_boost') {
    return {
      relevance: readNumEnv('MEDIA_WEIGHT_RELEVANCE_VB', 0.42),
      quality: readNumEnv('MEDIA_WEIGHT_QUALITY_VB', 0.18),
      visual: readNumEnv('MEDIA_WEIGHT_VISUAL_VB', 0.27),
      freshness: readNumEnv('MEDIA_WEIGHT_FRESHNESS_VB', 0.05),
      kindVideo: readNumEnv('MEDIA_WEIGHT_KIND_VIDEO_VB', 0.08),
    };
  }
  return {
    relevance: readNumEnv('MEDIA_WEIGHT_RELEVANCE', 0.45),
    quality: readNumEnv('MEDIA_WEIGHT_QUALITY', 0.20),
    visual: readNumEnv('MEDIA_WEIGHT_VISUAL', 0.20),
    freshness: readNumEnv('MEDIA_WEIGHT_FRESHNESS', 0.05),
    kindVideo: readNumEnv('MEDIA_WEIGHT_KIND_VIDEO', 0.10),
  };
}
