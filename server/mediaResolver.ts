import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { RiffleMediaType, RiffleMediaTier } from './types.js';
import { getFailedUrls } from './mediaFailureLog.js';
import { isMediaReported } from './reportedMediaStore.js';
import { extractMediaKeys } from '../src/utils/mediaIdentity.js';

function isMediaDeadOrReported(value?: string | null, deadUrls?: Set<string>): boolean {
  if (!value || typeof value !== 'string') return false;
  if (isMediaReported(value)) return true;
  const failed = deadUrls ?? getFailedUrls();
  if (failed.has(value)) return true;
  for (const key of extractMediaKeys(value)) {
    if (failed.has(key) || isMediaReported(key)) return true;
  }
  return false;
}

const WIKIMEDIA_USER_AGENT = 'Riffle/1.0 (Educational Public Domain Archive Viewer; https://wikipedia.org; mailto:contact@riffle.local)';

export interface ResolvedMedia {
  mediaType: RiffleMediaType;
  mediaTier: RiffleMediaTier;
  mediaSource: string;
  mediaUrl?: string; // Image or poster
  videoUrl?: string; // Direct stream .mp4 / .webm (Tier 1 & 2)
  videoThumbnailUrl?: string;
  youtubeVideoId?: string; // Tier 3 YouTube CC embed
  attribution?: string;
  caption?: string;
}

const PERMISSIVE_LICENSE = /public domain|cc0|cc by(-sa)?/i;
export const YOUTUBE_MAX_DURATION_SEC = 600; // 10 minutes max per user specification

// Resolution & quality threshold (docs/riffle-v2.md §3.1): reject image
// and video assets whose original dimensions fall below 800x600. Tunable via
// env; assets with unknown dimensions pass through (the client error shield
// is the final legibility backstop).
const MIN_MEDIA_WIDTH = Number(process.env.MIN_MEDIA_WIDTH || 800);
const MIN_MEDIA_HEIGHT = Number(process.env.MIN_MEDIA_HEIGHT || 600);

export function meetsQualityThreshold(info: any): boolean {
  const w = Number(info?.width) || 0;
  const h = Number(info?.height) || 0;
  if (!w || !h) return true;
  return w >= MIN_MEDIA_WIDTH && h >= MIN_MEDIA_HEIGHT;
}

export function parseIso8601Duration(iso: string): number {
  if (!iso) return Infinity;
  const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return Infinity;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}

// ---------------------------------------------------------------------------
// YouTube (Tier 3) candidate scoring — relevance + quality controls.
// All thresholds are runtime-tunable via env so the bar can be raised/loosened
// without a code change. Env is read at call time (not module load) so the
// dotenv override in server.ts is in effect.
// ---------------------------------------------------------------------------

const YT_STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'for', 'and', 'or', 'to', 'by', 'with', 'at', 'from',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'his', 'her', 'its', 'their', 'this',
  'that', 'these', 'those', 'as', 'but', 'not', 'no', 'how', 'why', 'what', 'when', 'where',
  'who', 'which', 'video', 'videos', 'explanation', 'explained', 'explainer', 'documentary',
  'history', 'historical', 'part', 'episode', 'full', 'watch', 'youtube', 'channel', 'official',
]);

function tokenizeText(text: string): string[] {
  return (text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !YT_STOPWORDS.has(w));
}

/**
 * Fraction of the topic's NAME tokens that appear in the video's title +
 * description. Guards against same-name-different-thing title matches: a video
 * that merely shares one word of a multi-word topic scores low.
 */
function computeNameCoverage(topicName: string, videoTitle: string, videoDescription: string): number {
  const nameTokens = tokenizeText(topicName);
  if (nameTokens.length === 0) return 1;
  const videoTokens = new Set(tokenizeText(`${videoTitle} ${videoDescription}`));
  const matched = nameTokens.filter((t) => videoTokens.has(t));
  return matched.length / nameTokens.length;
}

/**
 * Fraction of the video's own vocabulary drawn from the topic's article extract.
 * A video genuinely about the topic is saturated with the topic's words; a
 * same-name-different-thing video is not. Returns 0 when no extract is given.
 */
function computeTopicalPrecision(topicContext: string | undefined, videoTitle: string, videoDescription: string): number {
  const contextTokens = tokenizeText(topicContext || '');
  if (contextTokens.length < 3) return 0; // too little context to be meaningful
  const contextSet = new Set(contextTokens);
  const videoTokens = tokenizeText(`${videoTitle} ${videoDescription}`);
  if (videoTokens.length === 0) return 0;
  const matched = videoTokens.filter((t) => contextSet.has(t));
  return matched.length / videoTokens.length;
}

/** 0..1 quality score: popularity (log views) + audience approval (like ratio). */
function computeQualityScore(views: number, likes: number): number {
  const viewScore = Math.min(Math.log10(views + 1) / 8, 1); // 100M views -> 1.0
  const likeRatio = views > 0 ? likes / views : 0;
  const likeScore = Math.min(likeRatio / 0.05, 1); // 5% like ratio -> 1.0
  return viewScore * 0.7 + likeScore * 0.3;
}

interface YouTubeConfig {
  maxResults: number;
  minDurationS: number;
  maxDurationS: number;
  minRelevance: number;
  minTopical: number;
  minJudgeWords: number;
  minViews: number;
  relevanceWeight: number;
  qualityWeight: number;
  rankWeight: number;
  blockCommercial: boolean;
}

