import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { RiffleCard, RiffleFact } from './types.js';
import { resolveMediaForCard, ResolvedMedia } from './mediaResolver.js';
import { getFailedUrls, clearFailedUrls } from './mediaFailureLog.js';
import { orderFactsChronologically, buildTakeaways, estimateReadSeconds } from './chronology.js';
import { harvestPreNarrated, refetchPreNarratedMedia } from './preNarrated.js';
import { SEED_TOPICS } from '../src/data/seedTopics.js';
import { applyMediaCadence } from '../src/utils/mediaCadence.js';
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
} from './textUtils.js';
import {
  sanitizeText,
  splitProtectedSentences,
  normalizeContentFingerprint,
  hasOverviewOverlap,
  resolveLeadingPronouns,
  normalizeTopicKey,
  standardizeFacts,
  extractHookRemainder,
  MAX_FACTS,
  MIN_FACTS,
  meetsMinFacts,
} from './textUtils.js';

import { DATA_DIR } from './paths.js';
const CONTENT_POOL_FILE = path.resolve(DATA_DIR, 'contentPool.json');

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
}

// MediaWiki interface artifacts that must never be displayed as fact media.
const GALLERY_FILENAME_BLOCKLIST =
  /(ambox|disambig|edit-|crystal_clear|icon|logo|flag|map of|commons-logo|wikipedia)/i;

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
      .filter((t: string) => /^File:/i.test(t) && !GALLERY_FILENAME_BLOCKLIST.test(t))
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
      if (!url || url === excludeUrl) continue;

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
 * now with sentence-level keyword relevance mapping (docs/riffle-v2.md
 * §3.1): each fact is scored against every unused gallery image by token
 * overlap between the fact text and the image's filename + caption. A match
 * needs >= 2 overlapping tokens; otherwise the previous positional pairing
 * applies so nothing regresses. The ~75/25 media cadence is applied
 * positionally across the list.
 */
