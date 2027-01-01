/**
 * Multi-source trend aggregator & base+bonus scorer for Riffle's unified
 * internal ranking engine (0–100 scale, never exposed in UI).
 *
 * Scoring contract:
 *   T_topic = clamp01(trendBaseWeight * T_base + min(trendBonusCap, sum(bonuses)))
 *   - Default: T_base = per-catalog Wikipedia Pageviews (0.60 volume percentile
 *     + 0.40 7d-vs-30d log spike), weighted at 0.75 of the trend scale.
 *   - Brand-new / unfetched topics default neutrally to T_base = 0.50.
 *   - All other sources are strictly capped additive bonuses (max +0.25 total)
 *     so offline/optional collectors simply add 0 with zero denominator distortion.
 *
 * Safety & reliability:
 *   - Hardcoded allowlisted HTTPS origins (Reddit optional URL validated https-only).
 *   - Descriptive Wikimedia User-Agent, bounded timeouts, fail-open disk caches.
 *   - Hot feed path is 100% synchronous via getCachedTrendAggregatorSnapshot().
 */

import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './paths.js';
import { WIKIMEDIA_USER_AGENT, fetchWikimedia } from './wikimediaShared.js';
import { normalizeTopicKey } from './textUtils.js';
import {
  computeTrendBoost,
  getCachedTrendSnapshot,
  isEligibleTrendArticle,
  tokenizeTrendText,
  type TrendCardLike,
  type TrendSnapshot,
} from './trendBooster.js';
import {
  computeLiveBoost,
  getCachedLiveSnapshot,
  type LiveEditSnapshot,
} from './liveEditBooster.js';
import { getFeedConfig } from '../src/config/feedConfig.js';

const CACHE_FILE = path.resolve(DATA_DIR, 'trendAggregator.json');
const FETCH_TIMEOUT_MS = 8_000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const PAGEVIEW_TTL_MS = DAY_MS;
export const FEATURED_TTL_MS = DAY_MS;
export const HN_TTL_MS = 3 * 60 * 60 * 1000;
export const GOOGLE_TRENDS_TTL_MS = 6 * 60 * 60 * 1000;
export const REDDIT_TTL_MS = 6 * 60 * 60 * 1000;
export const MAX_PAGEVIEW_TITLES = 1500;
const PAGEVIEW_PROGRESS_BATCH = 25;

// Capped per-source additive bonuses (combined bonus strictly capped by rankTrendBonusCap = 0.25)
export const BONUS_CAPS = {
  topviews: 0.12,
  featured: 0.12,
  hackerNews: 0.08,
  liveEdits: 0.06,
  seasonal: 0.05,
  googleTrends: 0.05,
  redditTil: 0.06,
} as const;

export const NEUTRAL_BASE_TREND = 0.5;

const SPORTS_OR_NOISE_RE =
  /\b(nfl|nba|mlb|nhl|fifa|uefa|premier league|touchdown|quarterback|box office|kardashian|concert tour|album release|billboard hot|playoffs|standings|odds|betting|weather forecast|lottery)\b/i;

export interface RawPageviewStats {
  title: string;
  mean30d: number;
  mean7d: number;
}

export interface NormalizedPageviewEntry {
  key: string;
  title: string;
  mean30d: number;
  mean7d: number;
  volumePercentile: number;
  spikeNorm: number;
  baseScore: number;
}

export interface WeightedTitleSnapshot {
  fetchedAt: number;
  /** Exact normalized Wikipedia title -> normalized strength in (0, 1]. */
  titleWeights: Map<string, number>;
  /** Theme token -> max normalized strength in (0, 1]. */
  tokenWeights: Map<string, number>;
}

export interface TrendAggregatorSnapshot {
  pageviews: Map<string, NormalizedPageviewEntry>;
  pageviewsFetchedAt: number;
  featured: WeightedTitleSnapshot | null;
  hackerNews: WeightedTitleSnapshot | null;
  googleTrends: WeightedTitleSnapshot | null;
  redditTil: WeightedTitleSnapshot | null;
  seasonal: WeightedTitleSnapshot;
}

export interface UnifiedTrendBreakdown {
  /** Normalized per-catalog Wikipedia pageviews score in [0, 1] (0.50 when unfetched). */
  tBase: number;
  /** Uncapped sum of matched event/breakout bonuses. */
  rawBonusSum: number;
  /** Capped additive bonus in [0, bonusCap]. */
  cappedBonus: number;
  /** Final composite trend score in [0, 1]. */
  trendScore: number;
  /** Active source identifiers that contributed to this card. */
  matchedSources: string[];
  /** True when the card had an explicit per-catalog pageview record. */
  hasPageviewData: boolean;
}