function getYouTubeConfig(): YouTubeConfig {
  const num = (key: string, dflt: number): number => {
    const raw = process.env[key];
    const parsed = raw === undefined || raw === '' ? NaN : Number(raw);
    return Number.isFinite(parsed) ? parsed : dflt;
  };
  return {
    maxResults: Math.max(1, Math.min(50, Math.round(num('YOUTUBE_MAX_RESULTS', 20)))),
    minDurationS: num('YOUTUBE_MIN_DURATION_S', 60),
    maxDurationS: num('YOUTUBE_MAX_DURATION_S', YOUTUBE_MAX_DURATION_SEC),
    minRelevance: num('YOUTUBE_MIN_RELEVANCE', 0.5),
    minTopical: num('YOUTUBE_MIN_TOPICAL', 0.15),
    minJudgeWords: num('YOUTUBE_MIN_JUDGE_WORDS', 20),
    minViews: num('YOUTUBE_MIN_VIEWS', 10000),
    relevanceWeight: num('YOUTUBE_RELEVANCE_WEIGHT', 0.6),
    qualityWeight: num('YOUTUBE_QUALITY_WEIGHT', 0.3),
    rankWeight: num('YOUTUBE_RANK_WEIGHT', 0.1),
    blockCommercial: (process.env.YOUTUBE_BLOCK_COMMERCIAL ?? 'true').toLowerCase() !== 'false',
  };
}

/** Video IDs manually blocked from the feed (comma-separated env). */
function getBlockedYouTubeIds(): Set<string> {
  const raw = process.env.YOUTUBE_BLOCKED_IDS || '';
  return new Set(raw.split(',').map((s) => s.trim()).filter(Boolean));
}

/**
 * High-precision patterns for promotional / commercial YouTube content (product
 * ads, drug/supplement promos, "buy now" CTAs, sponsorships, pricing). A
 * candidate matching any of these is dropped so the feed never serves a
 * commercial video for an educational topic. Extend via
 * YOUTUBE_COMMERCIAL_BLOCKLIST (comma-separated phrases).
 */
const BUILTIN_COMMERCIAL_PATTERNS: RegExp[] = [
  // Promo / discount codes
  /use (my )?code/i,
  /promo code/i,
  /discount code/i,
  /coupon code/i,
  /\b\d{1,3}\s?% off\b/i,
  // Direct purchase calls-to-action
  /\bbuy now\b/i,
  /\bshop now\b/i,
  /\bshop the\b/i,
  /\bshop online\b/i,
  /\border now\b/i,
  /\bpre-?order\b/i,
  /\bavailable for (purchase|pre-?order)\b/i,
  /\bget yours\b/i,
  /\bgrab yours\b/i,
  // Sponsorship / advertising
  /\bsponsored by\b/i,
  /this video is sponsored/i,
  /\bthis (video|episode) is (an? )?ad\b/i,
  /\badvertis(ement|ing)\b/i,
  /\bunpaid ad\b/i,
  /\bpaid (promotion|ad)\b/i,
  /in partnership with/i,
  /\bbrand (deal|partnership|collaboration)\b/i,
  /\baffiliate (link|commission)\b/i,
  /amazon affiliate/i,
  // Pricing / urgency
  /\bonly \$\d/i,
  /\bnow (at|from) \$\d/i,
  /\bstarting at \$\d/i,
  /\bmoney-?back guarantee\b/i,
  /\bfree (trial|shipping|sample|consultation)\b/i,
  /\blimited (time )?offer/i,
  /\bact now\b/i,
];

function getCommercialPatterns(): RegExp[] {
  const extra = (process.env.YOUTUBE_COMMERCIAL_BLOCKLIST || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  return [...BUILTIN_COMMERCIAL_PATTERNS, ...extra];
}

function isCommercialVideo(videoTitle: string, videoDescription: string, patterns: RegExp[]): boolean {
  const text = `${videoTitle}\n${videoDescription}`;
  return patterns.some((re) => re.test(text));
}

export function commonsLicense(page: any): { license?: string; artist?: string; permissive?: boolean } {
  const meta = page?.imageinfo?.[0]?.extmetadata || {};
  const license = meta.LicenseShortName?.value;
  const artist = meta.Artist?.value
    ?.replace(/\s*{{.*?}}.*?}}/g, '')
    .replace(/<[^>]+>/g, '')
    .trim();
  return {
    license,
    artist: artist || undefined,
    permissive: license ? PERMISSIVE_LICENSE.test(license) : undefined,
  };
}

/**
 * Curated high-relevance direct public-domain / CC video streams
 * strictly associated with specific topics. Off-topic entries removed per W5.
 */
