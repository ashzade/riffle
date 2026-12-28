import { FeedCard, TopicDirectoryItem } from '../types';
import { verbatimExcerpt, normalizeTopicKey } from '../utils/textCleaner';
import { applyTextOnlyFallback } from '../utils/mediaCadence';
import { nextDiscoveryTarget, DISCOVERY_TARGETS } from './curationSources';
import { modularizeTopicCards, boundHookText } from '../utils/sentenceChunk';
import { getDeckTakeaways, getDeckReadSeconds, MIN_FACT_CARDS, meetsMinFactCards } from '../utils/topicDeck';
import { transformCardToTopic, RiffleCard } from './feedService';
import { isMediaSuppressed, isReplacementUsable } from './mediaSuppression';
import { checkTopicsEligibility, applyEligibilityLabels } from './eligibilityService';
import {
  CURRENT_QUALITY_VERSION,
  extractParagraphsFromMediaWikiHtml,
  extractCandidatesFromText,
  runDeterministicPipeline,
  scoreTopicQuality,
  cleanSnippetText,
  isDisallowedContemporaryTopic,
  CandidateExtraction,
} from '../utils/snippetPipeline';
import { isGenericTopicTitle } from '../utils/genericTopicFilter';
import {
  isFictionalOrPopCultureTitle,
  isFictionalOrPopCultureTopic,
} from '../utils/fictionalTopicFilter';
import { isWikimediaUiArtifact, isWikimediaUiArtifactUrl } from '../utils/mediaIdentity';

/**
 * A distinct archival image harvested from a Wikipedia article's gallery
 * (docs/mixed-media.md §3.1), paired with a fact card.
 */
interface GalleryImage {
  url: string;
  attribution: string;
  caption?: string;
}

// MediaWiki interface artifacts that must never be displayed as fact media.
const GALLERY_FILENAME_BLOCKLIST =
  /(ambox|disambig|edit-|crystal_clear|icon|logo|flag|map of|commons-logo|wikipedia)/i;

const PERMISSIVE_IMAGE_LICENSE = /public domain|cc0|cc by/i;

/**
 * Harvests a page's image gallery via the MediaWiki Action API (routed through
 * the /api/wikimedia middleware), filtering out UI icons, logos, flags, and
 * non-permissively-licensed files. Returns [] on any failure so callers keep
 * the text-dominant behavior.
 */
async function fetchPageImages(title: string, excludeUrl?: string, limit = 10): Promise<GalleryImage[]> {
  try {
    const imagesUrl =
      `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(title)}` +
      `&prop=images&imlimit=${limit * 3}&format=json&formatversion=2&origin=*`;
    const res = await wikimediaFetch(imagesUrl);
    if (!res.ok) return [];
    const data = await res.json();

    const titles: string[] = (data?.query?.pages?.[0]?.images || [])
      .map((im: { title: string }) => im.title)
      .filter(
        (t: string) =>
          /^File:/i.test(t) &&
          !GALLERY_FILENAME_BLOCKLIST.test(t) &&
          !isWikimediaUiArtifact(t)
      )
      .slice(0, limit * 3);

    if (titles.length === 0) return [];

    const infoUrl =
      `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(titles.join('|'))}` +
      `&prop=imageinfo&iiurlwidth=960&iiprop=url|mime|size|extmetadata&format=json&formatversion=2&origin=*`;
    const infoRes = await wikimediaFetch(infoUrl);
    if (!infoRes.ok) return [];
    const infoData = await infoRes.json();

    const stripTags = (html: string) => html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

    const results: GalleryImage[] = [];
    for (const p of infoData?.query?.pages || []) {
      const ii = p.imageinfo?.[0];
      if (!ii) continue;
      if (ii.mime && !ii.mime.startsWith('image/')) continue;

      const license: string = ii.extmetadata?.LicenseShortName?.value || '';
      if (license && !PERMISSIVE_IMAGE_LICENSE.test(license)) continue;

      const url: string | undefined = ii.thumburl || ii.url;
      if (!url || url === excludeUrl || isMediaSuppressed(url) || isWikimediaUiArtifactUrl(url)) continue;

      const w = Number(ii.width) || 0;
      const h = Number(ii.height) || 0;
      if (w && h && (w < 800 || h < 600)) continue;

      const artist = stripTags(ii.extmetadata?.Artist?.value || '');
      const desc = stripTags(ii.extmetadata?.ImageDescription?.value || '');

      results.push({
        url,
        attribution: artist
          ? `${artist} · ${license || 'Public Domain'} · via Wikimedia Commons`
          : `Wikimedia Commons / ${license || 'Public Domain'}`,
        caption: desc.slice(0, 140) || undefined,
      });

      if (results.length >= limit) break;
    }
    return results;
  } catch {
    return [];
  }
}

/**
 * Pairs fact cards with distinct gallery images (docs/mixed-media.md §3.1)
 * from the topic's own article, skipping URLs already used so no two cards in
 * the row share media. Facts beyond the available authentic gallery become
 * text-dominant cards (Mode B).
 * Strictly never assigns unrelated images from other topics or categories.
 */