interface SerializedSnapshot {
  pageviews: NormalizedPageviewEntry[];
  pageviewsFetchedAt: number;
  featured: { fetchedAt: number; titles: Array<[string, number]>; tokens: Array<[string, number]> } | null;
  hackerNews: { fetchedAt: number; titles: Array<[string, number]>; tokens: Array<[string, number]> } | null;
  googleTrends: { fetchedAt: number; titles: Array<[string, number]>; tokens: Array<[string, number]> } | null;
  redditTil: { fetchedAt: number; titles: Array<[string, number]>; tokens: Array<[string, number]> } | null;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function formatUtcCompact(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

function formatUtcSlashParts(ms: number): { yyyy: string; mm: string; dd: string } {
  const d = new Date(ms);
  return {
    yyyy: String(d.getUTCFullYear()),
    mm: String(d.getUTCMonth() + 1).padStart(2, '0'),
    dd: String(d.getUTCDate()).padStart(2, '0'),
  };
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function addTokens(
  tokenWeights: Map<string, number>,
  text: string,
  weight: number
): void {
  const core = (text || '').replace(/\([^)]*\)/g, ' ');
  for (const tok of new Set(tokenizeTrendText(core))) {
    const prev = tokenWeights.get(tok) ?? 0;
    if (weight > prev) tokenWeights.set(tok, weight);
  }
}

function extractWikipediaTitleFromUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (!/(^|\.)wikipedia\.org$/i.test(parsed.hostname)) return null;
    if (!parsed.pathname.startsWith('/wiki/')) return null;
    const raw = decodeURIComponent(parsed.pathname.slice(6)).replace(/_/g, ' ').trim();
    if (!raw || !isEligibleTrendArticle(raw)) return null;
    return raw;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Pure builders (100% offline unit-testable)
// ---------------------------------------------------------------------------

/**
 * Turns raw per-article 30d/7d Wikipedia pageview stats into a normalized
 * map where every topic receives:
 *   baseScore = 0.60 * volumePercentile + 0.40 * spikeNorm
 * Volume uses mid-rank percentiles across the fetched catalog so extreme
 * outliers cannot crush the rest of the archive into ~0.
 */
export function buildCatalogPageviewsMap(
  stats: RawPageviewStats[]
): Map<string, NormalizedPageviewEntry> {
  const map = new Map<string, NormalizedPageviewEntry>();
  const valid = stats.filter(
    (s) => s.title && Number.isFinite(s.mean30d) && Number.isFinite(s.mean7d) && s.mean30d >= 0 && s.mean7d >= 0
  );
  if (valid.length === 0) return map;

  const sortedByVol = [...valid].sort((a, b) => a.mean30d - b.mean30d);
  const rankByKey = new Map<string, number>();
  sortedByVol.forEach((item, idx) => {
    const key = normalizeTopicKey(item.title);
    if (key) {
      const pct = valid.length === 1 ? 0.5 : idx / (valid.length - 1);
      rankByKey.set(key, pct);
    }
  });

  for (const item of valid) {
    const key = normalizeTopicKey(item.title);
    if (!key) continue;
    const volumePercentile = rankByKey.get(key) ?? 0.5;
    // Spike ratio: log2(mean7d / mean30d) mapped so 1.0x -> 0.35, 2.0x -> 0.70, >=4x -> 1.0
    const ratio = (item.mean7d + 1) / (item.mean30d + 1);
    const logSpike = Math.log2(Math.max(0.25, ratio));
    const spikeNorm = clamp01((logSpike + 1) / 3);
    const baseScore = clamp01(0.6 * volumePercentile + 0.4 * spikeNorm);
    map.set(key, {
      key,
      title: item.title,
      mean30d: item.mean30d,
      mean7d: item.mean7d,
      volumePercentile,
      spikeNorm,
      baseScore,
    });
  }
  return map;
}

export interface FeaturedFeedPayload {
  tfa?: { title?: string; normalizedtitle?: string; titles?: { normalized?: string } };
  news?: Array<{ links?: Array<{ title?: string; normalizedtitle?: string; titles?: { normalized?: string } }> }>;
  onthisday?: Array<{
    text?: string;
    pages?: Array<{ title?: string; normalizedtitle?: string; titles?: { normalized?: string } }>;
  }>;
}

function readPageTitle(page?: {
  title?: string;
  normalizedtitle?: string;
  titles?: { normalized?: string };
}): string | null {
  const raw = page?.normalizedtitle || page?.titles?.normalized || page?.title;
  if (!raw) return null;
  const clean = raw.replace(/_/g, ' ').trim();
  if (!clean || !isEligibleTrendArticle(clean)) return null;
  return clean;
}

export function buildFeaturedSnapshot(
  payload: FeaturedFeedPayload | null | undefined,
  fetchedAt = Date.now()
): WeightedTitleSnapshot | null {
  if (!payload || typeof payload !== 'object') return null;
  const titleWeights = new Map<string, number>();
  const tokenWeights = new Map<string, number>();

  const setTitle = (title: string | null, w: number) => {
    if (!title) return;
    const key = normalizeTopicKey(title);
    if (!key) return;
    const prev = titleWeights.get(key) ?? 0;
    if (w > prev) titleWeights.set(key, w);
    addTokens(tokenWeights, title, w * 0.7);
  };

  setTitle(readPageTitle(payload.tfa), 1.0);
  for (const item of payload.news ?? []) {
    for (const link of item.links ?? []) {
      setTitle(readPageTitle(link), 0.92);
    }
  }
  for (const otd of payload.onthisday ?? []) {
    if (otd.text) addTokens(tokenWeights, otd.text, 0.45);
    for (const page of otd.pages ?? []) {
      setTitle(readPageTitle(page), 0.78);
    }
  }

  return titleWeights.size > 0 || tokenWeights.size > 0
    ? { fetchedAt, titleWeights, tokenWeights }
    : null;
}

export interface HackerNewsItem {
  title?: string;
  url?: string;
  score?: number;
  type?: string;
}

export function buildHackerNewsSnapshot(
  items: HackerNewsItem[],
  fetchedAt = Date.now()
): WeightedTitleSnapshot | null {
  const titleWeights = new Map<string, number>();
  const tokenWeights = new Map<string, number>();

  for (const item of items) {
    if (!item || (item.type && item.type !== 'story')) continue;
    const score = typeof item.score === 'number' && Number.isFinite(item.score) ? item.score : 0;
    if (score < 25) continue;
    // log10(score) scaled cleanly: 25pts -> ~0.35, 100pts -> ~0.62, 500+ -> 1.0
    const weight = clamp01((Math.log10(score) - 0.8) / 1.9);
    const wikiTitle = extractWikipediaTitleFromUrl(item.url);
    if (wikiTitle) {
      const key = normalizeTopicKey(wikiTitle);
      if (key && weight > (titleWeights.get(key) ?? 0)) titleWeights.set(key, weight);
      addTokens(tokenWeights, wikiTitle, weight * 0.85);
    }
    if (item.title && !SPORTS_OR_NOISE_RE.test(item.title)) {
      addTokens(tokenWeights, item.title, weight * 0.65);
    }
  }

  return titleWeights.size > 0 || tokenWeights.size > 0
    ? { fetchedAt, titleWeights, tokenWeights }
    : null;
}

export function parseGoogleTrendsRss(xml: string): string[] {
  if (!xml || typeof xml !== 'string') return [];
  const items: string[] = [];
  const itemMatches = xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi);
  for (const match of itemMatches) {
    const titleMatch = match[1].match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    if (!titleMatch) continue;
    const title = decodeXmlEntities(titleMatch[1]).trim();
    if (!title || SPORTS_OR_NOISE_RE.test(title)) continue;
    items.push(title);
  }
  return items;
}

export function buildGoogleTrendsSnapshot(
  terms: string[],
  fetchedAt = Date.now()
): WeightedTitleSnapshot | null {
  const titleWeights = new Map<string, number>();
  const tokenWeights = new Map<string, number>();
  const filtered = terms.filter((t) => t && !SPORTS_OR_NOISE_RE.test(t)).slice(0, 50);
  filtered.forEach((term, idx) => {
    const weight = clamp01(1 - idx / Math.max(1, filtered.length) * 0.7);
    const key = normalizeTopicKey(term);
    if (key && weight > (titleWeights.get(key) ?? 0)) titleWeights.set(key, weight);
    addTokens(tokenWeights, term, weight * 0.6);
  });
  return titleWeights.size > 0 || tokenWeights.size > 0
    ? { fetchedAt, titleWeights, tokenWeights }
    : null;
}

export interface RedditTilPost {
  title?: string;
  url?: string;
  score?: number;
}

export function buildRedditTilSnapshot(
  posts: RedditTilPost[],
  fetchedAt = Date.now()
): WeightedTitleSnapshot | null {
  const titleWeights = new Map<string, number>();
  const tokenWeights = new Map<string, number>();

  for (const post of posts) {
    if (!post?.title || SPORTS_OR_NOISE_RE.test(post.title)) continue;
    const score = typeof post.score === 'number' && Number.isFinite(post.score) ? post.score : 50;
    const weight = clamp01((Math.log10(Math.max(10, score)) - 1) / 3);
    const wikiTitle = extractWikipediaTitleFromUrl(post.url);
    if (wikiTitle) {
      const key = normalizeTopicKey(wikiTitle);
      if (key && weight > (titleWeights.get(key) ?? 0)) titleWeights.set(key, weight);
      addTokens(tokenWeights, wikiTitle, weight * 0.85);
    }
    const stripped = post.title.replace(/^\s*TIL\s*(that|:|-)?\s*/i, '');
    addTokens(tokenWeights, stripped, weight * 0.7);
  }

  return titleWeights.size > 0 || tokenWeights.size > 0
    ? { fetchedAt, titleWeights, tokenWeights }
    : null;
}

/**
 * Curated astronomical, historical & cultural seasonal windows (14-day lookahead).
 * Zero network cost; predictable evergreen resonance across CELESTIAL_ODDITIES,
 * HISTORICAL_MYSTERY, CULTURAL_LORE, and LOST_INGENUITY.
 */
interface SeasonalEntry {
  month: number; // 1-12
  day: number; // 1-31
  windowDays: number;
  tokens: string[];
  titles?: string[];
}

const SEASONAL_CALENDAR: SeasonalEntry[] = [
  { month: 1, day: 3, windowDays: 5, tokens: ['quadrantid', 'meteor', 'asteroid', 'comet'] },
  { month: 3, day: 20, windowDays: 7, tokens: ['equinox', 'stonehenge', 'solstice', 'ancient', 'astronomy'] },
  { month: 4, day: 15, windowDays: 7, tokens: ['titanic', 'maritime', 'shipwreck', 'iceberg'], titles: ['Titanic'] },
  { month: 4, day: 22, windowDays: 5, tokens: ['lyrids', 'meteor', 'comet'] },
  { month: 5, day: 6, windowDays: 5, tokens: ['halley', 'comet', 'meteor'] },
  { month: 6, day: 21, windowDays: 7, tokens: ['solstice', 'stonehenge', 'megalith', 'solar'] },
  { month: 6, day: 30, windowDays: 6, tokens: ['tunguska', 'asteroid', 'impact', 'meteorite'], titles: ['Tunguska event'] },
  { month: 7, day: 20, windowDays: 7, tokens: ['apollo', 'moon', 'lunar', 'spacecraft'] },
  { month: 8, day: 12, windowDays: 7, tokens: ['perseid', 'meteor', 'comet', 'aurora'] },
  { month: 9, day: 22, windowDays: 7, tokens: ['equinox', 'harvest', 'folklore', 'ancient'] },
  { month: 10, day: 31, windowDays: 10, tokens: ['folklore', 'ghost', 'curse', 'superstition', 'urban', 'legend'] },
  { month: 11, day: 17, windowDays: 6, tokens: ['leonid', 'meteor', 'comet', 'celestial'] },
  { month: 12, day: 14, windowDays: 7, tokens: ['geminid', 'meteor', 'asteroid', 'solar'] },
  { month: 12, day: 21, windowDays: 8, tokens: ['solstice', 'winter', 'folklore', 'astronomy', 'ancient', 'mythology'] },
];

export function buildSeasonalSnapshot(now = Date.now()): WeightedTitleSnapshot {
  const titleWeights = new Map<string, number>();
  const tokenWeights = new Map<string, number>();
  const today = new Date(now);
  const year = today.getUTCFullYear();

  for (const entry of SEASONAL_CALENDAR) {
    const candidates = [
      Date.UTC(year - 1, entry.month - 1, entry.day),
      Date.UTC(year, entry.month - 1, entry.day),
      Date.UTC(year + 1, entry.month - 1, entry.day),
    ];
    let minDiffDays = Infinity;
    for (const ts of candidates) {
      const diff = Math.abs(now - ts) / DAY_MS;
      if (diff < minDiffDays) minDiffDays = diff;
    }
    if (minDiffDays > entry.windowDays) continue;
    const strength = clamp01(1 - minDiffDays / (entry.windowDays + 1));
    for (const tok of entry.tokens) {
      if (strength > (tokenWeights.get(tok) ?? 0)) tokenWeights.set(tok, strength);
    }
    for (const title of entry.titles ?? []) {
      const key = normalizeTopicKey(title);
      if (key && strength > (titleWeights.get(key) ?? 0)) titleWeights.set(key, strength);
    }
  }
  return { fetchedAt: now, titleWeights, tokenWeights };
}

// ---------------------------------------------------------------------------
// Matching helper for weighted title/token snapshots
// ---------------------------------------------------------------------------

function matchWeightedSnapshot(
  card: TrendCardLike,
  snapshot: WeightedTitleSnapshot | null
): number {
  if (!snapshot) return 0;
  const titleKey = normalizeTopicKey(card.title);
  if (titleKey && snapshot.titleWeights.has(titleKey)) {
    return snapshot.titleWeights.get(titleKey) ?? 0;
  }
  for (const rel of card.relatedTopics ?? []) {
    const relKey = normalizeTopicKey(rel);
    if (relKey && snapshot.titleWeights.has(relKey)) {
      return (snapshot.titleWeights.get(relKey) ?? 0) * 0.85;
    }
  }
  const themeParts = [
    card.title,
    ...(card.metadata?.categories ?? []),
    card.metadata?.parentCategory ?? '',
  ];
  const cardTokens = [...new Set(tokenizeTrendText(themeParts.join(' ')))];
  const hits = cardTokens
    .filter((tok) => snapshot.tokenWeights.has(tok))
    .sort((a, b) => (snapshot.tokenWeights.get(b) ?? 0) - (snapshot.tokenWeights.get(a) ?? 0));
  if (hits.length >= 2) {
    const avg = ((snapshot.tokenWeights.get(hits[0]) ?? 0) + (snapshot.tokenWeights.get(hits[1]) ?? 0)) / 2;
    return clamp01(avg * 0.7);
  }
  return 0;
}

/**
 * Computes the unified Base + Capped-Bonus trend score for one card:
 *   T_topic = clamp01(trendBaseWeight * T_base + min(trendBonusCap, sum(bonuses)))
 *
 * Strictly synchronous and zero-I/O on the hot feed path.
 */
export function computeUnifiedTrendScore(
  card: TrendCardLike,
  agg: TrendAggregatorSnapshot | null,
  opts?: {
    topviews?: TrendSnapshot | null;
    liveEdits?: LiveEditSnapshot | null;
    trendBaseWeight?: number;
    trendBonusCap?: number;
    now?: number;
  }
): UnifiedTrendBreakdown {
  const cfg = getFeedConfig();
  const baseWeight = opts?.trendBaseWeight ?? cfg.rankTrendBaseWeight;
  const bonusCap = opts?.trendBonusCap ?? cfg.rankTrendBonusCap;
  const now = opts?.now ?? Date.now();

  const titleKey = normalizeTopicKey(card.title);
  const pv = agg?.pageviews.get(titleKey);
  const hasPageviewData = Boolean(pv);
  const tBase = pv ? pv.baseScore : NEUTRAL_BASE_TREND;

  const matchedSources: string[] = [];
  if (hasPageviewData) matchedSources.push('wiki_pageviews');

  let rawBonusSum = 0;

  // 1. Wikimedia Topviews 8-day spike (existing module)
  const topviews = opts?.topviews !== undefined ? opts.topviews : cfg.flags.wikimediaTrendBoost ? getCachedTrendSnapshot(now) : null;
  if (topviews) {
    const tv = computeTrendBoost(card, topviews, 2.0); // map [1..2] -> [0..1] strength
    if (tv.matched && tv.multiplier > 1) {
      rawBonusSum += clamp01(tv.multiplier - 1) * BONUS_CAPS.topviews;
      matchedSources.push('wiki_topviews');
    }
  }

  // 2. Wikimedia Featured Feed (tfa / news / onthisday)
  if (agg?.featured) {
    const fScore = matchWeightedSnapshot(card, agg.featured);
    if (fScore > 0) {
      rawBonusSum += fScore * BONUS_CAPS.featured;
      matchedSources.push('wiki_featured');
    }
  }

  // 3. Hacker News curiosity / Wikipedia-linked stories
  if (agg?.hackerNews) {
    const hnScore = matchWeightedSnapshot(card, agg.hackerNews);
    if (hnScore > 0) {
      rawBonusSum += hnScore * BONUS_CAPS.hackerNews;
      matchedSources.push('hacker_news');
    }
  }

  // 4. Wikimedia Live Edits (existing module + revert dampening)
  const live = opts?.liveEdits !== undefined ? opts.liveEdits : cfg.flags.wikimediaLiveBoost ? getCachedLiveSnapshot(now) : null;
  if (live) {
    const lv = computeLiveBoost(card, live, 2.0);
    if (lv.matched && lv.multiplier > 1) {
      rawBonusSum += clamp01(lv.multiplier - 1) * BONUS_CAPS.liveEdits;
      matchedSources.push('wiki_live_edits');
    }
  }

  // 5. Seasonal / astronomical calendar window
  const seasonal = agg?.seasonal ?? buildSeasonalSnapshot(now);
  const sScore = matchWeightedSnapshot(card, seasonal);
  if (sScore > 0) {
    rawBonusSum += sScore * BONUS_CAPS.seasonal;
    matchedSources.push('seasonal');
  }

  // 6. Google Trends RSS (strictly evergreen-filtered)
  if (agg?.googleTrends) {
    const gtScore = matchWeightedSnapshot(card, agg.googleTrends);
    if (gtScore > 0) {
      rawBonusSum += gtScore * BONUS_CAPS.googleTrends;
      matchedSources.push('google_trends');
    }
  }

  // 7. Reddit TIL optional adapter
  if (agg?.redditTil) {
    const rdScore = matchWeightedSnapshot(card, agg.redditTil);
    if (rdScore > 0) {
      rawBonusSum += rdScore * BONUS_CAPS.redditTil;
      matchedSources.push('reddit_til');
    }
  }

  const cappedBonus = Math.min(bonusCap, rawBonusSum);
  const trendScore = clamp01(baseWeight * tBase + cappedBonus);

  return {
    tBase,
    rawBonusSum,
    cappedBonus,
    trendScore,
    matchedSources,
    hasPageviewData,
  };
}

// ---------------------------------------------------------------------------
// State, disk persistence & scheduled background collectors
// ---------------------------------------------------------------------------

let activeSnapshot: TrendAggregatorSnapshot | null = null;
let refreshTimer: ReturnType<typeof setInterval> | null = null;
let inflightRefresh: Promise<TrendAggregatorSnapshot> | null = null;

function serializeWeighted(snap: WeightedTitleSnapshot | null) {
  if (!snap) return null;
  return {
    fetchedAt: snap.fetchedAt,
    titles: Array.from(snap.titleWeights.entries()),
    tokens: Array.from(snap.tokenWeights.entries()),
  };
}

function deserializeWeighted(
  raw: { fetchedAt: number; titles: Array<[string, number]>; tokens: Array<[string, number]> } | null | undefined
): WeightedTitleSnapshot | null {
  if (!raw || !Array.isArray(raw.titles) || !Array.isArray(raw.tokens)) return null;
  return {
    fetchedAt: raw.fetchedAt || 0,
    titleWeights: new Map(raw.titles),
    tokenWeights: new Map(raw.tokens),
  };
}

export function loadTrendAggregatorFromDisk(now = Date.now()): TrendAggregatorSnapshot {
  try {
    if (fs.existsSync(CACHE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8')) as SerializedSnapshot;
      const pvMap = new Map<string, NormalizedPageviewEntry>();
      for (const entry of raw.pageviews ?? []) {
        if (entry?.key) pvMap.set(entry.key, entry);
      }
      activeSnapshot = {
        pageviews: pvMap,
        pageviewsFetchedAt: raw.pageviewsFetchedAt || 0,
        featured: deserializeWeighted(raw.featured),
        hackerNews: deserializeWeighted(raw.hackerNews),
        googleTrends: deserializeWeighted(raw.googleTrends),
        redditTil: deserializeWeighted(raw.redditTil),
        seasonal: buildSeasonalSnapshot(now),
      };
      return activeSnapshot;
    }
  } catch {
    // Corrupt cache falls back cleanly to empty snapshot + seasonal
  }
  activeSnapshot = {
    pageviews: new Map(),
    pageviewsFetchedAt: 0,
    featured: null,
    hackerNews: null,
    googleTrends: null,
    redditTil: null,
    seasonal: buildSeasonalSnapshot(now),
  };
  return activeSnapshot;
}

async function persistSnapshot(snap: TrendAggregatorSnapshot): Promise<void> {
  if (process.env.NODE_TEST_CONTEXT) return;
  try {
    const payload: SerializedSnapshot = {
      pageviews: Array.from(snap.pageviews.values()),
      pageviewsFetchedAt: snap.pageviewsFetchedAt,
      featured: serializeWeighted(snap.featured),
      hackerNews: serializeWeighted(snap.hackerNews),
      googleTrends: serializeWeighted(snap.googleTrends),
      redditTil: serializeWeighted(snap.redditTil),
    };
    const tmp = `${CACHE_FILE}.tmp.${Date.now()}`;
    await fs.promises.writeFile(tmp, JSON.stringify(payload), 'utf-8');
    await fs.promises.rename(tmp, CACHE_FILE);
  } catch (err) {
    console.warn('[TrendAggregator] Cache write skipped:', (err as Error)?.message || err);
  }
}

export function getCachedTrendAggregatorSnapshot(now = Date.now()): TrendAggregatorSnapshot {
  if (!activeSnapshot) {
    return loadTrendAggregatorFromDisk(now);
  }
  // Keep seasonal window fresh across UTC midnight without disk I/O
  if (now - activeSnapshot.seasonal.fetchedAt > 6 * 60 * 60 * 1000) {
    activeSnapshot.seasonal = buildSeasonalSnapshot(now);
  }
  return activeSnapshot;
}

async function fetchFeaturedFeed(now: number): Promise<WeightedTitleSnapshot | null> {
  for (const offset of [0, 1]) {
    const { yyyy, mm, dd } = formatUtcSlashParts(now - offset * DAY_MS);
    try {
      const res = await fetchWikimedia(
        `https://en.wikipedia.org/api/rest_v1/feed/featured/${yyyy}/${mm}/${dd}`,
        { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } },
        { timeoutMs: FETCH_TIMEOUT_MS }
      );
      if (res.status === 404) continue;
      if (!res.ok) {
        console.warn(`[TrendAggregator] Featured feed HTTP ${res.status} for ${yyyy}/${mm}/${dd}`);
        return null;
      }
      const data = (await res.json()) as FeaturedFeedPayload;
      return buildFeaturedSnapshot(data, now);
    } catch (err) {
      console.warn('[TrendAggregator] Featured feed failed:', (err as Error)?.message || err);
      return null;
    }
  }
  console.warn('[TrendAggregator] Featured feed unavailable (404 for today and yesterday)');
  return null;
}

async function fetchHackerNewsFeed(now: number): Promise<WeightedTitleSnapshot | null> {
  try {
    const res = await fetch('https://hacker-news.firebaseio.com/v0/topstories.json', {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn(`[TrendAggregator] Hacker News topstories HTTP ${res.status}`);
      return null;
    }
    const ids = (await res.json()) as number[];
    if (!Array.isArray(ids)) return null;
    const topIds = ids.slice(0, 35);
    const items = await Promise.all(
      topIds.map(async (id): Promise<HackerNewsItem | null> => {
        try {
          const itemRes = await fetch(`https://hacker-news.firebaseio.com/v0/item/${id}.json`, {
            signal: AbortSignal.timeout(5_000),
          });
          if (!itemRes.ok) return null;
          return (await itemRes.json()) as HackerNewsItem;
        } catch {
          return null;
        }
      })
    );
    return buildHackerNewsSnapshot(items.filter((x): x is HackerNewsItem => x !== null), now);
  } catch (err) {
    console.warn('[TrendAggregator] Hacker News feed failed:', (err as Error)?.message || err);
    return null;
  }
}

async function fetchGoogleTrendsFeed(now: number): Promise<WeightedTitleSnapshot | null> {
  const geo = (process.env.GOOGLE_TRENDS_GEO || 'US').replace(/[^A-Z]/gi, '').slice(0, 2).toUpperCase() || 'US';
  try {
    const res = await fetch(`https://trends.google.com/trending/rss?geo=${geo}`, {
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn(`[TrendAggregator] Google Trends RSS HTTP ${res.status} (geo=${geo})`);
      return null;
    }
    const xml = await res.text();
    const terms = parseGoogleTrendsRss(xml);
    return buildGoogleTrendsSnapshot(terms, now);
  } catch (err) {
    console.warn('[TrendAggregator] Google Trends RSS failed:', (err as Error)?.message || err);
    return null;
  }
}

async function fetchRedditTilFeed(now: number): Promise<WeightedTitleSnapshot | null> {
  const enabled = process.env.REDDIT_TIL_ENABLED === 'true';
  const customUrl = process.env.REDDIT_TIL_FEED_URL;
  if (!enabled && !customUrl) return null;
  let targetUrl = 'https://www.reddit.com/r/todayilearned/top.json?t=day&limit=40&raw_json=1';
  if (customUrl) {
    try {
      const parsed = new URL(customUrl);
      if (parsed.protocol !== 'https:') return null;
      targetUrl = parsed.toString();
    } catch {
      console.warn('[TrendAggregator] Invalid REDDIT_TIL_FEED_URL; ignoring');
      return null;
    }
  }
  try {
    const res = await fetch(targetUrl, {
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn(`[TrendAggregator] Reddit TIL HTTP ${res.status} (fail-open)`);
      return null; // Fail-open cleanly (including HTTP 403)
    }
    const json = (await res.json()) as {
      data?: { children?: Array<{ data?: RedditTilPost }> };
    };
    const posts = (json?.data?.children ?? []).map((c) => c.data).filter((p): p is RedditTilPost => Boolean(p));
    return buildRedditTilSnapshot(posts, now);
  } catch (err) {
    console.warn('[TrendAggregator] Reddit TIL failed (fail-open):', (err as Error)?.message || err);
    return null;
  }
}

export async function fetchCatalogPageviews(
  titles: string[],
  now: number,
  opts?: {
    maxTitles?: number;
    progressBatchSize?: number;
    onProgress?: (partial: Map<string, NormalizedPageviewEntry>, fetchedCount: number, totalCount: number) => void;
    onRateLimited?: () => void;
    fetchImpl?: typeof fetchWikimedia;
  }
): Promise<Map<string, NormalizedPageviewEntry> | null> {
  const cap = Math.max(1, opts?.maxTitles ?? MAX_PAGEVIEW_TITLES);
  const progressEvery = Math.max(1, opts?.progressBatchSize ?? PAGEVIEW_PROGRESS_BATCH);
  const requester = opts?.fetchImpl ?? fetchWikimedia;

  const uniqueTitles = [...new Set(titles.map((t) => t.trim()).filter(Boolean))].slice(0, cap);
  if (uniqueTitles.length === 0) return null;

  const endStr = formatUtcCompact(now - DAY_MS);
  const startStr = formatUtcCompact(now - 31 * DAY_MS);
  const stats: RawPageviewStats[] = [];
  let rateLimited = 0;
  let failed = 0;
  let lastLoggedProgress = 0;

  // Pace requests gently through fetchWikimedia so Wikimedia REST does not 429
  // on deploy bursts; publish partial maps progressively so the live feed
  // gains pageview signal within seconds instead of waiting for the full run.
  for (let i = 0; i < uniqueTitles.length; i++) {
    const title = uniqueTitles[i];
    const slug = encodeURIComponent(title.replace(/\s+/g, '_'));
    const url = `https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user/${slug}/daily/${startStr}/${endStr}`;
    try {
      const res = await requester(
        url,
        { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } },
        { timeoutMs: FETCH_TIMEOUT_MS }
      );
      if (res.status === 429) {
        rateLimited += 1;
        opts?.onRateLimited?.();
        console.warn(
          `[TrendAggregator] Pageviews rate-limited (429) at ${i + 1}/${uniqueTitles.length} (kept ${stats.length} fetched)`
        );
        break;
      }
      if (!res.ok) {
        failed += 1;
        continue;
      }
      const data = (await res.json()) as { items?: Array<{ views?: number }> };
      const items = data?.items;
      if (!Array.isArray(items) || items.length === 0) {
        failed += 1;
        continue;
      }
      const views = items.map((x) => Math.max(0, Number(x.views) || 0));
      const mean30d = views.reduce((s, v) => s + v, 0) / views.length;
      const tail7 = views.slice(-7);
      const mean7d = tail7.reduce((s, v) => s + v, 0) / Math.max(1, tail7.length);
      stats.push({ title, mean30d, mean7d });

      if (stats.length - lastLoggedProgress >= progressEvery) {
        lastLoggedProgress = stats.length;
        const partial = buildCatalogPageviewsMap(stats);
        opts?.onProgress?.(partial, stats.length, uniqueTitles.length);
      }
    } catch {
      failed += 1;
    }
  }

  if (failed > 0 || rateLimited > 0 || stats.length === 0) {
    console.warn(
      `[TrendAggregator] Pageviews fetch summary: ok=${stats.length}/${uniqueTitles.length}, failed=${failed}, rateLimited=${rateLimited}`
    );
  }
  if (stats.length === 0) return null;
  const fullMap = buildCatalogPageviewsMap(stats);
  opts?.onProgress?.(fullMap, stats.length, uniqueTitles.length);
  return fullMap;
}

/**
 * Refreshes any stale trend collector without blocking the feed hot path.
 * Never throws; always keeps last-good snapshots on upstream errors.
 */
export async function refreshTrendAggregator(
  getCatalogTitles: () => string[],
  now = Date.now()
): Promise<TrendAggregatorSnapshot> {
  if (inflightRefresh) return inflightRefresh;

  inflightRefresh = (async () => {
    const snap = getCachedTrendAggregatorSnapshot(now);
    let dirty = false;

    const tasks: Array<Promise<void>> = [];

    if (!snap.featured || now - snap.featured.fetchedAt >= FEATURED_TTL_MS) {
      tasks.push(
        fetchFeaturedFeed(now).then((res) => {
          if (res) {
            snap.featured = res;
            dirty = true;
          }
        })
      );
    }
    if (!snap.hackerNews || now - snap.hackerNews.fetchedAt >= HN_TTL_MS) {
      tasks.push(
        fetchHackerNewsFeed(now).then((res) => {
          if (res) {
            snap.hackerNews = res;
            dirty = true;
          }
        })
      );
    }
    if (!snap.googleTrends || now - snap.googleTrends.fetchedAt >= GOOGLE_TRENDS_TTL_MS) {
      tasks.push(
        fetchGoogleTrendsFeed(now).then((res) => {
          if (res) {
            snap.googleTrends = res;
            dirty = true;
          }
        })
      );
    }
    if (!snap.redditTil || now - snap.redditTil.fetchedAt >= REDDIT_TTL_MS) {
      tasks.push(
        fetchRedditTilFeed(now).then((res) => {
          if (res) {
            snap.redditTil = res;
            dirty = true;
          }
        })
      );
    }
    if (snap.pageviews.size === 0 || now - snap.pageviewsFetchedAt >= PAGEVIEW_TTL_MS) {
      let pvRateLimited = false;
      tasks.push(
        fetchCatalogPageviews(getCatalogTitles(), now, {
          onRateLimited: () => {
            pvRateLimited = true;
          },
          onProgress: (partial, fetchedCount, totalCount) => {
            // Merge progressively into active snapshot so feed/ranked-catalog
            // pick up real pageview scores immediately instead of waiting for
            // the entire catalog sweep to finish.
            if (partial.size > 0) {
              snap.pageviews = partial;
              activeSnapshot = snap;
              dirty = true;
              if (fetchedCount === PAGEVIEW_PROGRESS_BATCH || fetchedCount % 100 === 0 || fetchedCount === totalCount) {
                console.log(`[TrendAggregator] Pageviews progress: ${fetchedCount}/${totalCount}`);
              }
            }
          },
        }).then((res) => {
          if (res && res.size > 0) {
            snap.pageviews = res;
            if (!pvRateLimited) {
              snap.pageviewsFetchedAt = now;
            }
            dirty = true;
          }
        })
      );
    }

    await Promise.allSettled(tasks);
    snap.seasonal = buildSeasonalSnapshot(now);
    activeSnapshot = snap;

    if (dirty) {
      await persistSnapshot(snap);
      console.log(
        `[TrendAggregator] Updated cache (pageviews=${snap.pageviews.size}, featured=${snap.featured ? snap.featured.titleWeights.size : 0}, hn=${snap.hackerNews ? snap.hackerNews.tokenWeights.size : 0}, gt=${snap.googleTrends ? snap.googleTrends.titleWeights.size : 0}, reddit=${snap.redditTil ? snap.redditTil.titleWeights.size : 0})`
      );
    }
    return snap;
  })().finally(() => {
    inflightRefresh = null;
  });

  return inflightRefresh;
}

/** Starts non-blocking background trend refresh loop (unref'd). */
export function startTrendAggregatorRefresh(getCatalogTitles: () => string[]): void {
  loadTrendAggregatorFromDisk();
  void refreshTrendAggregator(getCatalogTitles).catch(() => undefined);
  if (refreshTimer) return;
  const intervalHours = Math.max(1, Number(process.env.TREND_AGGREGATOR_INTERVAL_HOURS ?? 1));
  refreshTimer = setInterval(() => {
    void refreshTrendAggregator(getCatalogTitles).catch(() => undefined);
  }, intervalHours * 60 * 60 * 1000); // each source enforces its own TTL, so a daily tick only stales the 3–6h bonus signals
  refreshTimer.unref?.();
}

export function _setTrendAggregatorSnapshotForTesting(snap: TrendAggregatorSnapshot | null): void {
  activeSnapshot = snap;
}

export function _clearTrendAggregatorForTesting(): void {
  activeSnapshot = null;
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}
