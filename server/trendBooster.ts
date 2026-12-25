/**
 * Daily-cached Wikimedia Topviews theme booster (behind FF_WIKIMEDIA_TREND_BOOST).
 *
 * Fetches English Wikipedia's top daily articles once every 24h (zero API key,
 * non-blocking on the feed hot path), filters out meta/utility/digest pages,
 * and computes a small bounded multiplier ([1.0, maxBoost]) for evergreen
 * archive topics matching a trending title, related topic, or multi-token theme.
 */

import { WIKIMEDIA_USER_AGENT } from './wikimediaShared.js';
import { normalizeTopicKey } from './textUtils.js';

const TOPVIEWS_BASE = 'https://wikimedia.org/api/rest_v1/metrics/pageviews/top/en.wikipedia/all-access';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8_000;

const TREND_STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'for', 'and', 'or', 'to', 'by', 'with',
  'at', 'from', 'as', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'it', 'its', 'his', 'her', 'their', 'this', 'that', 'these', 'those',
  'into', 'over', 'after', 'before', 'about', 'against', 'between', 'during',
  'under', 'through', 'who', 'what', 'when', 'where', 'why', 'how', 'new',
  'united', 'states', 'american', 'world', 'history', 'list', 'deaths',
  'episode', 'season', 'series', 'film', 'movie', 'song', 'album', 'game',
  'day', 'year', 'time', 'first', 'last', 'one', 'two', 'three', 'category',
]);

const META_PREFIX_RE = /^(?:main_page|special:|wikipedia:|file:|portal:|help:|template:|category:|talk:|user:|module:|draft:|mediawiki:|timedtext:|list_of_|deaths_in_|\d{4}_in_)/i;

export interface TopviewsArticle {
  article: string;
  views: number;
  rank: number;
}

export interface TrendSnapshot {
  date: string;
  fetchedAt: number;
  /** Normalized exact titles of trending Wikipedia articles. */
  titles: Set<string>;
  /** Theme tokens mapped to normalized weight in (0, 1]. */
  tokenWeights: Map<string, number>;
  /** Optional readable title lookup for matched tokens. */
  topArticles: Array<{ title: string; key: string; weight: number }>;
}

export interface TrendCardLike {
  title: string;
  relatedTopics?: readonly string[];
  metadata?: {
    categories?: readonly string[];
    parentCategory?: string;
    narrativeGroup?: string;
  };
}

export interface TrendBoostResult {
  multiplier: number;
  matched: boolean;
  matchedTerm?: string;
}

let cachedSnapshot: TrendSnapshot | null = null;
let refreshTimer: ReturnType<typeof setInterval> | null = null;
let inflightRefresh: Promise<TrendSnapshot | null> | null = null;
const dailyCache = new Map<string, { articles: TopviewsArticle[]; fetchedAt: number }>();
const PRIOR_DAYS = 7;

/** Max multiplier applied to a trend-matching card (clamped to [1.0, 1.5]). */
export function getTrendBoostMaxMultiplier(): number {
  const raw = Number(process.env.TREND_BOOST_MAX_MULTIPLIER);
  if (Number.isFinite(raw)) return Math.max(1, Math.min(1.5, raw));
  return 1.2;
}

/** Max number of cards boosted per feed batch (default 4, clamped to [0, 5]). Shared by trend + live boosts. */
export function getTrendBoostMaxSlots(): number {
  const raw = Number(process.env.TREND_BOOST_MAX_SLOTS);
  if (Number.isFinite(raw)) return Math.max(0, Math.min(5, Math.round(raw)));
  return 4;
}

export function isEligibleTrendArticle(article: string): boolean {
  const trimmed = (article || '').trim();
  if (!trimmed) return false;
  if (META_PREFIX_RE.test(trimmed)) return false;
  if (/^\d+$/.test(trimmed)) return false;
  return true;
}

export function tokenizeTrendText(text: string): string[] {
  return (text || '')
    .toLowerCase()
    .replace(/^category:/i, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !TREND_STOPWORDS.has(w) && !/^\d+$/.test(w));
}

function formatUtcDateParts(ms: number): { yyyy: string; mm: string; dd: string; iso: string } {
  const d = new Date(ms);
  const yyyy = String(d.getUTCFullYear());
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return { yyyy, mm, dd, iso: `${yyyy}-${mm}-${dd}` };
}

function eligibleArticles(articles: TopviewsArticle[], maxArticles = 150): TopviewsArticle[] {
  return articles.filter((a) => isEligibleTrendArticle(a.article) && a.views > 0).slice(0, maxArticles);
}

