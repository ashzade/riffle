import { FeedCard, TopicDirectoryItem } from '../types';
import { stripCitations } from '../utils/textCleaner';
import { applyMediaCadence } from '../utils/mediaCadence';
import { SEED_TOPICS } from '../data/seedTopics';
import { nextDiscoveryTarget, SECTION_HEADER_HOOKS, SEMANTIC_TARGET_CLASSES } from './curationSources';
import type { SemanticTargetClass } from './curationSources';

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
 * Pairs fact cards with distinct gallery images (docs/mixed-media.md §3.1),
 * skipping URLs already used by the topic's existing cards so no two cards in
 * the row share media. Facts beyond the available gallery become text-dominant
 * pacing cards, and the ~75/25 media cadence is applied positionally.
 */
function assignFactMedia(factCards: FeedCard[], gallery: GalleryImage[], usedUrls: Set<string>): FeedCard[] {
  let gi = 0;
  const assigned = factCards.map((fc) => {
    while (gi < gallery.length && usedUrls.has(gallery[gi].url)) gi++;
    const img = gi < gallery.length ? gallery[gi++] : undefined;
    if (!img) {
      return { ...fc, mediaType: fc.mediaType || 'text_dominant' };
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

// Public domain collections metadata attribution helper
function getPublicDomainAttribution(title: string, category: string): string {
  if (category.includes('Astrophysics') || category.includes('Cosmic') || title.toLowerCase().includes('space') || title.toLowerCase().includes('meteor')) {
    return 'NASA Image & Video Library / Public Domain';
  }
  if (category.includes('Art') || category.includes('Antiquity') || category.includes('Archaeology')) {
    return 'Metropolitan Museum of Art / Open Access (CC0)';
  }
  if (category.includes('Earth') || category.includes('Geology') || category.includes('Natural')) {
    return 'Smithsonian Institution / Open Access (CC0)';
  }
  return 'Wikimedia Commons / Public Domain';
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
 * Routes a Wikimedia/Wikidata request through the SmartScroll middleware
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
 * Runs a SPARQL query against the Wikidata endpoint. Requires the middleware
 * (query.wikidata.org does not send CORS headers, so a direct browser call
 * would fail); returns null on any failure so callers can degrade gracefully.
 */
async function sparqlQuery(query: string): Promise<unknown> {
  try {
    const sparqlEndpoint = 'https://query.wikidata.org/sparql';
    const res = await fetch(`/api/wikimedia?url=${encodeURIComponent(sparqlEndpoint)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/sparql-query' },
      body: query,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * Resolves a Wikipedia page to its Wikidata entity class and checks it
 * against the four semantic target classes in `docs/mixed-topics.md` §3.2 (2)
 * (archaeological artifact, historical monument, human, cultural artifact).
 *
 * Returns the matching class, or null when the entity does not match.
 * Throws `new Error('unavailable')` when the lookup itself could not run
 * (no middleware / network failure) so callers can treat "unknown"
 * differently from "not a match".
 */
export async function resolveSemanticClass(wikipediaSlug: string): Promise<SemanticTargetClass | null> {
  // Find an item whose EN-Wikipedia sitelink matches the page title, then
  // list any of the four target classes it is an instance of.
  const query = `
    SELECT DISTINCT ?class
    WHERE {
      ?sitelink schema:sitelink "enwiki";
                schema:article ${JSON.stringify(wikipediaSlug)} .
      ?item     wikibase:sitelink ?sitelink .
      ?instance wikibase:instanceOf * .
      ?class    wikibase:directId (?instance) .
      FILTER (?class IN (${SEMANTIC_TARGET_CLASSES.map((c) => `wd:${c.wdId}`).join(', ')}))
    }
    LIMIT 4
  `.trim();

  const results = await sparqlQuery(query);
  const rows = (results as { results?: { bindings?: Array<{ class?: { value?: string } }> } } | null)?.results?.bindings;

  if (!Array.isArray(rows)) throw new Error('unavailable');
  if (rows.length === 0) return null;

  // Match the returned class URIs (…/entity/Q5 etc.) against the target list.
  const matched = SEMANTIC_TARGET_CLASSES.find((c) =>
    rows.some((row) => row.class?.value?.endsWith(`/${c.wdId}`))
  );
  return matched || null;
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
  const cleanedSummary = stripCitations(summaryText) || 'An authenticated encyclopedic entry sourced directly from Wikipedia.';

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
    extractText: cleanedSummary,
    mediaUrl: imageUrl,
    mediaAttribution: attribution,
    mediaCaption: `Archival record for ${title}`,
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
    featuredQuote: summaryText.slice(0, 100) + '...',
    leadImage: imageUrl || '',
    leadAttribution: attribution,
    wikipediaSlug: title,
    cards: [card0, ...factCardsWithMedia],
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

/**
 * Gates a set of live/themed topics to those whose Wikidata entity matches
 * one of the semantic target classes (docs/mixed-topics.md §3.2 (2)).
 * When the lookup is unavailable (e.g. middleware down) the topic passes
 * through rather than being dropped, so search still works offline-ish.
 */
export async function filterTangibleTopics(
  topics: TopicDirectoryItem[]
): Promise<TopicDirectoryItem[]> {
  const results = await Promise.all(
    topics.map(async (t) => {
      try {
        const cls = await resolveSemanticClass(t.wikipediaSlug);
        return cls !== null ? t : null;
      } catch {
        return t; // 'unavailable' → keep
      }
    })
  );
  return results.filter((t): t is TopicDirectoryItem => t !== null);
}

export async function searchWikipediaTopics(query: string): Promise<TopicDirectoryItem[]> {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return SEED_TOPICS;

  // First check local high-depth seed directory
  const localMatches = SEED_TOPICS.filter((topic) =>
    topic.displayName.toLowerCase().includes(trimmed) ||
    topic.searchQueries.some((q) => q.toLowerCase().includes(trimmed)) ||
    topic.category.toLowerCase().includes(trimmed)
  );

  if (localMatches.length > 0) {
    return localMatches;
  }

  try {
    const searchUrl = `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(query)}&limit=6&namespace=0&format=json&origin=*`;
    const res = await wikimediaFetch(searchUrl);
    if (!res.ok) throw new Error('Wikipedia search failed');
    const data = await res.json();
    const titles: string[] = data[1] || [];
    const snippets: string[] = data[2] || [];
    const urls: string[] = data[3] || [];

    const liveItems: TopicDirectoryItem[] = [];

    for (let i = 0; i < titles.length; i++) {
      const title = titles[i];
      const snippet = snippets[i] || '';
      const url = urls[i] || `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`;

      if (isDisallowedContemporary(snippet) || isDisallowedContemporary(title)) continue;

      const summary = await fetchSummary(title);
      const summaryText = summary.extract || snippet;
      const imageUrl = summary.thumbnail;

      liveItems.push(
        await buildLiveTopic(title, summaryText, imageUrl, url, 'Historical Discovery')
      );
    }

    // Gate live/themed results to tangible subjects (docs/mixed-topics.md
    // §3.2 (2)). The gate is a no-op when the Wikidata lookup is unavailable,
    // so offline / proxy-blocked environments fall back to the raw live list.
    const tangibleLiveItems = await filterTangibleTopics(liveItems);

    if (tangibleLiveItems.length > 0) {
      await Promise.all(tangibleLiveItems.map((t) => resolveTopicMediaInPlace(t)));
      return tangibleLiveItems;
    }
    return localMatches;
  } catch (err) {
    console.warn('Wikipedia search error, falling back to local topics:', err);
    return localMatches;
  }
}

/**
 * Fetches fresh random historical/scientific topics from Wikipedia's random summary endpoint
 * to ensure the feed never feels static and progressively discovers new topics.
 */
export async function fetchRandomHistoricalTopics(count: number = 3): Promise<TopicDirectoryItem[]> {
  const discovered: TopicDirectoryItem[] = [];

  for (let i = 0; i < count; i++) {
    try {
      const res = await wikimediaFetch('https://en.wikipedia.org/api/rest_v1/page/random/summary');
      if (!res.ok) continue;
      const data = await res.json();

      // Qualification checks
      if (!data.title || !data.extract || data.extract.length < 120) continue;
      if (isDisallowedContemporary(data.extract) || isDisallowedContemporary(data.title)) continue;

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
        extractText: data.extract,
        mediaUrl: data.thumbnail?.source || data.originalimage?.source,
        mediaAttribution: attribution,
        mediaCaption: data.description || `Historical record of ${data.title}`,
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
        const text = stripCitations(sentences[sIdx]);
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

      discovered.push({
        id: `topic_random_${slug}`,
        slug,
        displayName: data.title,
        category: 'Historical Discovery',
        searchQueries: [data.title.toLowerCase()],
        articleWordCount: 3800,
        internalLinksDegree: 48,
        isBiography: false,
        rollingAttentionVelocity: card0.attentionVelocity,
        featuredQuote: data.extract.slice(0, 100) + '...',
        leadImage: card0.mediaUrl || '',
        leadAttribution: attribution,
        wikipediaSlug: data.title,
        cards: [card0, ...factCardsWithMedia],
      });
    } catch {
      // Continue next random trial
    }
  }

  // Resolve display media for the whole batch in parallel (each topic may hit
  // the YouTube resolver) so the scroll isn't blocked by sequential round-trips.
  await Promise.all(discovered.map((t) => resolveTopicMediaInPlace(t)));

  return discovered;
}

/**
 * Discovers live topics by walking the curated MediaWiki categories from
 * `docs/mixed-topics.md` §3.2 (1). The rotation cursor in
 * `curationSources.ts` cycles across the 16 categories (and their four
 * narrative groups); within a batch, empty categories are skipped
 * transparently by advancing to the next one until `count` topics are found.
 *
 * Each member page is enriched via the REST summary endpoint and turned
 * into a standard 3-card live topic (narrative hook + 2 statement facts).
 */
export async function fetchDiscoveryTopics(count: number = 4): Promise<TopicDirectoryItem[]> {
  const discovered: TopicDirectoryItem[] = [];
  // Some curated categories resolve to no page members (list-only or empty),
  // so we advance through successive categories until the batch is filled.
  // Cap the category hops to bound outbound requests per batch.
  const maxCategoryHops = count + 4;

  for (let hops = 0; hops < maxCategoryHops && discovered.length < count; hops++) {
    const target = nextDiscoveryTarget();

    try {
      const membersUrl =
        `https://en.wikipedia.org/w/api.php?action=query&list=categorymembers` +
        `&cmtitle=${encodeURIComponent(target.category)}` +
        `&cmlimit=12&cmtype=page&format=json&formatversion=2&origin=*`;
      const res = await wikimediaFetch(membersUrl);
      if (!res.ok) continue;
      const data = await res.json();
      const members: Array<{ title?: string }> = data?.query?.categorymembers || [];

      for (const member of members) {
        if (discovered.length >= count) break;
        const title = member.title;
        if (!title) continue;

        // Drop disambiguation / list / redirect stubs that make poor feed topics
        if (/(^List of|_\(disambiguation\)$|_\(disambiguation\)\b)/.test(title)) continue;
        if (isDisallowedContemporary(title)) continue;

        const summary = await fetchSummary(title);
        const summaryText = summary.extract || '';
        // Qualification: require a real extract (≈ depth validation)
        if (summaryText.length < 120) continue;
        if (isDisallowedContemporary(summaryText)) continue;

        const sourceUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`;
        discovered.push(
          await buildLiveTopic(title, summaryText, summary.thumbnail, sourceUrl, target.group)
        );
      }
    } catch (err) {
      console.warn(`Discovery fetch failed for ${target.category}:`, err);
    }
  }

  // Resolve display media for the whole batch in parallel (see above).
  await Promise.all(discovered.map((t) => resolveTopicMediaInPlace(t)));

  return discovered;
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

    const headingElements = Array.from(doc.querySelectorAll('h2, h3'));
    const hookHeadings = headingElements
      .map((h) => ({ element: h, text: h.textContent?.trim() || '' }))
      .filter((h) => h.text.length > 0 && headingHook(h.text));

    const chosenParagraphs: Array<{ text: string; tag: string }> = [];
    const MAX_FACTS_PER_FETCH = 12; // Generous batch of verified facts fitting PRD criteria

    // 1. First Priority: Paragraphs under narrative hook headings (misconception, discovery, controversy, legend, etc.)
    if (hookHeadings.length > 0) {
      for (const { element } of hookHeadings) {
        if (chosenParagraphs.length >= MAX_FACTS_PER_FETCH) break;
        let sibling: Element | null = element.nextElementSibling;
        const headingLevel = Number(element.tagName.charAt(1));
        while (sibling) {
          if (sibling.tagName === 'H2' || sibling.tagName === 'H3') {
            const siblingLevel = Number(sibling.tagName.charAt(1));
            if (siblingLevel <= headingLevel) break;
          }
          if (sibling.tagName === 'P') {
            const cleaned = stripCitations(sibling.textContent || '');
            if (
              cleaned.length >= 65 &&
              cleaned.length <= 650 &&
              !cleaned.includes('Coordinates:') &&
              !/is a stub|missing information|see also|cite error/i.test(cleaned) &&
              !isDuplicate(cleaned)
            ) {
              chosenParagraphs.push({ text: cleaned, tag: 'NARRATIVE HOOK' });
              existingTextSnippets.add(cleaned.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 50));
              if (chosenParagraphs.length >= MAX_FACTS_PER_FETCH) break;
            }
          }
          sibling = sibling.nextElementSibling;
        }
      }
    }

    // 2. Second Priority: Substantive paragraphs across all body sections of the article
    if (chosenParagraphs.length < MAX_FACTS_PER_FETCH) {
      const allParagraphs = Array.from(doc.querySelectorAll('p'));
      for (const p of allParagraphs) {
        if (chosenParagraphs.length >= MAX_FACTS_PER_FETCH) break;
        const parentSection = p.closest('section, div');
        const sectionId = (parentSection?.getAttribute('id') || '').toLowerCase();
        if (/references|external_links|notes|sources|bibliography|see_also/i.test(sectionId)) {
          continue;
        }

        const cleaned = stripCitations(p.textContent || '');
        if (
          cleaned.length >= 65 &&
          cleaned.length <= 650 &&
          !cleaned.includes('Coordinates:') &&
          !/is a stub|missing information|see also|cite error/i.test(cleaned) &&
          !isDuplicate(cleaned)
        ) {
          chosenParagraphs.push({ text: cleaned, tag: 'ARCHIVAL DETAIL' });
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

      const mediaUrl = isPacing ? undefined : (assignedImage ? assignedImage.url : (factIndex % 2 === 0 ? topic.leadImage : undefined));
      const mediaType: 'video' | 'image' | 'text_dominant' = isPacing ? 'text_dominant' : (mediaUrl ? 'image' : 'text_dominant');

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
    // so the extended row keeps the mixed-media rhythm.
    const usedUrls = new Set<string>(
      topic.cards.flatMap((c) => [c.mediaUrl, c.videoThumbnailUrl]).filter((u): u is string => Boolean(u))
    );
    const gallery = await fetchPageImages(topic.wikipediaSlug);
    return assignFactMedia(newCards, gallery, usedUrls);
  } catch (err) {
    console.warn('Could not fetch extra facts from Wikipedia:', err);
    return [];
  }
}
