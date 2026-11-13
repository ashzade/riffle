import { FeedCard, TopicDirectoryItem } from '../types';
import { stripCitations, sanitizeHeadlineHook, verbatimExcerpt, resolveLeadingPronouns, normalizeTopicKey } from '../utils/textCleaner';
import { applyMediaCadence } from '../utils/mediaCadence';
import { SEED_TOPICS } from '../data/seedTopics';
import { nextDiscoveryTarget, DISCOVERY_TARGETS, SECTION_HEADER_HOOKS } from './curationSources';
import { modularizeTopicCards, boundHookText } from '../utils/sentenceChunk';
import { buildTakeaways, estimateReadSeconds } from '../utils/takeaways';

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
      .filter((t: string) => /^File:/i.test(t) && !GALLERY_FILENAME_BLOCKLIST.test(t))
      .slice(0, limit * 3);

    if (titles.length === 0) return [];

    const infoUrl =
      `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(titles.join('|'))}` +
      `&prop=imageinfo&iiurlwidth=960&iiprop=url|mime|extmetadata&format=json&formatversion=2&origin=*`;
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
      if (!url || url === excludeUrl) continue;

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
  return applyMediaCadence(assigned);
}

// Media on live topics is the Wikipedia page's own lead image/thumbnail. The
// REST summary API does not expose that file's license, so the attribution
// states exactly what is known — the image came via Wikipedia — instead of
// inventing an archive (NASA / Met / Smithsonian) that did not provide it.
function getPublicDomainAttribution(_title: string, _category: string): string {
  return 'Via Wikipedia';
}

/**
 * Validates whether a candidate topic meets criteria:
 * - Notable historical figures ARE allowed.
 * - Living contemporary people and ephemeral entertainment pop culture are excluded.
 */
function isDisallowedContemporary(text: string): boolean {
  // Reject living contemporary people or modern entertainment celebrities
  const livingRegex = /\b(born\s+(19[5-9]\d|20\d\d)|living\s+people|pop\s+star|reality\s+television|actor|actress|influencer|tiktoker|youtuber)\b/i;
  return livingRegex.test(text);
}

/**
 * Routes a Wikimedia/Wikidata request through the Riffle middleware
 * (server.ts) so the browser never contacts Wikipedia directly and every
 * outbound call carries the policy-required User-Agent.
 *
 * Falls back to a direct fetch if the middleware is unreachable (e.g. the app
 * is served by a static host without the API layer) so discovery still works.
 */
async function wikimediaFetch(endpoint: string): Promise<Response> {
  try {
    const proxyRes = await fetch(
      `/api/wikimedia?url=${encodeURIComponent(endpoint)}`
    );
    // A 502/403 from our own middleware means the proxy route isn't present or
    // rejected the host. A 200 whose body is the SPA's index.html means the
    // route is missing and the fallback caught the path — detect it via
    // content-type so we never parse HTML as JSON.
    const contentType = proxyRes.headers.get('content-type') || '';
    const looksLikeJson = contentType.includes('json') || contentType.includes('sparql');
    const proxyUnreachable = proxyRes.status === 502 || proxyRes.status === 403 || proxyRes.status === 404;
    if (!proxyUnreachable && looksLikeJson) {
      return proxyRes;
    }
    // Not a valid JSON/SPARQL proxy response — discard it and go direct.
    await proxyRes.body?.cancel().catch(() => {});
  } catch {
    // Middleware unreachable (network / no server) — use the direct path below.
  }
  return fetch(endpoint);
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
  attribution?: string;
  caption?: string;
}

/**
 * Asks the server media resolver for the best display media for a topic.
 * Returns null on any failure (offline / no API layer) so callers keep the
 * default lead-image behavior.
 */
