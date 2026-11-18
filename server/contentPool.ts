import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { RiffleCard, RiffleFact, MediaOutcome, TopicChapter } from './types.js';
import { resolveMediaForCard, ResolvedMedia } from './mediaResolver.js';
import { lookupIndexedAsset, IndexedAsset } from './mediaIndex.js';
import { fetchArticleMedia, ArticleMediaItem } from './articleMedia.js';
import { getFailedUrls, clearFailedUrls } from './mediaFailureLog.js';
import { isMediaReported, stripReportedMediaFromCard } from './reportedMediaStore.js';
import { extractMediaKeys } from '../src/utils/mediaIdentity.js';
import { orderFactsChronologically, buildTakeaways, estimateReadSeconds } from './chronology.js';
import { harvestPreNarrated, refetchPreNarratedMedia } from './preNarrated.js';
import { SEED_TOPICS } from '../src/data/seedTopics.js';
import { applyTextOnlyFallback } from '../src/utils/mediaCadence.js';
import { boundHookText } from '../src/utils/sentenceChunk.js';
// Shared text pipeline (docs/pre-narrated-sources-plan.md §7.1): the same
// sanitization/sentence rules as the Wikipedia harvest, now reusable by the
// pre-narrated source fetchers. Re-exported to preserve this module's surface.
export {
  sanitizeText,
  splitProtectedSentences,
  normalizeContentFingerprint,
  hasOverviewOverlap,
  resolveLeadingPronouns,
  normalizeTopicKey,
  standardizeFacts,
  MIN_FACTS,
  MAX_FACTS,
  meetsMinFacts,
  isVerbatimCard,
} from './textUtils.js';
import {
  sanitizeText,
  splitProtectedSentences,
  normalizeContentFingerprint,
  hasOverviewOverlap,
  normalizeTopicKey,
  standardizeFacts,
  extractHookRemainder,
  MAX_FACTS,
  MIN_FACTS,
  meetsMinFacts,
  isVerbatimCard,
} from './textUtils.js';
import {
  CURRENT_QUALITY_VERSION,
  RejectReason,
  extractParagraphsFromMediaWikiHtml,
  extractArticleChaptersFromHtml,
  extractCandidatesFromText,
  runDeterministicPipeline,
  evaluateStructuralGate,
  resolveOpenerConservatively,
  scoreCandidate,
  assignContentLabel,
  scoreTopicQuality,
  detectDisputeLabel,
  evaluateTopicEligibility,
  isDisallowedContemporaryTopic,
  isDisallowedViolenceOrDeathTopic,
  BOILERPLATE_PATTERNS,
  DEFAULT_MIN_FACT_SCORE,
  CandidateExtraction,
} from '../src/utils/snippetPipeline.js';
import { curateArticleWithAi, isAiCurationEnabled } from './aiCurator.js';

import { DATA_DIR } from './paths.js';
const CONTENT_POOL_FILE = path.resolve(DATA_DIR, 'contentPool.json');
const ARCHIVE_SNAPSHOT_FILE = path.resolve(DATA_DIR, 'archive-snapshot.json');
const DAILY_FEATURES_FILE = path.resolve(DATA_DIR, 'dailyFeatures.json');

const WIKIMEDIA_USER_AGENT = 'Riffle/1.0 (Educational Public Domain Archive Viewer; https://wikipedia.org; mailto:contact@riffle.local)';

/**
 * A distinct archival image harvested from a Wikipedia article's gallery
 * (docs/mixed-media.md §3.1), paired with a fact card.
 */
export interface GalleryImage {
  url: string;
  attribution: string;
  caption: string;
  filename?: string; // bare filename (no extension) — used for keyword relevance scoring
  section?: string; // article section the image appears under (Phase 3.4 section matching)
  mediaType?: 'image' | 'video';
  videoUrl?: string;
  videoThumbnailUrl?: string;
}

// MediaWiki interface artifacts & decorative flags/seals that must never be displayed
// unless the topic itself is explicitly about flags, seals, coats of arms, or emblems.
const GALLERY_INTERFACE_BLOCKLIST =
  /(ambox|disambig|edit-|crystal_clear|icon|logo|map of|commons-logo|wikipedia)/i;
const GALLERY_SYMBOL_BLOCKLIST =
  /(flag|coat_of_arms|coat of arms|seal of|emblem|crest)/i;
const TOPIC_FLAG_OR_EMBLEM_RE =
  /\b(flag|coat of arms|seal|emblem|heraldry|banner|ensign)\b/i;

export function isBlockedGalleryFilename(filename: string, topicTitle?: string): boolean {
  if (!filename) return false;
  if (GALLERY_INTERFACE_BLOCKLIST.test(filename)) return true;
  if (GALLERY_SYMBOL_BLOCKLIST.test(filename)) {
    if (topicTitle && TOPIC_FLAG_OR_EMBLEM_RE.test(topicTitle)) return false;
    return true;
  }
  return false;
}

const PERMISSIVE_IMAGE_LICENSE = /public domain|cc0|cc by/i;

/**
 * Harvests the page's image gallery via the MediaWiki Action API
 * (`prop=images` + `prop=imageinfo&iiprop=url|mime|extmetadata`), filtering
 * out UI icons, logos, flags, and non-permissively-licensed files. Returns up
 * to `limit` distinct images, excluding the page's lead image (which belongs
 * to the topic's hook card).
 */
export async function fetchPageGallery(
  pageTitle: string,
  excludeUrl?: string,
  limit = 10
): Promise<GalleryImage[]> {
  try {
    const imagesUrl =
      `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(pageTitle)}` +
      `&prop=images&imlimit=${limit * 3}&format=json&formatversion=2`;
    const res = await fetch(imagesUrl, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } });
    if (!res.ok) return [];
    const data = await res.json();

    const titles: string[] = (data?.query?.pages?.[0]?.images || [])
      .map((im: { title: string }) => im.title)
      .filter((t: string) => /^File:/i.test(t) && !isBlockedGalleryFilename(t, pageTitle))
      .slice(0, limit * 3);

    if (titles.length === 0) return [];

    const infoUrl =
      `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(titles.join('|'))}` +
      `&prop=imageinfo&iiurlwidth=960&iiprop=url|mime|size|extmetadata&format=json&formatversion=2`;
    const infoRes = await fetch(infoUrl, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } });
    if (!infoRes.ok) return [];
    const infoData = await infoRes.json();

    const stripTags = (html: string) => html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

    const results: GalleryImage[] = [];
    for (const p of infoData?.query?.pages || []) {
      const ii = p.imageinfo?.[0];
      if (!ii) continue;
      if (ii.mime && !ii.mime.startsWith('image/')) continue;

      const license = ii.extmetadata?.LicenseShortName?.value || '';
      // Keep only public-domain / Creative Commons imagery (no fair use).
      if (license && !PERMISSIVE_IMAGE_LICENSE.test(license)) continue;

      const url: string | undefined = ii.thumburl || ii.url;
      if (!url || url === excludeUrl || isMediaReported(url)) continue;

      // Quality threshold (docs/riffle-v2.md §3.1): reject assets whose
      // original dimensions fall below 800x600 (unknown dims pass through —
      // the client error shield is the final legibility backstop).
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
        caption: (desc.slice(0, 140) || p.title.replace(/^File:/i, '').replace(/\.[a-z0-9]+$/i, '')) || undefined,
        filename: p.title.replace(/^File:/i, '').replace(/\.[a-z0-9]+$/i, ''),
      });

      if (results.length >= limit) break;
    }
    return results;
  } catch {
    return [];
  }
}

/**
 * Pairs each fact with a distinct gallery image (docs/mixed-media.md §3.1),
 * with sentence-level keyword relevance mapping (docs/riffle-v2.md §3.1):
 * each fact is scored against every unused gallery image by token overlap
 * between the fact text and the image's filename + caption. A match needs
 * >= 2 overlapping tokens.
 *
 * Rule (docs/mixed-media.md §3.3): every card gets an image by default —
 * facts that no section/keyword match claimed still receive a remaining
 * in-article image (in-article media is on-topic by construction) rather
 * than falling back to text-only. Only facts with no image available at all
 * (empty gallery) are marked text_dominant.
 */
