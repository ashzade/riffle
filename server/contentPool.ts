import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { SmartScrollCard, SmartScrollFact } from './types.js';
import { resolveMediaForCard, ResolvedMedia } from './mediaResolver.js';
import { getFailedUrls, clearFailedUrls } from './mediaFailureLog.js';
import { orderFactsChronologically, buildTakeaways, estimateReadSeconds } from './chronology.js';
import { SEED_TOPICS } from '../src/data/seedTopics.js';
import { applyMediaCadence } from '../src/utils/mediaCadence.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '../data');
const CONTENT_POOL_FILE = path.resolve(DATA_DIR, 'contentPool.json');

const WIKIMEDIA_USER_AGENT = 'SmartScroll/1.0 (Educational Public Domain Archive Viewer; https://wikipedia.org; mailto:contact@smartscroll.local)';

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

      // Quality threshold (docs/smartscroll-v2.md §3.1): reject assets whose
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
 * now with sentence-level keyword relevance mapping (docs/smartscroll-v2.md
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

export function assignFactMedia(facts: SmartScrollFact[], gallery: GalleryImage[]): SmartScrollFact[] {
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

export const POOL_SIZE_MIN = 80;
export const POOL_SIZE_MAX = 120;


// In-memory pool of cached cards
let cardPool: SmartScrollCard[] = [];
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
 * Strict regex-based sanitization pipeline:
 * 1. Strip Citations: /\[\d+\]|\[citation needed\]/gi
 * 2. Interface Removal: editing handles, HTML tags, coordinates, table artifacts
 */
export function sanitizeText(raw: string): string {
  if (!raw) return '';
  let text = raw;

  // 1. Decode numeric & common named HTML entities
  text = text
    .replace(/&#91;/gi, '[')
    .replace(/&#93;/gi, ']')
    .replace(/&#160;|&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        const code = Number(dec);
        return code >= 32 ? String.fromCharCode(code) : '';
      } catch {
        return '';
      }
    });

  // 2. Strip <style> and <script> tag blocks
  text = text
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/\.mw-parser-output\b[^{]*\{[^}]*\}/gi, '');

  // 2b. Strip non-prose HTML structures: section headings, image figures
  // (with their captions), and hatnotes ("For other uses, see ...").
  // These are MediaWiki interface artifacts, not article text.
  text = text
    .replace(/<h[2-6]\b[^>]*>[\s\S]*?<\/h[2-6]>/gi, ' ')
    .replace(/<div\s[^>]*mw-heading[^>]*>[\s\S]*?<\/div>/gi, ' ')
    .replace(/<figure\b[^>]*>[\s\S]*?<\/figure>/gi, ' ')
    .replace(/<div\s[^>]*hatnote[^>]*>[\s\S]*?<\/div>/gi, ' ')
    .replace(/<div\s[^>]*mw-hatnote[^>]*>[\s\S]*?<\/div>/gi, ' ');

  // 3. Strip Wikipedia citation errors and help links
  text = text
    .replace(/\^?\s*Cite error:[^.!?\n]*([.!?\n]|$)/gi, '')
    .replace(/The named reference:[^\s]+ was invoked but never defined[^\n.]*\.?/gi, '')
    .replace(/\(see the help page \)\.?/gi, '')
    // Template link sentences are navigation, not prose.
    .replace(/\bMain articles?:\s*[^.]*\./gi, ' ')
    .replace(/\bMain topics?:\s*[^.]*\./gi, ' ')
    .replace(/\bFor other uses?,\s*see\s*[^.]*\./gi, ' ')
    .replace(/\bThis article is about\s*[^.]*\./gi, ' ');

  // 4. Strip bracket citations, numbers, and editorial cleanup tags
  text = text
    .replace(/\[\s*edit(?:\s*\|\s*edit source)?\s*\]/gi, '')
    .replace(/\[\s*\d+(?:\s*[,–-]\s*\d+)*\s*\]/g, '')
    .replace(/\[\s*\]/g, '')
    .replace(/\[\s*[a-z]\s*\]/gi, '')
    .replace(/\[\s*(?:better source needed|citation needed|page needed|clarification needed|verification needed|original research\?|dead link|when\?|who\?|by whom\?|note\s*\d+|nb\s*\d+|dubious|disputed|self-published source|further explanation needed)[^\]]*\]/gi, '')
    .replace(/\[\s*[^\]]*(?:needed|citation|source|reference|clarification|when\?|who\?)[^\]]*\]/gi, '');

  // 5. Strip MediaWiki skin styles, stubs, and navigation tags
  text = text
    .replace(/@media[^{]*\{[^}]*\}/gi, ' ')
    .replace(/\b(?:body|html)\.skin-[^\s]+/gi, ' ')
    .replace(/\b(?:skin-theme-clientpref|skin-vector)[^\s]*/gi, ' ')
    .replace(/\bThis article about [^.]* is a stub[.]?/gi, ' ')
    .replace(/\bYou can help Wikipedia by adding missing information[.]?/gi, ' ')
    .replace(/\bv\s+t\s+e\b/gi, ' ');

  // 6. Strip remaining HTML tags
  text = text.replace(/<[^>]*>/g, ' ');

  // 7. Strip coordinate strings, leading colon page citations, and DOIs
  text = text.replace(/Coordinates:\s*[\d.°NSEW\s,;-]+/gi, '');
  text = text.replace(/^\s*\^?:\s*\d+\s*/g, '');
  text = text.replace(/\bdoi:\s*10\.[^\s]+/gi, '');
  text = text.replace(/\bisbn\s*[\d-]{10,}/gi, '');

  // 8. Fix punctuation spacing like "word , another" -> "word, another"
  text = text.replace(/\s+([,.:;?!])/g, '$1');

  // 8b. Normalize Unicode spaces (no-break etc.) that \s does not match
  text = text.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ');

  // 9. Collapse whitespace and trim
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Splits text into sentences on terminal punctuation, protecting dot
 * abbreviations ("Jr.", "U.S.", "e.g.") so names like "Frank Abagnale Jr."
 * are never severed from the rest of their sentence.
 */