function tokenizeForMatching(text: string): Set<string> {
  return new Set(
    (text || '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2)
  );
}

export function assignFactMedia(facts: RiffleFact[], gallery: GalleryImage[]): RiffleFact[] {
  const used = new Set<number>();
  const assigned = facts.map((fact, i) => {
    // 1. Keyword-relevant image: score unused gallery images against the fact text
    const factTokens = tokenizeForMatching(fact.text);
    let bestIdx = -1;
    let bestScore = 0;
    gallery.forEach((img, gi) => {
      if (used.has(gi)) return;
      const imgTokens = tokenizeForMatching(`${img.filename || ''} ${img.caption || ''}`);
      const overlap = [...factTokens].filter((t) => imgTokens.has(t)).length;
      if (overlap > bestScore) {
        bestScore = overlap;
        bestIdx = gi;
      }
    });

    let img: GalleryImage | undefined;
    if (bestIdx >= 0 && bestScore >= 2) {
      img = gallery[bestIdx];
    } else {
      // 2. Fallback: positional pairing (original behavior)
      for (let gi = i; gi < gallery.length; gi++) {
        if (!used.has(gi)) {
          img = gallery[gi];
          break;
        }
      }
      if (!img) {
        for (let gi = 0; gi < gallery.length; gi++) {
          if (!used.has(gi)) {
            img = gallery[gi];
            break;
          }
        }
      }
    }

    if (!img) {
      return { ...fact, mediaType: 'text_dominant' as const };
    }
    used.add(gallery.indexOf(img));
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
  return applyMediaCadence(assigned);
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
    'Category:Lists of unusual deaths',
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
import { topics, cards } from '../src/db/schema.ts';
import { eq } from 'drizzle-orm';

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

export const POOL_SIZE_MIN = 120;
export const POOL_SIZE_MAX = 180;


// In-memory pool of cached cards
let cardPool: RiffleCard[] = [];
let isRefreshing = false;

/**
 * Evicts the oldest cards from the pool until the pool size <= targetSize.
 * Sorts cards by addedAt ascending so oldest ingested articles are evicted first.
 */
export function evictOldest(targetSize: number): number {
  if (cardPool.length <= targetSize) return 0;
  const evictCount = cardPool.length - targetSize;
  cardPool.sort((a, b) => {
    const timeA = a.addedAt ? new Date(a.addedAt).getTime() : 0;
    const timeB = b.addedAt ? new Date(b.addedAt).getTime() : 0;
    return timeA - timeB;
  });
  const evicted = cardPool.splice(0, evictCount);
  console.log(`[ContentPool] Evicted ${evicted.length} oldest cards from pool. Remaining: ${cardPool.length}`);
  return evicted.length;
}

export function trimPool(): void {
  if (cardPool.length > POOL_SIZE_MAX) {
    evictOldest(POOL_SIZE_MAX);
  }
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

      const facts: RiffleFact[] = factCards.map((fc, idx) => ({
        id: generateCardId(topic.displayName, idx + 2),
        title: fc.title || `Fact #${idx + 1}`,
        text: sanitizeText(fc.extractText),
        focusTag: fc.focusTag || 'HISTORICAL DETAIL',
        // Seed topics carry hand-curated per-fact media (docs/mixed-media.md §3.2),
        // including the text_dominant pacing cards; pass it through untouched.
        mediaUrl: fc.mediaUrl,
        mediaType: fc.mediaType,
        mediaTier: fc.mediaTier,
        mediaSource: fc.mediaSource,
        mediaAttribution: fc.mediaAttribution,
        mediaCaption: fc.mediaCaption,
      }));

      // 15% rhythm breaker, same as the discovery pipeline — never a fixed topic.
      const isPacingCard = Math.random() < 0.15;

      const resolvedMedia = await resolveMediaForCard(
        topic.displayName,
        topic.category,
        isPacingCard,
        topic.leadImage,
        topic.cards[0]?.extractText || topic.featuredQuote
      );

      const card: RiffleCard = {
        id: cardId,
        title: topic.displayName,
        sourceUrl: card0?.sourceUrl || `https://en.wikipedia.org/wiki/${encodeURIComponent(topic.wikipediaSlug || topic.displayName)}`,
        imageUrl: resolvedMedia.mediaUrl || card0?.mediaUrl || topic.leadImage,
        mediaType: resolvedMedia.mediaType,
        mediaTier: resolvedMedia.mediaTier,
        mediaSource: resolvedMedia.mediaSource,
        videoUrl: resolvedMedia.videoUrl,
        videoThumbnailUrl: resolvedMedia.videoThumbnailUrl || card0?.mediaUrl || topic.leadImage,
        youtubeVideoId: resolvedMedia.youtubeVideoId,
        hookSection: {
          title: card0?.headlineHook || topic.displayName,
          rawText: boundHookText(sanitizeText(card0?.extractText || topic.featuredQuote)),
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
        citationsCount: card0?.citationsCount || 42,
        globalDailyReaders: card0?.globalDailyReaders || 85000,
        addedAt: '2026-01-01T00:00:00.000Z',
      };

      // Standardized 5–10 fact structure + declared total (docs/riffle-improvements.md §3)
      return standardizeFacts(card);
    })
  );
}

/**
 * Parses article sections and extracts the best matching hook section
 */
/**
 * Related-topics graph (docs/riffle-improvements.md §3): the most
 * frequently linked articles in the page body.
 *
 * The parse `prop=links` endpoint is dominated by reference redlinks (source
 * names that have no article), so instead we fetch the page wikitext, strip
 * `<ref>` and `{{template}}` blocks, and count the remaining `[[...]]` body
 * links. The top-N by frequency are the genuinely related articles.
 *
 * Returns [] on any failure — related topics are a nice-to-have and must
 * never fail the harvest.
 */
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
      // Skip namespace-prefixed links (File:, Category:, Template:, …) and
      // self-links. Only a specific prefix list, so legitimate "Title:
      // Subtitle" articles are kept.
      if (!title || title.toLowerCase() === canonical) continue;
      if (/^(file|image|category|template|help|wikipedia|portal|wikiuser|wikinews|wiktionary|wikisource|wikibooks|wikidata|wikivoyage|media|user|property|schema|draft):/i.test(title)) continue;
      const key = title.toLowerCase();
      const entry = counts.get(key);
      if (entry) entry.count += 1;
      else counts.set(key, { title, count: 1 });
    }

    return [...counts.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 8)
      .map((e) => e.title);
  } catch {
    return [];
  }
}