function tokenizeForMatching(text: string): Set<string> {
  return new Set(
    (text || '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2)
  );
}

/**
 * Maps in-article media (with section context) to the gallery shape used by
 * assignFactMedia (Phase 3.4). Excludes the card's lead image and reported files.
 */
export function galleryFromArticleMedia(
  items: ArticleMediaItem[],
  excludeUrl?: string,
  topicTitle?: string
): GalleryImage[] {
  return items
    .filter(
      (it) =>
        (it.type === 'image' || (it.type === 'video' && /\.(webm|mp4|ogv)(\?|$)/i.test(it.url))) &&
        it.url &&
        it.url !== excludeUrl &&
        !isMediaReported(it.url) &&
        !isBlockedGalleryFilename(it.filename || '', topicTitle)
    )
    .map((it) => ({
      url: it.type === 'video' ? it.url : (it.thumbUrl || it.url),
      attribution: it.artist ? `${it.artist} · ${it.license} · via Wikipedia` : `Wikipedia · ${it.license}`,
      caption: it.caption || '',
      filename: it.filename,
      section: it.section || undefined,
      mediaType: it.type === 'video' ? 'video' : 'image',
      videoUrl: it.type === 'video' ? it.url : undefined,
      videoThumbnailUrl: it.type === 'video' ? (it.thumbUrl || undefined) : undefined,
    }));
}

export function assignFactMedia(facts: RiffleFact[], gallery: GalleryImage[]): RiffleFact[] {
  const used = new Set<number>();
  const assigned = facts.map((fact) => {
    const factTokens = tokenizeForMatching(`${fact.title} ${fact.text}`);

    // 1. Section match (Phase 3.4): prefer media in the section the fact belongs to.
    let bestIdx = -1;
    let bestScore = 0;
    gallery.forEach((img, gi) => {
      if (used.has(gi) || !img.section) return;
      const sectionTokens = tokenizeForMatching(img.section);
      const overlap = [...factTokens].filter((t) => sectionTokens.has(t)).length;
      if (overlap > bestScore) {
        bestScore = overlap;
        bestIdx = gi;
      }
    });

    let img: GalleryImage | undefined;
    if (bestIdx >= 0 && bestScore >= 2) {
      img = gallery[bestIdx];
    } else {
      // 2. Keyword-relevant media: score unused gallery items against the fact text.
      let kwIdx = -1;
      let kwScore = 0;
      gallery.forEach((img2, gi) => {
        if (used.has(gi)) return;
        const imgTokens = tokenizeForMatching(`${img2.filename || ''} ${img2.caption || ''}`);
        const overlap = [...factTokens].filter((t) => imgTokens.has(t)).length;
        if (overlap > kwScore) {
          kwScore = overlap;
          kwIdx = gi;
        }
      });
      if (kwIdx >= 0 && kwScore >= 2) img = gallery[kwIdx];
    }

    // V1 Media rule: never force random/repeated images onto unmatched facts;
    // keep unmatched facts cleanly text_dominant instead of repeating gallery cycling.
    if (!img) {
      return { ...fact, mediaUrl: undefined, mediaType: 'text_dominant' as const };
    }
    used.add(gallery.indexOf(img));
    if (img.mediaType === 'video' && img.videoUrl) {
      return {
        ...fact,
        mediaType: 'video' as const,
        mediaTier: 1 as const,
        mediaSource: 'Wikimedia Commons Video',
        videoUrl: img.videoUrl,
        videoThumbnailUrl: img.videoThumbnailUrl,
        mediaUrl: img.videoThumbnailUrl || img.videoUrl,
        mediaAttribution: img.attribution,
        mediaCaption: img.caption,
      };
    }
    return {
      ...fact,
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

export const NARRATIVE_GROUPS = [
  'HISTORICAL_MYSTERY',
  'SCIENTIFIC_PHENOMENON',
  'BIOGRAPHICAL_INTRIGUE',
  'CULTURAL_LORE',
] as const;

export type NarrativeGroup = (typeof NARRATIVE_GROUPS)[number];

export const DISCOVERY_CATEGORIES: Record<NarrativeGroup, string[]> = {
  HISTORICAL_MYSTERY: [
    'Category:Historical mysteries',
    'Category:Anomalies',
    'Category:Lost cities and towns',
    'Category:Unsolved problems in history',
    'Category:Archaeological mysteries',
  ],
  SCIENTIFIC_PHENOMENON: [
    'Category:Fringe science',
    'Category:Accidental discoveries',
    'Category:Unexplained phenomena',
    'Category:Cryptids',
  ],
  BIOGRAPHICAL_INTRIGUE: [
    'Category:Polymaths',
    'Category:Cartographers',
    'Category:Impostors',
    'Category:Hermits',
    'Category:People who disappeared mysteriously',
  ],
  CULTURAL_LORE: [
    'Category:Common misconceptions',
    'Category:Mythological objects',
    'Category:Literary hoaxes',
    'Category:Urban legends',
  ],
};

import { db } from '../src/db/index.ts';
import { topics, cards, dailyFeatures, topicChapters } from '../src/db/schema.ts';
import { eq, isNull, desc, and, gt, asc } from 'drizzle-orm';

export const SECTION_HEADER_HOOKS = [
  'misconception',
  'discovery',
  'controversy',
  'legend',
  'myth',
  'purpose',
  'hoax',
  'legacy',
  'curse',
  'origin',
];

export const POOL_SIZE_MIN = 1000;

// In-memory index of permanent archive cards
let cardPool: RiffleCard[] = [];
let isRefreshing = false;

let isTestingPool = false;

/**
 * Merges externally-sourced cards into the permanent archive.
 * Dedupes by card id and normalized title and persists without evicting older topics.
 * Returns the number of cards actually added.
 */
export function mergeCardsIntoPool(cardsToMerge: RiffleCard[]): number {
  if (cardsToMerge.length === 0) return 0;
  const byId = new Set(cardPool.map((c) => c.id));
  const byTitle = new Set(cardPool.map((c) => normalizeTopicKey(c.title)));
  let added = 0;
  for (const card of cardsToMerge) {
    const key = normalizeTopicKey(card.title);
    if (byId.has(card.id) || byTitle.has(key)) continue;
    cardPool.push(card);
    byId.add(card.id);
    byTitle.add(key);
    added++;
  }
  if (added > 0 && !isTestingPool) {
    rebuildRelatedTopicGraph(cardPool);
    console.log(`[ContentPool] Merged ${added} externally-sourced card(s). Archive size: ${cardPool.length}`);
    persistPoolNow();
    syncCardsToDatabase(cardsToMerge).catch(() => {});
  }
  return added;
}

/**
 * Generates card ID using SHA-256 hash of (Wikipedia Page Title + Section Index)
 */
export function generateCardId(pageTitle: string, sectionIndex: number | string): string {
  return crypto
    .createHash('sha256')
    .update(`${pageTitle.trim()}_${sectionIndex}`)
    .digest('hex');
}


/**
 * Fallback attribution for harvested cards. The lead image is the Wikipedia
 * page's own thumbnail and its license is not verified here, so the label
 * states only what is known — never an invented archive.
 */
function getAttributionForTopic(_title: string, _group: string): string {
  return 'Via Wikipedia';
}

/**
 * Builds baseline cards from the pre-curated seed topics.
 *
 * Every seed topic runs through the full media-resolution cascade
 * (resolveMediaForCard) so the Wikimedia / NASA / YouTube channels are
 * actually queried — a seed is only rendered as a static image when no
 * channel returns a relevant match. A random 15% pacing card (matching the
 * discovery pipeline) is rendered text-dominant; no specific topic is
 * hardcoded to a media type.
 */
async function buildSeedCards(): Promise<RiffleCard[]> {
  const categoryToGroup: Record<string, NarrativeGroup> = {
    'Ancient Engineering': 'HISTORICAL_MYSTERY',
    'Historical Enigmas': 'HISTORICAL_MYSTERY',
    'Maritime Legends': 'HISTORICAL_MYSTERY',
    'Roman Imperial Crisis': 'HISTORICAL_MYSTERY',
    'Ancient Archaeology': 'HISTORICAL_MYSTERY',
    'Atmospheric Astrophysics': 'SCIENTIFIC_PHENOMENON',
    'Experimental Virology': 'SCIENTIFIC_PHENOMENON',
    'Oceanic Anomalies': 'SCIENTIFIC_PHENOMENON',
    'Extreme Earth': 'SCIENTIFIC_PHENOMENON',
    'Cosmic Anomalies': 'SCIENTIFIC_PHENOMENON',
    'Space Archaeology': 'SCIENTIFIC_PHENOMENON',
    'Theoretical Astrophysics': 'SCIENTIFIC_PHENOMENON',
    'Notable Historical Figures': 'BIOGRAPHICAL_INTRIGUE',
    'Global Exploration': 'BIOGRAPHICAL_INTRIGUE',
    'Arctic Exploration': 'BIOGRAPHICAL_INTRIGUE',
    'Medieval Economics': 'CULTURAL_LORE',
    'Historical Economics': 'CULTURAL_LORE',
    'Renaissance Cartography': 'CULTURAL_LORE',
  };

  return Promise.all(
    SEED_TOPICS.map(async (topic, topicIdx) => {
      const narrativeGroup = categoryToGroup[topic.category] || 'HISTORICAL_MYSTERY';
      const card0 = topic.cards[0];
      const factCards = topic.cards.slice(1);

      const cardId = generateCardId(topic.displayName, 1);

      const facts: RiffleFact[] = factCards.map((fc, idx) => {
        const factReported = isMediaReported(fc.mediaUrl);
        return {
          id: generateCardId(topic.displayName, idx + 2),
          title: fc.title || `Fact #${idx + 1}`,
          text: sanitizeText(fc.extractText),
          focusTag: fc.focusTag || 'HISTORICAL DETAIL',
          // Seed topics carry hand-curated per-fact media (docs/mixed-media.md §3.2),
          // including the text_dominant pacing cards; strip if globally reported.
          mediaUrl: factReported ? undefined : fc.mediaUrl,
          mediaType: factReported ? 'text_dominant' : fc.mediaType,
          mediaTier: factReported ? undefined : fc.mediaTier,
          mediaSource: factReported ? undefined : fc.mediaSource,
          mediaAttribution: factReported ? undefined : fc.mediaAttribution,
          mediaCaption: factReported ? undefined : fc.mediaCaption,
        };
      });

      // Phase 1.1: no random pacing — resolve real media for every seed
      // topic. Text-only is a pure fallback (applyTextOnlyFallback at serve
      // time), never a coin flip.

      const safeLeadImage = isMediaReported(topic.leadImage) ? undefined : topic.leadImage;
      const safeCard0MediaUrl = isMediaReported(card0?.mediaUrl) ? undefined : card0?.mediaUrl;

      const resolvedMedia = await resolveMediaForCard(
        topic.displayName,
        topic.category,
        false,
        safeLeadImage,
        topic.cards[0]?.extractText || topic.featuredQuote,
        { mode: 'ingest' }
      );

      const fallbackImg = safeCard0MediaUrl || safeLeadImage;
      const hasResolvedMedia = Boolean(
        resolvedMedia.mediaUrl || resolvedMedia.videoUrl || resolvedMedia.youtubeVideoId
      );

      const hookText = boundHookText(sanitizeText(card0?.extractText || topic.featuredQuote));
      const disputeLabel = detectDisputeLabel(
        `${hookText} ${facts.map((f) => f.text).join(' ')}`,
        [topic.category]
      );

      const card: RiffleCard = {
        id: cardId,
        title: topic.displayName,
        sourceUrl: card0?.sourceUrl || `https://en.wikipedia.org/wiki/${encodeURIComponent(topic.wikipediaSlug || topic.displayName)}`,
        imageUrl: resolvedMedia.mediaUrl || (resolvedMedia.mediaType !== 'text_dominant' ? fallbackImg : undefined),
        mediaType: hasResolvedMedia || fallbackImg ? resolvedMedia.mediaType : 'text_dominant',
        mediaTier: resolvedMedia.mediaTier,
        mediaSource: resolvedMedia.mediaSource,
        videoUrl: resolvedMedia.videoUrl,
        videoThumbnailUrl: resolvedMedia.videoThumbnailUrl || (resolvedMedia.videoUrl || resolvedMedia.youtubeVideoId ? fallbackImg : undefined),
        youtubeVideoId: resolvedMedia.youtubeVideoId,
        qid: resolvedMedia.qid,
        instanceOf: resolvedMedia.instanceOf,
        hookSection: {
          title: card0?.headlineHook || topic.displayName,
          rawText: hookText,
        },
        metadata: {
          curationType: 'automatic',
          slotIndex: topicIdx + 1,
          narrativeGroup,
          parentCategory: topic.category,
        },
        facts,
        leadAttribution: resolvedMedia.attribution || topic.leadAttribution || getAttributionForTopic(topic.displayName, narrativeGroup),
        focusTag: card0?.focusTag || narrativeGroup.replace('_', ' '),
        addedAt: '2026-01-01T00:00:00.000Z',
        publishedAt: '2026-01-01T00:00:00.000Z',
        disputeLabel,
        hasMoreChapters: true,
        qualityVersion: CURRENT_QUALITY_VERSION,
      };

      // Standardized 5–10 fact structure + declared total (docs/riffle-improvements.md §3)
      const std = standardizeFacts(card);
      return { ...std, qualityVersion: CURRENT_QUALITY_VERSION };
    })
  );
}

async function fetchRelatedTopics(pageTitle: string, canonicalTitle: string): Promise<string[]> {
  try {
    const url = `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(pageTitle)}&prop=wikitext&format=json&origin=*`;
    const res = await fetch(url, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } });
    if (!res.ok) return [];
    const data = await res.json();
    let wikitext: string = data?.parse?.wikitext?.['*'] || '';
    if (!wikitext) return [];

    // Strip reference markup and template/navbox expansions — their links are
    // sources & boilerplate, not related content.
    wikitext = wikitext.replace(/<ref\b[^>]*\/>/g, '').replace(/<ref\b[\s\S]*?<\/ref>/g, '').replace(/\{\{[\s\S]*?\}\}/g, '');

    const canonical = canonicalTitle.toLowerCase();
    const counts = new Map<string, { title: string; count: number }>();
    const linkRe = /\[\[([^\]|#]+)(?:\|[^\]]+)?\]\]/g;
    let m: RegExpExecArray | null;
    while ((m = linkRe.exec(wikitext)) !== null) {
      const title = m[1].trim();
      if (!title || title.toLowerCase() === canonical) continue;
      if (/^(file|image|category|template|help|wikipedia|portal|wikiuser|wikinews|wiktionary|wikisource|wikibooks|wikidata|wikivoyage|media|user|property|schema|draft):/i.test(title)) continue;
      if (/^(list of|timeline of)/i.test(title)) continue;
      if (isDisallowedViolenceOrDeathTopic(title)) continue;
      const key = title.toLowerCase();
      const entry = counts.get(key);
      if (entry) entry.count += 1;
      else counts.set(key, { title, count: 1 });
    }

    return [...counts.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 5)
      .map((e) => e.title);
  } catch {
    return [];
  }
}

interface BatchTopicMetadata {
  title: string;
  lengthBytes?: number;
  langLinksCount?: number;
  recentPageviews?: number;
  isFeatured?: boolean;
  isGood?: boolean;
  categories?: string[];
}

async function fetchBatchTopicMetadata(titles: string[]): Promise<Map<string, BatchTopicMetadata>> {
  const out = new Map<string, BatchTopicMetadata>();
  if (titles.length === 0) return out;
  try {
    const chunk = titles.slice(0, 20);
    const url =
      `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(chunk.join('|'))}` +
      `&prop=info|langlinks|pageviews|categories&lllimit=max&pvipdays=7&cllimit=50&format=json&formatversion=2`;
    const res = await fetch(url, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } });
    if (!res.ok) return out;
    const data = await res.json();
    for (const p of data?.query?.pages || []) {
      if (!p?.title || p.missing) continue;
      const pvObj = p.pageviews || {};
      const recentPageviews = Object.values(pvObj).reduce<number>(
        (sum, v) => sum + (typeof v === 'number' ? v : 0),
        0
      );
      const rawCats: string[] = (p.categories || []).map((c: { title?: string }) => c.title || '').filter(Boolean);
      const catsLower = rawCats.map((c) => c.toLowerCase());
      out.set(p.title, {
        title: p.title,
        lengthBytes: typeof p.length === 'number' ? p.length : undefined,
        langLinksCount: Array.isArray(p.langlinks) ? p.langlinks.length : 0,
        recentPageviews,
        isFeatured: catsLower.some((c) => c.includes('featured articles')),
        isGood: catsLower.some((c) => c.includes('good articles')),
        categories: rawCats,
      });
    }
  } catch {
    // Metadata pre-scoring is best-effort
  }
  return out;
}

async function fetchArticleHtml(pageTitle: string): Promise<{ html: string; sectionTitles: string[] }> {
  let html = '';
  let sectionTitles: string[] = [];

  try {
    const restRes = await fetch(
      `https://en.wikipedia.org/api/rest_v1/page/html/${encodeURIComponent(pageTitle)}`,
      { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT, Accept: 'text/html' } }
    );
    if (restRes.ok) {
      html = await restRes.text();
      for (const m of html.matchAll(/<h[2-4]\b[^>]*>([\s\S]*?)<\/h[2-4]>/gi)) {
        const s = sanitizeText(m[1]);
        if (s) sectionTitles.push(s);
      }
    }
  } catch {
    // Fall back to Action API below
  }

  if (!html) {
    try {
      const parseUrl =
        `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(pageTitle)}` +
        `&redirects=1&prop=sections|text&format=json&origin=*`;
      const parseRes = await fetch(parseUrl, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } });
      if (parseRes.ok) {
        const data = await parseRes.json();
        html = data?.parse?.text?.['*'] || '';
        sectionTitles = (data?.parse?.sections || [])
          .map((s: { line?: string }) => sanitizeText(s.line || ''))
          .filter(Boolean);
      }
    } catch {
      // Fall back to summary-only
    }
  }

  return { html, sectionTitles };
}

export async function fetchWikipediaCard(
  pageTitle: string,
  narrativeGroup: NarrativeGroup,
  parentCategory: string,
  precomputedMeta?: BatchTopicMetadata
): Promise<RiffleCard | null> {
  try {
    // 1. Fetch Summary for image & base extract
    const summaryUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(pageTitle)}`;
    const summaryRes = await fetch(summaryUrl, {
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
    });
    if (!summaryRes.ok) return null;
    const summaryData = await summaryRes.json();

    // The REST summary's `title` is the DISPLAY title ("The Kola Superdeep
    // Borehole"), which is NOT a valid page title: Action API calls that need
    // the exact page title (action=parse for article media, related topics,
    // section HTML) silently fail with it. Keep the real page title canonical;
    // the display form is used only for the user-facing card title.
    const displayTitle = summaryData.title || pageTitle;
    const canonicalTitle = pageTitle;
    const rawSummaryText = summaryData.extract || '';
    if (rawSummaryText.length < 110 || /is a stub\b|may refer to:\b/i.test(rawSummaryText)) {
      return null;
    }

    const meta = precomputedMeta || (await fetchBatchTopicMetadata([canonicalTitle])).get(canonicalTitle);
    const categories = meta?.categories || [parentCategory];

    // Strict V1 safety & depth gate via shared evaluateTopicEligibility
    const preEligibility = evaluateTopicEligibility({
      title: canonicalTitle,
      extract: rawSummaryText,
      categories,
      lengthBytes: meta?.lengthBytes,
    });
    if (!preEligibility.eligible) {
      return null;
    }

    const imageUrl = summaryData.thumbnail?.source || summaryData.originalimage?.source;
    const sourceUrl =
      summaryData.content_urls?.desktop?.page ||
      `https://en.wikipedia.org/wiki/${encodeURIComponent(canonicalTitle)}`;

    // 2. Fetch full article HTML & metadata (structure-aware extraction, Decision 2)
    const { html, sectionTitles } = await fetchArticleHtml(canonicalTitle);

    const fullEligibility = evaluateTopicEligibility({
      title: canonicalTitle,
      extract: rawSummaryText,
      categories,
      infoboxOrHtml: html ? html.slice(0, 6000) : '',
      lengthBytes: meta?.lengthBytes,
    });
    if (!fullEligibility.eligible) {
      return null;
    }

    const topicQuality = scoreTopicQuality({
      title: canonicalTitle,
      extract: rawSummaryText,
      isFeatured: meta?.isFeatured,
      isGood: meta?.isGood,
      lengthBytes: meta?.lengthBytes,
      langLinksCount: meta?.langLinksCount,
      recentPageviews: meta?.recentPageviews,
      sectionTitles,
    });
    if (!topicQuality.passed) {
      return null;
    }

    const summarySentences = splitProtectedSentences(rawSummaryText, canonicalTitle)
      .map((s: string) => sanitizeText(s))
      .filter((s: string) => s.length > 30 && !/cite error|is a stub/i.test(s));

    // Card 0 hook snippet takes up to ~45 words / 260 chars at strict sentence boundaries
    const hookSnippet = boundHookText(
      summarySentences.length > 0 ? summarySentences.join(' ') : rawSummaryText
    );

    const hookSectionTitle =
      sectionTitles.find((t) =>
        SECTION_HEADER_HOOKS.some((hook) => t.toLowerCase().includes(hook))
      ) || canonicalTitle;

    // 3. Extract paragraph candidates from article HTML + lead summary
    const isCuratedArticle = Boolean(meta?.isFeatured || meta?.isGood);
    const htmlCandidates: CandidateExtraction[] = html
      ? extractParagraphsFromMediaWikiHtml(
          html,
          canonicalTitle,
          isCuratedArticle ? 'featured' : 'wikipedia_html'
        )
      : [];
    const summaryCandidates: CandidateExtraction[] = extractCandidatesFromText(
      rawSummaryText,
      canonicalTitle,
      'Lead',
      isCuratedArticle ? 'featured' : 'wikipedia_summary'
    );

    // 4. Shared deterministic gate + surprise scoring + MMR selection
    const pipeline = runDeterministicPipeline([...htmlCandidates, ...summaryCandidates], {
      articleTitle: canonicalTitle,
      leadSummary: hookSnippet,
      maxFacts: 8,
    });

    if (Object.keys(pipeline.rejectCounts).length > 0) {
      console.log(`[Pipeline] "${canonicalTitle}" gated=${pipeline.gatedCount} rejects=${JSON.stringify(pipeline.rejectCounts)}`);
    }

    // 5. Optional primary LLM curation at harvest (Decision 8), with strict grounding & fallback
    let finalFacts: RiffleFact[] = [];
    if (isAiCurationEnabled() && pipeline.shortlisted.length >= MIN_FACTS) {
      const aiResult = await curateArticleWithAi({
        articleTitle: canonicalTitle,
        leadSummary: hookSnippet,
        candidates: pipeline.shortlisted,
      });
      if (aiResult.skippedByLlm) {
        console.log(`[AiCurator] Skipped "${canonicalTitle}": ${aiResult.skipReason}`);
        return null;
      }
      if (aiResult.rejectedByGrounding.length > 0) {
        console.log(
          `[AiCurator] "${canonicalTitle}" discarded ${aiResult.rejectedByGrounding.length} ungrounded fact(s).`
        );
      }
      if (aiResult.usedLlm && aiResult.facts.length >= MIN_FACTS) {
        finalFacts = aiResult.facts.map((f, idx) => ({
          id: generateCardId(canonicalTitle, 100 + idx),
          title: `${canonicalTitle} — Insight ${idx + 1}`,
          text: f.text,
          focusTag: f.label,
          score: f.score,
          labelSource: f.labelSource,
        }));
      }
    }

    if (finalFacts.length < MIN_FACTS) {
      finalFacts = pipeline.selected.map((item, idx) => ({
        id: generateCardId(canonicalTitle, 200 + idx),
        title: `${canonicalTitle} — Insight ${idx + 1}`,
        text: item.text,
        focusTag: item.label,
        score: item.score,
        labelSource: item.labelSource,
        sectionIndex: item.sectionIndex,
        sectionTitle: item.sectionTitle,
        paragraphIndex: item.paragraphIndex,
        orderIndex: item.orderIndex,
      }));
    }

    // Hard 5-fact floor: never pad with weak sentences
    if (finalFacts.length < MIN_FACTS) return null;

    // Pair per-fact archival media (section-aware, Phase 3.4), preserving
    // original structural Setup -> Turn -> Consequence ordering.
    const articleMedia = await fetchArticleMedia(canonicalTitle, { limit: 12 });
    const gallery = galleryFromArticleMedia(articleMedia, imageUrl, canonicalTitle);
    const orderedFacts = orderFactsChronologically(finalFacts);
    const factsWithMedia = assignFactMedia(orderedFacts, gallery);

    const usedMediaUrls = new Set<string>(
      [
        imageUrl,
        ...factsWithMedia.map((f) => f.mediaUrl),
        ...factsWithMedia.map((f) => f.videoUrl),
      ].filter((u): u is string => Boolean(u))
    );

    const chapters: TopicChapter[] = html
      ? extractArticleChaptersFromHtml(
          html,
          canonicalTitle,
          [hookSnippet, ...factsWithMedia.map((f) => f.text)],
          articleMedia,
          usedMediaUrls
        )
      : [];

    const disputeLabel = detectDisputeLabel(
      `${hookSnippet} ${factsWithMedia.map((f) => f.text).join(' ')}`,
      categories,
      sectionTitles
    );

    const relatedTopicsPromise = fetchRelatedTopics(canonicalTitle, canonicalTitle);
    const cardId = generateCardId(canonicalTitle, 1);

    const safeImageUrl = isMediaReported(imageUrl) ? undefined : imageUrl;
    const resolvedMedia = await resolveMediaForCard(
      canonicalTitle,
      parentCategory,
      false,
      safeImageUrl,
      rawSummaryText,
      { mode: 'ingest' }
    );

    const nowIso = new Date().toISOString();
    const card: RiffleCard = {
      id: cardId,
      title: displayTitle,
      sourceUrl,
      imageUrl:
        resolvedMedia.mediaUrl ||
        (resolvedMedia.mediaType !== 'text_dominant' ? safeImageUrl : undefined),
      mediaType: resolvedMedia.mediaType,
      mediaTier: resolvedMedia.mediaTier,
      mediaSource: resolvedMedia.mediaSource,
      qid: resolvedMedia.qid,
      instanceOf: resolvedMedia.instanceOf,
      videoUrl: resolvedMedia.videoUrl,
      videoThumbnailUrl: resolvedMedia.videoThumbnailUrl,
      youtubeVideoId: resolvedMedia.youtubeVideoId,
      hookSection: {
        title:
          hookSectionTitle !== canonicalTitle
            ? `${canonicalTitle}: ${hookSectionTitle}`
            : canonicalTitle,
        rawText: hookSnippet,
      },
      metadata: {
        curationType: 'automatic',
        slotIndex: 0,
        narrativeGroup,
        parentCategory,
        sourceName: 'en-wiki',
      },
      facts: factsWithMedia,
      takeaways: buildTakeaways(hookSnippet, factsWithMedia),
      estimatedReadSeconds: estimateReadSeconds(hookSnippet, factsWithMedia),
      leadAttribution:
        resolvedMedia.attribution || getAttributionForTopic(canonicalTitle, narrativeGroup),
      focusTag: narrativeGroup.replace('_', ' '),
      addedAt: nowIso,
      publishedAt: nowIso,
      disputeLabel,
      chapters: chapters.length > 0 ? chapters : undefined,
      hasMoreChapters: chapters.length > 0,
      relatedTopics: await relatedTopicsPromise,
      qualityVersion: CURRENT_QUALITY_VERSION,
      topicQualityScore: topicQuality.score,
    };

    const standardized = standardizeFacts(card);
    if (standardized.facts.length < MIN_FACTS) return null;

    return {
      ...standardized,
      qualityVersion: CURRENT_QUALITY_VERSION,
      takeaways: buildTakeaways(hookSnippet, standardized.facts),
      estimatedReadSeconds: estimateReadSeconds(hookSnippet, standardized.facts),
    };
  } catch {
    return null;
  }
}

