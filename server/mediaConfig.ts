/**
 * Central configuration, feature flags (MEDIA_FLAG_*), per-source kill switches
 * (MEDIA_SOURCE_*), scoring weights, resolution floors, and A/B variants for the
 * Riffle media fetching pipeline.
 *
 * Values are read dynamically from process.env on call so dotenv overrides and
 * unit-test overrides take effect immediately without restarting.
 */

export type YouTubeLicenseMode = 'cc_only' | 'embeddable' | 'cc_with_fallback';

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

function readBoolEnv(key: string, defaultValue: boolean): boolean {
  const raw = process.env[key];
  if (raw === undefined || raw.trim() === '') return defaultValue;
  const v = raw.trim().toLowerCase();
  if (v === '0' || v === 'false' || v === 'off' || v === 'no') return false;
  if (v === '1' || v === 'true' || v === 'on' || v === 'yes') return true;
  return defaultValue;
}

function readNumEnv(key: string, defaultValue: number): number {
  const raw = process.env[key];
  if (raw === undefined || raw.trim() === '') return defaultValue;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : defaultValue;
}

export function getMediaFlags(): MediaFlags {
  const hasAmbientKey = Boolean(
    (process.env.PEXELS_API_KEY || '').trim() ||
    (process.env.PIXABAY_API_KEY || '').trim()
  );
  const hasGeminiKey = Boolean(
    (process.env.GEMINI_API_KEY || '').trim() &&
    process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
  );

  return {
    trace: readBoolEnv('MEDIA_FLAG_TRACE', true),
    serveTimePacing: readBoolEnv('MEDIA_FLAG_SERVE_TIME_PACING', true),
    upgradePass: readBoolEnv('MEDIA_FLAG_UPGRADE_PASS', true),
    negativeCacheHygiene: readBoolEnv('MEDIA_FLAG_NEGATIVE_CACHE_HYGIENE', true),
    nasaExpanded: readBoolEnv('MEDIA_FLAG_NASA_EXPANDED', true),
    unifiedScoring: readBoolEnv('MEDIA_FLAG_UNIFIED_SCORING', true),
    semanticJudge: readBoolEnv('MEDIA_FLAG_SEMANTIC_JUDGE', true),
    semanticJudgeLlm: readBoolEnv('MEDIA_FLAG_SEMANTIC_LLM', hasGeminiKey),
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
  };
}

/**
 * Source-level kill switch (`MEDIA_SOURCE_<ID>=0` disables a source immediately).
 */
export function isMediaSourceEnabled(sourceId: string): boolean {
  const envKey = `MEDIA_SOURCE_${sourceId.replace(/[^a-zA-Z0-9]+/g, '_').toUpperCase()}`;
  return readBoolEnv(envKey, true);
}

/**
 * Open Decision #1: default is Creative Commons first; if nothing is found,
 * fall back to any embeddable video (non-CC explicitly labeled in attribution).
 */
export function getYouTubeLicenseMode(): YouTubeLicenseMode {
  const raw = (process.env.YOUTUBE_LICENSE_MODE || '').trim().toLowerCase();
  if (raw === 'cc_only') return 'cc_only';
  if (raw === 'embeddable') return 'embeddable';
  if (raw === 'cc_with_fallback') return 'cc_with_fallback';
  return 'cc_with_fallback';
}

export function getMediaGoodEnoughThreshold(): number {
  return Math.max(0.1, Math.min(1.0, readNumEnv('MEDIA_GOOD_ENOUGH', 0.62)));
}

export function getMediaUpgradeBudget(): number {
  return Math.max(0, Math.round(readNumEnv('MEDIA_UPGRADE_BUDGET', 50)));
}

export function getMediaUpgradeMaxAttempts(): number {
  return Math.max(1, Math.round(readNumEnv('MEDIA_UPGRADE_MAX_ATTEMPTS', 6)));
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