function assignFactMedia(
  factCards: FeedCard[],
  gallery: GalleryImage[],
  usedUrls: Set<string>
): FeedCard[] {
  let gi = 0;

  const assigned = factCards.map((fc) => {
    while (gi < gallery.length && usedUrls.has(gallery[gi].url)) gi++;
    const img = gi < gallery.length ? gallery[gi++] : undefined;

    if (!img) {
      return {
        ...fc,
        mediaUrl: undefined,
        videoUrl: undefined,
        youtubeVideoId: undefined,
        videoThumbnailUrl: undefined,
        mediaType: 'text_dominant' as const,
        mediaTier: undefined,
        mediaSource: undefined,
        mediaAttribution: undefined,
        mediaCaption: undefined,
      };
    }
    usedUrls.add(img.url);
    return {
      ...fc,
      mediaUrl: img.url,
      mediaType: 'image' as const,
      mediaTier: 4 as const,
      mediaSource: 'Wikimedia Commons',
      mediaAttribution: img.attribution,
      mediaCaption: img.caption,
    };
  });
  return applyTextOnlyFallback(assigned);
}

// Media on live topics is the Wikipedia page's own lead image/thumbnail. The
// REST summary API does not expose that file's license, so the attribution
// states exactly what is known — the image came via Wikipedia — instead of
// inventing an archive (NASA / Met / Smithsonian) that did not provide it.
function getPublicDomainAttribution(_title: string, _category: string): string {
  return 'Via Wikipedia';
}

// Contemporary-celebrity filtering delegated to shared isDisallowedContemporaryTopic in snippetPipeline.ts

/**
 * Routes a Wikimedia/Wikidata request through the Riffle middleware
 * (server.ts) so the browser never contacts Wikipedia directly and every
 * outbound call carries the policy-required User-Agent.
 *
 * Falls back to a direct fetch if the middleware is unreachable (e.g. the app
 * is served by a static host without the API layer) so discovery still works.
 */
const WIKIMEDIA_FETCH_TIMEOUT_MS = 8000;

/**
 * fetch with a hard timeout. Without this, a stalled Wikipedia call (proxy or
 * direct) never resolves and hangs the whole discovery loop → the feed sits on
 * the loading screen forever. Callers all sit inside try/catch, so the
 * AbortError from a timeout is handled gracefully (the hop is skipped).
 */
function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { signal: controller.signal }).finally(() => clearTimeout(timer));
}

async function wikimediaFetch(endpoint: string): Promise<Response> {
  try {
    const proxyRes = await fetchWithTimeout(
      `/api/wikimedia?url=${encodeURIComponent(endpoint)}`,
      WIKIMEDIA_FETCH_TIMEOUT_MS
    );
    // A 502/403 from our own middleware means the proxy route isn't present or
    // rejected the host. A 200 whose body is the SPA's index.html means the
    // route is missing and the fallback caught the path — detect it via
    // content-type so we never parse HTML as JSON.
    const contentType = proxyRes.headers.get('content-type') || '';
    const looksLikeJson = contentType.includes('json') || contentType.includes('sparql');
    // A refusal from our own limiter, or a throttled Wikimedia answer relayed through the proxy.
    // Not "the route is missing": falling back to a direct call here would send the same burst at
    // Wikipedia from a second direction, which is the behaviour that got the IP throttled. The
    // refusal is what the caller sees; its parse fails, that hop is skipped and the pass steps back.
    if (proxyRes.status === 429 || proxyRes.status === 503) {
      console.warn(`[Wikimedia] Proxy refused ${new URL(endpoint).hostname} (HTTP ${proxyRes.status}).`);
      return proxyRes;
    }
    const proxyUnreachable = proxyRes.status === 502 || proxyRes.status === 403 || proxyRes.status === 404;
    if (!proxyUnreachable && looksLikeJson) {
      return proxyRes;
    }
    // Not a valid JSON/SPARQL proxy response — discard it and go direct.
    await proxyRes.body?.cancel().catch(() => {});
  } catch {
    // Middleware unreachable or timed out (network / no server) — use the direct path below.
  }
  return fetchWithTimeout(endpoint, WIKIMEDIA_FETCH_TIMEOUT_MS);
}

/**
 * Server-side media resolution response shape (mirrors ResolvedMedia in
 * server/mediaResolver.ts). The client never holds the YouTube API key; it
 * asks the server to run the same Creative-Commons / public-domain cascade.
 */
interface ResolvedMediaPayload {
  mediaType: 'video' | 'image' | 'text_dominant';
  mediaTier: 1 | 2 | 3 | 4;
  mediaSource: string;
  mediaUrl?: string;
  videoUrl?: string;
  videoThumbnailUrl?: string;
  youtubeVideoId?: string;
  youtubeStart?: number;
  attribution?: string;
  caption?: string;
}

const MEDIA_RESOLVE_TIMEOUT_MS = 5000;

/**
 * Asks the server media resolver for the best display media for a topic.
 * Returns null on any failure or timeout (offline / slow host) so callers
 * keep the default lead-image behavior instead of blocking the feed.
 */
async function resolveTopicMedia(
  title: string,
  category: string,
  fallbackImageUrl?: string,
  context?: string
): Promise<ResolvedMediaPayload | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), MEDIA_RESOLVE_TIMEOUT_MS);
  try {
    const res = await fetch('/api/media/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, category, fallbackImageUrl, context }),
      signal: controller.signal,
    });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('json')) return null;
    return (await res.json()) as ResolvedMediaPayload;
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Resolves display media for an already-built live topic and applies the
 * result to its hook card + top-level fields. Mutates and returns the topic.
 * Degrades to the existing lead-image when the resolver is unavailable.
 */