function isValidCard(c: RiffleCard): boolean {
  if ((c.metadata?.sourceName as string) === 'loc' || c.id.startsWith('loc-') || c.mediaSource === 'Library of Congress') return false;
  const raw = c.hookSection.rawText.toLowerCase();
  const title = (c.hookSection.title || '').toLowerCase();
  if (/references|see also|external links|sources|notes/i.test(title)) return false;
  if (raw.includes('is a stub') || raw.includes('missing information') || raw.includes('skin-vector')) return false;
  if (c.hookSection.rawText.length < 50) return false;
  const cats = c.metadata?.parentCategory ? [c.metadata.parentCategory] : [];
  if (!evaluateTopicEligibility({ title: c.title, extract: c.hookSection.rawText, categories: cats }).eligible) {
    return false;
  }
  return true;
}

const GENERIC_TITLES = /^(career|characteristics|history|early history|overview|description|background|biography|early life|personal life|works|reception|legacy|etymology|origin|origins|summary|details|general|life|formation|features|classification|taxonomy|behavior|structure|distribution|development|folklore, legends, and mythology|folklore|legends|mythology)$/i;

export function cleanCard(c: RiffleCard): RiffleCard | null {
  const { card: unReported } = stripReportedMediaFromCard(c);

  const cats = unReported.metadata?.parentCategory ? [unReported.metadata.parentCategory] : [];
  if (
    !evaluateTopicEligibility({
      title: unReported.title,
      extract: unReported.hookSection?.rawText || '',
      categories: cats,
    }).eligible
  ) {
    return null;
  }

  // Verbatim sourced cards (docs/content_sourcing_prd.md §3.2): keep test compatibility
  // in cleanCard unit calls; production pool initialization expands legacy verbatim items.
  if (isVerbatimCard(unReported)) {
    return { ...unReported, takeaways: [] };
  }

  let hookTitle = sanitizeText(unReported.hookSection.title);
  if (!hookTitle || GENERIC_TITLES.test(hookTitle.trim()) || hookTitle.length < 5) {
    hookTitle = unReported.title;
  }

  const hasHookMedia = Boolean(
    unReported.imageUrl || unReported.videoUrl || unReported.youtubeVideoId
  );
  const mediaType =
    unReported.mediaType ||
    (unReported.videoUrl || unReported.youtubeVideoId
      ? 'video'
      : hasHookMedia
        ? 'image'
        : 'text_dominant');
  const mediaTier = unReported.mediaTier || (unReported.videoUrl ? 1 : hasHookMedia ? 4 : undefined);
  const mediaSource = unReported.mediaSource || (hasHookMedia ? 'Wikimedia Commons Archive' : undefined);
  const videoUrl = unReported.videoUrl;
  const videoThumbnailUrl = unReported.videoThumbnailUrl;

  const hookText = boundHookText(sanitizeText(unReported.hookSection.rawText));
  const seenFactFingerprints = new Set<string>();
  const keptFactTexts: string[] = [];

  // Rendered media identity (mirrors TopicRow's getMediaKey: direct video
  // wins, then YouTube id, then the image URL).
  const mediaId = (mediaUrl?: string, videoUrl?: string, ytId?: string): string =>
    videoUrl || (ytId ? `yt:${ytId}` : '') || mediaUrl || '';

  // Consecutive-repeat dedupe (docs/mixed-media.md §3.3): only an asset shown
  // by the IMMEDIATELY PRECEDING rendered card is demoted — TopicRow suppresses
  // exactly that case at render time, so demoting anything more just trades an
  // image card for a text-only one. Reusing an article's image on a
  // non-adjacent card is allowed and preferred: every card should carry an
  // image, and text-only is the last resort for cards with no usable media.
  // (The first fact follows the narrative hook in the rendered deck.)
  let prevKeptMediaKeys = new Set(
    extractMediaKeys(
      mediaId(
        unReported.imageUrl || unReported.videoThumbnailUrl,
        unReported.videoUrl,
        unReported.youtubeVideoId
      )
    )
  );

  const cleanedFacts = (unReported.facts || [])
    .map((f) => {
      // Per-fact media passes through; a fact whose asset repeats the
      // immediately preceding rendered card's asset (normalized across
      // Wikimedia thumb/original variants) or is globally reported degrades
      // to a text-dominant pacing card.
      const factId = mediaId(f.mediaUrl, f.videoUrl, f.youtubeVideoId);
      const factMediaKeys = new Set(extractMediaKeys(factId));
      const isConsecutiveDup =
        factId !== '' && Array.from(factMediaKeys).some((k) => prevKeptMediaKeys.has(k));
      const mediaUrl = f.mediaUrl && !isConsecutiveDup && !isMediaReported(f.mediaUrl) ? f.mediaUrl : undefined;
      // Track what this card actually renders: a demoted / media-less card
      // renders text-only, which resets the adjacency run (the next card may
      // repeat the earlier asset — it is no longer adjacent to its source).
      const keptId = mediaId(
        mediaUrl,
        f.videoUrl,
        f.youtubeVideoId
      );
      prevKeptMediaKeys = new Set(extractMediaKeys(keptId));
      return {
        ...f,
        title: sanitizeText(f.title),
        text: sanitizeText(f.text),
        mediaUrl,
        mediaType: mediaUrl ? (f.mediaType ?? 'image') : f.mediaType === 'video' ? 'video' : 'text_dominant',
      };
    })
    .filter((f) => f.text.length > 30 && !/cite error|is a stub|missing information|^\^|doi:\s*10\./i.test(f.text))
    .filter((f) => {
      // No repetition within a topic: drop facts that restate the hook or an
      // already-kept fact (robust phrase/similarity match, not just substring).
      if (hasOverviewOverlap(f.text, hookText, c.title)) return false;

      const fingerprint = normalizeContentFingerprint(f.text).slice(0, 80);
      if (!fingerprint || seenFactFingerprints.has(fingerprint)) return false;

      if (keptFactTexts.some((kept) => hasOverviewOverlap(f.text, kept, c.title))) return false;

      seenFactFingerprints.add(fingerprint);
      keptFactTexts.push(f.text);
      return true;
    });

  // Recover valid narrative sentences from legacy takeaways when a card's
  // facts list was left sparse/empty (e.g. older APOD harvests where facts were
  // dropped against an unbounded hook), skipping reference/archive artifacts.
  if (cleanedFacts.length < MIN_FACTS && Array.isArray(c.takeaways) && c.takeaways.length > 0) {
    let recoveredIdx = 0;
    for (const rawTakeaway of c.takeaways) {
      if (cleanedFacts.length >= MIN_FACTS) break;
      const cleanT = sanitizeText(rawTakeaway);
      if (
        cleanT.length < 35 ||
        /\barchived\b|wayback machine|\^\s*[A-Z]|doi:\s*10\.|isbn\b|cite error|is a stub|missing information/i.test(cleanT)
      ) {
        continue;
      }
      const remainder = extractHookRemainder(cleanT, hookText);
      const candidate = remainder ?? cleanT;
      if (!remainder && hasOverviewOverlap(candidate, hookText, c.title)) continue;

      const opener = resolveOpenerConservatively(candidate);
      if (!opener.resolved) continue;
      const gate = evaluateStructuralGate(opener.resolved, c.title);
      if (!gate.passed) continue;
      const resolved = gate.text;
      if (hasOverviewOverlap(resolved, hookText, c.title)) continue;

      const fingerprint = normalizeContentFingerprint(resolved).slice(0, 80);
      if (!fingerprint || seenFactFingerprints.has(fingerprint)) continue;
      if (cleanedFacts.some((f) => hasOverviewOverlap(resolved, f.text, c.title))) continue;

      const labelInfo = assignContentLabel(resolved, c.hookSection?.title);
      seenFactFingerprints.add(fingerprint);
      recoveredIdx += 1;
      cleanedFacts.push({
        id: `${c.id}_fact_recovered_${recoveredIdx}`,
        title: `${c.title} — Insight ${cleanedFacts.length + 1}`,
        text: resolved,
        focusTag: labelInfo.label,
        labelSource: labelInfo.labelSource,
        mediaUrl: undefined,
        mediaType: 'text_dominant',
      });
    }
  }

  // Standardized 5–10 fact structure + declared total
  // (docs/riffle-improvements.md §3): splits over-long facts with the same
  // chunker the client uses, re-dedupes, trims to MAX_FACTS, and computes
  // declaredCardCount from the actual list.
  const standardized = standardizeFacts({
    ...c,
    hookSection: { title: hookTitle, rawText: hookText },
    facts: cleanedFacts,
  });

  // Hard 5-fact floor (docs/riffle-improvements.md §3): cleaning can only
  // remove facts (dedupe / hook-overlap / length), and takeaways recovery
  // above is the only additional source text available. A card that still
  // cannot reach MIN_FACTS is rejected rather than published short.
  if (standardized.facts.length < MIN_FACTS) return null;

  // Always recompute takeaways and read time from the final standardized hook +
  // facts so Key Takeaways never cites facts omitted from the card deck.
  const takeaways = buildTakeaways(hookText, standardized.facts);
  const estimatedReadSeconds = estimateReadSeconds(hookText, standardized.facts);
  const disputeLabel =
    unReported.disputeLabel ??
    detectDisputeLabel(
      `${hookText} ${standardized.facts.map((f) => f.text).join(' ')}`,
      cats
    );

  return {
    ...standardized,
    mediaType,
    mediaTier,
    mediaSource,
    videoUrl,
    videoThumbnailUrl,
    hookSection: {
      title: hookTitle,
      rawText: hookText,
    },
    takeaways,
    estimatedReadSeconds,
    disputeLabel,
    chapters: unReported.chapters,
    hasMoreChapters:
      typeof unReported.hasMoreChapters === 'boolean'
        ? unReported.hasMoreChapters
        : Boolean(
            (unReported.chapters && unReported.chapters.length > 0) ||
              (unReported.sourceUrl && /wikipedia\.org\/wiki\//i.test(unReported.sourceUrl))
          ),
    publishedAt: unReported.publishedAt || unReported.addedAt,
    retiredAt: unReported.retiredAt ?? undefined,
  };
}

/**
 * Reads permanent vetted topics from PostgreSQL + data/contentPool.json + seeds,
 * enforces safety exclusions (living people & violence/atrocity/death), and expands
 * legacy single-card verbatim records asynchronously.
 */
export async function initContentPool(): Promise<void> {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      await fs.promises.mkdir(DATA_DIR, { recursive: true });
    }

    const seedCards = (await buildSeedCards()).map(cleanCard).filter((c): c is RiffleCard => c !== null);
    const existingById = new Map<string, RiffleCard>();
    const existingByTitle = new Map<string, RiffleCard>();
    const seedIds = new Set<string>();
    const seedTitleKeys = new Set<string>();
    seedCards.forEach((c) => {
      existingById.set(c.id, c);
      existingByTitle.set(normalizeTopicKey(c.title), c);
      seedIds.add(c.id);
      seedTitleKeys.add(normalizeTopicKey(c.title));
    });

    const mergeLoadedCard = (c: RiffleCard) => {
      const cleaned = cleanCard(c);
      if (!cleaned) return;
      const titleKey = normalizeTopicKey(cleaned.title);
      if (seedIds.has(c.id) || seedTitleKeys.has(titleKey)) {
        const seedCard = existingById.get(c.id) || existingByTitle.get(titleKey)!;
        const cleanedIsTextOnly =
          cleaned.mediaType === 'text_dominant' &&
          !cleaned.imageUrl &&
          !cleaned.videoUrl &&
          !cleaned.youtubeVideoId;
        if (cleanedIsTextOnly) {
          seedCard.mediaType = 'text_dominant';
          seedCard.imageUrl = undefined;
          seedCard.videoUrl = undefined;
          seedCard.videoThumbnailUrl = undefined;
          seedCard.youtubeVideoId = undefined;
          seedCard.mediaTier = undefined;
          seedCard.mediaSource = undefined;
          seedCard.leadAttribution = undefined;
        } else {
          if (cleaned.youtubeVideoId) {
            seedCard.youtubeVideoId = cleaned.youtubeVideoId;
            seedCard.mediaType = 'video';
          }
          if (cleaned.videoUrl) {
            seedCard.videoUrl = cleaned.videoUrl;
            seedCard.mediaType = 'video';
          }
          if (cleaned.imageUrl) seedCard.imageUrl = cleaned.imageUrl;
          if (cleaned.videoThumbnailUrl) seedCard.videoThumbnailUrl = cleaned.videoThumbnailUrl;
          if (cleaned.mediaType) seedCard.mediaType = cleaned.mediaType;
          if (cleaned.mediaTier) seedCard.mediaTier = cleaned.mediaTier;
          if (cleaned.mediaSource) seedCard.mediaSource = cleaned.mediaSource;
          if (cleaned.leadAttribution) seedCard.leadAttribution = cleaned.leadAttribution;
        }
        if (cleaned.chapters && cleaned.chapters.length > 0 && !seedCard.chapters?.length) {
          seedCard.chapters = cleaned.chapters;
          seedCard.hasMoreChapters = true;
        }
        const cleanedFactById = new Map((cleaned.facts || []).map((f) => [f.id, f]));
        seedCard.facts = (seedCard.facts || []).map((sf) => {
          const savedFact = cleanedFactById.get(sf.id);
          if (!savedFact) return sf;
          return {
            ...sf,
            mediaUrl: savedFact.mediaUrl,
            mediaType: savedFact.mediaType,
            mediaTier: savedFact.mediaTier,
            mediaSource: savedFact.mediaSource,
            videoUrl: savedFact.videoUrl,
            videoThumbnailUrl: savedFact.videoThumbnailUrl,
            youtubeVideoId: savedFact.youtubeVideoId,
            mediaAttribution: savedFact.mediaAttribution,
            mediaCaption: savedFact.mediaCaption,
          };
        });
      } else if (isValidCard(cleaned) && !cleaned.retiredAt) {
        if (!existingByTitle.has(titleKey)) {
          existingById.set(cleaned.id, cleaned);
          existingByTitle.set(titleKey, cleaned);
        }
      }
    };

    // 0. If PostgreSQL topics table is empty on boot, automatically hydrate from local JSON snapshot/seed
    try {
      const existingTopicRow = await db.select({ id: topics.id }).from(topics).limit(1);
      if (existingTopicRow.length === 0) {
        await hydrateArchiveFromSnapshot();
      }
    } catch {
      // Offline / no-DB test mode
    }

    // 1. Load non-retired archive from PostgreSQL first (primary permanent store)
    const retiredIdsInDb = new Set<string>();
    try {
      const dbRows = await db
        .select({
          cardContent: cards.content,
          retiredAt: topics.retiredAt,
          chapters: topics.chapters,
          disputeLabel: topics.disputeLabel,
          publishedAt: topics.publishedAt,
          tags: topics.tags,
          sourceLabel: topics.sourceLabel,
          relatedTopicIds: topics.relatedTopicIds,
        })
        .from(cards)
        .innerJoin(topics, eq(cards.topicId, topics.id));

      for (const row of dbRows) {
        const rawCard = row.cardContent as RiffleCard | null;
        if (!rawCard?.id) continue;
        if (row.retiredAt) {
          retiredIdsInDb.add(rawCard.id);
          continue;
        }
        mergeLoadedCard({
          ...rawCard,
          chapters: Array.isArray(row.chapters) ? (row.chapters as TopicChapter[]) : rawCard.chapters,
          disputeLabel: (row.disputeLabel as RiffleCard['disputeLabel']) ?? rawCard.disputeLabel,
          publishedAt: row.publishedAt ? new Date(row.publishedAt).toISOString() : rawCard.publishedAt,
          tags: Array.isArray(row.tags) ? row.tags : rawCard.tags,
          sourceLabel: row.sourceLabel ?? rawCard.sourceLabel,
          relatedTopicIds:
            Array.isArray(row.relatedTopicIds) && row.relatedTopicIds.length > 0
              ? row.relatedTopicIds
              : rawCard.relatedTopicIds,
        });
      }
    } catch (dbLoadErr) {
      console.warn('[ContentPool] Could not preload archive from PostgreSQL, falling back to JSON:', dbLoadErr);
    }

    // 2. Merge JSON snapshot / contentPool backup (excluding explicitly retired DB topics)
    const fallbackFiles = [ARCHIVE_SNAPSHOT_FILE, CONTENT_POOL_FILE];
    for (const filePath of fallbackFiles) {
      if (!fs.existsSync(filePath)) continue;
      try {
        const raw = await fs.promises.readFile(filePath, 'utf-8');
        const parsed = JSON.parse(raw);
        const loaded: RiffleCard[] = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.topics)
          ? parsed.topics
          : [];
        for (const c of loaded) {
          if (!c?.id || retiredIdsInDb.has(c.id)) continue;
          mergeLoadedCard(c);
        }
      } catch {
        // ignore malformed fallback snapshot
      }
    }

    cardPool = Array.from(existingByTitle.values()).map((c) => stripReportedMediaFromCard(c).card);
    rebuildRelatedTopicGraph(cardPool);
    await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
    await exportArchiveSnapshot(ARCHIVE_SNAPSHOT_FILE);
    console.log(`[ContentPool] Initialized permanent archive with ${cardPool.length} valid unique cards.`);

    syncCardsToDatabase(cardPool).catch((err) => console.warn('[ContentPool] DB sync warning:', err));

    setTimeout(() => {
      reresolveFailedMedia().catch((err) => console.error('[ContentPool] Media re-resolution error:', err));
    }, 30000);

    setImmediate(() => {
      runAsyncPoolCleanup().catch((err) => console.error('[PoolCleaner] Async cleanup error:', err));
    });

    // Replenish when small so the permanent archive continuously builds toward 1,000+ topics
    if (cardPool.length < 150) {
      setTimeout(() => {
        refreshContentPool().catch((err) => console.error('[ContentPool] Background fetch error:', err));
      }, 2000);
    }
  } catch (err) {
    console.error('[ContentPool] Initialization failed:', err);
    cardPool = await buildSeedCards();
    syncCardsToDatabase(cardPool).catch((err) => console.warn('[ContentPool] DB fallback sync warning:', err));
  }
}