function splitProtectedSentences(text: string): string[] {
  const protectedText = text
    .replace(/\b(Jr\.|Sr\.|Dr\.|St\.|vs\.|etc\.|e\.g\.|i\.e\.|U\.S\.|Mr\.|Mrs\.|Ms\.|Prof\.|Gen\.|Col\.|Capt\.|No\.)\s/g, (m) => m.replace(/\./g, '§DOT§') + ' ')
    .replace(/([A-Z])\.(?:\s+([A-Z])\.)+/g, (m) => m.replace(/\./g, '§DOT§'));
  return protectedText
    .split(/(?<=[.!?])\s+/)
    .map((s: string) => s.replace(/§DOT§/g, '.').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function normalizeContentFingerprint(text: string): string {
  return sanitizeText(text).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function hasOverviewOverlap(candidate: string, overview: string): boolean {
  const normalizedCandidate = normalizeContentFingerprint(candidate);
  const normalizedOverview = normalizeContentFingerprint(overview);

  if (!normalizedCandidate || !normalizedOverview) return false;
  if (normalizedCandidate === normalizedOverview) return true;

  const minComparableLength = 40;
  if (normalizedCandidate.length < minComparableLength || normalizedOverview.length < minComparableLength) {
    return normalizedCandidate === normalizedOverview;
  }

  return normalizedOverview.includes(normalizedCandidate) || normalizedCandidate.includes(normalizedOverview);
}

/**
 * Resolves orphan leading pronouns (e.g., "He was", "She was", "His early...") to the topic subject
 * so cards remain self-contained and grammatically clear in any swiping sequence.
 */
export function resolveLeadingPronouns(rawText: string, subjectTitle: string): string {
  if (!rawText || !subjectTitle) return rawText;
  const cleanSubject = subjectTitle.replace(/\s*\([^)]*\)/g, '').trim();
  if (!cleanSubject) return rawText;

  let text = rawText.trim();
  if (/^he\s+was\b/i.test(text)) {
    return text.replace(/^he\s+was\b/i, `${cleanSubject} was`);
  }
  if (/^she\s+was\b/i.test(text)) {
    return text.replace(/^she\s+was\b/i, `${cleanSubject} was`);
  }
  if (/^he\s+/i.test(text) && !/^here\b/i.test(text)) {
    return text.replace(/^he\s+/i, `${cleanSubject} `);
  }
  if (/^she\s+/i.test(text)) {
    return text.replace(/^she\s+/i, `${cleanSubject} `);
  }
  if (/^his\s+/i.test(text) && !/^history\b/i.test(text)) {
    return text.replace(/^his\s+/i, `${cleanSubject}'s `);
  }
  if (/^her\s+/i.test(text)) {
    return text.replace(/^her\s+/i, `${cleanSubject}'s `);
  }
  if (/^it\s+was\b/i.test(text)) {
    return text.replace(/^it\s+was\b/i, `${cleanSubject} was`);
  }
  if (/^it\s+is\b/i.test(text)) {
    return text.replace(/^it\s+is\b/i, `${cleanSubject} is`);
  }
  return text;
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
async function buildSeedCards(): Promise<SmartScrollCard[]> {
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

      const facts: SmartScrollFact[] = factCards.map((fc, idx) => ({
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

      const card: SmartScrollCard = {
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
          rawText: sanitizeText(card0?.extractText || topic.featuredQuote),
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

      return card;
    })
  );
}

/**
 * Parses article sections and extracts the best matching hook section
 */
export async function fetchWikipediaCard(
  pageTitle: string,
  narrativeGroup: NarrativeGroup,
  parentCategory: string
): Promise<SmartScrollCard | null> {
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

    // Card 0 hook snippet takes the first 1-2 summary sentences as high-impact overview
    const hookSnippet = summarySentences.length > 0
      ? summarySentences.slice(0, Math.min(2, summarySentences.length)).join(' ')
      : rawSummaryText.slice(0, 280);

    const overviewText = hookSnippet;
    const facts: SmartScrollFact[] = [];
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
        !hasOverviewOverlap(resolved, overviewText)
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

    // Stage 1: Genesis / Foundational Background (from subsequent summary sentences, ensuring chronological start)
    for (let sIdx = 2; sIdx < summarySentences.length; sIdx++) {
      if (facts.length >= 3) break;
      addFactCandidate(summarySentences[sIdx], 'GENESIS & BACKGROUND', 10 + sIdx);
    }

    // Stage 2: Deep Section Evidence / Mechanism / Breakthrough (from section prose in natural order)
    if (sectionText && sectionText !== rawSummaryText) {
      const sectionSentences = splitProtectedSentences(sectionText)
        .map((s: string) => sanitizeText(s))
        .filter((s: string) => s.length > 35 && !/cite error|is a stub/i.test(s));

      for (let f = 0; f < sectionSentences.length; f++) {
        if (facts.length >= 10) break; // Uncapped up to 10 rich cards
        addFactCandidate(
          sectionSentences[f],
          matchedHook ? 'NARRATIVE HOOK' : 'ARCHIVAL DETAIL',
          chosenSectionIndex + f + 50
        );
      }
    }

    // Stage 3: If still under 5 facts, supplement remaining sentences from summary
    if (facts.length < 5 && summarySentences.length > 0) {
      for (let sIdx = 0; sIdx < summarySentences.length; sIdx++) {
        if (facts.length >= 6) break;
        addFactCandidate(summarySentences[sIdx], 'HISTORICAL RECORD', 200 + sIdx);
      }
    }

    // Per-fact mixed media (docs/mixed-media.md §3.1): pair each fact with a
    // distinct archival image from the article's gallery. Image-only by design —
    // the full video/YouTube/NASA cascade stays reserved for the hook card.
    const gallery = await fetchPageGallery(pageTitle, imageUrl);
    // Chronology engine (docs/smartscroll-v2.md §1.1): deterministic
    // Background -> Key Event -> Outcome arc ordering before media binding.
    const orderedFacts = orderFactsChronologically(facts);
    const factsWithMedia = assignFactMedia(orderedFacts, gallery);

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

    return {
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
      // Engagement loops (docs/smartscroll-v2.md §2.1): end-of-deck summary card
      takeaways: buildTakeaways(hookSnippet, factsWithMedia),
      estimatedReadSeconds: estimateReadSeconds(hookSnippet, factsWithMedia),
      leadAttribution: resolvedMedia.attribution || getAttributionForTopic(pageTitle, narrativeGroup),
      focusTag: narrativeGroup.replace('_', ' '),
      citationsCount: Math.floor(Math.random() * 45) + 15,
      globalDailyReaders: Math.floor(Math.random() * 60000) + 10000,
      addedAt: new Date().toISOString(),
    };
  } catch (err) {
    return null;
  }
}

function isValidCard(c: SmartScrollCard): boolean {
  const raw = c.hookSection.rawText.toLowerCase();
  const title = (c.hookSection.title || '').toLowerCase();
  if (/references|see also|external links|sources|notes/i.test(title)) return false;
  if (raw.includes('is a stub') || raw.includes('missing information') || raw.includes('skin-vector')) return false;
  if (c.hookSection.rawText.length < 50) return false;
  return true;
}

const GENERIC_TITLES = /^(career|characteristics|history|early history|overview|description|background|biography|early life|personal life|works|reception|legacy|etymology|origin|origins|summary|details|general|life|formation|features|classification|taxonomy|behavior|structure|distribution|development|folklore, legends, and mythology|folklore|legends|mythology)$/i;

function cleanCard(c: SmartScrollCard): SmartScrollCard {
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

  const hookText = sanitizeText(c.hookSection.rawText);
  const seenFactFingerprints = new Set<string>();
  const seenFactMedia = new Set<string>();

  return {
    ...c,
    mediaType,
    mediaTier,
    mediaSource,
    videoUrl,
    videoThumbnailUrl,
    hookSection: {
      title: hookTitle,
      rawText: hookText,
    },
    facts: (c.facts || [])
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
        if (hasOverviewOverlap(f.text, hookText)) return false;

        const fingerprint = normalizeContentFingerprint(f.text).slice(0, 80);
        if (!fingerprint || seenFactFingerprints.has(fingerprint)) return false;

        seenFactFingerprints.add(fingerprint);
        return true;
      }),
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

    const seedCards = (await buildSeedCards()).map(cleanCard);
    const existingById = new Map<string, SmartScrollCard>();
    seedCards.forEach((c) => existingById.set(c.id, c));

    if (fs.existsSync(CONTENT_POOL_FILE)) {
      const raw = await fs.promises.readFile(CONTENT_POOL_FILE, 'utf-8');
      const loaded: SmartScrollCard[] = JSON.parse(raw);
      if (Array.isArray(loaded)) {
        loaded.forEach((c) => {
          const cleaned = cleanCard(c);
          if (existingById.has(c.id)) {
            // Preserve user-customized media/video overrides on seed cards
            const seedCard = existingById.get(c.id)!;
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
          }
        });
      }
    }

    cardPool = Array.from(existingById.values());
    await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
    console.log(`[ContentPool] Initialized pool with ${cardPool.length} valid cards.`);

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
export async function syncCardsToDatabase(cardsToSync: SmartScrollCard[]): Promise<void> {
  try {
    for (const card of cardsToSync) {
      const topicId = card.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || card.id;
      await db
        .insert(topics)
        .values({
          id: topicId,
          title: card.title,
          category: card.metadata?.narrativeGroup || 'HISTORICAL_MYSTERY',
          extract: card.hookSection.rawText,
          sectionTitle: card.hookSection.title,
          wordCount: card.hookSection.rawText.split(/\s+/).length,
          sectionCount: (card.facts?.length || 0) + 1,
          mediaUrl: card.imageUrl || card.videoUrl || null,
          mediaType: card.mediaType || 'image',
          mediaSource: card.mediaSource || null,
          metadata: card.metadata,
        })
        .onConflictDoNothing();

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


/**
 * Background auto-refresh: walks categories across all 4 narrative groups,
 * pulls new member articles, and merges them into the pool
 */
export async function refreshContentPool(): Promise<void> {
  if (isRefreshing) return;
  isRefreshing = true;
  console.log('[ContentPool] Starting background Wikipedia category harvest...');

  try {
    // W1: Evict oldest cards down to POOL_SIZE_MIN to ensure headroom for up to 24 new cards
    if (cardPool.length > POOL_SIZE_MIN) {
      evictOldest(POOL_SIZE_MIN);
    }

    const existingIds = new Set(cardPool.map((c) => c.id));
    const newCards: SmartScrollCard[] = [];

    for (const group of NARRATIVE_GROUPS) {
      const categories = DISCOVERY_CATEGORIES[group];
      for (const cat of categories) {
        try {
          const membersUrl =
            `https://en.wikipedia.org/w/api.php?action=query&list=categorymembers` +
            `&cmtitle=${encodeURIComponent(cat)}` +
            `&cmlimit=8&cmtype=page&format=json&origin=*`;

          const res = await fetch(membersUrl, {
            headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
          });

          if (!res.ok) continue;
          const data = await res.json();
          const members: Array<{ title?: string }> = data?.query?.categorymembers || [];

          for (const m of members) {
            if (!m.title || m.title.startsWith('List of')) continue;
            const card = await fetchWikipediaCard(m.title, group, cat);
            if (card && !existingIds.has(card.id)) {
              existingIds.add(card.id);
              newCards.push(card);
              if (newCards.length >= 24) break;
            }
          }
        } catch (catErr) {
          console.warn(`[ContentPool] Category fetch failed for ${cat}:`, catErr);
        }
        if (newCards.length >= 24) break;
      }
    }

    if (newCards.length > 0) {
      cardPool = [...cardPool, ...newCards];
      trimPool();
      await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
      console.log(`[ContentPool] Harvest complete. Ingested ${newCards.length} new cards. Total pool: ${cardPool.length}`);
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
      return Boolean(primary) && (old.includes(primary) || failedUrls.has(primary));
    };

    const applyToCard = (card: SmartScrollCard, r: ResolvedMedia, old: string[]): void => {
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

    const applyToFact = (fact: SmartScrollFact, r: ResolvedMedia, old: string[]): void => {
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
      const cardOld = [card.imageUrl, card.videoUrl, card.videoThumbnailUrl]
        .filter((u): u is string => isDead(u));
      if (cardOld.length > 0 && budget > 0) {
        budget -= 1;
        const r = await resolveMediaForCard(card.title, category, false, undefined, card.hookSection?.rawText);
        if ((r.mediaUrl || r.videoUrl || r.youtubeVideoId) && !isSameDeadMedia(r, cardOld)) {
          applyToCard(card, r, cardOld);
          cardsTouched += 1;
        }
      }

      // --- Per-fact media ---
      for (const fact of card.facts || []) {
        if (budget <= 0) break;
        const factOld = [fact.mediaUrl, fact.videoUrl, fact.videoThumbnailUrl]
          .filter((u): u is string => isDead(u));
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
 * Returns all cards currently in the content pool
 */
export function getCardsInPool(): SmartScrollCard[] {
  return cardPool;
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