function lowestViews(articles: TopviewsArticle[]): number | null {
  const eligible = eligibleArticles(articles);
  return eligible.length > 0 ? eligible[eligible.length - 1].views : null;
}

/**
 * Pure builder turning the latest Topviews day plus up to 7 prior days into a
 * TrendSnapshot. Weight derives from spike = latest / mean(prior 7 days),
 * trend = log2(max(spike, 1)). A title missing from a prior day uses that
 * day's lowest listed count; an entirely unavailable prior day (null) uses
 * the latest day's lowest listed count. With no prior days every title uses
 * the latest-day floor, so weights still track relative views.
 */
export function buildTrendSnapshotWithHistory(
  articles: TopviewsArticle[],
  priorDays: Array<TopviewsArticle[] | null>,
  date: string,
  fetchedAt = Date.now(),
  maxArticles = 150
): TrendSnapshot {
  const eligible = eligibleArticles(articles, maxArticles);
  const latestLowest = eligible.length > 0 ? eligible[eligible.length - 1].views : 1;
  const priorFloors = priorDays.map((d) => (d ? lowestViews(d) : null));
  const priorByKey = priorDays.map((d) => {
    const map = new Map<string, number>();
    if (!d) return map;
    for (const a of eligibleArticles(d)) {
      const key = normalizeTopicKey(a.article.replace(/_/g, ' '));
      if (key && !map.has(key)) map.set(key, a.views);
    }
    return map;
  });

  const titles = new Set<string>();
  const tokenWeights = new Map<string, number>();
  const topArticles: Array<{ title: string; key: string; weight: number }> = [];

  for (const item of eligible) {
    const readable = item.article.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
    const key = normalizeTopicKey(readable);
    if (!key) continue;

    const priorValues = priorDays.map((_, i) =>
      priorByKey[i].has(key)
        ? (priorByKey[i].get(key) as number)
        : (priorFloors[i] ?? latestLowest)
    );
    const baseline = priorValues.length > 0 ? priorValues.reduce((s, v) => s + v, 0) / priorValues.length : latestLowest;
    const spike = item.views / Math.max(1, baseline);
    const trend = Math.log2(Math.max(spike, 1));
    const weight = Math.max(0.15, Math.min(1, trend / 2));

    titles.add(key);
    topArticles.push({ title: readable, key, weight });

    // Strip parenthetical disambiguators for theme token extraction so generic
    // qualifiers like "(film)" don't pollute token weights.
    const core = readable.replace(/\([^)]*\)/g, ' ');
    for (const tok of new Set(tokenizeTrendText(core))) {
      const prev = tokenWeights.get(tok) ?? 0;
      if (weight > prev) tokenWeights.set(tok, weight);
    }
  }

  return { date, fetchedAt, titles, tokenWeights, topArticles };
}

/** Single-day builder (no history): weights fall back to the latest-day floor. */
export function buildTrendSnapshot(
  articles: TopviewsArticle[],
  date: string,
  fetchedAt = Date.now(),
  maxArticles = 150
): TrendSnapshot {
  return buildTrendSnapshotWithHistory(articles, [], date, fetchedAt, maxArticles);
}

/**
 * Pure scorer returning a bounded multiplier in [1.0, maxBoost].
 * Requires either an exact title / related-topic match OR at least 2 distinct
 * non-stopword token matches against the trending themes so generic single
 * words never falsely lift unrelated decks.
 */
export function computeTrendBoost(
  card: TrendCardLike,
  snapshot: TrendSnapshot | null,
  maxBoost = getTrendBoostMaxMultiplier()
): TrendBoostResult {
  if (!snapshot || maxBoost <= 1 || snapshot.titles.size === 0) {
    return { multiplier: 1, matched: false };
  }

  const boostSpan = maxBoost - 1;
  const titleKey = normalizeTopicKey(card.title);
  if (titleKey && snapshot.titles.has(titleKey)) {
    return { multiplier: maxBoost, matched: true, matchedTerm: card.title };
  }

  for (const rel of card.relatedTopics ?? []) {
    const relKey = normalizeTopicKey(rel);
    if (relKey && snapshot.titles.has(relKey)) {
      return {
        multiplier: 1 + boostSpan * 0.85,
        matched: true,
        matchedTerm: rel,
      };
    }
  }

  const themeParts = [
    card.title,
    ...(card.metadata?.categories ?? []),
    card.metadata?.parentCategory ?? '',
  ];
  const cardTokens = [...new Set(tokenizeTrendText(themeParts.join(' ')))];
  const matchedTokens = cardTokens
    .filter((tok) => snapshot.tokenWeights.has(tok))
    .sort((a, b) => (snapshot.tokenWeights.get(b) ?? 0) - (snapshot.tokenWeights.get(a) ?? 0));

  if (matchedTokens.length >= 2) {
    const avgWeight =
      ((snapshot.tokenWeights.get(matchedTokens[0]) ?? 0) +
        (snapshot.tokenWeights.get(matchedTokens[1]) ?? 0)) /
      2;
    const strength = Math.max(0.25, Math.min(0.75, 0.25 + 0.5 * avgWeight));
    return {
      multiplier: 1 + boostSpan * strength,
      matched: true,
      matchedTerm: `${matchedTokens[0]} ${matchedTokens[1]}`,
    };
  }

  return { multiplier: 1, matched: false };
}