async function resolveTopicMediaInPlace(topic: TopicDirectoryItem): Promise<TopicDirectoryItem> {
  const card0 = topic.cards[0];
  if (!card0) return topic;

  const fallbackImg =
    (topic.leadImage && !isMediaSuppressed(topic.leadImage) ? topic.leadImage : undefined) ||
    (card0.mediaUrl && !isMediaSuppressed(card0.mediaUrl) ? card0.mediaUrl : undefined);

  const resolved = await resolveTopicMedia(topic.displayName, topic.category, fallbackImg, card0.extractText);
  if (!resolved || !isReplacementUsable(resolved, [])) return topic;

  card0.mediaType = resolved.mediaType;
  card0.mediaTier = resolved.mediaTier;
  card0.mediaSource = resolved.mediaSource;
  card0.videoUrl = resolved.videoUrl;
  card0.youtubeVideoId = resolved.youtubeVideoId;
  card0.youtubeStart = resolved.youtubeStart;
  card0.videoThumbnailUrl = resolved.videoThumbnailUrl || resolved.mediaUrl || fallbackImg;
  card0.mediaUrl = resolved.mediaUrl || resolved.videoThumbnailUrl || fallbackImg;
  if (resolved.attribution) card0.mediaAttribution = resolved.attribution;
  if (resolved.caption) card0.mediaCaption = resolved.caption;

  topic.leadImage = card0.mediaUrl || '';
  topic.leadAttribution = card0.mediaAttribution || topic.leadAttribution;
  topic.videoUrl = card0.videoUrl;
  topic.mediaType = card0.mediaType;
  topic.youtubeVideoId = card0.youtubeVideoId;
  topic.youtubeStart = card0.youtubeStart;
  return topic;
}

/**
 * Fetches full parsed article HTML via MediaWiki Action API (`action=parse`,
 * routed through `/api/wikimedia`) so live topics use the exact same
 * HTML-structured paragraph extraction as server harvesting.
 */
async function fetchArticleHtmlClient(title: string): Promise<{ html: string; sectionTitles: string[] }> {
  try {
    const parseUrl =
      `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(title)}` +
      `&redirects=1&prop=sections|text&format=json&origin=*`;
    const res = await wikimediaFetch(parseUrl);
    if (!res.ok) return { html: '', sectionTitles: [] };
    const data = await res.json();
    const html = data?.parse?.text?.['*'] || '';
    const sectionTitles: string[] = (data?.parse?.sections || [])
      .map((s: { line?: string }) => cleanSnippetText(s.line || ''))
      .filter(Boolean);
    return { html, sectionTitles };
  } catch {
    return { html: '', sectionTitles: [] };
  }
}

/**
 * Builds a fully-formed live TopicDirectoryItem from a page title and its
 * summary text using the shared `snippetPipeline` module (HTML-structured
 * paragraph extraction, structural gate, conservative opener, surprise
 * scoring, MMR diversity selection, and content-derived labels).
 */