export interface PoolCleanupStats {
  inspected: number;
  skippedUpToDate: number;
  upgraded: number;
  droppedTopics: number;
  prunedFacts: number;
  rejectCounts: Partial<Record<RejectReason, number>>;
}

/**
 * Versioned Asynchronous Pool Cleanup (Decision 11):
 * Re-validates only cards with qualityVersion < CURRENT_QUALITY_VERSION,
 * prunes individual bad facts via the structural quality gate, drops topics
 * falling below MIN_FACTS or failing hook checks, updates qualityVersion,
 * and persists + logs removal stats by rejectReason.
 */
export async function runAsyncPoolCleanup(options: {
  persist?: boolean;
  minScore?: number;
} = {}): Promise<PoolCleanupStats> {
  const stats: PoolCleanupStats = {
    inspected: 0,
    skippedUpToDate: 0,
    upgraded: 0,
    droppedTopics: 0,
    prunedFacts: 0,
    rejectCounts: {},
  };

  const minScore = options.minScore ?? DEFAULT_MIN_FACT_SCORE;
  const nextPool: RiffleCard[] = [];
  let mutated = false;

  for (const card of cardPool) {
    // Strictly enforce safety exclusions even on already-versioned cards
    const cats = card.metadata?.parentCategory ? [card.metadata.parentCategory] : [];
    if (
      !evaluateTopicEligibility({
        title: card.title,
        extract: card.hookSection?.rawText || '',
        categories: cats,
      }).eligible
    ) {
      stats.droppedTopics += 1;
      mutated = true;
      softRetireTopicInDb(card.id).catch(() => {});
      continue;
    }

    // Auto-expand any legacy single-card verbatim entries into complete 5+ card decks
    if (isVerbatimCard(card) || (card.facts?.length ?? 0) < MIN_FACTS) {
      stats.inspected += 1;
      mutated = true;
      try {
        const { expandVerbatimCardToDeck } = await import('./sourcing/cardBuilder.js');
        const expanded = await expandVerbatimCardToDeck(card);
        if (expanded && expanded.facts.length >= MIN_FACTS) {
          stats.upgraded += 1;
          nextPool.push(expanded);
          continue;
        }
      } catch {
        // Unable to expand
      }
      stats.droppedTopics += 1;
      softRetireTopicInDb(card.id).catch(() => {});
      continue;
    }

    const version = card.qualityVersion ?? 0;
    if (version >= CURRENT_QUALITY_VERSION) {
      stats.skippedUpToDate += 1;
      nextPool.push(card);
      continue;
    }

    stats.inspected += 1;
    mutated = true;

    const hookText = sanitizeText(card.hookSection?.rawText || '');
    if (hookText.length < 50 || BOILERPLATE_PATTERNS.some((re) => re.test(hookText))) {
      stats.droppedTopics += 1;
      stats.rejectCounts.boilerplate = (stats.rejectCounts.boilerplate || 0) + 1;
      softRetireTopicInDb(card.id).catch(() => {});
      continue;
    }

    const survivingFacts: RiffleFact[] = [];
    for (const fact of card.facts || []) {
      const gate = evaluateStructuralGate(fact.text, card.title);
      if (!gate.passed) {
        const reason = gate.rejectReason || 'metadata';
        stats.prunedFacts += 1;
        stats.rejectCounts[reason] = (stats.rejectCounts[reason] || 0) + 1;
        continue;
      }

      const scored = scoreCandidate(
        {
          text: gate.text,
          sectionTitle: card.hookSection?.title || '',
          paragraphIndex: 0,
          sourceKind:
            card.metadata?.sourceName === 'wiki-dyk'
              ? 'dyk'
              : card.metadata?.sourceName === 'apod'
                ? 'apod'
                : card.metadata?.sourceName === 'dpla'
                  ? 'dpla'
                  : 'wikipedia_html',
        },
        hookText,
        card.title
      );

      if (scored.score < minScore) {
        stats.prunedFacts += 1;
        continue;
      }

      const isLegacyTag =
        !fact.focusTag ||
        fact.focusTag === 'PRIMARY RECORD' ||
        fact.focusTag === 'ARCHIVAL DETAIL' ||
        fact.focusTag === 'GENESIS & BACKGROUND' ||
        fact.focusTag === 'HISTORICAL RECORD' ||
        fact.focusTag === 'OUTCOME';

      const derived = isLegacyTag
        ? assignContentLabel(gate.text, card.hookSection?.title)
        : { label: fact.focusTag!, labelSource: fact.labelSource || ('content' as const) };

      survivingFacts.push({
        ...fact,
        text: gate.text,
        focusTag: derived.label,
        labelSource: derived.labelSource,
        score: scored.score,
      });
    }

    const standardized = standardizeFacts({
      ...card,
      hookSection: { ...card.hookSection, rawText: hookText },
      facts: survivingFacts,
    });

    if (standardized.facts.length < MIN_FACTS) {
      stats.droppedTopics += 1;
      continue;
    }

    stats.upgraded += 1;
    nextPool.push({
      ...standardized,
      qualityVersion: CURRENT_QUALITY_VERSION,
      takeaways: buildTakeaways(hookText, standardized.facts),
      estimatedReadSeconds: estimateReadSeconds(hookText, standardized.facts),
    });
  }

  if (mutated) {
    cardPool = nextPool;
    if (options.persist !== false) {
      try {
        await fs.promises.mkdir(path.dirname(CONTENT_POOL_FILE), { recursive: true });
        await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
      } catch (err) {
        console.warn('[PoolCleaner] Persist failed:', err);
      }
      syncCardsToDatabase(cardPool).catch(() => {});
    }
    console.log(
      `[PoolCleaner] v${CURRENT_QUALITY_VERSION} cleanup: inspected=${stats.inspected}, upgraded=${stats.upgraded}, droppedTopics=${stats.droppedTopics}, prunedFacts=${stats.prunedFacts}, reasons=${JSON.stringify(stats.rejectCounts)}`
    );
  }

  return stats;
}