export async function fetchWikipediaCard(
  pageTitle: string,
  narrativeGroup: NarrativeGroup,
  parentCategory: string
): Promise<RiffleCard | null> {
  try {
    // 1. Fetch Summary for image & base extract
    const summaryUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(pageTitle)}`;
    const summaryRes = await fetch(summaryUrl, {
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
    });
    if (!summaryRes.ok) return null;
    const summaryData = await summaryRes.json();

    const rawSummaryText = summaryData.extract || '';
    if (rawSummaryText.length < 110 || /is a stub\b|may refer to:\b/i.test(rawSummaryText)) {
      return null;
    }

    // Disallow living contemporary pop celebrities
    if (/\b(born\s+(19[5-9]\d|20\d\d)|living\s+people|pop\s+star|reality\s+television|actor|actress|influencer)\b/i.test(rawSummaryText)) {
      return null;
    }

    const imageUrl = summaryData.thumbnail?.source || summaryData.originalimage?.source;
    const sourceUrl = summaryData.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(pageTitle)}`;

    // 2. Fetch sections list via Action API
    const parseUrl = `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(pageTitle)}&prop=sections&format=json&origin=*`;
    const parseRes = await fetch(parseUrl, {
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
    });

    let chosenSectionIndex = 1;
    let chosenSectionTitle = summaryData.title || pageTitle;
    let rawSectionLine = '';
    let matchedHook = false;

    if (parseRes.ok) {
      const parseData = await parseRes.json();
      const rawSections: Array<{ index: string; line: string; anchor?: string }> = parseData?.parse?.sections || [];
      const sections = rawSections.filter((s) => {
        const line = (s.line || '').toLowerCase().trim();
        return !/^(see also|references|external links|further reading|notes|bibliography|sources|navigation menu)$/i.test(line);
      });

      // Generic section titles that must never replace the topic title
      const GENERIC_SECTIONS = /^(career|characteristics|history|early history|overview|description|background|biography|early life|personal life|works|reception|legacy|etymology|origin|origins|summary|details|general|life|formation|features|classification|taxonomy|behavior|structure|distribution|development|folklore, legends, and mythology|folklore|legends|mythology)$/i;

      // Find section matching hook keywords in priority order
      for (const hook of SECTION_HEADER_HOOKS) {
        const found = sections.find((s) => s.line && s.line.toLowerCase().includes(hook) && !GENERIC_SECTIONS.test(s.line.trim()));
        if (found) {
          chosenSectionIndex = Number(found.index) || 1;
          const cleanLine = sanitizeText(found.line);
          rawSectionLine = cleanLine;
          const canonical = summaryData.title || pageTitle;
          chosenSectionTitle = cleanLine.toLowerCase().includes(canonical.toLowerCase())
            ? cleanLine
            : `${canonical}: ${cleanLine}`;
          matchedHook = true;
          break;
        }
      }

      // If no distinctive hook header matches, always use the actual canonical page title
      // Never use generic section names like "Career", "Characteristics", or "History"
      if (!matchedHook) {
        chosenSectionTitle = summaryData.title || pageTitle;
      }
    }

    // 3. Fetch section text
    let sectionText = rawSummaryText;
    if (matchedHook || chosenSectionIndex > 0) {
      try {
        const sectionContentUrl = `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(pageTitle)}&section=${chosenSectionIndex}&prop=text&format=json&origin=*`;
        const contentRes = await fetch(sectionContentUrl, {
          headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
        });
        if (contentRes.ok) {
          const contentData = await contentRes.json();
          const rawHtml = contentData?.parse?.text?.['*'] || '';
          const cleaned = sanitizeText(rawHtml);
          if (cleaned.length > 100 && !/references|external links/i.test(chosenSectionTitle)) {
            sectionText = cleaned;
            // The parsed HTML includes the section's <h2> header as its first
            // line — strip it so the text is pure article prose.
            if (rawSectionLine) {
              const esc = rawSectionLine.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              sectionText = sectionText.replace(new RegExp(`^[\\s"'“”]*${esc}\\s*`, 'i'), '');
            }
            if (chosenSectionTitle && sectionText.toLowerCase().startsWith(chosenSectionTitle.toLowerCase())) {
              // Only strip when the title is a standalone leftover heading — the
              // character right after it must be a non-letter. Article prose that
              // merely *starts with* the topic name ("Desert kites are...") must
              // be preserved in full.
              const after = sectionText[chosenSectionTitle.length];
              if (after === undefined || !/[a-zA-Z]/.test(after)) {
                sectionText = sectionText.slice(chosenSectionTitle.length).trim();
              }
            }
            // Link lists ("See also" bodies) and other non-prose sections have
            // almost no sentence punctuation — reject them in favor of the summary.
            const terminators = (sectionText.match(/[.!?]/g) || []).length;
            if (terminators * 300 < sectionText.length) {
              sectionText = rawSummaryText;
            }
          }
        }
      } catch {
        // Fallback to summary extract
      }
    }

    const summarySentences = splitProtectedSentences(rawSummaryText)
      .map((s: string) => sanitizeText(s))
      .filter((s: string) => s.length > 30 && !/cite error|is a stub/i.test(s));

    // Card 0 hook snippet takes up to ~45 words / 260 chars at strict sentence boundaries
    const hookSnippet = boundHookText(
      summarySentences.length > 0 ? summarySentences.join(' ') : rawSummaryText
    );

    const overviewText = hookSnippet;
    const facts: RiffleFact[] = [];
    const seenFactSnippets = new Set<string>();

    const addFactCandidate = (rawSentence: string, tag: string, sourceIdx: number) => {
      const resolved = resolveLeadingPronouns(sanitizeText(rawSentence), summaryData.title || pageTitle);
      // Defensive: a sentence starting with a lowercase letter is a split
      // artifact (chopped leading word) — never publish it.
      if (/^[a-z]/.test(resolved)) return;
      const snippet = resolved.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 45);
      if (
        resolved.length >= 35 &&
        !seenFactSnippets.has(snippet) &&
        !hasOverviewOverlap(resolved, overviewText, summaryData.title || pageTitle)
      ) {
        seenFactSnippets.add(snippet);
        facts.push({
          id: generateCardId(pageTitle, sourceIdx),
          title: `${summaryData.title || pageTitle} — Insight ${facts.length + 1}`,
          text: resolved,
          focusTag: tag,
        });
      }
    };

    // Stage 1: Genesis / Foundational Background (from summary sentences not already in hook)
    if (summarySentences.length > 0) {
      const openingRemainder = extractHookRemainder(summarySentences[0], hookSnippet);
      if (openingRemainder) {
        addFactCandidate(openingRemainder, 'GENESIS & BACKGROUND', 9);
      }
    }
    for (let sIdx = 1; sIdx < summarySentences.length; sIdx++) {
      if (facts.length >= 3) break;
      addFactCandidate(summarySentences[sIdx], 'GENESIS & BACKGROUND', 10 + sIdx);
    }

    // Stage 2: Deep Section Evidence / Mechanism / Breakthrough (from section prose in natural order)
    const sectionSentences: string[] = [];
    if (sectionText && sectionText !== rawSummaryText) {
      sectionSentences.push(
        ...splitProtectedSentences(sectionText)
          .map((s: string) => sanitizeText(s))
          .filter((s: string) => s.length > 35 && !/cite error|is a stub/i.test(s))
      );

      for (let f = 0; f < sectionSentences.length; f++) {
        if (facts.length >= 10) break; // Uncapped up to 10 rich cards
        addFactCandidate(
          sectionSentences[f],
          matchedHook ? 'NARRATIVE HOOK' : 'ARCHIVAL DETAIL',
          chosenSectionIndex + f + 50
        );
      }
    }

    // Stage 3: If still under the 5-fact standard (docs/riffle-improvements.md §3),
    // supplement remaining sentences from summary
    if (facts.length < MIN_FACTS && summarySentences.length > 0) {
      for (let sIdx = 0; sIdx < summarySentences.length; sIdx++) {
        if (facts.length >= MIN_FACTS) break;
        addFactCandidate(summarySentences[sIdx], 'HISTORICAL RECORD', 200 + sIdx);
      }
    }

    // Per-fact mixed media (docs/mixed-media.md §3.1): pair each fact with a
    // distinct archival image from the article's gallery. Image-only by design —
    // the full video/YouTube/NASA cascade stays reserved for the hook card.
    const gallery = await fetchPageGallery(pageTitle, imageUrl);
    // Chronology engine (docs/riffle-v2.md §1.1): deterministic
    // Background -> Key Event -> Outcome arc ordering before media binding.
    const orderedFacts = orderFactsChronologically(facts);
    const factsWithMedia = assignFactMedia(orderedFacts, gallery);

    // Related-topics graph (docs/riffle-improvements.md §3): the most
    // frequently linked articles in the page body, for Up Next / Go Deeper
    // recommendations. Fetched in parallel with the card build so it never
    // adds to the critical path, and never fails the harvest.
    const relatedTopicsPromise = fetchRelatedTopics(pageTitle, summaryData.title || pageTitle);

    const cardId = generateCardId(pageTitle, chosenSectionIndex);

    // Dynamic topic-specific media resolution
    // Checks Wikimedia Commons video, NASA video, and YouTube CC fallback; defaults to high-res image
    const isPacingCard = Math.random() < 0.15;
    const resolvedMedia = await resolveMediaForCard(
      summaryData.title || pageTitle,
      parentCategory,
      isPacingCard,
      imageUrl,
      rawSummaryText
    );

    const card: RiffleCard = {
      id: cardId,
      title: summaryData.title || pageTitle,
      sourceUrl,
      imageUrl: resolvedMedia.mediaUrl || imageUrl,
      mediaType: resolvedMedia.mediaType,
      mediaTier: resolvedMedia.mediaTier,
      mediaSource: resolvedMedia.mediaSource,
      videoUrl: resolvedMedia.videoUrl,
      videoThumbnailUrl: resolvedMedia.videoThumbnailUrl,
      youtubeVideoId: resolvedMedia.youtubeVideoId,
      hookSection: {
        title: chosenSectionTitle,
        rawText: hookSnippet,
      },
      metadata: {
        curationType: 'automatic',
        slotIndex: 0,
        narrativeGroup,
        parentCategory,
      },
      facts: factsWithMedia,
      // Engagement loops (docs/riffle-v2.md §2.1): end-of-deck summary card
      takeaways: buildTakeaways(hookSnippet, factsWithMedia),
      estimatedReadSeconds: estimateReadSeconds(hookSnippet, factsWithMedia),
      leadAttribution: resolvedMedia.attribution || getAttributionForTopic(pageTitle, narrativeGroup),
      focusTag: narrativeGroup.replace('_', ' '),
      citationsCount: Math.floor(Math.random() * 45) + 15,
      globalDailyReaders: Math.floor(Math.random() * 60000) + 10000,
      addedAt: new Date().toISOString(),
      relatedTopics: await relatedTopicsPromise,
    };

    // Standardized 5–10 fact structure + declared total (docs/riffle-improvements.md §3).
    let standardized = standardizeFacts(card);

    // Hard 5-fact floor (docs/riffle-improvements.md §3): standardizeFacts can
    // only shrink the list (dedupe / hook-overlap / length filters), so a card
    // that ends up short is topped up from any remaining source sentences that
    // pass the same filters. A topic that still cannot reach MIN_FACTS is
    // rejected — it is better absent from the pool than published with a
    // broken deck.
    if (standardized.facts.length < MIN_FACTS) {
      const seenStdFingerprints = new Set(
        standardized.facts.map((f) => normalizeContentFingerprint(f.text).slice(0, 80))
      );
      const extra: RiffleFact[] = [];
      for (const sentence of [...summarySentences, ...sectionSentences]) {
        if (standardized.facts.length + extra.length >= MIN_FACTS) break;
        const resolved = resolveLeadingPronouns(sanitizeText(sentence), summaryData.title || pageTitle);
        if (resolved.length < 35 || /^[a-z]/.test(resolved)) continue;
        const fingerprint = normalizeContentFingerprint(resolved).slice(0, 80);
        if (!fingerprint || seenStdFingerprints.has(fingerprint)) continue;
        if (hasOverviewOverlap(resolved, hookSnippet, summaryData.title || pageTitle)) continue;
        if (standardized.facts.some((f) => hasOverviewOverlap(resolved, f.text, summaryData.title || pageTitle))) continue;
        if (extra.some((f) => hasOverviewOverlap(resolved, f.text, summaryData.title || pageTitle))) continue;
        seenStdFingerprints.add(fingerprint);
        extra.push({
          id: generateCardId(pageTitle, 900 + extra.length),
          title: `${summaryData.title || pageTitle} — Insight ${standardized.facts.length + extra.length + 1}`,
          text: resolved,
          focusTag: 'HISTORICAL RECORD',
        });
      }
      if (standardized.facts.length + extra.length < MIN_FACTS) return null;
      standardized = standardizeFacts({ ...card, facts: [...standardized.facts, ...extra] });
      if (standardized.facts.length < MIN_FACTS) return null;
    }

    // Takeaways / read time are recomputed from the standardized facts so the
    // summary card always reflects the facts the user actually sees.
    return {
      ...standardized,
      takeaways: buildTakeaways(hookSnippet, standardized.facts),
      estimatedReadSeconds: estimateReadSeconds(hookSnippet, standardized.facts),
    };
  } catch (err) {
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
  return true;
}