async function buildLiveTopic(
  title: string,
  summaryText: string,
  imageUrl: string | undefined,
  sourceUrl: string,
  category: string
): Promise<TopicDirectoryItem | null> {
  const { html, sectionTitles } = await fetchArticleHtmlClient(title);

  // Pre-screen topic quality before media/gallery calls
  const topicQuality = scoreTopicQuality({
    title,
    extract: summaryText,
    sectionTitles,
  });
  if (!topicQuality.passed) return null;

  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const attribution = getPublicDomainAttribution(title, category);
  const cleanedSummary = cleanSnippetText(summaryText);
  if (!cleanedSummary || cleanedSummary.length < 50) return null;
  const hookSnippet = boundHookText(cleanedSummary);
  const safeImageUrl = imageUrl && !isMediaSuppressed(imageUrl) ? imageUrl : undefined;

  // Card 0: Topic Hook Overview
  const card0: FeedCard = {
    id: `live_${slug}_00`,
    topicId: `topic_${slug}`,
    topicSlug: slug,
    topicDisplayName: title,
    cardType: 'narrative',
    title: title,
    headlineHook: title,
    focusTag: (category.replace(/_/g, ' ') || 'NARRATIVE HOOK').toUpperCase(),
    extractText: hookSnippet,
    mediaUrl: safeImageUrl,
    mediaType: safeImageUrl ? 'image' : 'text_dominant',
    mediaAttribution: safeImageUrl ? attribution : undefined,
    sourceUrl: sourceUrl,
    citationsCount: Math.floor(Math.random() * 45) + 20,
    historicalRevisions: Math.floor(Math.random() * 2000) + 500,
    globalDailyReaders: Math.floor(Math.random() * 80000) + 20000,
    wikipediaClicks: Math.floor(Math.random() * 500) + 100,
    citationClicks: Math.floor(Math.random() * 300) + 50,
    dwellTimeSeconds: 1.7,
    attentionVelocity: Number((3.6 + Math.random() * 1.2).toFixed(2)),
    articleWordCount: 3200,
    internalLinksDegree: 42,
  };

  // Run shared structure-aware extraction + gate + scoring + MMR
  const htmlCandidates: CandidateExtraction[] = html
    ? extractParagraphsFromMediaWikiHtml(html, title, 'wikipedia_html')
    : [];
  const summaryCandidates: CandidateExtraction[] = extractCandidatesFromText(
    cleanedSummary,
    title,
    'Lead',
    'wikipedia_summary'
  );

  const pipeline = runDeterministicPipeline([...htmlCandidates, ...summaryCandidates], {
    articleTitle: title,
    leadSummary: hookSnippet,
    maxFacts: 8,
  });

  // Hard 5-fact floor without weak padding
  if (pipeline.selected.length < MIN_FACT_CARDS) return null;

  const factCards: FeedCard[] = pipeline.selected.map((item, idx) => ({
    id: `live_${slug}_fact_${idx + 1}`,
    topicId: `topic_${slug}`,
    topicSlug: slug,
    topicDisplayName: title,
    cardType: 'statement',
    title: `${title} — Finding ${idx + 1}`,
    focusTag: item.label,
    score: item.score,
    labelSource: item.labelSource,
    extractText: item.text,
    boldEmphasisPhrase: item.text.slice(0, Math.min(80, item.text.length)),
    sourceUrl: sourceUrl,
    citationsCount: card0.citationsCount,
    historicalRevisions: card0.historicalRevisions,
    globalDailyReaders: card0.globalDailyReaders,
    wikipediaClicks: card0.wikipediaClicks,
    citationClicks: card0.citationClicks,
    dwellTimeSeconds: 1.6,
    attentionVelocity: card0.attentionVelocity,
    articleWordCount: 3200,
    internalLinksDegree: 42,
  }));

  // Mixed media: pair each fact with a distinct archival image from the article's gallery.
  // Card 0 (the topic hook) should carry an image whenever the topic has one —
  // some summaries lack a lead thumbnail, and the first card must not render
  // text-only while the fact cards show gallery media. When the lead image is
  // absent, the hook takes the first available gallery image; text-only remains
  // the fallback only when the topic has no images at all.
  const gallery = await fetchPageImages(title, safeImageUrl);
  const usedUrls = new Set<string>([safeImageUrl].filter((u): u is string => Boolean(u)));

  if (!card0.mediaUrl && card0.mediaType === 'text_dominant') {
    const hookImg = gallery.find((g) => !usedUrls.has(g.url));
    if (hookImg) {
      card0.mediaUrl = hookImg.url;
      card0.mediaType = 'image';
      card0.mediaTier = 4;
      card0.mediaSource = 'Wikimedia Commons';
      card0.mediaAttribution = hookImg.attribution;
      card0.mediaCaption = hookImg.caption;
      usedUrls.add(hookImg.url);
    }
  }
  const factCardsWithMedia = assignFactMedia(factCards, gallery, usedUrls);

  const cards = modularizeTopicCards([card0, ...factCardsWithMedia]);
  const featuredQuote = verbatimExcerpt(summaryText, 100);

  return {
    id: `topic_${slug}`,
    slug,
    displayName: title,
    category: category.replace(/_/g, ' '),
    searchQueries: [title.toLowerCase()],
    articleWordCount: 3200,
    internalLinksDegree: 42,
    isBiography: category === 'BIOGRAPHICAL_INTRIGUE',
    rollingAttentionVelocity: card0.attentionVelocity,
    featuredQuote,
    takeaways: getDeckTakeaways({ cards, featuredQuote }),
    estimatedReadSeconds: getDeckReadSeconds({ cards, featuredQuote }),
    leadImage: card0.mediaUrl || '',
    leadAttribution: card0.mediaAttribution || (safeImageUrl ? attribution : ''),
    wikipediaSlug: title,
    qualityVersion: CURRENT_QUALITY_VERSION,
    cards,
  };
}

/**
 * Fetches a page's summary extract + thumbnail via the REST API. Returns
 * undefined fields when the lookup fails so callers can degrade gracefully.
 * `title` is the CANONICAL page title — the REST API follows redirects, so a
 * member like "Crane-bag" resolves to its target article ("Manannán mac
 * Lir"); callers must use the returned title for display, not the member name.
 */