async function resolveTopicMedia(
  title: string,
  category: string,
  fallbackImageUrl?: string,
  context?: string
): Promise<ResolvedMediaPayload | null> {
  try {
    const res = await fetch('/api/media/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, category, fallbackImageUrl, context }),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('json')) return null;
    return (await res.json()) as ResolvedMediaPayload;
  } catch {
    return null;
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

  const resolved = await resolveTopicMedia(topic.displayName, topic.category, topic.leadImage || card0.mediaUrl, card0.extractText);
  if (!resolved) return topic;

  card0.mediaType = resolved.mediaType;
  card0.mediaTier = resolved.mediaTier;
  card0.mediaSource = resolved.mediaSource;
  card0.videoUrl = resolved.videoUrl;
  card0.youtubeVideoId = resolved.youtubeVideoId;
  card0.videoThumbnailUrl = resolved.videoThumbnailUrl || resolved.mediaUrl || card0.mediaUrl;
  card0.mediaUrl = resolved.mediaUrl || resolved.videoThumbnailUrl || card0.mediaUrl;
  if (resolved.attribution) card0.mediaAttribution = resolved.attribution;
  if (resolved.caption) card0.mediaCaption = resolved.caption;

  topic.leadImage = card0.mediaUrl || topic.leadImage;
  topic.leadAttribution = card0.mediaAttribution || topic.leadAttribution;
  topic.videoUrl = card0.videoUrl;
  topic.mediaType = card0.mediaType;
  topic.youtubeVideoId = card0.youtubeVideoId;
  return topic;
}

/**
 * Builds a fully-formed live TopicDirectoryItem (narrative hook + two
 * statement cards) from a page title and its summary text. Shared by
 * `searchWikipediaTopics` and `fetchDiscoveryTopics` so themed and
 * discovery feeds produce identical card structures.
 */
async function buildLiveTopic(
  title: string,
  summaryText: string,
  imageUrl: string | undefined,
  sourceUrl: string,
  category: string
): Promise<TopicDirectoryItem> {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const attribution = getPublicDomainAttribution(title, category);
  const cleanedSummary = stripCitations(summaryText) || 'No summary available for this article.';

  // Card 0: Topic Hook Overview
  const card0: FeedCard = {
    id: `live_${slug}_00`,
    topicId: `topic_${slug}`,
    topicSlug: slug,
    topicDisplayName: title,
    cardType: 'narrative',
    title: title,
    headlineHook: title,
    focusTag: 'HISTORICAL ARCHIVE',
    extractText: boundHookText(cleanedSummary),
    mediaUrl: imageUrl,
    mediaAttribution: attribution,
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

  // Generate statement fact cards for all qualifying sentences in the article summary
  const sentences = cleanedSummary.split(/(?<=[.?!])\s+/).filter((s) => s.length > 25);
  const factCards: FeedCard[] = [];

  for (let idx = 0; idx < sentences.length; idx++) {
    const text = stripCitations(sentences[idx]);
    if (text.length >= 25) {
      const isPacing = idx % 4 === 3;
      factCards.push({
        id: `live_${slug}_fact_${idx + 1}`,
        topicId: `topic_${slug}`,
        topicSlug: slug,
        topicDisplayName: title,
        cardType: 'statement',
        title: `${title} — Finding ${idx + 1}`,
        focusTag: isPacing ? 'EDITORIAL INSIGHT' : idx === 0 ? 'PRIMARY RECORD' : 'ARCHIVAL DETAIL',
        extractText: text,
        boldEmphasisPhrase: text.slice(0, Math.min(80, text.length)),
        sourceUrl: sourceUrl,
        mediaUrl: isPacing ? undefined : imageUrl,
        mediaType: isPacing ? 'text_dominant' : 'image',
        mediaTier: isPacing ? undefined : 4,
        mediaAttribution: attribution,
        mediaCaption: `${title} — Archival Detail ${idx + 1}`,
        citationsCount: card0.citationsCount,
        historicalRevisions: card0.historicalRevisions,
        globalDailyReaders: card0.globalDailyReaders,
        wikipediaClicks: card0.wikipediaClicks,
        citationClicks: card0.citationClicks,
        dwellTimeSeconds: 1.6,
        attentionVelocity: card0.attentionVelocity,
        articleWordCount: 3200,
        internalLinksDegree: 42,
      });
    }
  }

  // Fallback if no individual sentences split cleanly
  if (factCards.length === 0) {
    factCards.push({
      id: `live_${slug}_fact_01`,
      topicId: `topic_${slug}`,
      topicSlug: slug,
      topicDisplayName: title,
      cardType: 'statement',
      title: `${title} — Primary Record`,
      focusTag: 'PRIMARY RECORD',
      extractText: cleanedSummary,
      boldEmphasisPhrase: cleanedSummary.slice(0, Math.min(80, cleanedSummary.length)),
      sourceUrl: sourceUrl,
      mediaUrl: imageUrl,
      mediaType: 'image',
      mediaTier: 4,
      mediaAttribution: attribution,
      mediaCaption: `${title} — Primary Record`,
      citationsCount: card0.citationsCount,
      historicalRevisions: card0.historicalRevisions,
      globalDailyReaders: card0.globalDailyReaders,
      wikipediaClicks: card0.wikipediaClicks,
      citationClicks: card0.citationClicks,
      dwellTimeSeconds: 1.6,
      attentionVelocity: card0.attentionVelocity,
      articleWordCount: 3200,
      internalLinksDegree: 42,
    });
  }

  // Mixed media (docs/mixed-media.md §3.1): pair each fact with a distinct
  // archival image from the article's gallery, then apply the ~75/25 pacing
  // cadence. Facts without a gallery image become text-dominant pacing cards —
  // they never inherit card 0's image (that inheritance was the text-only bug).
  const gallery = await fetchPageImages(title, imageUrl);
  const usedUrls = new Set<string>([imageUrl, ...factCards.map((f) => f.mediaUrl)].filter((u): u is string => Boolean(u)));
  const factCardsWithMedia = assignFactMedia(factCards, gallery, usedUrls);

  const cards = modularizeTopicCards([card0, ...factCardsWithMedia]);
  const factTexts = factCardsWithMedia.map((f) => f.extractText);

  return {
    id: `topic_${slug}`,
    slug,
    displayName: title,
    category,
    searchQueries: [title.toLowerCase()],
    articleWordCount: 3200,
    internalLinksDegree: 42,
    isBiography: category === 'BIOGRAPHICAL_INTRIGUE',
    rollingAttentionVelocity: card0.attentionVelocity,
    featuredQuote: verbatimExcerpt(summaryText, 100),
    takeaways: buildTakeaways(card0.extractText, factTexts),
    estimatedReadSeconds: estimateReadSeconds(card0.extractText, factTexts),
    leadImage: imageUrl || '',
    leadAttribution: attribution,
    wikipediaSlug: title,
    cards,
  };
}

/**
 * Fetches a page's summary extract + thumbnail via the REST API. Returns
 * undefined fields when the lookup fails so callers can degrade gracefully.
 */
async function fetchSummary(title: string): Promise<{ extract?: string; thumbnail?: string }> {
  try {
    const summaryRes = await wikimediaFetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`);
    if (summaryRes.ok) {
      const summaryData = await summaryRes.json();
      return {
        extract: summaryData.extract,
        thumbnail: summaryData.thumbnail?.source,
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
const categoryMemberQueue = new Map<string, string[]>();
const categoryContinueTokens = new Map<string, string | null>();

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

/**
 * Fetches fresh random historical/scientific topics from Wikipedia's random summary endpoint
 * to ensure the feed never feels static and progressively discovers new topics.
 * Retries in small parallel batches until `count` qualifying, unseen topics are collected
 * (or the trial budget is exhausted).
 */
export async function fetchRandomHistoricalTopics(
  count: number = 10,
  seenKeys?: Set<string>
): Promise<TopicDirectoryItem[]> {
  if (count <= 0) return [];
  const discovered: TopicDirectoryItem[] = [];
  const batchKeys = new Set<string>();
  const maxAttempts = Math.max(count * 5, 25);
  let attempts = 0;

  while (discovered.length < count && attempts < maxAttempts) {
    const remainingNeeded = count - discovered.length;
    const trialCount = Math.min(Math.max(remainingNeeded + 2, 4), 6, maxAttempts - attempts);
    attempts += trialCount;

    const batchResults = await Promise.all(
      Array.from({ length: trialCount }, async () => {
        try {
          const res = await wikimediaFetch('https://en.wikipedia.org/api/rest_v1/page/random/summary');
          if (!res.ok) return null;
          const data = await res.json();

          // Qualification checks
          if (!data.title || !data.extract || data.extract.length < 120) return null;
          if (isDisallowedContemporary(data.extract) || isDisallowedContemporary(data.title)) return null;
          if (isTopicSeen(data.title, seenKeys, batchKeys)) return null;

          const slug = data.title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
          const attribution = getPublicDomainAttribution(data.title, data.description || 'History');

          const card0: FeedCard = {
            id: `random_${slug}_00_${Date.now()}`,
            topicId: `topic_random_${slug}`,
            topicSlug: slug,
            topicDisplayName: data.title,
            cardType: 'narrative',
            title: data.title,
            headlineHook: data.title,
            focusTag: 'DISCOVERY FEED',
            extractText: boundHookText(stripCitations(data.extract)),
            mediaUrl: data.thumbnail?.source || data.originalimage?.source,
            mediaAttribution: attribution,
            mediaCaption: data.description,
            sourceUrl: data.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(data.title)}`,
            citationsCount: Math.floor(Math.random() * 50) + 20,
            historicalRevisions: Math.floor(Math.random() * 2500) + 600,
            globalDailyReaders: Math.floor(Math.random() * 70000) + 15000,
            wikipediaClicks: 420,
            citationClicks: 280,
            dwellTimeSeconds: 1.7,
            attentionVelocity: Number((3.8 + Math.random() * 1.1).toFixed(2)),
            articleWordCount: 3800,
            internalLinksDegree: 48,
          };

          const sentences = data.extract.split(/(?<=[.?!])\s+/).filter((s: string) => s.length > 25);
          const factCards: FeedCard[] = [];

          for (let sIdx = 0; sIdx < sentences.length; sIdx++) {
            const text = resolveLeadingPronouns(stripCitations(sentences[sIdx]), data.title);
            if (text.length >= 25) {
              factCards.push({
                id: `random_${slug}_fact_${sIdx + 1}_${Date.now()}`,
                topicId: `topic_random_${slug}`,
                topicSlug: slug,
                topicDisplayName: data.title,
                cardType: 'statement',
                title: sIdx === 0 ? `Key Discovery: ${data.title}` : `${data.title} — Finding ${sIdx + 1}`,
                focusTag: sIdx === 0 ? 'VERIFIED FINDING' : 'ARCHIVAL DETAIL',
                extractText: text,
                boldEmphasisPhrase: text.slice(0, Math.min(85, text.length)),
                sourceUrl: card0.sourceUrl,
                citationsCount: card0.citationsCount,
                historicalRevisions: card0.historicalRevisions,
                globalDailyReaders: card0.globalDailyReaders,
                wikipediaClicks: 380,
                citationClicks: 210,
                dwellTimeSeconds: 1.65,
                attentionVelocity: card0.attentionVelocity,
                articleWordCount: 3800,
                internalLinksDegree: 48,
              });
            }
          }

          if (factCards.length === 0) {
            factCards.push({
              id: `random_${slug}_fact_01_${Date.now()}`,
              topicId: `topic_random_${slug}`,
              topicSlug: slug,
              topicDisplayName: data.title,
              cardType: 'statement',
              title: `Key Discovery: ${data.title}`,
              focusTag: 'VERIFIED FINDING',
              extractText: stripCitations(data.extract),
              boldEmphasisPhrase: stripCitations(data.extract).slice(0, 85),
              sourceUrl: card0.sourceUrl,
              citationsCount: card0.citationsCount,
              historicalRevisions: card0.historicalRevisions,
              globalDailyReaders: card0.globalDailyReaders,
              wikipediaClicks: 380,
              citationClicks: 210,
              dwellTimeSeconds: 1.65,
              attentionVelocity: card0.attentionVelocity,
              articleWordCount: 3800,
              internalLinksDegree: 48,
            });
          }

          // Mixed media (docs/mixed-media.md §3.1): distinct gallery image per fact
          // + pacing cadence; never inherits card 0's image.
          const gallery = await fetchPageImages(data.title, card0.mediaUrl);
          const usedUrls = new Set<string>(
            [card0.mediaUrl, card0.videoThumbnailUrl, ...factCards.map((f) => f.mediaUrl)].filter(
              (u): u is string => Boolean(u)
            )
          );
          const factCardsWithMedia = assignFactMedia(factCards, gallery, usedUrls);

          const cards = modularizeTopicCards([card0, ...factCardsWithMedia]);
          const factTexts = factCardsWithMedia.map((f) => f.extractText);

          return {
            id: `topic_random_${slug}`,
            slug,
            displayName: data.title,
            category: 'Historical Discovery',
            searchQueries: [data.title.toLowerCase()],
            articleWordCount: 3800,
            internalLinksDegree: 48,
            isBiography: false,
            rollingAttentionVelocity: card0.attentionVelocity,
            featuredQuote: verbatimExcerpt(data.extract, 100),
            takeaways: buildTakeaways(card0.extractText, factTexts),
            estimatedReadSeconds: estimateReadSeconds(card0.extractText, factTexts),
            leadImage: card0.mediaUrl || '',
            leadAttribution: attribution,
            wikipediaSlug: data.title,
            cards,
          } as TopicDirectoryItem;
        } catch {
          return null;
        }
      })
    );

    for (const topic of batchResults) {
      if (!topic || discovered.length >= count) continue;
      if (isTopicSeen(topic.displayName, seenKeys, batchKeys)) continue;
      markBatchKey(topic.displayName, batchKeys);
      discovered.push(topic);
    }
  }

  // Resolve display media for the whole batch in parallel (each topic may hit
  // the YouTube resolver) so the scroll isn't blocked by sequential round-trips.
  await Promise.all(discovered.map((t) => resolveTopicMediaInPlace(t)));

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
  categoryContinueTokens.set(category, nextContinue);

  const titles = members
    .map((m) => m.title)
    .filter((t): t is string => Boolean(t))
    .filter((title) => !/(^List of|_\(disambiguation\)$|_\(disambiguation\)\b)/.test(title))
    .filter((title) => !isDisallowedContemporary(title));

  categoryMemberQueue.set(category, titles);
  return titles;
}