/** Synchronous, zero-I/O accessor for the hot /api/feed path. */
export function getCachedTrendSnapshot(now = Date.now()): TrendSnapshot | null {
  if (!cachedSnapshot) return null;
  if (now - cachedSnapshot.fetchedAt > CACHE_TTL_MS) return cachedSnapshot; // serve stale while daily job refreshes
  return cachedSnapshot;
}

/**
 * Fetches the latest published UTC day (falling back once to the day before
 * yesterday on 404) plus the previous 7 days, caching each day. Never throws;
 * on error returns the previous snapshot (keep-stale).
 */
export async function refreshWikimediaTrends(now = Date.now()): Promise<TrendSnapshot | null> {
  if (inflightRefresh) return inflightRefresh;

  const fetchDay = async (ts: number): Promise<{ iso: string; articles: TopviewsArticle[] | null } | 'error'> => {
    const { yyyy, mm, dd, iso } = formatUtcDateParts(ts);
    const cached = dailyCache.get(iso);
    if (cached && now - cached.fetchedAt <= CACHE_TTL_MS) return { iso, articles: cached.articles };
    const res = await fetch(`${TOPVIEWS_BASE}/${yyyy}/${mm}/${dd}`, {
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (res.status === 404) return { iso, articles: null };
    if (!res.ok) {
      console.warn(`[Trends] Wikimedia Topviews fetch failed (${iso}): HTTP ${res.status}`);
      return 'error';
    }
    const data = (await res.json()) as { items?: Array<{ articles?: TopviewsArticle[] }> };
    const articles = data?.items?.[0]?.articles;
    if (!Array.isArray(articles) || articles.length === 0) return { iso, articles: null };
    dailyCache.set(iso, { articles, fetchedAt: now });
    return { iso, articles };
  };

  inflightRefresh = (async () => {
    try {
      let latest: { iso: string; articles: TopviewsArticle[] | null } | 'error' | null = null;
      for (const offset of [1, 2]) {
        latest = await fetchDay(now - offset * 24 * 60 * 60 * 1000);
        if (latest !== 'error' && latest.articles) break;
        if (latest === 'error') return cachedSnapshot;
      }
      if (!latest || !latest.articles) return cachedSnapshot;

      const latestMs = Date.parse(`${latest.iso}T12:00:00Z`);
      const priorDays: Array<TopviewsArticle[] | null> = [];
      for (let offset = 1; offset <= PRIOR_DAYS; offset++) {
        const day = await fetchDay(latestMs - offset * 24 * 60 * 60 * 1000);
        if (day === 'error') return cachedSnapshot;
        priorDays.push(day.articles);
      }

      cachedSnapshot = buildTrendSnapshotWithHistory(latest.articles, priorDays, latest.iso, now);
      console.log(
        `[Trends] Loaded ${cachedSnapshot.titles.size} Wikimedia Topviews topics for ${latest.iso} (${cachedSnapshot.tokenWeights.size} theme tokens, 8-day spike)`
      );
      return cachedSnapshot;
    } catch (err) {
      console.warn('[Trends] Wikimedia Topviews refresh skipped:', (err as Error)?.message || err);
      return cachedSnapshot;
    } finally {
      inflightRefresh = null;
    }
  })();

  return inflightRefresh;
}

/** Starts a non-blocking initial fetch + 24h refresh timer (unref'd). */
export function startTrendRefresh(): void {
  refreshWikimediaTrends().catch(() => undefined);
  if (refreshTimer) return;
  refreshTimer = setInterval(() => {
    refreshWikimediaTrends().catch(() => undefined);
  }, CACHE_TTL_MS);
  refreshTimer.unref?.();
}

export function _setTrendSnapshotForTesting(snapshot: TrendSnapshot | null): void {
  cachedSnapshot = snapshot;
}

export function _clearTrendCacheForTesting(): void {
  cachedSnapshot = null;
  dailyCache.clear();
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}