async function fetchSummary(title: string): Promise<{ extract?: string; thumbnail?: string; title?: string }> {
  try {
    const summaryRes = await wikimediaFetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`);
    if (summaryRes.ok) {
      const summaryData = await summaryRes.json();
      return {
        extract: summaryData.extract,
        thumbnail: summaryData.thumbnail?.source,
        title: summaryData.title,
      };
    }
  } catch {
    // fallback
  }
  return {};
}

// Per-category buffered member titles and pagination cursors so repeated
// discovery fetches walk deeper into each Wikipedia category instead of
// re-reading the same first few alphabetical articles.
// GA: bound the number of tracked categories so a long session can't leak an
// unbounded map of per-category buffers.
const MAX_CATEGORY_QUEUES = 200;
const categoryMemberQueue = new Map<string, string[]>();
const categoryContinueTokens = new Map<string, string | null>();

/** Evict an arbitrary category entry when over the cap (oldest-first by Map order). */
function evictCategoryIfNeeded(): void {
  while (categoryMemberQueue.size >= MAX_CATEGORY_QUEUES) {
    const oldest = categoryMemberQueue.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    categoryMemberQueue.delete(oldest);
    categoryContinueTokens.delete(oldest);
  }
}

function isTopicSeen(title: string, seenKeys?: Set<string>, batchKeys?: Set<string>): boolean {
  const key = normalizeTopicKey(title);
  if (!key) return true;
  if (seenKeys?.has(key)) return true;
  if (batchKeys?.has(key)) return true;
  const slugKey = normalizeTopicKey(title.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
  if (seenKeys?.has(slugKey) || batchKeys?.has(slugKey)) return true;
  return false;
}

function markBatchKey(title: string, batchKeys: Set<string>): void {
  const key = normalizeTopicKey(title);
  if (key) batchKeys.add(key);
  const slugKey = normalizeTopicKey(title.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
  if (slugKey) batchKeys.add(slugKey);
}

export interface DiscoveryFetchOptions {
  /** Called immediately as each small resolved chunk (1-3 topics) becomes ready. */
  onBatch?: (topics: TopicDirectoryItem[]) => void;
  /** Target chunk size for incremental media resolution & delivery (default 2). */
  chunkSize?: number;
}

/**
 * Fetches fresh random historical/scientific topics from Wikipedia's random summary endpoint
 * to ensure the feed never feels static and progressively discovers new topics.
 * Retries in small parallel batches until `count` qualifying, unseen topics are collected
 * (or the trial budget is exhausted), resolving and emitting 1-3 topics at a time.
 */
export async function fetchRandomHistoricalTopics(
  count: number = 10,
  seenKeys?: Set<string>,
  options: DiscoveryFetchOptions = {}
): Promise<TopicDirectoryItem[]> {
  if (count <= 0) return [];
  const { onBatch, chunkSize = 2 } = options;
  const effectiveChunkSize = Math.max(1, Math.min(3, chunkSize));
  const discovered: TopicDirectoryItem[] = [];
  const pendingMediaChunk: TopicDirectoryItem[] = [];
  const batchKeys = new Set<string>();
  const maxAttempts = Math.max(count * 5, 25);
  const startedAt = Date.now();
  const DISCOVERY_TIME_BUDGET_MS = 14000;
  let attempts = 0;
  let emittedCount = 0;

  const flushChunk = async (force: boolean) => {
    const threshold = emittedCount === 0 ? 1 : effectiveChunkSize;
    if (!force && pendingMediaChunk.length < threshold) return;
    while (pendingMediaChunk.length > 0 && (force || pendingMediaChunk.length >= threshold)) {
      const sliceSize = emittedCount === 0
        ? Math.min(3, pendingMediaChunk.length)
        : Math.min(effectiveChunkSize, pendingMediaChunk.length);
      const chunk = pendingMediaChunk.splice(0, sliceSize);
      await Promise.all(chunk.map((t) => resolveTopicMediaInPlace(t)));
      emittedCount += chunk.length;
      onBatch?.(chunk);
    }
  };

  while (
    discovered.length < count &&
    attempts < maxAttempts &&
    Date.now() - startedAt < DISCOVERY_TIME_BUDGET_MS
  ) {
    const remainingNeeded = count - discovered.length;
    const trialCount = Math.min(Math.max(remainingNeeded + 2, 4), 6, maxAttempts - attempts);
    attempts += trialCount;

    // Collect lightweight random-summary candidates first, so the server
    // eligibility check (V1 audit, Decision 4) can vet them before the
    // expensive full-article build.
    const rawCandidates = await Promise.all(
      Array.from({ length: trialCount }, async () => {
        try {
          const res = await wikimediaFetch('https://en.wikipedia.org/api/rest_v1/page/random/summary');
          if (!res.ok) return null;
          const data = await res.json();

          // Qualification checks
          if (!data.title || !data.extract || data.extract.length < 120) return null;
          if (isGenericTopicTitle(data.title)) return null;
          if (isDisallowedContemporaryTopic(data.extract) || isDisallowedContemporaryTopic(data.title)) return null;
          if (isFictionalOrPopCultureTopic({ title: data.title, text: data.extract })) return null;
          if (isTopicSeen(data.title, seenKeys, batchKeys)) return null;

          const rawThumb = data.thumbnail?.source || data.originalimage?.source;
          const safeThumb = rawThumb && !isMediaSuppressed(rawThumb) ? rawThumb : undefined;
          const sourceUrl =
            data.content_urls?.desktop?.page ||
            `https://en.wikipedia.org/wiki/${encodeURIComponent(data.title)}`;
          return {
            title: data.title,
            extract: data.extract,
            safeThumb,
            sourceUrl,
            description: data.description || 'Historical Discovery',
          };
        } catch {
          return null;
        }
      })
    );

    const validCandidates = rawCandidates.filter((c): c is NonNullable<typeof c> => c !== null);
    // V1 audit (Decision 4) + vision gap F-03: client live discovery passes
    // through the same server safety gate + labeling as ingestion, and FAILS
    // CLOSED — when the gate cannot answer, no live topic is published. The
    // old fail-open path is precisely how ungated topics (including living-person
    // biographies) reached readers.
    const gate = await checkTopicsEligibility(
      validCandidates.map((c) => ({ title: c.title, text: c.extract }))
    );
    if (!gate.verified) {
      console.warn('[Discovery] Safety gate unavailable — skipping live top-up (fail closed).');
      break;
    }
    const eligMap = gate.outcomes;

    const batchResults = await Promise.all(
      validCandidates.map(async (c) => {
        const outcome = eligMap.get(normalizeTopicKey(c.title));
        if (!outcome || !outcome.ok) {
          console.warn(
            `[Discovery] Server gate rejected "${c.title}": ${(outcome?.reasons || ['no_verdict']).join(', ')}`
          );
          return null;
        }
        const topic = await buildLiveTopic(
          c.title,
          c.extract,
          c.safeThumb,
          c.sourceUrl,
          c.description
        );
        if (topic) applyEligibilityLabels(topic, outcome);
        return topic;
      })
    );

    for (const topic of batchResults) {
      if (!topic || discovered.length >= count) continue;
      if (isTopicSeen(topic.displayName, seenKeys, batchKeys)) continue;
      markBatchKey(topic.displayName, batchKeys);
      discovered.push(topic);
      pendingMediaChunk.push(topic);
    }

    await flushChunk(false);
  }

  await flushChunk(true);

  return discovered;
}