const VERIFIED_TOPIC_VIDEOS: Record<string, {
  keywords: string[];
  videoUrl: string;
  thumbnailUrl: string;
  source: string;
  attribution: string;
  caption?: string;
  tier: RiffleMediaTier;
}> = {
  antikythera: {
    keywords: ['antikythera'],
    videoUrl: 'https://upload.wikimedia.org/wikipedia/commons/c/c5/Lego_Antikythera_Mechanism.webm',
    thumbnailUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/c/c8/Antikythera_Fragment_A_%28Front%29.webp/960px-Antikythera_Fragment_A_%28Front%29.webp',
    source: 'Wikimedia Commons',
    attribution: 'Andrew Carol - Antikythera Mechanism Research Project, CC BY-SA 3.0, via Wikimedia Commons',
    caption: 'The Antikythera Mechanism is the oldest known scientific computer, built in Greece at around 100 BCE.',
    tier: 1,
  },
  // analytical_engine: the curated Babbage Difference Engine.webm was deleted
  // from Commons (copyright removal), so no verified entry — the cascade falls
  // through to live search instead of serving a dead Tier 1 video URL.
  moon: {
    keywords: ['apollo 11', 'lunar landing', 'moon phases', 'lunar libration', 'hypatia'],
    videoUrl: 'https://upload.wikimedia.org/wikipedia/commons/8/87/Moon_Phases_2019_-_Northern_Hemisphere_-_4K.webm',
    thumbnailUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/8/87/Moon_Phases_2019_-_Northern_Hemisphere_-_4K.webm/960px-Moon_Phases_2019_-_Northern_Hemisphere_-_4K.webm.jpg',
    source: 'NASA Scientific Visualization Studio',
    attribution: 'NASA SVS, Public Domain',
    caption: 'This 4K visualization shows the Moon’s phase and libration at hourly intervals throughout 2019, as viewed from the Northern Hemisphere.',
    tier: 2,
  },
};

/**
 * Searches Wikimedia Commons (Tier 1) for specific video files matching the topic.
 * Enforces strict keyword relevance to prevent unrelated footage.
 */
export async function searchWikimediaVideo(title: string): Promise<ResolvedMedia | null> {
  try {
    const cleanTitle = title
      .replace(/^(the|a|an)\s+/i, '')
      .replace(/Category:|List of/gi, '')
      .replace(/\s*\([^)]*\)/g, '')
      .trim();

    const url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(cleanTitle)}+filetype:video&gsrnamespace=6&prop=imageinfo&iiprop=url|mime|size|extmetadata&iiurlwidth=960&format=json&origin=*`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);

    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
    });
    clearTimeout(timeout);

    if (!res.ok) return null;
    const data = await res.json();
    const pages = Object.values(data?.query?.pages || {}) as any[];

    const searchTokens = cleanTitle.toLowerCase().split(/\s+/).filter((w) => w.length > 2);

    for (const page of pages) {
      const pageTitle = (page.title || '').toLowerCase();
      // Ensure at least one distinct keyword from the title matches the video filename
      const hasRelevance = searchTokens.some((tok) => pageTitle.includes(tok));
      if (!hasRelevance) continue;

      // License validation per W2: reject non-permissive (e.g. Copyrighted)
      const lic = commonsLicense(page);
      if (lic.permissive === false) continue;

      const info = page.imageinfo?.[0];
      const mime = (info?.mime || '').toLowerCase();
      const rawUrl = info?.url || '';
      const cleanFileUrl = rawUrl.split('?')[0].toLowerCase();

      const isVideoMime = mime.startsWith('video/') || mime === 'application/ogg';
      const isVideoExt = /\.(webm|mp4|ogv|ogg)$/i.test(cleanFileUrl);

      if (isVideoMime || isVideoExt) {
        // Quality threshold (docs/riffle-v2.md §3.1): reject sub-800x600 footage
        if (!meetsQualityThreshold(info)) continue;
        const thumb = info?.thumburl || rawUrl;
        if (isMediaDeadOrReported(rawUrl) || isMediaDeadOrReported(thumb)) continue;
        const attribution = lic.permissive === true
          ? (lic.artist ? `${lic.artist}, ${lic.license}, via Wikimedia Commons` : `${lic.license}, via Wikimedia Commons`)
          : 'Wikimedia Commons (CC BY-SA)';

        return {
          mediaType: 'video',
          mediaTier: 1,
          mediaSource: 'Wikimedia Commons',
          mediaUrl: thumb,
          videoUrl: rawUrl,
          videoThumbnailUrl: thumb,
          attribution,
          caption: page.title?.replace('File:', '') || title,
        };
      }
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Searches Wikimedia Commons (Tier 4) for topic images with verified permissive licenses.
 */
export async function searchWikimediaImage(title: string): Promise<{ url: string; attribution: string } | null> {
  try {
    const cleanTitle = title.replace(/Category:|List of/gi, '').trim();
    const url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(cleanTitle)}&gsrnamespace=6&prop=imageinfo&iiprop=url|size|extmetadata&iiurlwidth=960&gsrlimit=3&format=json&origin=*`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);

    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
    });
    clearTimeout(timeout);

    if (!res.ok) return null;
    const data = await res.json();
    const pages = Object.values(data?.query?.pages || {}) as any[];

    for (const page of pages) {
      const info = page.imageinfo?.[0];
      if (!info) continue;
      const lic = commonsLicense(page);
      if (lic.permissive === false) continue;
      // Quality threshold (docs/riffle-v2.md §3.1): reject sub-800x600 imagery
      if (!meetsQualityThreshold(info)) continue;

      const candidateUrl = info.thumburl || info.url;
      if (isMediaDeadOrReported(candidateUrl) || isMediaDeadOrReported(info.url)) continue;

      const attr = lic.permissive === true
        ? (lic.artist ? `${lic.artist}, ${lic.license}, via Wikimedia Commons` : `${lic.license}, via Wikimedia Commons`)
        : 'Wikimedia Commons (CC BY-SA)';

      return {
        url: candidateUrl,
        attribution: attr,
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Searches NASA Image & Video Library (Tier 2) for topic-specific space/science video.
 * Enforces strict title relevance so generic space videos are never attached to unrelated topics.
 */
export async function searchNasaVideo(title: string): Promise<ResolvedMedia | null> {
  try {
    const cleanTitle = title.replace(/Category:|List of/gi, '').trim();
    const url = `https://images-api.nasa.gov/search?q=${encodeURIComponent(cleanTitle)}&media_type=video`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);

    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
    });
    clearTimeout(timeout);

    if (!res.ok) return null;
    const data = await res.json();
    const items = data?.collection?.items || [];
    if (items.length === 0) return null;

    // Reject generic stop words so NASA search never matches broad words like "earth", "climate", "space", etc.
    const NASA_STOPWORDS = new Set([
      'earth', 'climate', 'change', 'crust', 'depth', 'descent', 'borehole', 'drill',
      'kilometer', 'rock', 'sample', 'ocean', 'trench', 'sea', 'space', 'orbit', 'science',
      'study', 'flight', 'view', 'mission', 'observation', 'global', 'system', 'research',
      'world', 'exploration', 'center', 'goddard', 'nasa', 'laboratory', 'test', 'surface',
      'anomaly', 'mystery', 'event', 'history', 'discovery', 'ancient', 'structure'
    ]);

    const searchTokens = cleanTitle.toLowerCase().split(/\s+/).filter((w) => w.length > 3 && !NASA_STOPWORDS.has(w));
    if (searchTokens.length === 0) return null;

    for (const item of items.slice(0, 3)) {
      const itemTitle = (item.data?.[0]?.title || '').toLowerCase();
      // Require distinctive non-generic keyword match
      const hasRelevance = searchTokens.some((tok) => itemTitle.includes(tok));
      if (!hasRelevance) continue;

      const collectionHref = item.href;
      if (!collectionHref) continue;

      const assetRes = await fetch(collectionHref, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } });
      if (!assetRes.ok) continue;
      const assetList: string[] = await assetRes.json();

      const mp4Url =
        assetList.find((u) => u.endsWith('~medium.mp4')) ||
        assetList.find((u) => u.endsWith('~orig.mp4')) ||
        assetList.find((u) => u.endsWith('.mp4'));

      if (mp4Url) {
        const httpsMp4Url = mp4Url.startsWith('http://') ? mp4Url.replace('http://', 'https://') : mp4Url;
        const thumbLink = item.links?.find((l: any) => l.rel === 'preview')?.href;
        if (isMediaDeadOrReported(httpsMp4Url) || isMediaDeadOrReported(thumbLink)) continue;
        return {
          mediaType: 'video',
          mediaTier: 2,
          mediaSource: 'NASA Image & Video Library',
          mediaUrl: thumbLink,
          videoUrl: httpsMp4Url,
          videoThumbnailUrl: thumbLink,
          attribution: item.data?.[0]?.secondary_creator || 'NASA / Public Domain',
          caption: item.data?.[0]?.title || title,
        };
      }
    }

    return null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// YouTube API rate-limit protection.