async function softRetireTopicInDb(topicId: string): Promise<void> {
  try {
    await db
      .update(topics)
      .set({ retiredAt: new Date() })
      .where(eq(topics.id, topicId));
  } catch {
    // best-effort when DB unavailable
  }
}

function deriveCompactSourceLabel(card: RiffleCard): string {
  if (card.sourceLabel) return card.sourceLabel;
  const sName = card.metadata?.sourceName;
  if (sName === 'apod') return 'NASA';
  if (sName === 'cleveland') return 'CMA';
  if (sName === 'wiki-dyk' || sName === 'simple-wiki' || sName === 'en-wiki') return 'Wiki';
  if (card.sourceUrl && /nasa\.gov/i.test(card.sourceUrl)) return 'NASA';
  if (card.sourceUrl && /clevelandart\.org/i.test(card.sourceUrl)) return 'CMA';
  return 'Wiki';
}

function deriveCardTags(card: RiffleCard): string[] {
  if (Array.isArray(card.tags) && card.tags.length > 0) return card.tags.slice(0, 12);
  const set = new Set<string>();
  if (card.metadata?.narrativeGroup) set.add(card.metadata.narrativeGroup);
  if (card.metadata?.parentCategory) {
    set.add(card.metadata.parentCategory.replace(/^Category:\s*/i, ''));
  }
  for (const f of card.facts || []) {
    if (f.focusTag) set.add(f.focusTag);
  }
  return Array.from(set).slice(0, 12);
}

const GRAPH_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'were', 'was', 'are', 'into',
  'about', 'history', 'historical', 'fact', 'insight', 'record', 'detail', 'mystery',
]);

function extractEntityTokens(card: RiffleCard): Set<string> {
  const raw = `${card.title} ${card.hookSection?.rawText || ''}`.toLowerCase();
  return new Set(
    raw
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4 && !GRAPH_STOPWORDS.has(w))
  );
}

/**
 * Computes 3–5 strongly related active archive topic IDs for a given card
 * using shared tags, parentCategory, narrativeGroup, wiki-link overlap, and
 * title/hook entity tokens. Only active (non-retired) archive IDs are emitted.
 */
export function computeRelatedArchiveIds(
  targetCard: RiffleCard,
  pool: RiffleCard[],
  limit = 5
): string[] {
  const activePool = pool.filter((c) => !c.retiredAt && c.id !== targetCard.id);
  if (activePool.length === 0) return [];

  const targetTags = new Set(deriveCardTags(targetCard).map((t) => t.toLowerCase()));
  const targetTokens = extractEntityTokens(targetCard);
  const targetLinks = new Set((targetCard.relatedTopics || []).map((t) => normalizeTopicKey(t)));
  const targetCat = (targetCard.metadata?.parentCategory || '').toLowerCase();
  const targetGroup = targetCard.metadata?.narrativeGroup || '';

  const scored = activePool.map((candidate) => {
    let score = 0;
    const candTags = deriveCardTags(candidate).map((t) => t.toLowerCase());
    for (const tag of candTags) {
      if (targetTags.has(tag)) score += 2.0;
    }
    if (targetCat && (candidate.metadata?.parentCategory || '').toLowerCase() === targetCat) {
      score += 3.0;
    }
    if (targetGroup && candidate.metadata?.narrativeGroup === targetGroup) {
      score += 2.0;
    }
    if (targetLinks.has(normalizeTopicKey(candidate.title))) {
      score += 5.0;
    }
    const candTokens = extractEntityTokens(candidate);
    for (const tok of candTokens) {
      if (targetTokens.has(tok)) score += 1.5;
    }
    return { candidate, score };
  });

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      (b.candidate.topicQualityScore ?? 0) - (a.candidate.topicQualityScore ?? 0) ||
      a.candidate.id.localeCompare(b.candidate.id)
  );

  const desiredCount = Math.min(Math.max(3, Math.min(5, limit)), activePool.length);
  return scored.slice(0, desiredCount).map((entry) => entry.candidate.id);
}

/**
 * Recomputes `relatedTopicIds` (3–5 active archive topic IDs per topic) across
 * the archive so End-of-Deck rabbit-hole recommendations resolve natively within
 * Riffle without leaving the app.
 */
export function rebuildRelatedTopicGraph(pool: RiffleCard[] = cardPool): RiffleCard[] {
  const active = pool.filter((c) => !c.retiredAt);
  for (const card of active) {
    card.relatedTopicIds = computeRelatedArchiveIds(card, active, 5);
  }
  return pool;
}

/**
 * Upserts permanent archive cards, topics, and topic_chapters into PostgreSQL (no sourceRevisionId).
 */
export async function syncCardsToDatabase(cardsToSync: RiffleCard[]): Promise<void> {
  try {
    for (const card of cardsToSync) {
      const topicId = card.id;
      const slugId = card.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
      const cardTags = deriveCardTags(card);
      const sourceLabel = deriveCompactSourceLabel(card);

      const topicValues = {
        title: card.title,
        category: card.metadata?.narrativeGroup || 'HISTORICAL_MYSTERY',
        tags: cardTags,
        extract: card.hookSection.rawText,
        sectionTitle: card.hookSection.title,
        wordCount: card.hookSection.rawText.split(/\s+/).length,
        sectionCount: (card.facts?.length || 0) + 1,
        mediaUrl: card.imageUrl || card.videoUrl || null,
        mediaType: card.mediaType || 'image',
        mediaSource: card.mediaSource || null,
        sourceName: card.metadata?.sourceName || card.metadata?.parentCategory || 'Wikipedia',
        sourceLabel,
        sourceUrl: card.sourceUrl || null,
        disputeLabel: card.disputeLabel || null,
        chapters: card.chapters && card.chapters.length > 0 ? card.chapters : null,
        publishedAt: card.publishedAt ? new Date(card.publishedAt) : (card.addedAt ? new Date(card.addedAt) : new Date()),
        retiredAt: card.retiredAt ? new Date(card.retiredAt) : null,
        relatedTopicIds: card.relatedTopicIds?.length
          ? card.relatedTopicIds
          : card.relatedTopics?.length
            ? card.relatedTopics
            : null,
        metadata: card.metadata,
      };

      // 1. Primary upsert with canonical card.id (used by client for bookmarks & telemetry)
      await db
        .insert(topics)
        .values({
          id: topicId,
          ...topicValues,
        })
        .onConflictDoUpdate({
          target: topics.id,
          set: topicValues,
        });

      // 2. Secondary alias upsert under slugified title if distinct (supports legacy lookups)
      if (slugId && slugId !== topicId) {
        await db
          .insert(topics)
          .values({
            id: slugId,
            ...topicValues,
          })
          .onConflictDoUpdate({
            target: topics.id,
            set: topicValues,
          });
      }

      // 3. Upsert card deck JSONB payload
      await db
        .insert(cards)
        .values({
          id: card.id,
          topicId: topicId,
          cardType: 'statement_twist',
          content: card,
          totalImpressions: 0,
          totalSwipes: 0,
          engagementScore: 0.5,
          finalRankScore: 0.5,
        })
        .onConflictDoUpdate({
          target: cards.id,
          set: {
            topicId,
            content: card,
            updatedAt: new Date(),
          },
        });

      // 4. Sync normalized topicChapters rows for paginated Keep Reading queries
      if (Array.isArray(card.chapters) && card.chapters.length > 0) {
        for (const ch of card.chapters) {
          const chapterId = `${topicId}_ch_${ch.sectionIndex}`;
          await db
            .insert(topicChapters)
            .values({
              id: chapterId,
              topicId,
              chapterIndex: ch.sectionIndex,
              sectionTitle: ch.sectionTitle,
              passages: ch.passages,
              mediaUrl: ch.mediaUrl || null,
              mediaType: ch.mediaType || 'none',
              mediaAttribution: ch.mediaAttribution || null,
            })
            .onConflictDoUpdate({
              target: topicChapters.id,
              set: {
                sectionTitle: ch.sectionTitle,
                passages: ch.passages,
                mediaUrl: ch.mediaUrl || null,
                mediaType: ch.mediaType || 'none',
                mediaAttribution: ch.mediaAttribution || null,
              },
            });
        }
      }
    }
  } catch (err) {
    console.warn('[ContentPool] Background DB sync notice:', err);
  }
}


// Track MediaWiki cmcontinue tokens per category so repeated refreshes walk
// deeper into each category instead of re-fetching the same first 8 pages.
const serverCategoryContinue = new Map<string, string | null>();

/**
 * Background auto-refresh: walks categories across all 4 narrative groups,
 * pulls new member articles, and permanently merges them into the archive
 * (no destructive pool eviction).
 */
export async function refreshContentPool(): Promise<void> {
  if (isRefreshing) return;
  isRefreshing = true;
  console.log('[ContentPool] Starting background Wikipedia category harvest...');

  try {

    const existingIds = new Set(cardPool.map((c) => c.id));
    const existingTitles = new Set(cardPool.map((c) => normalizeTopicKey(c.title)));
    const newCards: RiffleCard[] = [];
    const TARGET_NEW_CARDS = 36;
    const PER_GROUP_CAP = 9;

    for (const group of NARRATIVE_GROUPS) {
      if (newCards.length >= TARGET_NEW_CARDS) break;
      let groupAdded = 0;
      const categories = DISCOVERY_CATEGORIES[group];
      for (const cat of categories) {
        if (newCards.length >= TARGET_NEW_CARDS || groupAdded >= PER_GROUP_CAP) break;
        try {
          let pagesWalked = 0;
          while (pagesWalked < 3 && newCards.length < TARGET_NEW_CARDS && groupAdded < PER_GROUP_CAP) {
            const continueToken = serverCategoryContinue.get(cat);
            if (continueToken === null) {
              // Category reached the end; wrap around next refresh
              serverCategoryContinue.delete(cat);
              break;
            }

            const membersUrl =
              `https://en.wikipedia.org/w/api.php?action=query&list=categorymembers` +
              `&cmtitle=${encodeURIComponent(cat)}` +
              `&cmlimit=50&cmtype=page&format=json&origin=*` +
              (continueToken ? `&cmcontinue=${encodeURIComponent(continueToken)}` : '');

            const res = await fetch(membersUrl, {
              headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
            });

            if (!res.ok) break;
            const data = await res.json();
            const members: Array<{ title?: string }> = data?.query?.categorymembers || [];
            const nextContinue: string | null = data?.continue?.cmcontinue || null;
            serverCategoryContinue.set(cat, nextContinue);
            pagesWalked += 1;

            // Rank candidates by Topic Quality Score before fetching HTML/media
            const candidateTitles = members
              .map((m) => m.title)
              .filter((t): t is string => typeof t === 'string' && t.length > 0 && !t.startsWith('List of'))
              .filter((t) => !existingTitles.has(normalizeTopicKey(t)));
            const metaMap = await fetchBatchTopicMetadata(candidateTitles);
            const rankedTitles = candidateTitles
              .map((t) => {
                const meta = metaMap.get(t);
                const tq = scoreTopicQuality({
                  title: t,
                  lengthBytes: meta?.lengthBytes,
                  langLinksCount: meta?.langLinksCount,
                  recentPageviews: meta?.recentPageviews,
                  isFeatured: meta?.isFeatured,
                  isGood: meta?.isGood,
                });
                return { title: t, meta, tq };
              })
              .filter((x) => x.tq.passed)
              .sort((a, b) => b.tq.score - a.tq.score);

            let addedFromPage = 0;
            for (const { title: mTitle, meta } of rankedTitles) {
              const titleKey = normalizeTopicKey(mTitle);
              if (existingTitles.has(titleKey)) continue;

              const card = await fetchWikipediaCard(mTitle, group, cat, meta);
              if (card && !existingIds.has(card.id) && !existingTitles.has(normalizeTopicKey(card.title))) {
                existingIds.add(card.id);
                existingTitles.add(normalizeTopicKey(card.title));
                newCards.push(card);
                groupAdded += 1;
                addedFromPage += 1;
                if (newCards.length >= TARGET_NEW_CARDS || groupAdded >= PER_GROUP_CAP || addedFromPage >= 4) break;
              }
            }

            // Stop paging this category once we harvested fresh cards from it
            if (addedFromPage > 0 || !nextContinue) break;
          }
        } catch (catErr) {
          console.warn(`[ContentPool] Category fetch failed for ${cat}:`, catErr);
        }
      }
    }

    // Pre-narrated sources (docs/pre-narrated-sources-plan.md §3): top the
    // refresh with APOD / Wikipedia-DYK items when the Wikipedia harvest came up short.
    if (newCards.length < TARGET_NEW_CARDS) {
      const preNarrated = await harvestPreNarrated(existingIds, TARGET_NEW_CARDS - newCards.length);
      for (const c of preNarrated) {
        const titleKey = normalizeTopicKey(c.title);
        if (!existingIds.has(c.id) && !existingTitles.has(titleKey)) {
          existingIds.add(c.id);
          existingTitles.add(titleKey);
          newCards.push(c);
        }
      }
    }

    if (newCards.length > 0) {
      cardPool = [...cardPool, ...newCards];
      rebuildRelatedTopicGraph(cardPool);
      await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
      console.log(`[ContentPool] Harvest complete. Ingested ${newCards.length} new cards. Permanent archive: ${cardPool.length}`);
      syncCardsToDatabase(newCards).catch((err) => console.warn('[ContentPool] DB harvest sync notice:', err));
    }

    // Replace any pool media that died since the last pass (failure log).
    await reresolveFailedMedia();
  } catch (err) {
    console.error('[ContentPool] Error during background refresh:', err);
  } finally {
    isRefreshing = false;
  }
}

/**
 * Media re-resolution pass: walks the pool for cards/facts whose media URLs
 * are in the failure log (definitively dead — upstream 404/410 or client
 * reported both proxied + direct failing) and re-runs the media cascade so
 * they get a live replacement (Commons -> NASA -> YouTube -> Smithsonian ->
 * Wikipedia) instead of degrading to text-only until eviction.
 *
 * Bounded per pass (REPLACE_BUDGET) so a large dead batch can't burst the
 * YouTube/Smithsonian APIs. What isn't replaced this pass stays queued — the
 * failure log persists across restarts and the next pass picks it up.
 */
const MEDIA_REPLACE_BUDGET = 12;

let isReresolvingMedia = false;

export interface MediaReplacementTarget {
  cardId: string;
  factId?: string;
}

/**
 * Synchronously strips any globally reported media from every card/fact in
 * `cardPool` and persists `contentPool.json` immediately so no subsequent
 * feed request or refresh can serve the reported asset, even while async
 * replacement resolution is still running.
 */
