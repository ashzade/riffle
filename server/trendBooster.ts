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

/** Max multiplier applied to a trend-matching card (clamped to [1.0, 1.5]). */
export function getTrendBoostMaxMultiplier(): number {
  const raw = Number(process.env.TREND_BOOST_MAX_MULTIPLIER);
  if (Number.isFinite(raw)) return Math.max(1, Math.min(1.5, raw));
  return 1.2;
}

/** Max number of cards boosted per feed batch (default 2, clamped to [0, 5]). */
export function getTrendBoostMaxSlots(): number {
  const raw = Number(process.env.TREND_BOOST_MAX_SLOTS);
  if (Number.isFinite(raw)) return Math.max(0, Math.min(5, Math.round(raw)));
  return 2;
}

export function isEligibleTrendArticle(article: string): boolean {
  const trimmed = (article || '').trim();
  if (!trimmed) return false;
  if (META_PREFIX_RE.test(trimmed)) return false;
  if (/^\d+$/.test(trimmed)) return false;
  return true;
}

function tokenizeTrendText(text: string): string[] {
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

/** Pure builder turning raw Topviews articles into a compact TrendSnapshot. */
export function buildTrendSnapshot(
  articles: TopviewsArticle[],
  date: string,
  fetchedAt = Date.now(),
  maxArticles = 150
): TrendSnapshot {
  const eligible = articles
    .filter((a) => isEligibleTrendArticle(a.article) && a.views > 0)
    .slice(0, maxArticles);

  const maxLog = eligible.length > 0 ? Math.log10(eligible[0].views + 1) : 1;
  const minLog = eligible.length > 0 ? Math.log10(eligible[eligible.length - 1].views + 1) : 0;
  const span = Math.max(0.001, maxLog - minLog);

  const titles = new Set<string>();
  const tokenWeights = new Map<string, number>();
  const topArticles: Array<{ title: string; key: string; weight: number }> = [];

  for (const item of eligible) {
    const readable = item.article.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
    const key = normalizeTopicKey(readable);
    if (!key) continue;

    const rawLog = Math.log10(item.views + 1);
    const weight = Math.max(0.15, Math.min(1, (rawLog - minLog) / span));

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
 * Fetches yesterday's UTC Wikimedia Topviews (falling back once to the day
 * before yesterday on 404 before UTC publication completes). Never throws.
 */
export async function refreshWikimediaTrends(now = Date.now()): Promise<TrendSnapshot | null> {
  if (inflightRefresh) return inflightRefresh;

  inflightRefresh = (async () => {
    try {
      const candidateDays = [now - 24 * 60 * 60 * 1000, now - 48 * 60 * 60 * 1000];
      for (const ts of candidateDays) {
        const { yyyy, mm, dd, iso } = formatUtcDateParts(ts);
        const url = `${TOPVIEWS_BASE}/${yyyy}/${mm}/${dd}`;
        const res = await fetch(url, {
          headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (res.status === 404) continue;
        if (!res.ok) {
          console.warn(`[Trends] Wikimedia Topviews fetch failed (${iso}): HTTP ${res.status}`);
          return cachedSnapshot;
        }
        const data = (await res.json()) as {
          items?: Array<{ articles?: TopviewsArticle[] }>;
        };
        const articles = data?.items?.[0]?.articles;
        if (!Array.isArray(articles) || articles.length === 0) return cachedSnapshot;

        cachedSnapshot = buildTrendSnapshot(articles, iso, now);
        console.log(
          `[Trends] Loaded ${cachedSnapshot.titles.size} Wikimedia Topviews topics for ${iso} (${cachedSnapshot.tokenWeights.size} theme tokens)`
        );
        return cachedSnapshot;
      }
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
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}