//
// The media cascade fans out in parallel (Promise.all over seed topics and
// discovery batches), and Data API v3 enforces a per-project request rate
// (429 rateLimitExceeded) on top of the daily quota (403 quotaExceeded).
// So we:
//   1. serialize all YouTube calls through a queue (keeps QPS at ~1/s),
//   2. back off + retry on 429,
//   3. open a long cooldown when the daily quota is exhausted,
//   4. memoize results per title so refreshes/restarts don't re-burn quota.
// ---------------------------------------------------------------------------

const YT_HIT_CACHE_TTL_MS = 12 * 60 * 60 * 1000; // resolved videos: 12h
const YT_MISS_CACHE_TTL_MS = 2 * 60 * 60 * 1000; // null results: 2h
const ytResultCache = new Map<string, { at: number; value: ResolvedMedia | null }>();

const RESOLVED_MEDIA_CACHE_TTL_MS = 30 * 60 * 1000; // 30m
const resolvedMediaCache = new Map<string, { at: number; value: ResolvedMedia }>();

let ytDailyQuotaBlockedUntil = 0;
let ytRateLimitCooldownUntil = 0;

let ytQueueTail: Promise<unknown> = Promise.resolve();
function enqueueYouTubeCall<T>(fn: () => Promise<T>): Promise<T> {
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
// Daily search budget — the guarantee for multi-user traffic.
//
// Data API v3 grants 10,000 units/day per project and search.list costs 100,
// so a fresh project allows exactly 100 searches/day. Pool refresh (~24) and
// seed builds (9) are fixed costs independent of user count, but
// /api/media/resolve scales with users: 100 people scrolling past *different*
// topics could otherwise burn the whole quota. We count every search we
// actually fire against a hard daily budget (persisted across restarts) and
// stop calling YouTube once it's spent — the cascade degrades to images.
// ---------------------------------------------------------------------------

import { DATA_DIR } from './paths.js';
const YT_QUOTA_FILE = path.resolve(DATA_DIR, 'youtubeQuota.json');

let ytBudget: { date: string; used: number } | null = null;
let ytBudgetExhaustedLoggedOn = '';

function ytBudgetLimit(): number {
  const raw = process.env.YOUTUBE_DAILY_SEARCH_BUDGET;
  const parsed = raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(100, Math.round(parsed))) : 80;
}