export function stripReportedMediaFromPool(opts: { persist?: boolean } = {}): {
  changedCount: number;
  targets: MediaReplacementTarget[];
} {
  let changedCount = 0;
  const targets: MediaReplacementTarget[] = [];

  cardPool = cardPool.map((card) => {
    const { card: stripped, changed } = stripReportedMediaFromCard(card);
    if (!changed) return card;
    changedCount += 1;

    // Identify which slots just lost their media so background re-resolution can
    // attempt a fresh, unrelated replacement asset.
    if (
      (card.imageUrl || card.videoUrl || card.youtubeVideoId) &&
      !stripped.imageUrl &&
      !stripped.videoUrl &&
      !stripped.youtubeVideoId
    ) {
      targets.push({ cardId: card.id });
    }
    const strippedFactById = new Map(stripped.facts.map((f) => [f.id, f]));
    for (const origFact of card.facts || []) {
      const nextFact = strippedFactById.get(origFact.id);
      if (
        (origFact.mediaUrl || origFact.videoUrl || origFact.youtubeVideoId) &&
        nextFact &&
        !nextFact.mediaUrl &&
        !nextFact.videoUrl &&
        !nextFact.youtubeVideoId
      ) {
        targets.push({ cardId: card.id, factId: origFact.id });
      }
    }
    return stripped;
  });

  if (changedCount > 0 && opts.persist !== false) {
    try {
      fs.mkdirSync(path.dirname(CONTENT_POOL_FILE), { recursive: true });
      fs.writeFileSync(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
    } catch (err) {
      console.warn('[ContentPool] Persist after reported-media strip failed:', err);
    }
  }

  return { changedCount, targets };
}

/**
 * Synchronous persist of the in-memory pool (used by the Phase 7.5 fast path
 * so an applied indexed replacement survives a restart before the next save).
 */
export function persistPoolNow(): void {
  try {
    fs.mkdirSync(path.dirname(CONTENT_POOL_FILE), { recursive: true });
    fs.writeFileSync(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[ContentPool] persistPoolNow failed:', err);
  }
}

/**
 * Phase 7.5 fast path: when a client reports a dead asset, apply a verified
 * replacement from the asset index immediately (no full re-resolution cascade)
 * so the card swaps to live media on the next fetch. Returns the applied
 * ResolvedMedia, or null when the index has no verified, non-dead alternative.
 */
export function applyIndexedReplacementToCard(card: RiffleCard, deadUrl: string): ResolvedMedia | null {
  if (!deadUrl) return null;
  const exclude = new Set<string>([deadUrl, ...extractMediaKeys(deadUrl)]);
  const asset = lookupIndexedAsset(
    { qid: card.qid, title: card.title, instanceOf: card.instanceOf },
    exclude
  );
  if (!asset) return null;

  const isVideo = asset.kind === 'video';
  const resolved: ResolvedMedia = {
    mediaType: isVideo ? 'video' : 'image',
    mediaTier: asset.tier,
    mediaSource: asset.source,
    mediaUrl: isVideo ? asset.thumbnailUrl || asset.url : asset.url,
    videoUrl: isVideo ? asset.url : undefined,
    videoThumbnailUrl: asset.thumbnailUrl || asset.url,
    youtubeVideoId: asset.youtubeVideoId,
    attribution: asset.attribution,
    caption: asset.title,
  };

  card.mediaType = resolved.mediaType;
  card.mediaTier = resolved.mediaTier;
  card.mediaSource = resolved.mediaSource;
  card.videoUrl = resolved.videoUrl;
  card.videoThumbnailUrl = resolved.videoThumbnailUrl;
  card.youtubeVideoId = resolved.youtubeVideoId;
  card.imageUrl = resolved.mediaUrl;
  card.leadAttribution = resolved.attribution || card.leadAttribution;
  return resolved;
}

export async function reresolveFailedMedia(
  priorityTargets: MediaReplacementTarget[] = []
): Promise<void> {
  if (isReresolvingMedia) return;
  isReresolvingMedia = true;
  try {
    const failedUrls = getFailedUrls();
    const isDeadOrReported = (u?: string | null): boolean => {
      if (!u || typeof u !== 'string') return false;
      if (isMediaReported(u) || failedUrls.has(u)) return true;
      for (const k of extractMediaKeys(u)) {
        if (isMediaReported(k) || failedUrls.has(k)) return true;
      }
      return false;
    };

    if (failedUrls.size === 0 && priorityTargets.length === 0) {
      const { changedCount } = stripReportedMediaFromPool();
      if (changedCount === 0) return;
    }

    const replacedUrls = new Set<string>();
    let budget = MEDIA_REPLACE_BUDGET;
    let cardsTouched = 0;

    const isSameDeadMedia = (r: ResolvedMedia, old: string[]): boolean => {
      const candidates = [
        r.mediaUrl,
        r.videoUrl,
        r.videoThumbnailUrl,
        r.youtubeVideoId ? `yt:${r.youtubeVideoId}` : undefined,
      ].filter((u): u is string => Boolean(u));
      if (candidates.length === 0) return false;
      const oldKeys = new Set(old.flatMap((u) => extractMediaKeys(u)));
      return candidates.some(
        (u) =>
          isDeadOrReported(u) ||
          extractMediaKeys(u).some((k) => oldKeys.has(k))
      );
    };

    const clearCardMedia = (card: RiffleCard): void => {
      card.mediaType = 'text_dominant';
      card.mediaTier = undefined;
      card.mediaSource = undefined;
      card.imageUrl = undefined;
      card.videoUrl = undefined;
      card.videoThumbnailUrl = undefined;
      card.youtubeVideoId = undefined;
      card.leadAttribution = undefined;
    };

    const clearFactMedia = (fact: RiffleFact): void => {
      fact.mediaType = 'text_dominant';
      fact.mediaTier = undefined;
      fact.mediaSource = undefined;
      fact.mediaUrl = undefined;
      fact.videoUrl = undefined;
      fact.videoThumbnailUrl = undefined;
      fact.youtubeVideoId = undefined;
      fact.mediaAttribution = undefined;
      fact.mediaCaption = undefined;
    };

    const applyToCard = (card: RiffleCard, r: ResolvedMedia, old: string[]): void => {
      card.mediaType = r.mediaType;
      card.mediaTier = r.mediaTier;
      card.mediaSource = r.mediaSource;
      card.videoUrl = r.videoUrl;
      card.videoThumbnailUrl = r.videoThumbnailUrl || r.mediaUrl;
      card.youtubeVideoId = r.youtubeVideoId;
      card.imageUrl = r.mediaUrl || r.videoThumbnailUrl;
      card.leadAttribution = r.attribution || card.leadAttribution;
      old.forEach((u) => {
        if (!isMediaReported(u)) replacedUrls.add(u);
      });
    };

    const applyToFact = (fact: RiffleFact, r: ResolvedMedia, old: string[]): void => {
      fact.mediaType = r.mediaType;
      fact.mediaTier = r.mediaTier;
      fact.mediaSource = r.mediaSource;
      fact.mediaUrl = r.mediaUrl || r.videoThumbnailUrl;
      fact.videoUrl = r.videoUrl;
      fact.videoThumbnailUrl = r.videoThumbnailUrl || r.mediaUrl;
      fact.youtubeVideoId = r.youtubeVideoId;
      fact.mediaAttribution = r.attribution;
      fact.mediaCaption = r.caption;
      old.forEach((u) => {
        if (!isMediaReported(u)) replacedUrls.add(u);
      });
    };

    // 1. Handle priority targets (newly user-reported slots) first so stale
    // failures can never starve fresh reports of replacement budget.
    for (const target of priorityTargets) {
      if (budget <= 0) break;
      const card = cardPool.find((c) => c.id === target.cardId);
      if (!card) continue;
      const category = card.metadata?.parentCategory || '';
      if (!target.factId) {
        if (card.imageUrl || card.videoUrl || card.youtubeVideoId) continue;
        budget -= 1;
        const r =
          card.metadata?.sourceOrigin === 'pre_narrated'
            ? null
            : await resolveMediaForCard(card.title, category, false, undefined, card.hookSection?.rawText, { mode: 'ingest' });
        if (r && (r.mediaUrl || r.videoUrl || r.youtubeVideoId) && !isSameDeadMedia(r, [])) {
          applyToCard(card, r, []);
          cardsTouched += 1;
        }
      } else {
        const fact = (card.facts || []).find((f) => f.id === target.factId);
        if (!fact || fact.mediaUrl || fact.videoUrl || fact.youtubeVideoId) continue;
        budget -= 1;
        const r = await resolveMediaForCard(fact.title, category, false, undefined, fact.text, { mode: 'ingest' });
        if (r && (r.mediaUrl || r.videoUrl || r.youtubeVideoId) && !isSameDeadMedia(r, [])) {
          applyToFact(fact, r, []);
          cardsTouched += 1;
        }
      }
    }

    // 2. Walk the pool for any remaining failed or reported media slots.
    for (const card of cardPool) {
      const category = card.metadata?.parentCategory || '';

      // --- Card-level (hook) media ---
      const cardOld = [
        card.imageUrl,
        card.videoUrl,
        card.videoThumbnailUrl,
        card.youtubeVideoId ? `yt:${card.youtubeVideoId}` : undefined,
      ].filter((u): u is string => isDeadOrReported(u));
      if (cardOld.length > 0) {
        if (budget <= 0) {
          // Always strip globally reported media immediately even when replacement budget is exhausted.
          if (cardOld.some((u) => isMediaReported(u))) {
            clearCardMedia(card);
            cardsTouched += 1;
          }
        } else {
          budget -= 1;
          if (card.metadata?.sourceOrigin === 'pre_narrated') {
            const refetched = await refetchPreNarratedMedia(card);
            if (refetched && !isDeadOrReported(refetched.mediaUrl)) {
              const r: ResolvedMedia = {
                mediaType: 'image',
                mediaTier: 4,
                mediaSource: card.mediaSource || 'Pre-Narrated Archive',
                mediaUrl: refetched.mediaUrl,
                attribution: refetched.attribution,
              };
              applyToCard(card, r, cardOld);
            } else {
              clearCardMedia(card);
              cardOld.forEach((u) => {
                if (!isMediaReported(u)) replacedUrls.add(u);
              });
            }
            cardsTouched += 1;
          } else {
            const r = await resolveMediaForCard(card.title, category, false, undefined, card.hookSection?.rawText, { mode: 'ingest' });
            if ((r.mediaUrl || r.videoUrl || r.youtubeVideoId) && !isSameDeadMedia(r, cardOld)) {
              applyToCard(card, r, cardOld);
            } else {
              clearCardMedia(card);
              cardOld.forEach((u) => {
                if (!isMediaReported(u)) replacedUrls.add(u);
              });
            }
            cardsTouched += 1;
          }
        }
      }

      // --- Per-fact media ---
      for (const fact of card.facts || []) {
        const factOld = [
          fact.mediaUrl,
          fact.videoUrl,
          fact.videoThumbnailUrl,
          fact.youtubeVideoId ? `yt:${fact.youtubeVideoId}` : undefined,
        ].filter((u): u is string => isDeadOrReported(u));
        if (factOld.length === 0) continue;

        if (budget <= 0) {
          if (factOld.some((u) => isMediaReported(u))) {
            clearFactMedia(fact);
            cardsTouched += 1;
          }
          continue;
        }
        budget -= 1;
        const r = await resolveMediaForCard(fact.title, category, false, undefined, fact.text, { mode: 'ingest' });
        if ((r.mediaUrl || r.videoUrl || r.youtubeVideoId) && !isSameDeadMedia(r, factOld)) {
          applyToFact(fact, r, factOld);
        } else {
          clearFactMedia(fact);
          factOld.forEach((u) => {
            if (!isMediaReported(u)) replacedUrls.add(u);
          });
        }
        cardsTouched += 1;
      }
    }

    if (replacedUrls.size > 0 || cardsTouched > 0) {
      if (replacedUrls.size > 0) clearFailedUrls(replacedUrls);
      await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
      console.log(`[ContentPool] Media re-resolution: updated ${cardsTouched} card/fact slot(s); ${getFailedUrls().size} failed URL(s) still queued.`);
    }
  } catch (err) {
    console.error('[ContentPool] Media re-resolution failed:', err);
  } finally {
    isReresolvingMedia = false;
  }
}

// ---------------------------------------------------------------------------
// Weak-media upgrade pass (docs/media-improvements.md Phase 1.2).
//
// Tier-4 (lead-image-only) and text-dominant cards are re-resolved on a
// bounded, backoff-scheduled pass so a topic that had no video at ingest gets
// another shot as sources / the cascade improve. Distinct from
// reresolveFailedMedia, which only reacts to dead / reported URLs.
// ---------------------------------------------------------------------------

const MEDIA_UPGRADE_BUDGET = Number(process.env.MEDIA_UPGRADE_BUDGET || 50);
const MEDIA_UPGRADE_MAX_ATTEMPTS = Number(process.env.MEDIA_UPGRADE_MAX_ATTEMPTS || 6);
const MEDIA_UPGRADE_CONCURRENCY = 2;
const UPGRADE_BACKOFF_CAP_DAYS = 30;

let isUpgradingWeakMedia = false;

/** Exponential backoff: 2^attempts days, capped. */
function upgradeBackoffMs(attempts: number): number {
  const days = Math.min(Math.pow(2, Math.max(0, attempts)), UPGRADE_BACKOFF_CAP_DAYS);
  return days * 24 * 60 * 60 * 1000;
}

/**
 * Terminal status of a resolution, derived from the result + trace steps.
 * 'hit' if media was found; otherwise the last non-skipped step's status
 * (so flaky infra — timeout/error/quota — is distinguished from a genuine
 * 'empty' and can retry sooner).
 */
function resolutionOutcome(r: ResolvedMedia): MediaOutcome {
  if (r.mediaUrl || r.videoUrl || r.youtubeVideoId) return 'hit';
  if (r.pacingReason === 'cadence') return 'skipped';
  const ran = (r.trace?.steps || []).filter((s) => s.status !== 'skipped');
  if (ran.length === 0) return 'skipped';
  const last = ran[ran.length - 1];
  if (last.status === 'timeout' || last.status === 'error' || last.status === 'quota') return last.status;
  return 'empty';
}

/** Is this card a valid upgrade candidate right now? */
function isUpgradeCandidate(card: RiffleCard, now: number): boolean {
  // Text-only / tier-4 cards are exactly what the upgrade loop exists to fix
  // (every card should end up with at least an image). Legacy cadence cards
  // are included, not excluded.
  const isWeak = card.mediaTier === 4 || card.mediaType === 'text_dominant';
  if (!isWeak) return false;
  const attempts = card.mediaAttempts ?? 0;
  if (attempts >= MEDIA_UPGRADE_MAX_ATTEMPTS) return false;
  if (card.nextUpgradeAt && card.nextUpgradeAt > now) return false;
  return true;
}

/** A new resolution is "strictly better" than the card's current media. */
function isStrictlyBetter(card: RiffleCard, r: ResolvedMedia): boolean {
  if (!r.mediaUrl && !r.videoUrl && !r.youtubeVideoId) return false;
  const newTier = r.mediaTier ?? 4;
  const oldTier = card.mediaTier ?? 4;
  if (newTier < oldTier) return true; // lower tier number = stronger
  // Same tier: an image upgrading to a video is strictly better.
  if (newTier === oldTier && r.mediaType === 'video' && card.mediaType !== 'video') return true;
  return false;
}

/**
 * Re-resolves weak cards (tier-4 / text-dominant) on a bounded, backoff-
 * scheduled pass. Replacement applies only when strictly better. Only a
 * genuine 'empty' outcome extends the backoff fully; timeouts / errors /
 * quota retry sooner so flaky infra doesn't waste attempts.
 */
export async function upgradeWeakMedia(): Promise<{ attempted: number; upgraded: number }> {
  if (isUpgradingWeakMedia) return { attempted: 0, upgraded: 0 };
  isUpgradingWeakMedia = true;
  try {
    const now = Date.now();
    const candidates = cardPool
      .filter((c) => isUpgradeCandidate(c, now))
      // Expected impressions first (high-value topics), then oldest added.
      .sort(
        (a, b) =>
          (b.youtubePriority ?? 0) - (a.youtubePriority ?? 0) ||
          (a.addedAt || '').localeCompare(b.addedAt || '')
      );

    const batch = candidates.slice(0, MEDIA_UPGRADE_BUDGET);
    if (batch.length === 0) return { attempted: 0, upgraded: 0 };

    let upgraded = 0;

    // Bounded concurrency (cap 2) so we don't burst the upstream APIs.
    for (let i = 0; i < batch.length; i += MEDIA_UPGRADE_CONCURRENCY) {
      const chunk = batch.slice(i, i + MEDIA_UPGRADE_CONCURRENCY);
      await Promise.all(
        chunk.map(async (card) => {
          const category = card.metadata?.parentCategory || '';
          const attempts = (card.mediaAttempts ?? 0) + 1;
          const r = await resolveMediaForCard(
            card.title,
            category,
            false,
            card.imageUrl,
            card.hookSection?.rawText,
            { mode: 'ingest', qid: card.qid, instanceOf: card.instanceOf }
          );

          const outcome = resolutionOutcome(r);
          card.mediaAttempts = attempts;
          card.mediaLastOutcome = outcome;
          card.mediaResolvedAt = new Date().toISOString();
          card.mediaTrace = r.trace;

          if (isStrictlyBetter(card, r)) {
            card.mediaType = r.mediaType;
            card.mediaTier = r.mediaTier;
            card.mediaSource = r.mediaSource;
            card.videoUrl = r.videoUrl;
            card.videoThumbnailUrl = r.videoThumbnailUrl || r.mediaUrl;
            card.youtubeVideoId = r.youtubeVideoId;
            card.imageUrl = r.mediaUrl || r.videoThumbnailUrl;
            card.leadAttribution = r.attribution || card.leadAttribution;
            card.pacingReason = undefined;
            upgraded++;
          }

          // Only a genuine 'empty' extends the backoff fully; flaky infra
          // (timeout / error / quota) retries sooner.
          const fullBackoff = outcome === 'empty';
          card.nextUpgradeAt = Date.now() + upgradeBackoffMs(fullBackoff ? attempts : Math.max(0, attempts - 1));
        })
      );
    }

    await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
    syncCardsToDatabase(batch).catch(() => {});
    console.log(`[UpgradeWeakMedia] attempted ${batch.length}, upgraded ${upgraded}`);
    return { attempted: batch.length, upgraded };
  } catch (err) {
    console.error('[UpgradeWeakMedia] failed:', err);
    return { attempted: 0, upgraded: 0 };
  } finally {
    isUpgradingWeakMedia = false;
  }
}

/**
 * Fact-media backfill (docs/mixed-media.md §3.3 migration): pool cards
 * harvested before the consecutive-repeat dedupe rule shipped had every
 * gallery image stripped from all but the first fact (the old rule demoted
 * any repeat across the whole topic). This pass re-assigns archival images
 * to media-less facts from the article's in-article gallery — section/
 * keyword relevance first, then least-used cycling — while honoring the
 * consecutive-repeat rule against the rendered deck (hook, then facts).
 * Facts that already carry media are untouched. One action=parse request per
 * card, throttled; reports topics with no gallery (correct text-only).
 */
let isBackfillingFactMedia = false;

export async function backfillFactMedia(
  opts: { budget?: number; quiet?: boolean } = {}
): Promise<{ attempted: number; imagedFacts: number }> {
  if (isBackfillingFactMedia) return { attempted: 0, imagedFacts: 0 };
  isBackfillingFactMedia = true;
  try {
    const budget = opts.budget ?? 200; // full pool in one pass (pool caps ~120)
    const log = (m: string) => {
      if (!opts.quiet) console.log(m);
    };

    // Media-less facts (image-less AND video-less), oldest cards first.
    const candidates = cardPool
      .filter(
        (c) =>
          (c.facts || []).some(
            (f) => !f.mediaUrl && !f.videoUrl && !f.youtubeVideoId
          )
      )
      .sort((a, b) => (a.addedAt || '').localeCompare(b.addedAt || ''))
      .slice(0, budget);

    if (candidates.length === 0) return { attempted: 0, imagedFacts: 0 };

    // Rendered media identity — mirrors TopicRow's getMediaKey (videoUrl >
    // yt: > mediaUrl) expanded into normalized variant keys.
    const keysOf = (mediaUrl?: string, videoUrl?: string, ytId?: string): Set<string> => {
      const id = videoUrl || (ytId ? `yt:${ytId}` : '') || mediaUrl || '';
      return new Set(extractMediaKeys(id));
    };

    let imagedFacts = 0;
    let cardsTouched = 0;

    for (const card of candidates) {
      const articleMedia = await fetchArticleMedia(card.title, { limit: 12 });
      const gallery = galleryFromArticleMedia(articleMedia, card.imageUrl, card.title);
      if (gallery.length === 0) continue; // no in-article gallery: text-only is correct

      const facts = card.facts || [];
      let prevKeys = keysOf(
        card.imageUrl || card.videoThumbnailUrl,
        card.videoUrl,
        card.youtubeVideoId
      );
      let changed = false;

      for (const fact of facts) {
        if (fact.mediaUrl || fact.videoUrl || fact.youtubeVideoId) {
          prevKeys = keysOf(fact.mediaUrl, fact.videoUrl, fact.youtubeVideoId);
          continue;
        }

        const factTokens = tokenizeForMatching(`${fact.title} ${fact.text}`);
        let pick = -1;
        let pickScore = 0;

        // 1) Section match — >=2 token overlap.
        gallery.forEach((img, gi) => {
          if (!img.section) return;
          const sectionTokens = tokenizeForMatching(img.section);
          const overlap = [...factTokens].filter((t) => sectionTokens.has(t)).length;
          if (overlap >= 2 && overlap > pickScore) {
            pickScore = overlap;
            pick = gi;
          }
        });

        // 2) Keyword match against filename/caption.
        if (pick < 0) {
          gallery.forEach((img, gi) => {
            const imgTokens = tokenizeForMatching(`${img.filename || ''} ${img.caption || ''}`);
            const overlap = [...factTokens].filter((t) => imgTokens.has(t)).length;
            if (overlap >= 2 && overlap > pickScore) {
              pickScore = overlap;
              pick = gi;
            }
          });
        }

        // Prevent consecutive duplicate media; otherwise leave text_dominant
        if (pick >= 0 && extractMediaKeys(gallery[pick].url).some((k) => prevKeys.has(k))) {
          pick = -1;
        }

        if (pick >= 0) {
          const img = gallery[pick];
          fact.mediaUrl = img.url;
          fact.mediaType = 'image';
          fact.mediaTier = 4;
          fact.mediaSource = 'Wikimedia Commons';
          fact.mediaAttribution = img.attribution;
          fact.mediaCaption = img.caption;
          imagedFacts++;
          changed = true;
        }
        prevKeys = pick >= 0 ? new Set(extractMediaKeys(gallery[pick].url)) : new Set<string>();
      }

      if (changed) {
        cardsTouched++;
        log(
          `[FactMediaBackfill] ${card.title}: ${facts.filter((f) => f.mediaUrl).length}/${facts.length} facts imaged`
        );
      }

      // Throttle action=parse calls (one per card) to stay well under
      // Wikimedia's burst limits.
      await new Promise((r) => setTimeout(r, 400));
    }

    if (cardsTouched > 0) {
      await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
    }
    log(
      `[FactMediaBackfill] done: ${imagedFacts} facts imaged across ${cardsTouched}/${candidates.length} cards`
    );
    return { attempted: candidates.length, imagedFacts };
  } catch (err) {
    console.error('[FactMediaBackfill] failed:', err);
    return { attempted: 0, imagedFacts: 0 };
  } finally {
    isBackfillingFactMedia = false;
  }
}

/**
 * Pre-narrated-only refresh: appends fresh APOD / DYK items without evicting
 * existing permanent archive topics.
 */
let isRefreshingPreNarrated = false;

export async function refreshPreNarrated(): Promise<void> {
  if (isRefreshingPreNarrated) return;
  isRefreshingPreNarrated = true;
  try {
    const existingIds = new Set(cardPool.map((c) => c.id));
    const existingTitles = new Set(cardPool.map((c) => normalizeTopicKey(c.title)));
    const fresh = (await harvestPreNarrated(existingIds)).filter((c) => {
      const key = normalizeTopicKey(c.title);
      if (existingTitles.has(key)) return false;
      existingTitles.add(key);
      return true;
    });
    if (fresh.length > 0) {
      cardPool = [...cardPool, ...fresh];
      rebuildRelatedTopicGraph(cardPool);
      await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
      console.log(`[ContentPool] Pre-narrated refresh: +${fresh.length}. Permanent archive: ${cardPool.length}`);
      syncCardsToDatabase(fresh).catch((err) => console.warn('[ContentPool] DB pre-narrated sync notice:', err));
    }
  } catch (err) {
    console.error('[ContentPool] Pre-narrated refresh failed:', err);
  } finally {
    isRefreshingPreNarrated = false;
  }
}

/**
 * Returns all cards currently in the permanent archive (including soft-retired if injected in tests)
 */
export function getCardsInPool(): RiffleCard[] {
  return cardPool;
}

/**
 * Indexed active topics (`retiredAt` unset).
 */
export function getActiveArchiveTopics(): RiffleCard[] {
  return cardPool.filter((c) => !c.retiredAt);
}

/**
 * Indexed new topics since a given timestamp (`retiredAt` unset AND `publishedAt > since`).
 */
export function getTopicsPublishedSince(since: Date | number | string): RiffleCard[] {
  const sinceMs = since instanceof Date ? since.getTime() : typeof since === 'number' ? since : Date.parse(since);
  if (!Number.isFinite(sinceMs) || sinceMs <= 0) return [];
  return cardPool
    .filter((c) => {
      if (c.retiredAt) return false;
      const pub = c.publishedAt || c.addedAt;
      if (!pub) return false;
      const pubMs = Date.parse(pub);
      return Number.isFinite(pubMs) && pubMs > sinceMs;
    })
    .sort((a, b) => Date.parse(b.publishedAt || b.addedAt || '0') - Date.parse(a.publishedAt || a.addedAt || '0'));
}

/**
 * PostgreSQL-backed query for active topics published after `since`.
 */
export async function queryTopicsPublishedSinceFromDb(since: Date): Promise<RiffleCard[]> {
  try {
    const rows = await db
      .select({ cardContent: cards.content })
      .from(cards)
      .innerJoin(topics, eq(cards.topicId, topics.id))
      .where(and(isNull(topics.retiredAt), gt(topics.publishedAt, since)))
      .orderBy(desc(topics.publishedAt));
    return rows.map((r) => r.cardContent as RiffleCard).filter((c) => Boolean(c?.id));
  } catch {
    return getTopicsPublishedSince(since);
  }
}

/**
 * Exposed for unit tests to inject synthetic card pools safely.
 */
export function setCardsInPoolForTesting(cards: RiffleCard[]): void {
  isTestingPool = true;
  cardPool = cards;
}

/**
 * Look up a single card by its canonical id (only active non-retired topics).
 */
export function getCardById(cardId: string): RiffleCard | undefined {
  if (!cardId) return undefined;
  return cardPool.find((c) => c.id === cardId && !c.retiredAt);
}

/**
 * Archive lookup by topic ID: returns `{ status: 'active', card }` when live,
 * `{ status: 'retired', topic }` when soft-retired (`retiredAt` set) rather than 404,
 * or `{ status: 'missing' }` when unknown.
 */
export async function getTopicArchiveLookup(topicId: string): Promise<
  | { status: 'active'; card: RiffleCard }
  | { status: 'retired'; topic: { id: string; title: string; retiredAt: string; category?: string } }
  | { status: 'missing' }
> {
  if (!topicId) return { status: 'missing' };

  const memCard = cardPool.find((c) => c.id === topicId);
  if (memCard) {
    if (memCard.retiredAt) {
      return {
        status: 'retired',
        topic: {
          id: memCard.id,
          title: memCard.title,
          retiredAt: memCard.retiredAt,
          category: memCard.metadata?.narrativeGroup,
        },
      };
    }
    return { status: 'active', card: memCard };
  }

  try {
    const rows = await db
      .select({
        id: topics.id,
        title: topics.title,
        category: topics.category,
        retiredAt: topics.retiredAt,
        cardContent: cards.content,
      })
      .from(topics)
      .leftJoin(cards, eq(cards.topicId, topics.id))
      .where(eq(topics.id, topicId))
      .limit(1);

    const row = rows[0];
    if (row) {
      if (row.retiredAt) {
        return {
          status: 'retired',
          topic: {
            id: row.id,
            title: row.title,
            retiredAt: new Date(row.retiredAt).toISOString(),
            category: row.category,
          },
        };
      }
      if (row.cardContent) {
        return { status: 'active', card: row.cardContent as RiffleCard };
      }
    }
  } catch {
    // offline fallback
  }

  return { status: 'missing' };
}

/**
 * Export the current PostgreSQL archive (or in-memory archive if DB is unavailable)
 * to a JSON snapshot fallback file (`data/archive-snapshot.json` by default).
 */
export async function exportArchiveSnapshot(targetPath: string = ARCHIVE_SNAPSHOT_FILE): Promise<number> {
  let snapshotCards: RiffleCard[] = cardPool;
  try {
    const dbRows = await db
      .select({
        cardContent: cards.content,
        retiredAt: topics.retiredAt,
        chapters: topics.chapters,
        disputeLabel: topics.disputeLabel,
        publishedAt: topics.publishedAt,
      })
      .from(cards)
      .innerJoin(topics, eq(cards.topicId, topics.id));
    if (dbRows.length > cardPool.length) {
      snapshotCards = dbRows
        .filter((r) => !r.retiredAt)
        .map((r) => {
          const raw = r.cardContent as RiffleCard;
          return {
            ...raw,
            chapters: Array.isArray(r.chapters) ? (r.chapters as TopicChapter[]) : raw.chapters,
            disputeLabel: (r.disputeLabel as RiffleCard['disputeLabel']) ?? raw.disputeLabel,
            publishedAt: r.publishedAt ? new Date(r.publishedAt).toISOString() : raw.publishedAt,
          };
        });
    }
  } catch {
    // use in-memory cardPool
  }

  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.promises.writeFile(targetPath, JSON.stringify(snapshotCards, null, 2), 'utf-8');
  return snapshotCards.length;
}

/**
 * Hydrate PostgreSQL from a JSON archive snapshot (or `contentPool.json`) when the
 * PostgreSQL `topics` table is empty.
 */
export async function hydrateArchiveFromSnapshot(sourcePath: string = ARCHIVE_SNAPSHOT_FILE): Promise<number> {
  const candidates = [sourcePath, CONTENT_POOL_FILE];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const raw = await fs.promises.readFile(file, 'utf-8');
      const parsed = JSON.parse(raw);
      const list: RiffleCard[] = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.topics)
        ? parsed.topics
        : [];
      const cleaned = list.map(cleanCard).filter((c): c is RiffleCard => c !== null && !c.retiredAt);
      if (cleaned.length > 0) {
        await syncCardsToDatabase(cleaned);
        console.log(`[ContentPool] Hydrated ${cleaned.length} topics into PostgreSQL from ${path.basename(file)}.`);
        return cleaned.length;
      }
    } catch {
      // try next candidate
    }
  }
  return 0;
}