/**
 * Pulls the next batch of unseen page titles from a discovery category,
 * buffering 50 titles per MediaWiki request and tracking `cmcontinue` tokens
 * so repeated visits keep advancing deeper into the category.
 */
async function refillCategoryQueue(category: string): Promise<string[]> {
  const existingQueue = categoryMemberQueue.get(category);
  if (existingQueue && existingQueue.length > 0) return existingQueue;

  const continueToken = categoryContinueTokens.get(category);
  if (continueToken === null) {
    // Category completely walked
    return [];
  }

  const membersUrl =
    `https://en.wikipedia.org/w/api.php?action=query&list=categorymembers` +
    `&cmtitle=${encodeURIComponent(category)}` +
    `&cmlimit=50&cmtype=page&format=json&formatversion=2&origin=*` +
    (continueToken ? `&cmcontinue=${encodeURIComponent(continueToken)}` : '');

  const res = await wikimediaFetch(membersUrl);
  if (!res.ok) return [];
  const data = await res.json();
  const members: Array<{ title?: string }> = data?.query?.categorymembers || [];
  const nextContinue: string | null = data?.continue?.cmcontinue || null;
  evictCategoryIfNeeded();
  categoryContinueTokens.set(category, nextContinue);

  const titles = members
    .map((m) => m.title)
    .filter((t): t is string => Boolean(t))
    .filter((title) => !/(^List of|_\(disambiguation\)$|_\(disambiguation\)\b)/.test(title))
    .filter((title) => !isGenericTopicTitle(title))
    .filter((title) => !isDisallowedContemporaryTopic(title))
    .filter((title) => !isFictionalOrPopCultureTitle(title));

  categoryMemberQueue.set(category, titles);
  return titles;
}

interface ClientBatchTopicMetadata {
  lengthBytes?: number;
  langLinksCount?: number;
  recentPageviews?: number;
  isFeatured?: boolean;
  isGood?: boolean;
}

async function fetchBatchTopicMetadataClient(
  titles: string[]
): Promise<Map<string, ClientBatchTopicMetadata>> {
  const out = new Map<string, ClientBatchTopicMetadata>();
  if (titles.length === 0) return out;
  try {
    const chunk = titles.slice(0, 12);
    const url =
      `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(chunk.join('|'))}` +
      `&prop=info|langlinks|pageviews|categories&lllimit=max&pvipdays=7&cllimit=20&format=json&formatversion=2&origin=*`;
    const res = await wikimediaFetch(url);
    if (!res.ok) return out;
    const data = await res.json();
    for (const p of data?.query?.pages || []) {
      if (!p?.title || p.missing) continue;
      const pvObj = p.pageviews || {};
      const recentPageviews = Object.values(pvObj).reduce<number>(
        (sum, v) => sum + (typeof v === 'number' ? v : 0),
        0
      );
      const cats: string[] = (p.categories || []).map((c: { title?: string }) =>
        (c.title || '').toLowerCase()
      );
      out.set(p.title, {
        lengthBytes: typeof p.length === 'number' ? p.length : undefined,
        langLinksCount: Array.isArray(p.langlinks) ? p.langlinks.length : 0,
        recentPageviews,
        isFeatured: cats.some((c) => c.includes('featured articles')),
        isGood: cats.some((c) => c.includes('good articles')),
      });
    }
  } catch {
    // Metadata ranking is best-effort
  }
  return out;
}

/**
 * Discovers live topics by walking the curated MediaWiki categories from
 * `docs/mixed-topics.md` §3.2 (1). The rotation cursor in
 * `curationSources.ts` cycles across the discovery categories (and their
 * four narrative groups); seen titles are filtered before fetching summaries,
 * and pagination cursors advance through categories so every batch delivers
 * fresh topics up to `count`.
 */