function loadYtBudget(): { date: string; used: number } {
  const today = new Date().toISOString().slice(0, 10);
  if (ytBudget?.date === today) return ytBudget;
  try {
    const saved = JSON.parse(fs.readFileSync(YT_QUOTA_FILE, 'utf-8'));
    if (saved?.date === today && Number.isFinite(saved.used)) {
      ytBudget = { date: today, used: saved.used };
      return ytBudget;
    }
  } catch { /* first run or unreadable file */ }
  ytBudget = { date: today, used: 0 };
  return ytBudget;
}

function ytSearchBudgetAvailable(): boolean {
  return loadYtBudget().used < ytBudgetLimit();
}

function consumeYtSearchBudget(): void {
  const b = loadYtBudget();
  b.used += 1;
  fs.mkdir(path.dirname(YT_QUOTA_FILE), { recursive: true }, () => {
    fs.writeFile(YT_QUOTA_FILE, JSON.stringify(b), (err) => {
      if (err) console.warn('[MediaResolver] Failed to persist YouTube budget:', err.message);
    });
  });
}

/** Fetches a YouTube API endpoint with bounded 429 cooldown and quota detection. */
async function fetchYouTubeJson(url: string, label: string): Promise<any | null> {
  if (Date.now() < ytRateLimitCooldownUntil) return null;

  for (let attempt = 1; attempt <= 2; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    let res: Response;
    try {
      res = await fetch(url, { signal: controller.signal });
    } catch (err: any) {
      clearTimeout(timeout);
      throw err;
    }
    clearTimeout(timeout);

    if (res.status === 429) {
      if (attempt === 1) {
        console.warn(`[MediaResolver] YouTube ${label} rate-limited (429); retrying once in 1.5s`);
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      ytRateLimitCooldownUntil = Date.now() + 60 * 1000;
      console.warn(`[MediaResolver] YouTube ${label} rate-limited (429); pausing YouTube calls for 60s and falling back to images.`);
      return null;
    }

    if (!res.ok) {
      let errorBody: any = null;
      try {
        errorBody = await res.json();
      } catch { /* non-JSON error body */ }

      if (res.status === 403) {
        if (isDailyQuotaExceeded(errorBody)) {
          ytDailyQuotaBlockedUntil = Date.now() + msUntilNextMidnightUtc();
          console.warn('[MediaResolver] YouTube daily quota exhausted; skipping YouTube until next UTC midnight.');
          return null;
        }
      }

      if (res.status === 400) {
        const errorMsg = errorBody?.error?.message || res.statusText;
        const isKeyInvalid =
          errorMsg.toLowerCase().includes('api key not valid') ||
          errorBody?.error?.errors?.some((e: any) => e?.reason === 'API_KEY_INVALID' || e?.reason === 'keyInvalid');

        if (isKeyInvalid) {
          ytDailyQuotaBlockedUntil = Date.now() + 24 * 60 * 60 * 1000;
          console.warn('[MediaResolver] YouTube API key is invalid or unauthorized; YouTube resolution paused for this session.');
          return null;
        }

        console.warn(`[MediaResolver] YouTube ${label} request skipped (${res.status}: ${errorMsg}); falling back to Wikimedia/NASA media.`);
        return null;
      }

      console.warn(`[MediaResolver] YouTube ${label} API response (${res.status}): ${res.statusText}`);
      return null;
    }

    return res.json();
  }
  return null;
}

/**
 * Searches YouTube Data API v3 (Tier 3 Fallback) for Creative Commons short
 * explainers. Ranks ALL returned candidates on relevance + quality + YouTube's
 * own ranking and returns the single best — rather than the first under 10 min
 * — so off-topic title-matches and low-effort uploads are filtered out.
 *
 * `topicContext` (the article extract) sharpens relevance: a video actually
 * about the topic shares the topic's vocabulary, a same-name-different-thing
 * video does not.
 */
export async function searchYouTubeCreativeCommons(title: string, topicContext?: string): Promise<ResolvedMedia | null> {
  const rawKey = process.env.YOUTUBE_API_KEY || process.env.VITE_YOUTUBE_API_KEY;
  const apiKey = (rawKey || '').trim().replace(/^['"]|['"]$/g, '');
  if (!apiKey || apiKey === 'MY_YOUTUBE_API_KEY' || apiKey.length < 10) return null;

  // Memoize per title so pool refreshes / server restarts don't re-burn quota.
  const cacheKey = `${title.replace(/Category:|List of/gi, '').trim()}\u0000${topicContext ? 'ctx' : 'plain'}`;
  const deadUrls = getFailedUrls();
  const cached = ytResultCache.get(cacheKey);
  if (cached && Date.now() - cached.at < (cached.value ? YT_HIT_CACHE_TTL_MS : YT_MISS_CACHE_TTL_MS)) {
    const cv = cached.value;
    const cacheDead = Boolean(
      cv &&
      ((cv.youtubeVideoId && isMediaDeadOrReported(`yt:${cv.youtubeVideoId}`, deadUrls)) ||
        (cv.mediaUrl && isMediaDeadOrReported(cv.mediaUrl, deadUrls)) ||
        (cv.videoThumbnailUrl && isMediaDeadOrReported(cv.videoThumbnailUrl, deadUrls)))
    );
    if (!cacheDead) {
      return cv;
    }
  }
  if (Date.now() < ytDailyQuotaBlockedUntil || Date.now() < ytRateLimitCooldownUntil) return null;

  if (!ytSearchBudgetAvailable()) {
    const today = loadYtBudget().date;
    if (ytBudgetExhaustedLoggedOn !== today) {
      ytBudgetExhaustedLoggedOn = today;
      console.warn(`[MediaResolver] YouTube daily search budget (${ytBudgetLimit()}) exhausted; serving image fallbacks until UTC midnight.`);
    }
    return null;
  }
  consumeYtSearchBudget();

  const result = await searchYouTubeCreativeCommonsLive(title, topicContext, apiKey);
  if (ytResultCache.size > 500) ytResultCache.clear();
  ytResultCache.set(cacheKey, { at: Date.now(), value: result });
  return result;
}

async function searchYouTubeCreativeCommonsLive(title: string, topicContext: string | undefined, apiKey: string): Promise<ResolvedMedia | null> {
  const cfg = getYouTubeConfig();
  const blocked = getBlockedYouTubeIds();
  const commercialPatterns = cfg.blockCommercial ? getCommercialPatterns() : [];

  try {
    const cleanTitle = title.replace(/Category:|List of/gi, '').trim();
    if (!cleanTitle) return null;
    const searchUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoLicense=creativeCommon&videoEmbeddable=true&maxResults=${cfg.maxResults}&q=${encodeURIComponent(cleanTitle)}&key=${apiKey}`;

    const data = await enqueueYouTubeCall(() => fetchYouTubeJson(searchUrl, 'search'));
    if (!data) return null;

    const items = data.items || [];
    const videoIds = items.map((i: any) => i.id?.videoId).filter(Boolean);
    if (videoIds.length === 0) return null;

    const detailsUrl = `https://www.googleapis.com/youtube/v3/videos?part=contentDetails,statistics,snippet&id=${encodeURIComponent(videoIds.join(','))}&key=${apiKey}`;
    const detailsData = await enqueueYouTubeCall(() => fetchYouTubeJson(detailsUrl, 'details'));
    if (!detailsData) return null;
    const detailsById = new Map<string, any>();
    for (const v of detailsData.items || []) detailsById.set(v.id, v);

    // Search snippets (title/description) keyed by id for relevance scoring.
    const snippetById = new Map<string, any>();
    for (const i of items) if (i.id?.videoId) snippetById.set(i.id.videoId, i.snippet || {});

    interface Candidate {
      id: string;
      score: number;
      views: number;
      detail: any;
      snippet: any;
      strictPass: boolean;
    }
    const candidates: Candidate[] = [];

    // With the article extract available, a same-name-different-thing video is
    // the main relevance hazard: its title matches the topic exactly, so name
    // coverage alone can't reject it. The topical-precision check (does the
    // video's own vocabulary overlap the article's?) is what vetoes those.
    const hasContext = tokenizeText(topicContext || '').length >= 3;

    const deadUrls = getFailedUrls();
    for (let idx = 0; idx < videoIds.length; idx++) {
      const videoId = videoIds[idx];
      if (blocked.has(videoId) || isMediaDeadOrReported(`yt:${videoId}`, deadUrls)) continue;
      const detail = detailsById.get(videoId);
      if (!detail) continue;
      const snippet = snippetById.get(videoId) || detail.snippet || {};
      const videoTitle = snippet.title || detail.snippet?.title || '';
      const videoDescription = snippet.description || detail.snippet?.description || '';

      // --- Duration gate ---
      const durationSec = parseIso8601Duration(detail.contentDetails?.duration || '');
      if (!Number.isFinite(durationSec) || durationSec < cfg.minDurationS || durationSec > cfg.maxDurationS) {
        console.log(`[MediaResolver] Drop YouTube ${videoId} for "${title}": ${Math.round(durationSec)}s outside ${cfg.minDurationS}-${cfg.maxDurationS}s`);
        continue;
      }

      // --- Commercial gate: never serve product/promo videos (drug ads, detox
      // products, "buy now" CTAs, sponsorships, pricing). ---
      if (commercialPatterns.length > 0 && isCommercialVideo(videoTitle, videoDescription, commercialPatterns)) {
        console.log(`[MediaResolver] Drop YouTube ${videoId} for "${title}": commercial/promotional content ("${videoTitle.slice(0, 50)}")`);
        continue;
      }

      // --- Relevance gate 1: the topic's name must appear in the video ---
      const nameCov = computeNameCoverage(cleanTitle, videoTitle, videoDescription);
      if (nameCov < cfg.minRelevance) {
        console.log(`[MediaResolver] Drop YouTube ${videoId} for "${title}": name coverage ${nameCov.toFixed(2)} < ${cfg.minRelevance} ("${videoTitle.slice(0, 50)}")`);
        continue;
      }

      // --- Relevance gate 2 (only when we can judge content): the video's
      // description must actually overlap the topic's vocabulary. A perfect
      // name match is NOT enough — this rejects a different "birthday effect".
      // Applied only when the video has enough words to judge, so a short but
      // on-topic clip (e.g. "we found mothman") isn't wrongly vetoed. ---
      const topPrec = computeTopicalPrecision(topicContext, videoTitle, videoDescription);
      const canJudge = hasContext && tokenizeText(`${videoTitle} ${videoDescription}`).length >= cfg.minJudgeWords;
      const strictPass = !canJudge || topPrec >= cfg.minTopical;
      if (canJudge && !strictPass) {
        console.log(`[MediaResolver] Flag YouTube ${videoId} for "${title}": topical precision ${topPrec.toFixed(2)} < ${cfg.minTopical} (possible same-name-different-thing: "${videoTitle.slice(0, 50)}")`);
      }

      // --- Score: relevance + quality + YouTube's own rank (earlier = more relevant) ---
      const views = Number(detail.statistics?.viewCount) || 0;
      const likes = Number(detail.statistics?.likeCount) || 0;
      const quality = computeQualityScore(views, likes);
      // Only let a low topical precision drag down the score when it's a real
      // signal (a substantial description that doesn't match the topic).
      const relevance = strictPass ? nameCov : Math.min(nameCov, topPrec);
      const rankBonus = 1 - idx / Math.max(videoIds.length, 1);
      const score = cfg.relevanceWeight * relevance + cfg.qualityWeight * quality + cfg.rankWeight * rankBonus;

      candidates.push({ id: videoId, score, views, detail, snippet, strictPass });
    }

    if (candidates.length === 0) return null;

    // Prefer candidates passing BOTH relevance gates (name + content). If none
    // do, degrade to name-only passers so a topic keeps a video, not an image.
    const strict = candidates.filter((c) => c.strictPass);
    const gated = strict.length > 0 ? strict : candidates;
    if (hasContext && strict.length === 0) {
      console.log(`[MediaResolver] No strict-relevance YouTube candidate for "${title}"; degrading to name-match only.`);
    }

    // Quality floor with graceful degradation (niche topics keep their best video).
    const aboveFloor = gated.filter((c) => c.views >= cfg.minViews);
    const pool = aboveFloor.length > 0 ? aboveFloor : gated;
    const best = pool.reduce((a, b) => (b.score > a.score ? b : a));

    if (aboveFloor.length === 0) {
      console.log(`[MediaResolver] No YouTube candidate for "${title}" met the ${cfg.minViews}-view floor; using best available (${best.id}, ${best.views} views).`);
    }

    const { detail, snippet } = best;
    const thumbnail = snippet.thumbnails?.high?.url || detail.snippet?.thumbnails?.high?.url || `https://i.ytimg.com/vi/${best.id}/hqdefault.jpg`;

    return {
      mediaType: 'video',
      mediaTier: 3,
      mediaSource: 'YouTube (Creative Commons)',
      youtubeVideoId: best.id,
      mediaUrl: thumbnail,
      videoThumbnailUrl: thumbnail,
      attribution: `${snippet.channelTitle || detail.snippet?.channelTitle || 'YouTube Educator'} (CC)`,
      caption: snippet.title || detail.snippet?.title || title,
    };
  } catch (err: any) {
    console.warn('[MediaResolver] YouTube fetch error:', err?.message || err);
    return null;
  }
}

/**
 * Searches Smithsonian Open Access Collections (CC0) for authentic museum artifacts and archival photography.
 */
export async function searchSmithsonianMedia(title: string): Promise<ResolvedMedia | null> {
  const apiKey = process.env.SMITHSONIAN_API_KEY || process.env.VITE_SMITHSONIAN_API_KEY;
  if (!apiKey) return null;

  try {
    const cleanTitle = title
      .replace(/^(the|a|an)\s+/i, '')
      .replace(/Category:|List of/gi, '')
      .replace(/\s*\([^)]*\)/g, '')
      .trim();

    const url = `https://api.si.edu/openaccess/api/v1.0/search?api_key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(cleanTitle)}+AND+online_media_type:Images&rows=4`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);

    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);

    if (!res.ok) {
      console.warn(`[MediaResolver] Smithsonian API error (${res.status}): ${res.statusText}`);
      return null;
    }

    const data = await res.json();
    const rows = data?.response?.rows || [];
    if (rows.length === 0) return null;

    const searchTokens = cleanTitle.toLowerCase().split(/\s+/).filter((w) => w.length > 2);

    for (const row of rows) {
      const content = row.content?.descriptiveNonRepeating;
      const mediaList = content?.online_media?.media || [];
      const imageItem = mediaList.find((m: any) => m.type === 'Images' || m.content?.includes('ids.si.edu')) || mediaList[0];
      if (!imageItem?.content) continue;
      if (isMediaDeadOrReported(imageItem.content)) continue;

      const rowTitle = (row.title || content?.title?.content || '').toLowerCase();
      const hasRelevance = searchTokens.some((tok) => rowTitle.includes(tok));
      if (!hasRelevance && rows.length > 1) continue;

      const dataSource = content?.data_source || row.unitCode || 'Smithsonian Institution';
      const attribution = `${dataSource} / Smithsonian Open Access (CC0)`;
      const itemTitle = row.title || content?.title?.content || title;

      return {
        mediaType: 'image',
        mediaTier: 4,
        mediaSource: 'Smithsonian Open Access (CC0)',
        mediaUrl: imageItem.content,
        attribution,
        caption: itemTitle,
      };
    }

    return null;
  } catch (err: any) {
    console.warn('[MediaResolver] Smithsonian fetch error:', err?.message || err);
    return null;
  }
}