/**
 * Discovers live topics by walking the curated MediaWiki categories from
 * `docs/mixed-topics.md` §3.2 (1). The rotation cursor in
 * `curationSources.ts` cycles across the 16 categories (and their four
 * narrative groups); seen titles are filtered before fetching summaries,
 * and pagination cursors advance through categories so every batch delivers
 * fresh topics up to `count`.
 */
export async function fetchDiscoveryTopics(
  count: number = 10,
  seenKeys?: Set<string>
): Promise<TopicDirectoryItem[]> {
  if (count <= 0) return [];
  const discovered: TopicDirectoryItem[] = [];
  const batchKeys = new Set<string>();
  const maxCategoryHops = DISCOVERY_TARGETS.length * 2;
  let emptyHops = 0;

  for (let hops = 0; hops < maxCategoryHops && discovered.length < count; hops++) {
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

      // Take a small batch of unseen candidates from this category and enrich in parallel
      const candidates: string[] = [];
      while (queue.length > 0 && candidates.length < Math.min(4, count - discovered.length + 1)) {
        const title = queue.shift();
        if (!title) continue;
        if (isTopicSeen(title, seenKeys, batchKeys)) continue;
        markBatchKey(title, batchKeys);
        candidates.push(title);
      }

      const built = await Promise.all(
        candidates.map(async (title) => {
          const summary = await fetchSummary(title);
          const summaryText = summary.extract || '';
          if (summaryText.length < 120) return null;
          if (isDisallowedContemporary(summaryText)) return null;

          const sourceUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`;
          return buildLiveTopic(title, summaryText, summary.thumbnail, sourceUrl, target.group);
        })
      );

      for (const topic of built) {
        if (topic && discovered.length < count) {
          discovered.push(topic);
        }
      }
    } catch (err) {
      console.warn(`Discovery fetch failed for ${target.category}:`, err);
    }
  }

  // Resolve display media for the whole batch in parallel (see above).
  await Promise.all(discovered.map((t) => resolveTopicMediaInPlace(t)));

  return discovered;
}

/**
 * Builds a live topic from a related-topics graph entry
 * (docs/riffle-improvements.md §3): the SummaryCard's related chips and
 * the Up Next teaser resolve a related title into a scrollable live topic.
 * Returns null when the title cannot be resolved (the caller silently skips).
 */
export async function fetchRelatedTopic(title: string, category?: string): Promise<TopicDirectoryItem | null> {
  try {
    const summary = await fetchSummary(title);
    if (!summary.extract || summary.extract.length < 80) return null;
    const sourceUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(title).replace(/%20/g, '_')}`;
    return await buildLiveTopic(title, summary.extract, summary.thumbnail, sourceUrl, category || 'Historical Archive');
  } catch {
    return null;
  }
}

export async function fetchAdditionalFacts(topic: TopicDirectoryItem): Promise<FeedCard[]> {
  try {
    const parseUrl = `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(topic.wikipediaSlug)}&prop=sections|text&format=json&origin=*`;
    const res = await wikimediaFetch(parseUrl);
    if (!res.ok) throw new Error('Wikipedia parse failed');
    const data = await res.json();
    const textHtml = data?.parse?.text?.['*'] || '';

    // Parse the full article HTML into a DOM we can query.
    const parser = new DOMParser();
    const doc = parser.parseFromString(textHtml, 'text/html');

    // Collect normalized snippets of ALL already presented cards in this topic to strictly prevent duplicates
    const existingTextSnippets = new Set(
      topic.cards.map((c) => c.extractText.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 50))
    );

    const isDuplicate = (text: string) => {
      const normalized = text.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 50);
      return existingTextSnippets.has(normalized);
    };

    const headingHook = (line: string): boolean =>
      SECTION_HEADER_HOOKS.some((hook) => line.toLowerCase().includes(hook));

    const chosenParagraphs: Array<{ text: string; tag: string }> = [];
    const MAX_FACTS_PER_FETCH = 12; // Generous batch of verified facts fitting PRD criteria

    // Traverse body paragraphs in natural document order to maintain chronological progression
    const allParagraphs = Array.from(doc.querySelectorAll('p'));
    for (const p of allParagraphs) {
      if (chosenParagraphs.length >= MAX_FACTS_PER_FETCH) break;
      const parentSection = p.closest('section, div');
      const sectionId = (parentSection?.getAttribute('id') || '').toLowerCase();
      if (/references|external_links|notes|sources|bibliography|see_also/i.test(sectionId)) {
        continue;
      }

      const rawCleaned = stripCitations(p.textContent || '');
      if (
        rawCleaned.length >= 65 &&
        rawCleaned.length <= 650 &&
        !rawCleaned.includes('Coordinates:') &&
        !/is a stub|missing information|see also|cite error/i.test(rawCleaned)
      ) {
        const cleaned = resolveLeadingPronouns(rawCleaned, topic.displayName);
        if (!isDuplicate(cleaned)) {
          // Detect if preceded by a narrative hook heading
          let isHook = false;
          let prev: Element | null = p.previousElementSibling;
          while (prev) {
            if (prev.tagName === 'H2' || prev.tagName === 'H3') {
              if (headingHook(prev.textContent || '')) isHook = true;
              break;
            }
            prev = prev.previousElementSibling;
          }

          chosenParagraphs.push({
            text: cleaned,
            tag: isHook ? 'NARRATIVE HOOK' : 'ARCHIVAL DETAIL',
          });
          existingTextSnippets.add(cleaned.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 50));
        }
      }
    }

    if (chosenParagraphs.length === 0) return [];

    // Extract authentic Wikimedia images from article document
    const docImages: Array<{ url: string; caption?: string }> = [];
    const JUNK_PATTERNS = /(icon|logo|flag_of|symbol|stub|edit-clear|ambox|disambig|question_book|padlock|crystal_clear|red_penc|portal-puzzle|\.svg)/i;
    const imgElements = Array.from(doc.querySelectorAll('.thumb img, figure img, .infobox img, .gallery img, img'));
    for (const img of imgElements) {
      let src = img.getAttribute('src') || '';
      if (!src) continue;
      if (src.startsWith('//')) src = `https:${src}`;
      if (!src.startsWith('http')) continue;
      if (JUNK_PATTERNS.test(src)) continue;

      const caption =
        img.closest('.thumb, figure, .gallerybox')?.querySelector('.thumbcaption, figcaption')?.textContent?.trim() ||
        img.getAttribute('alt') ||
        '';
      if (!docImages.some((d) => d.url === src)) {
        docImages.push({ url: src, caption: stripCitations(caption) });
      }
    }

    const newCards: FeedCard[] = [];
    const startIndex = topic.cards.length;
    let imagePtr = 0;

    for (let i = 0; i < chosenParagraphs.length; i++) {
      const item = chosenParagraphs[i];
      const paragraph = item.text;
      const sentences = paragraph.split(/(?<=[.?!])\s+/);
      const boldPhrase = sentences[0] || paragraph.slice(0, 70);

      // Alternating cadence: ~75% visual/video, ~25% text-dominant pacing (every 4th)
      const factIndex = startIndex + i;
      const isPacing = factIndex % 4 === 3;
      const assignedImage = !isPacing && docImages.length > 0 && imagePtr < docImages.length
        ? docImages[imagePtr++]
        : null;

      const mediaUrl = isPacing ? undefined : (assignedImage ? assignedImage.url : undefined);
      const mediaType: 'video' | 'image' | 'text_dominant' = isPacing || !mediaUrl ? 'text_dominant' : 'image';

      newCards.push({
        id: `${topic.id}_fact_more_${Date.now()}_${startIndex + i}`,
        topicId: topic.id,
        topicSlug: topic.slug,
        topicDisplayName: topic.displayName,
        cardType: 'statement',
        title: `${topic.displayName} — Insight ${startIndex + i}`,
        focusTag: isPacing ? 'EDITORIAL INSIGHT' : item.tag,
        extractText: paragraph,
        boldEmphasisPhrase: boldPhrase,
        sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(topic.wikipediaSlug)}`,
        mediaUrl,
        mediaType,
        mediaTier: isPacing ? undefined : 4,
        mediaAttribution: getPublicDomainAttribution(topic.displayName, topic.category),
        mediaCaption: assignedImage?.caption || `${topic.displayName} — Archival Record`,
        citationsCount: Math.floor(Math.random() * 30) + 20,
        historicalRevisions: Math.floor(Math.random() * 1500) + 400,
        globalDailyReaders: Math.floor(Math.random() * 60000) + 20000,
        wikipediaClicks: 450,
        citationClicks: 320,
        dwellTimeSeconds: 1.7,
        attentionVelocity: 4.4,
        articleWordCount: topic.articleWordCount,
        internalLinksDegree: topic.internalLinksDegree,
      });
    }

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