const GENERIC_TITLES = /^(career|characteristics|history|early history|overview|description|background|biography|early life|personal life|works|reception|legacy|etymology|origin|origins|summary|details|general|life|formation|features|classification|taxonomy|behavior|structure|distribution|development|folklore, legends, and mythology|folklore|legends|mythology)$/i;

export function cleanCard(c: RiffleCard): RiffleCard | null {
  let hookTitle = sanitizeText(c.hookSection.title);
  if (!hookTitle || GENERIC_TITLES.test(hookTitle.trim()) || hookTitle.length < 5) {
    hookTitle = c.title;
  }

  // Media fields pass through as resolved. (The Kola Superdeep Borehole was
  // previously force-stripped to an image to block an irrelevant NASA video;
  // that risk is now prevented upstream by the resolver's space-gate, so a
  // legitimate topic-specific video — e.g. its YouTube CC match — is preserved.)
  const mediaType = c.mediaType || (c.videoUrl ? 'video' : 'image');
  const mediaTier = c.mediaTier || (c.videoUrl ? 1 : 4);
  const mediaSource = c.mediaSource || 'Wikimedia Commons Archive';
  const videoUrl = c.videoUrl;
  const videoThumbnailUrl = c.videoThumbnailUrl;

  const hookText = boundHookText(sanitizeText(c.hookSection.rawText));
  const seenFactFingerprints = new Set<string>();
  const seenFactMedia = new Set<string>();
  const keptFactTexts: string[] = [];

  const cleanedFacts = (c.facts || [])
    .map((f) => {
      // Per-fact media passes through, but no two facts may ship the same URL
      // (that would re-create the duplicate-media defect); a duplicated fact
      // degrades to a text-dominant pacing card.
      const mediaUrl = f.mediaUrl && !seenFactMedia.has(f.mediaUrl) ? f.mediaUrl : undefined;
      if (mediaUrl) seenFactMedia.add(mediaUrl);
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

      const resolved = resolveLeadingPronouns(candidate, c.title);
      if (/^[a-z]/.test(resolved) || resolved.length <= 30) continue;
      if (hasOverviewOverlap(resolved, hookText, c.title)) continue;

      const fingerprint = normalizeContentFingerprint(resolved).slice(0, 80);
      if (!fingerprint || seenFactFingerprints.has(fingerprint)) continue;
      if (cleanedFacts.some((f) => hasOverviewOverlap(resolved, f.text, c.title))) continue;

      seenFactFingerprints.add(fingerprint);
      recoveredIdx += 1;
      cleanedFacts.push({
        id: `${c.id}_fact_recovered_${recoveredIdx}`,
        title: `${c.title} — Insight ${cleanedFacts.length + 1}`,
        text: resolved,
        focusTag: 'PRIMARY RECORD',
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
  };
}

/**
 * Reads from data/contentPool.json or seeds and initiates background enrichment
 */
export async function initContentPool(): Promise<void> {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      await fs.promises.mkdir(DATA_DIR, { recursive: true });
    }

    const seedCards = (await buildSeedCards()).map(cleanCard).filter((c): c is RiffleCard => c !== null);
    const existingById = new Map<string, RiffleCard>();
    const existingByTitle = new Map<string, RiffleCard>();
    seedCards.forEach((c) => {
      existingById.set(c.id, c);
      existingByTitle.set(normalizeTopicKey(c.title), c);
    });

    if (fs.existsSync(CONTENT_POOL_FILE)) {
      const raw = await fs.promises.readFile(CONTENT_POOL_FILE, 'utf-8');
      const loaded: RiffleCard[] = JSON.parse(raw);
      if (Array.isArray(loaded)) {
        loaded.forEach((c) => {
          const cleaned = cleanCard(c);
          if (!cleaned) return; // sub-5-fact card — rejected by the 5-fact floor
          const titleKey = normalizeTopicKey(cleaned.title);
          if (existingById.has(c.id) || existingByTitle.has(titleKey)) {
            // Preserve user-customized media/video overrides on seed cards
            const seedCard = existingById.get(c.id) || existingByTitle.get(titleKey)!;
            if (c.youtubeVideoId && !seedCard.youtubeVideoId) {
              seedCard.youtubeVideoId = c.youtubeVideoId;
              if (c.mediaType === 'video') seedCard.mediaType = 'video';
            }
            if (c.leadAttribution && !seedCard.leadAttribution) {
              seedCard.leadAttribution = c.leadAttribution;
            }
            if (c.videoUrl && !seedCard.videoUrl) {
              seedCard.videoUrl = c.videoUrl;
              seedCard.mediaType = 'video';
            }
          } else if (isValidCard(cleaned) && (!cleaned.metadata?.slotIndex || cleaned.metadata.slotIndex === 0)) {
            existingById.set(c.id, cleaned);
            existingByTitle.set(titleKey, cleaned);
          }
        });
      }
    }

    cardPool = Array.from(existingByTitle.values());
    await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
    console.log(`[ContentPool] Initialized pool with ${cardPool.length} valid unique cards.`);

    // Sync cards to PostgreSQL in background
    syncCardsToDatabase(cardPool).catch((err) => console.warn('[ContentPool] DB sync warning:', err));

    // Re-resolve any media that failed while the server was down (the failure
    // log is persistent). Deferred so it doesn't slow the first feed response;
    // the 24h rotation timer re-runs it afterwards.
    setTimeout(() => {
      reresolveFailedMedia().catch((err) => console.error('[ContentPool] Media re-resolution error:', err));
    }, 30000);

    // If pool has fewer than 40 cards, trigger a background refresh to ingest more
    if (cardPool.length < 40) {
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

/**
 * Upserts content pool cards and topics into PostgreSQL
 */
export async function syncCardsToDatabase(cardsToSync: RiffleCard[]): Promise<void> {
  try {
    for (const card of cardsToSync) {
      const topicId = card.id;
      const slugId = card.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

      const topicValues = {
        title: card.title,
        category: card.metadata?.narrativeGroup || 'HISTORICAL_MYSTERY',
        extract: card.hookSection.rawText,
        sectionTitle: card.hookSection.title,
        wordCount: card.hookSection.rawText.split(/\s+/).length,
        sectionCount: (card.facts?.length || 0) + 1,
        mediaUrl: card.imageUrl || card.videoUrl || null,
        mediaType: card.mediaType || 'image',
        mediaSource: card.mediaSource || null,
        relatedTopicIds: card.relatedTopics?.length ? card.relatedTopics : null,
        metadata: card.metadata,
      };

      // 1. Primary insert with canonical card.id (used by client for bookmarks & telemetry)
      await db
        .insert(topics)
        .values({
          id: topicId,
          ...topicValues,
        })
        .onConflictDoNothing();

      // 2. Secondary alias insert under slugified title if distinct (supports legacy lookups)
      if (slugId && slugId !== topicId) {
        await db
          .insert(topics)
          .values({
            id: slugId,
            ...topicValues,
          })
          .onConflictDoNothing();
      }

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
        .onConflictDoNothing();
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
 * pulls new member articles, and merges them into the pool
 */
export async function refreshContentPool(): Promise<void> {
  if (isRefreshing) return;
  isRefreshing = true;
  console.log('[ContentPool] Starting background Wikipedia category harvest...');

  try {
    // W1: Evict oldest cards down to POOL_SIZE_MIN to ensure headroom for up to 36 new cards
    if (cardPool.length > POOL_SIZE_MIN) {
      evictOldest(POOL_SIZE_MIN);
    }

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

            let addedFromPage = 0;
            for (const m of members) {
              if (!m.title || m.title.startsWith('List of')) continue;
              const titleKey = normalizeTopicKey(m.title);
              if (existingTitles.has(titleKey)) continue;

              const card = await fetchWikipediaCard(m.title, group, cat);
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
    // refresh up to 36 new cards with APOD / Wikipedia-DYK / DPLA items when the
    // Wikipedia harvest came up short. trimPool() keeps the pool <= 180.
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
      trimPool();
      await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
      console.log(`[ContentPool] Harvest complete. Ingested ${newCards.length} new cards. Total pool: ${cardPool.length}`);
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

export async function reresolveFailedMedia(): Promise<void> {
  if (isReresolvingMedia) return;
  isReresolvingMedia = true;
  try {
    const failedUrls = getFailedUrls();
    if (failedUrls.size === 0) return;

    const isDead = (u?: string | null): boolean => Boolean(u && failedUrls.has(u));
    const replacedUrls = new Set<string>();
    let budget = MEDIA_REPLACE_BUDGET;
    let cardsTouched = 0;

    /**
     * True when the cascade's result is the same dead media we're trying to
     * replace (e.g. a verified-topic entry whose curated file was deleted).
     * Applying that would just re-queue the same URL forever; the card is
     * better off degrading to text-only.
     */
    const isSameDeadMedia = (r: ResolvedMedia, old: string[]): boolean => {
      const primary = r.mediaUrl || r.videoUrl || '';
      const ytId = r.youtubeVideoId ? `yt:${r.youtubeVideoId}` : '';
      return (
        (Boolean(primary) && (old.includes(primary) || failedUrls.has(primary))) ||
        (Boolean(ytId) && (old.includes(ytId) || failedUrls.has(ytId)))
      );
    };

    const applyToCard = (card: RiffleCard, r: ResolvedMedia, old: string[]): void => {
      card.mediaType = r.mediaType;
      card.mediaTier = r.mediaTier;
      card.mediaSource = r.mediaSource;
      card.videoUrl = r.videoUrl;
      card.videoThumbnailUrl = r.videoThumbnailUrl || r.mediaUrl;
      card.youtubeVideoId = r.youtubeVideoId;
      if (r.mediaUrl) card.imageUrl = r.mediaUrl;
      else card.imageUrl = card.imageUrl || r.videoThumbnailUrl;
      card.leadAttribution = r.attribution || card.leadAttribution;
      old.forEach((u) => replacedUrls.add(u));
    };

    const applyToFact = (fact: RiffleFact, r: ResolvedMedia, old: string[]): void => {
      fact.mediaType = r.mediaType;
      fact.mediaTier = r.mediaTier;
      fact.mediaSource = r.mediaSource;
      fact.mediaUrl = r.mediaUrl;
      fact.videoUrl = r.videoUrl;
      fact.videoThumbnailUrl = r.videoThumbnailUrl || r.mediaUrl;
      fact.youtubeVideoId = r.youtubeVideoId;
      fact.mediaAttribution = r.attribution;
      fact.mediaCaption = r.caption;
      old.forEach((u) => replacedUrls.add(u));
    };

    for (const card of cardPool) {
      if (budget <= 0) break;
      const category = card.metadata?.parentCategory || '';

      // --- Card-level (hook) media ---
      const cardOld = [
        card.imageUrl,
        card.videoUrl,
        card.videoThumbnailUrl,
        card.youtubeVideoId ? `yt:${card.youtubeVideoId}` : undefined,
      ].filter((u): u is string => isDead(u));
      if (cardOld.length > 0 && budget > 0) {
        budget -= 1;
        if (card.metadata?.sourceOrigin === 'pre_narrated') {
          // Pre-narrated sources (docs/pre-narrated-sources-plan.md §4): the
          // card's media IS the source's editorial asset, so re-fetch from the
          // originating source (APOD by date, DPLA by uuid) instead of burning
          // the YouTube/Smithsonian cascade on a different asset. DYK items
          // aren't re-queryable — degrade to a text-dominant pacing card and
          // clear the dead URL so the pass doesn't retry it forever.
          const refetched = await refetchPreNarratedMedia(card);
          if (refetched && !failedUrls.has(refetched.mediaUrl)) {
            const r: ResolvedMedia = {
              mediaType: 'image',
              mediaTier: 4,
              mediaSource: card.mediaSource || 'Pre-Narrated Archive',
              mediaUrl: refetched.mediaUrl,
              attribution: refetched.attribution,
            };
            applyToCard(card, r, cardOld);
            cardsTouched += 1;
          } else {
            card.mediaType = 'text_dominant';
            card.imageUrl = undefined;
            cardOld.forEach((u) => replacedUrls.add(u));
          }
        } else {
          const r = await resolveMediaForCard(card.title, category, false, undefined, card.hookSection?.rawText);
          if ((r.mediaUrl || r.videoUrl || r.youtubeVideoId) && !isSameDeadMedia(r, cardOld)) {
            applyToCard(card, r, cardOld);
            cardsTouched += 1;
          }
        }
      }

      // --- Per-fact media ---
      for (const fact of card.facts || []) {
        if (budget <= 0) break;
        const factOld = [
          fact.mediaUrl,
          fact.videoUrl,
          fact.videoThumbnailUrl,
          fact.youtubeVideoId ? `yt:${fact.youtubeVideoId}` : undefined,
        ].filter((u): u is string => isDead(u));
        if (factOld.length === 0) continue;
        budget -= 1;
        const r = await resolveMediaForCard(fact.title, category, false, undefined, fact.text);
        if ((r.mediaUrl || r.videoUrl || r.youtubeVideoId) && !isSameDeadMedia(r, factOld)) {
          applyToFact(fact, r, factOld);
          cardsTouched += 1;
        }
      }
    }

    if (replacedUrls.size > 0) {
      clearFailedUrls(replacedUrls);
      await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
      console.log(`[ContentPool] Media re-resolution: replaced ${replacedUrls.size} dead URL(s) across ${cardsTouched} card/fact slot(s); ${getFailedUrls().size} still queued.`);
    }
  } catch (err) {
    console.error('[ContentPool] Media re-resolution failed:', err);
  } finally {
    isReresolvingMedia = false;
  }
}

/**
 * Pre-narrated-only refresh (docs/pre-narrated-sources-plan.md §5): the 6h
 * timer in server.ts calls this so APOD / DYK content rotates on the
 * PRD's cadence without re-running the full Wikipedia harvest. Dedupes
 * against the pool, trims to POOL_SIZE_MAX, and persists.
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
      trimPool();
      await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
      console.log(`[ContentPool] Pre-narrated refresh: +${fresh.length}. Total pool: ${cardPool.length}`);
      syncCardsToDatabase(fresh).catch((err) => console.warn('[ContentPool] DB pre-narrated sync notice:', err));
    }
  } catch (err) {
    console.error('[ContentPool] Pre-narrated refresh failed:', err);
  } finally {
    isRefreshingPreNarrated = false;
  }
}

/**
 * Returns all cards currently in the content pool
 */
export function getCardsInPool(): RiffleCard[] {
  return cardPool;
}

/** Exposed for unit tests to inject synthetic card pools safely. */
export function setCardsInPoolForTesting(cards: RiffleCard[]): void {
  cardPool = cards;
}

/**
 * Look up a single card by its canonical id (docs/riffle-improvements.md
 * §4). Used to resolve shared deep-links (`/?t=<cardId>`) back to content and
 * to build link previews. Returns undefined if the card is not (currently) in
 * the pool — e.g. it was evicted by rotation.
 */
export function getCardById(cardId: string): RiffleCard | undefined {
  if (!cardId) return undefined;
  return cardPool.find((c) => c.id === cardId);
}
/**
 * Get pool statistics
 */
export function getPoolStats(): {
  totalCards: number;
  byNarrativeGroup: Record<string, number>;
  isRefreshing: boolean;
} {
  const byNarrativeGroup: Record<string, number> = {};
  for (const card of cardPool) {
    const group = card.metadata.narrativeGroup || 'UNKNOWN';
    byNarrativeGroup[group] = (byNarrativeGroup[group] || 0) + 1;
  }
  return {
    totalCards: cardPool.length,
    byNarrativeGroup,
    isRefreshing,
  };
}