/**
 * Resolves media for a card with strict topic-specific relevance:
 * 1. Specific verified topic matches (Antikythera, Babbage Engine, Moon phases)
 * 2. Exact Wikimedia Commons video search (verified license)
 * 3. Exact NASA video search (space-gated keywords)
 * 4. Fallback to YouTube Data API v3 Creative Commons video (duration <= 10 min)
 * 5. Smithsonian Open Access (CC0) museum photography and archival artifacts
 * 6. Strict Fallback: authentic high-res Wikipedia / Commons imagery with verified license attribution.
 */
export async function resolveMediaForCard(
  title: string,
  category: string,
  isTextDominant = false,
  fallbackImageUrl?: string,
  topicContext?: string
): Promise<ResolvedMedia> {
  // Media-failure log (docs/riffle-ux-ui-fixes.md #6): URLs that failed
  // definitively (upstream 404/410 or client-reported) are excluded from
  // future resolutions so the cascade never re-issues a known-dead asset.
  const deadUrls = getFailedUrls();
  const isDead = (u?: string | null): boolean => isMediaDeadOrReported(u, deadUrls);

  // 1. Text-dominant pacing card (15% rhythm breaker)
  if (isTextDominant) {
    return {
      mediaType: 'text_dominant',
      mediaTier: 4,
      // The background wash is the topic's own Wikipedia lead image — attribute it
      // to its actual source, never to an invented "archive".
      mediaSource: 'Wikipedia',
      mediaUrl: isDead(fallbackImageUrl) ? undefined : fallbackImageUrl,
      attribution: 'Via Wikipedia',
      caption: title,
    };
  }

  const lowerTitle = title.toLowerCase();

  const mediaCacheKey = `${title.trim().toLowerCase()}\u0000${category.trim().toLowerCase()}\u0000${fallbackImageUrl || ''}`;
  const cachedMedia = resolvedMediaCache.get(mediaCacheKey);
  if (cachedMedia && Date.now() - cachedMedia.at < RESOLVED_MEDIA_CACHE_TTL_MS) {
    const cv = cachedMedia.value;
    const cacheHasDead =
      isDead(cv.mediaUrl) ||
      isDead(cv.videoUrl) ||
      isDead(cv.videoThumbnailUrl) ||
      (cv.youtubeVideoId ? isDead(`yt:${cv.youtubeVideoId}`) : false);
    if (!cacheHasDead) {
      return cv;
    }
    resolvedMediaCache.delete(mediaCacheKey);
  }

  const cacheAndReturn = (resolved: ResolvedMedia): ResolvedMedia => {
    if (resolvedMediaCache.size > 500) resolvedMediaCache.clear();
    resolvedMediaCache.set(mediaCacheKey, { at: Date.now(), value: resolved });
    return resolved;
  };

  // 2. High-confidence verified topic match
  for (const item of Object.values(VERIFIED_TOPIC_VIDEOS)) {
    if (item.keywords.some((kw) => lowerTitle.includes(kw))) {
      if (isDead(item.thumbnailUrl) || isDead(item.videoUrl)) continue;
      return cacheAndReturn({
        mediaType: 'video',
        mediaTier: item.tier,
        mediaSource: item.source,
        mediaUrl: item.thumbnailUrl,
        videoUrl: item.videoUrl,
        videoThumbnailUrl: item.thumbnailUrl,
        attribution: item.attribution,
        caption: item.caption,
      });
    }
  }

  // 3 & 4. Search Wikimedia Commons video (Tier 1) and NASA video (Tier 2, space-gated) in parallel
  const isSpaceTopic = /(astronomy|astrophysics|cosmic|telescope|supernova|nebula|galaxy|apollo|lunar|mars|jupiter|saturn|asteroid|comet|solar)/i.test(category + ' ' + title);
  const [wikiVideo, nasaVideo] = await Promise.all([
    searchWikimediaVideo(title),
    isSpaceTopic ? searchNasaVideo(title) : Promise.resolve(null),
  ]);

  if (wikiVideo && !isDead(wikiVideo.mediaUrl) && !isDead(wikiVideo.videoUrl) && !isDead(wikiVideo.videoThumbnailUrl)) {
    return cacheAndReturn(wikiVideo);
  }

  if (nasaVideo && !isDead(nasaVideo.mediaUrl) && !isDead(nasaVideo.videoUrl) && !isDead(nasaVideo.videoThumbnailUrl)) {
    return cacheAndReturn(nasaVideo);
  }

  // 5. Fallback to YouTube Data API v3 (Creative Commons Explainer <= 10 minutes)
  const ytVideo = await searchYouTubeCreativeCommons(title, topicContext);
  if (
    ytVideo &&
    !isDead(ytVideo.mediaUrl) &&
    !(ytVideo.youtubeVideoId && isDead(`yt:${ytVideo.youtubeVideoId}`))
  ) {
    return cacheAndReturn(ytVideo);
  }

  // 6. Search Smithsonian Open Access (CC0) for authentic museum artifacts and photography
  const smithsonianMedia = await searchSmithsonianMedia(title);
  if (smithsonianMedia && !isDead(smithsonianMedia.mediaUrl)) return cacheAndReturn(smithsonianMedia);

  // 7. Strict Fallback: No relevant video or Smithsonian artifact found -> Render authentic high-resolution imagery.
  //    The license of a Wikipedia page's lead image is not verified here, so the
  //    attribution says exactly what is known: the image came via Wikipedia.
  let imageUrl = isDead(fallbackImageUrl) ? undefined : fallbackImageUrl;
  let attribution = 'Via Wikipedia';
  let mediaSource = 'Wikipedia';

  if (!imageUrl) {
    const commonsImg = await searchWikimediaImage(title);
    if (commonsImg && !isDead(commonsImg.url)) {
      imageUrl = commonsImg.url;
      attribution = commonsImg.attribution;
      mediaSource = 'Wikimedia Commons Archive';
    }
  }

  return cacheAndReturn({
    mediaType: 'image',
    mediaTier: 4,
    mediaSource,
    mediaUrl: imageUrl,
    attribution,
    caption: title,
  });
}