/**
 * Look up a current-version curated card by normalized title so live-topic
 * subsequent views can receive server-upgraded v2/AI decks.
 */
export function getCuratedCardByTitle(title: string): RiffleCard | undefined {
  const key = normalizeTopicKey(title);
  if (!key) return undefined;
  return cardPool.find(
    (c) =>
      normalizeTopicKey(c.title) === key &&
      (c.qualityVersion ?? 0) >= CURRENT_QUALITY_VERSION &&
      meetsMinFacts(c)
  );
}
/**
 * Background Live Topic Upgrade Queue (Decision 8 / §2.2.8):
 * Live client discovery uses the fast deterministic pipeline and signals the
 * server via POST /api/topics/curate. The server queues the article for full
 * HTML + optional AI curation in the background so future views get an
 * upgraded v2/AI-curated deck without blocking the browser or exposing keys.
 */
const queuedLiveUpgrades = new Set<string>();
const attemptedLiveUpgrades = new Set<string>();

function resolveNarrativeGroup(category?: string): NarrativeGroup {
  if (!category) return 'HISTORICAL_MYSTERY';
  const normalized = category.trim().toUpperCase().replace(/\s+/g, '_');
  if ((NARRATIVE_GROUPS as readonly string[]).includes(normalized)) {
    return normalized as NarrativeGroup;
  }
  if (/bio|person|people|death|impostor|hermit/i.test(category)) return 'BIOGRAPHICAL_INTRIGUE';
  if (/scien|astronom|physic|biolog|chem|space|phenomenon/i.test(category)) return 'SCIENTIFIC_PHENOMENON';
  if (/cultur|lore|myth|art|folklore|misconception/i.test(category)) return 'CULTURAL_LORE';
  return 'HISTORICAL_MYSTERY';
}