export async function fetchDiscoveryTopics(
  count: number = 10,
  seenKeys?: Set<string>,
  options: DiscoveryFetchOptions = {}
): Promise<TopicDirectoryItem[]> {
  if (count <= 0) return [];
  const { onBatch, chunkSize = 2 } = options;
  const effectiveChunkSize = Math.max(1, Math.min(3, chunkSize));
  const discovered: TopicDirectoryItem[] = [];
  const pendingMediaChunk: TopicDirectoryItem[] = [];
  const batchKeys = new Set<string>();
  const maxCategoryHops = DISCOVERY_TARGETS.length * 2;
  const startedAt = Date.now();
  const DISCOVERY_TIME_BUDGET_MS = 14000;
  let emptyHops = 0;
  let emittedCount = 0;

  const flushChunk = async (force: boolean) => {
    const threshold = emittedCount === 0 ? 1 : effectiveChunkSize;
    if (!force && pendingMediaChunk.length < threshold) return;
    while (pendingMediaChunk.length > 0 && (force || pendingMediaChunk.length >= threshold)) {
      const sliceSize = emittedCount === 0
        ? Math.min(3, pendingMediaChunk.length)
        : Math.min(effectiveChunkSize, pendingMediaChunk.length);
      const chunk = pendingMediaChunk.splice(0, sliceSize);
      await Promise.all(chunk.map((t) => resolveTopicMediaInPlace(t)));
      emittedCount += chunk.length;
      onBatch?.(chunk);
    }
  };

  for (
    let hops = 0;
    hops < maxCategoryHops &&
    discovered.length < count &&
    Date.now() - startedAt < DISCOVERY_TIME_BUDGET_MS;
    hops++
  ) {
    const target = nextDiscoveryTarget();

    try {
      let queue = await refillCategoryQueue(target.category);
      // Drop any titles already seen before hitting summary endpoints
      while (queue.length > 0 && queue.every((t) => isTopicSeen(t, seenKeys, batchKeys))) {
        queue.length = 0;
        if (categoryContinueTokens.get(target.category) === null) break;
        queue = await refillCategoryQueue(target.category);
      }

      if (queue.length === 0) {
        emptyHops += 1;
        if (emptyHops >= DISCOVERY_TARGETS.length) break;
        continue;
      }
      emptyHops = 0;

      // Collect unseen candidates, batch-score with Topic Quality Score, then build top picks
      const poolCandidates: string[] = [];
      while (queue.length > 0 && poolCandidates.length < 10) {
        const title = queue.shift();
        if (!title) continue;
        if (isTopicSeen(title, seenKeys, batchKeys)) continue;
        poolCandidates.push(title);
      }

      const metaMap = await fetchBatchTopicMetadataClient(poolCandidates);
      const rankedCandidates = poolCandidates
        .map((title) => {
          const meta = metaMap.get(title);
          const tq = scoreTopicQuality({
            title,
            lengthBytes: meta?.lengthBytes,
            langLinksCount: meta?.langLinksCount,
            recentPageviews: meta?.recentPageviews,
            isFeatured: meta?.isFeatured,
            isGood: meta?.isGood,
          });
          return { title, tq };
        })
        .filter((x) => x.tq.passed)
        .sort((a, b) => b.tq.score - a.tq.score)
        .slice(0, Math.min(4, count - discovered.length + 1));

      rankedCandidates.forEach((c) => markBatchKey(c.title, batchKeys));

      // Fetch summaries first so the server eligibility check (V1 audit,
      // Decision 4) can vet each candidate before the expensive full-article
      // build runs.
      const summaries = await Promise.all(
        rankedCandidates.map(async ({ title }) => {
          const summary = await fetchSummary(title);
          const summaryText = summary.extract || '';
          if (summaryText.length < 120) return null;
          if (isDisallowedContemporaryTopic(summaryText)) return null;

          // The REST API follows redirects: the page may resolve to a
          // different canonical article than the category member name, so
          // display the canonical title (not the member name).
          const canonical = summary.title || title;
          if (isGenericTopicTitle(canonical)) return null;
          if (isFictionalOrPopCultureTopic({ title: canonical, text: summaryText })) return null;
          const sourceUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(canonical)}`;
          return { canonical, summaryText, thumbnail: summary.thumbnail, sourceUrl };
        })
      );

      const valid = summaries.filter((s): s is NonNullable<typeof s> => s !== null);
      // V1 audit (Decision 4) + vision gap F-03: client live discovery passes
      // through the same server safety gate + labeling as ingestion, and the
      // gate FAILS CLOSED — an unreachable server publishes no live topics.
      const gate = await checkTopicsEligibility(
        valid.map((v) => ({ title: v.canonical, text: v.summaryText }))
      );
      if (!gate.verified) {
        console.warn('[Discovery] Safety gate unavailable — skipping this category (fail closed).');
        continue;
      }
      const eligMap = gate.outcomes;

      const built = await Promise.all(
        valid.map(async ({ canonical, summaryText, thumbnail, sourceUrl }) => {
          const outcome = eligMap.get(normalizeTopicKey(canonical));
          if (!outcome || !outcome.ok) {
            console.warn(
              `[Discovery] Server gate rejected "${canonical}": ${(outcome?.reasons || ['no_verdict']).join(', ')}`
            );
            return null;
          }
          const topic = await buildLiveTopic(canonical, summaryText, thumbnail, sourceUrl, target.group);
          if (topic) applyEligibilityLabels(topic, outcome);
          return topic;
        })
      );

      for (const topic of built) {
        if (topic && discovered.length < count) {
          discovered.push(topic);
          pendingMediaChunk.push(topic);
        }
      }

      await flushChunk(false);
    } catch (err) {
      console.warn(`Discovery fetch failed for ${target.category}:`, err);
    }
  }

  await flushChunk(true);

  return discovered;
}

/**
 * Builds a live topic from a related-topics graph entry
 * (docs/riffle-improvements.md §3): checks the server curated endpoint first so
 * previously upgraded v2/AI decks are served immediately on subsequent views,
 * otherwise falls back to live Wikipedia HTML + deterministic extraction.
 */
export async function fetchRelatedTopic(title: string, category?: string): Promise<TopicDirectoryItem | null> {
  try {
    if (typeof window !== 'undefined' && typeof fetch === 'function') {
      try {
        const curatedRes = await fetch(`/api/topics/curated?title=${encodeURIComponent(title)}`);
        if (curatedRes.ok && (curatedRes.headers.get('content-type') || '').includes('json')) {
          const data: { card?: RiffleCard } = await curatedRes.json();
          if (data?.card) {
            const topic = transformCardToTopic(data.card);
            if (meetsMinFactCards(topic)) return topic;
          }
        }
      } catch {
        // Fall through to live Wikipedia fetch
      }
    }

    const summary = await fetchSummary(title);
    if (!summary.extract || summary.extract.length < 80) return null;
    const canonical = summary.title || title;
    const sourceUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(canonical).replace(/%20/g, '_')}`;
    return await buildLiveTopic(canonical, summary.extract, summary.thumbnail, sourceUrl, category || 'Historical Archive');
  } catch {
    return null;
  }
}

/**
 * Harvests fact cards from a Wikipedia article's BODY paragraphs (the full
 * page parse, not the short REST summary). Shared by `fetchAdditionalFacts`
 * (swipe-to-load-more) and the 5-fact floor top-up in `buildLiveTopic` /
 * `fetchRandomHistoricalTopics`, so both apply identical selection rules:
 * 65–650 char paragraphs, reference sections excluded, pronoun-resolved,
 * snippet-deduped against cards already shown.
 *
 * Returns plain (media-less) cards — the caller runs the shared
 * assignFactMedia + cadence + modularization pipeline. `redirects=1` so a
 * redirecting page title still yields its target article's body.
 * Returns [] on any failure — the source degrades, never crashes.
 */
async function harvestBodyFactCards(
  wikipediaTitle: string,
  displayName: string,
  existingSnippets: Set<string>,
  startIndex: number,
  maxFacts: number,
  existingTexts: string[] = []
): Promise<FeedCard[]> {
  try {
    const { html } = await fetchArticleHtmlClient(wikipediaTitle);
    if (!html) return [];

    const candidates = extractParagraphsFromMediaWikiHtml(html, displayName, 'wikipedia_html');
    const leadContext = existingTexts[0] || '';
    const pipeline = runDeterministicPipeline(candidates, {
      articleTitle: displayName,
      leadSummary: leadContext,
      maxFacts: maxFacts + existingSnippets.size + 4,
    });

    const slug = wikipediaTitle.replace(/[^a-z0-9]+/g, '-').toLowerCase();
    const cards: FeedCard[] = [];

    for (const item of pipeline.selected) {
      if (cards.length >= maxFacts) break;
      const fp = item.text.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 50);
      if (!fp || existingSnippets.has(fp)) continue;
      existingSnippets.add(fp);

      cards.push({
        id: `body_${slug}_${startIndex + cards.length}`,
        topicId: `topic_${slug}`,
        topicSlug: slug,
        topicDisplayName: displayName,
        cardType: 'statement',
        title: `${displayName} — Insight ${startIndex + cards.length + 1}`,
        focusTag: item.label,
        score: item.score,
        labelSource: item.labelSource,
        extractText: item.text,
        boldEmphasisPhrase: item.text.slice(0, 80),
        sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(wikipediaTitle)}`,
        citationsCount: Math.floor(Math.random() * 30) + 20,
        historicalRevisions: Math.floor(Math.random() * 1500) + 400,
        globalDailyReaders: Math.floor(Math.random() * 60000) + 20000,
        wikipediaClicks: 450,
        citationClicks: 320,
        dwellTimeSeconds: 1.7,
        attentionVelocity: 4.4,
        articleWordCount: 3200,
        internalLinksDegree: 42,
      });
    }
    return cards;
  } catch {
    return [];
  }
}

export async function fetchAdditionalFacts(topic: TopicDirectoryItem): Promise<FeedCard[]> {
  try {
    const MAX_FACTS_PER_FETCH = 12; // Generous batch of verified facts fitting PRD criteria

    // Collect normalized snippets of ALL already presented cards in this topic to strictly prevent duplicates
    const existingTexts = topic.cards.map((c) => c.extractText);
    const existingTextSnippets = new Set(
      existingTexts.map((c) => c.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 50))
    );

    const newCards = await harvestBodyFactCards(
      topic.wikipediaSlug,
      topic.displayName,
      existingTextSnippets,
      topic.cards.length,
      MAX_FACTS_PER_FETCH,
      existingTexts
    );
    if (newCards.length === 0) return [];

    // Mixed media (docs/mixed-media.md §3.1): attach a unique media payload to
    // each appended fact, skipping images already shown by this topic's cards,
    // so the extended row keeps the mixed-media rhythm without using unrelated images.
    const usedUrls = new Set<string>(
      topic.cards.flatMap((c) => [c.mediaUrl, c.videoThumbnailUrl]).filter((u): u is string => Boolean(u))
    );
    const gallery = await fetchPageImages(topic.wikipediaSlug);
    return modularizeTopicCards(assignFactMedia(newCards, gallery, usedUrls));
  } catch (err) {
    console.warn('Could not fetch extra facts from Wikipedia:', err);
    return [];
  }
}