export function queueLiveTopicUpgrade(
  title: string,
  category?: string
): { queued: boolean; reason?: string } {
  const cleanTitle = (title || '').trim();
  const key = normalizeTopicKey(cleanTitle);
  if (!key) return { queued: false, reason: 'invalid_title' };
  if (isDisallowedViolenceOrDeathTopic(cleanTitle)) {
    return { queued: false, reason: 'safety_disallowed' };
  }

  const existing = cardPool.find((c) => normalizeTopicKey(c.title) === key);
  if (
    existing &&
    (existing.qualityVersion ?? 0) >= CURRENT_QUALITY_VERSION &&
    existing.facts.length >= MIN_FACTS
  ) {
    return { queued: false, reason: 'already_current' };
  }

  if (queuedLiveUpgrades.has(key) || attemptedLiveUpgrades.has(key)) {
    return { queued: false, reason: 'already_queued' };
  }

  queuedLiveUpgrades.add(key);
  if (attemptedLiveUpgrades.size > 2000) attemptedLiveUpgrades.clear();
  attemptedLiveUpgrades.add(key);

  const group = resolveNarrativeGroup(category);
  setImmediate(async () => {
    try {
      const upgraded = await fetchWikipediaCard(cleanTitle, group, category || group);
      if (!upgraded || upgraded.facts.length < MIN_FACTS) return;

      const idx = cardPool.findIndex((c) => normalizeTopicKey(c.title) === key);
      if (idx >= 0) {
        cardPool[idx] = upgraded;
      } else {
        cardPool = [...cardPool, upgraded];
      }
      await fs.promises.mkdir(path.dirname(CONTENT_POOL_FILE), { recursive: true });
      await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
      syncCardsToDatabase([upgraded]).catch(() => {});
      console.log(`[LiveUpgrade] Upgraded "${upgraded.title}" to qualityVersion=${upgraded.qualityVersion}`);
    } catch (err) {
      console.warn(`[LiveUpgrade] Failed upgrading "${cleanTitle}":`, err);
    } finally {
      queuedLiveUpgrades.delete(key);
    }
  });

  return { queued: true };
}

// ---------------------------------------------------------------------------
// Daily Featured "Today's topic" (global per UTC day, pinned Slot #0)
// ---------------------------------------------------------------------------

function readDailyFeaturesJson(): Record<string, string> {
  try {
    if (fs.existsSync(DAILY_FEATURES_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DAILY_FEATURES_FILE, 'utf-8'));
      if (parsed && typeof parsed === 'object') return parsed as Record<string, string>;
    }
  } catch {
    // ignore corrupt fallback file
  }
  return {};
}

function writeDailyFeaturesJson(map: Record<string, string>): void {
  try {
    fs.mkdirSync(path.dirname(DAILY_FEATURES_FILE), { recursive: true });
    fs.writeFileSync(DAILY_FEATURES_FILE, JSON.stringify(map, null, 2), 'utf-8');
  } catch {
    // non-fatal
  }
}

export async function getOrSelectDailyFeatureTopic(
  utcDate: string = new Date().toISOString().slice(0, 10)
): Promise<RiffleCard | null> {
  const jsonMap = readDailyFeaturesJson();

  // 1. Try existing Postgres record first
  try {
    const existing = await db
      .select({ topicId: dailyFeatures.topicId })
      .from(dailyFeatures)
      .where(eq(dailyFeatures.featureDate, utcDate))
      .limit(1);

    if (existing[0]?.topicId) {
      const card = getCardById(existing[0].topicId);
      if (card && meetsMinFacts(card) && !card.retiredAt) {
        return card;
      }
    }
  } catch {
    // DB optional in offline test mode
  }

  // 2. Fallback to disk JSON mapping
  if (jsonMap[utcDate]) {
    const card = getCardById(jsonMap[utcDate]);
    if (card && meetsMinFacts(card) && !card.retiredAt) {
      return card;
    }
  }

  // 3. Deterministic global selection among highest-quality complete topics
  const eligible = cardPool.filter((c) => {
    if (!meetsMinFacts(c) || isVerbatimCard(c) || c.retiredAt) return false;
    const cats = c.metadata?.parentCategory ? [c.metadata.parentCategory] : [];
    if (isDisallowedViolenceOrDeathTopic(c.title, c.hookSection?.rawText || '', cats)) return false;
    if (isDisallowedContemporaryTopic(`${c.title} ${c.hookSection?.rawText || ''}`, cats)) return false;
    return true;
  });
  if (eligible.length === 0) return null;

  const recentIds = new Set(Object.values(jsonMap).slice(-14));
  const freshEligible = eligible.filter((c) => !recentIds.has(c.id));
  const candidates = freshEligible.length > 0 ? freshEligible : eligible;

  const scored = [...candidates].sort((a, b) => {
    const scoreOf = (c: RiffleCard): number => {
      let s = c.topicQualityScore ?? 0.5;
      if (c.videoUrl || c.youtubeVideoId) s += 0.35;
      else if (c.imageUrl) s += 0.25;
      if (c.chapters && c.chapters.length > 0) s += 0.15;
      if (c.facts.length >= 6) s += 0.1;
      return s;
    };
    const diff = scoreOf(b) - scoreOf(a);
    if (Math.abs(diff) > 1e-4) return diff;
    return a.id.localeCompare(b.id);
  });

  // Deterministic daily rotation across top tier so the feature stays fresh & global
  let dateHash = 0;
  for (let i = 0; i < utcDate.length; i++) {
    dateHash = (dateHash * 31 + utcDate.charCodeAt(i)) >>> 0;
  }
  const topSlice = scored.slice(0, Math.min(20, scored.length));
  const chosen = topSlice[dateHash % topSlice.length];
  if (!chosen) return null;

  jsonMap[utcDate] = chosen.id;
  writeDailyFeaturesJson(jsonMap);

  try {
    await syncCardsToDatabase([chosen]);
    await db
      .insert(dailyFeatures)
      .values({ featureDate: utcDate, topicId: chosen.id })
      .onConflictDoUpdate({
        target: dailyFeatures.featureDate,
        set: { topicId: chosen.id },
      });
  } catch {
    // non-fatal when DB unavailable (offline unit tests)
  }

  return chosen;
}

/**
 * Synchronous lookup used inside feedEngine.generateFeed(): checks dailyFeatures JSON cache
 * or picks the deterministic daily feature when DB/async selection already primed it.
 */
export function getCachedDailyFeatureTopicId(
  utcDate: string = new Date().toISOString().slice(0, 10)
): string | null {
  const jsonMap = readDailyFeaturesJson();
  if (jsonMap[utcDate]) {
    const card = getCardById(jsonMap[utcDate]);
    if (card && meetsMinFacts(card) && !card.retiredAt) return card.id;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Ordered Article Chapters for Keep Reading (streaming remaining sections)
// ---------------------------------------------------------------------------

function extractWikiTitleFromUrl(sourceUrl?: string): { title: string; domain: 'en' | 'simple' } | null {
  if (!sourceUrl) return null;
  const match = sourceUrl.match(/^https?:\/\/(en|simple)\.wikipedia\.org\/wiki\/([^?#]+)/i);
  if (!match) return null;
  const domain = match[1].toLowerCase() === 'simple' ? 'simple' : 'en';
  try {
    return { title: decodeURIComponent(match[2]).replace(/_/g, ' '), domain };
  } catch {
    return { title: match[2].replace(/_/g, ' '), domain };
  }
}

export async function getTopicChapters(
  topicId: string,
  afterSection: number = 0,
  batchSize: number = 2
): Promise<{
  topicId: string;
  title: string;
  chapters: TopicChapter[];
  nextSectionIndex: number | null;
  hasMore: boolean;
  sourceUrl?: string;
} | null> {
  const card = getCardById(topicId);
  if (!card) return null;

  let allChapters: TopicChapter[] = Array.isArray(card.chapters) ? card.chapters : [];

  // Query PostgreSQL topic_chapters table if not hydrated in-memory yet
  if (allChapters.length === 0) {
    try {
      const dbChapters = await db
        .select()
        .from(topicChapters)
        .where(eq(topicChapters.topicId, topicId))
        .orderBy(asc(topicChapters.chapterIndex));
      if (dbChapters.length > 0) {
        allChapters = dbChapters.map((row) => ({
          sectionIndex: row.chapterIndex,
          sectionTitle: row.sectionTitle,
          passages: Array.isArray(row.passages) ? row.passages : [],
          mediaUrl: row.mediaUrl || undefined,
          mediaType: (row.mediaType as TopicChapter['mediaType']) || undefined,
          mediaAttribution: row.mediaAttribution || undefined,
        }));
        card.chapters = allChapters;
        card.hasMoreChapters = allChapters.length > 0;
      }
    } catch {
      // DB optional in offline test mode
    }
  }

  // Lazy extraction for seed/older archive topics whose chapters haven't been cached yet
  if (allChapters.length === 0 && card.sourceUrl) {
    const wiki = extractWikiTitleFromUrl(card.sourceUrl);
    if (wiki) {
      const apiBase = `https://${wiki.domain}.wikipedia.org/w/api.php`;
      try {
        const res = await fetch(
          `${apiBase}?action=parse&page=${encodeURIComponent(wiki.title)}&redirects=1&prop=text&format=json&origin=*`,
          { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } }
        );
        if (res.ok) {
          const data = await res.json();
          const html: string = data?.parse?.text?.['*'] || '';
          if (html) {
            allChapters = extractArticleChaptersFromHtml(html, wiki.title, [
              card.hookSection?.rawText || '',
              ...(card.facts || []).map((f) => f.text),
            ]);
            card.chapters = allChapters;
            card.hasMoreChapters = allChapters.length > 0;
            persistPoolNow();
            syncCardsToDatabase([card]).catch(() => {});
          }
        }
      } catch {
        // Fallback gracefully to empty chapters
      }
    }
  }

  const remaining = allChapters.filter((ch) => ch.sectionIndex > afterSection);
  const slice = remaining.slice(0, Math.max(1, batchSize));
  const lastDelivered = slice.length > 0 ? slice[slice.length - 1].sectionIndex : afterSection;
  const hasMore = remaining.length > slice.length;

  return {
    topicId: card.id,
    title: card.title,
    chapters: slice,
    nextSectionIndex: hasMore ? lastDelivered : null,
    hasMore,
    sourceUrl: card.sourceUrl,
  };
}

/**
 * Look up a soft-retired topic record from memory or PostgreSQL so shared `/?t=<id>`
 * links to retired topics render a calm archival notice instead of a dead 404.
 */
export async function getRetiredTopicRecord(
  cardId: string
): Promise<{ id: string; title: string; retiredAt: string } | null> {
  const lookup = await getTopicArchiveLookup(cardId);
  if (lookup.status === 'retired') {
    return {
      id: lookup.topic.id,
      title: lookup.topic.title,
      retiredAt: lookup.topic.retiredAt,
    };
  }
  return null;
}

/**
 * Get pool statistics
 */
export function getPoolStats(): {
  totalCards: number;
  byNarrativeGroup: Record<string, number>;
  byQualityVersion: Record<string, number>;
  isRefreshing: boolean;
} {
  const byNarrativeGroup: Record<string, number> = {};
  const byQualityVersion: Record<string, number> = {};
  for (const card of cardPool) {
    const group = card.metadata.narrativeGroup || 'UNKNOWN';
    byNarrativeGroup[group] = (byNarrativeGroup[group] || 0) + 1;
    const vKey = `v${card.qualityVersion ?? 1}`;
    byQualityVersion[vKey] = (byQualityVersion[vKey] || 0) + 1;
  }
  return {
    totalCards: cardPool.length,
    byNarrativeGroup,
    byQualityVersion,
    isRefreshing,
  };
}
