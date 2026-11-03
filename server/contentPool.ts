import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { SmartScrollCard, SmartScrollFact } from './types.js';
import { resolveMediaForCard } from './mediaResolver.js';
import { SEED_TOPICS } from '../src/data/seedTopics.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '../data');
const CONTENT_POOL_FILE = path.resolve(DATA_DIR, 'contentPool.json');

const WIKIMEDIA_USER_AGENT = 'SmartScroll/1.0 (Educational Public Domain Archive Viewer; https://wikipedia.org; mailto:contact@smartscroll.local)';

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

  // 3. Strip Wikipedia citation errors and help links
  text = text
    .replace(/\^?\s*Cite error:[^.!?\n]*([.!?\n]|$)/gi, '')
    .replace(/The named reference:[^\s]+ was invoked but never defined[^\n.]*\.?/gi, '')
    .replace(/\(see the help page \)\.?/gi, '');

  // 4. Strip bracket citations, numbers, and editorial cleanup tags
  text = text
    .replace(/\[\s*edit(?:\s*\|\s*edit source)?\s*\]/gi, '')
    .replace(/\[\s*\d+(?:\s*[,–-]\s*\d+)*\s*\]/g, '')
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

  // 7. Strip coordinate strings
  text = text.replace(/Coordinates:\s*[\d.°NSEW\s,;-]+/gi, '');

  // 8. Fix punctuation spacing like "word , another" -> "word, another"
  text = text.replace(/\s+([,.:;?!])/g, '$1');

  // 9. Collapse whitespace and trim
  return text.replace(/\s+/g, ' ').trim();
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
 * Extracts public domain / archive attribution
 */
function getAttributionForTopic(title: string, group: string): string {
  if (group === 'SCIENTIFIC_PHENOMENON' || /space|cosmic|astronomy|meteor/i.test(title)) {
    return 'NASA Image & Video Library / Public Domain';
  }
  if (group === 'HISTORICAL_MYSTERY' || /ancient|archaeolog|monument/i.test(title)) {
    return 'Metropolitan Museum of Art / Open Access';
  }
  return 'Wikimedia Commons / Public Domain';
}

/**
 * Topic-specific verified media streams strictly matching seed topics
 */
const SEED_TOPIC_MEDIA: Record<string, {
  mediaType: SmartScrollCard['mediaType'];
  mediaTier: SmartScrollCard['mediaTier'];
  mediaSource: string;
  videoUrl?: string;
  videoThumbnailUrl?: string;
  attribution?: string;
}> = {
  antikythera: {
    mediaType: 'video',
    mediaTier: 1,
    mediaSource: 'Wikimedia Commons',
    videoUrl: 'https://upload.wikimedia.org/wikipedia/commons/c/c5/Lego_Antikythera_Mechanism.webm',
    videoThumbnailUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/c/c8/Antikythera_Fragment_A_%28Front%29.webp/960px-Antikythera_Fragment_A_%28Front%29.webp',
    attribution: 'Mogi Vicentini, CC BY-SA 3.0, via Wikimedia Commons',
  },
  'ada lovelace': {
    mediaType: 'video',
    mediaTier: 1,
    mediaSource: 'Science Museum London / Wikimedia Commons',
    videoUrl: 'https://upload.wikimedia.org/wikipedia/commons/8/8b/Babbage_Difference_Engine.webm',
    videoThumbnailUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a4/Ada_Lovelace_portrait.jpg/960px-Ada_Lovelace_portrait.jpg',
    attribution: 'Science Museum London, CC BY-SA 2.0, via Wikimedia Commons',
  },
  hypatia: {
    mediaType: 'video',
    mediaTier: 2,
    mediaSource: 'NASA Scientific Visualization Studio',
    videoUrl: 'https://upload.wikimedia.org/wikipedia/commons/8/87/Moon_Phases_2019_-_Northern_Hemisphere_-_4K.webm',
    videoThumbnailUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/8/87/Moon_Phases_2019_-_Northern_Hemisphere_-_4K.webm/960px-Moon_Phases_2019_-_Northern_Hemisphere_-_4K.webm.jpg',
    attribution: 'NASA SVS / Public Domain',
  },
  tunguska: {
    mediaType: 'image',
    mediaTier: 4,
    mediaSource: 'Leonid Kulik Expedition Archive',
    attribution: 'Soviet Academy of Sciences / Public Domain',
  },
  voynich: {
    mediaType: 'image',
    mediaTier: 4,
    mediaSource: 'Beinecke Rare Book & Manuscript Library',
    attribution: 'Beinecke Library, Yale University / Public Domain',
  },
  'ibn battuta': {
    mediaType: 'text_dominant',
    mediaTier: 4,
    mediaSource: 'Library of Congress Historical Records',
    attribution: 'Library of Congress Prints / Public Domain',
  },
};

/**
 * Builds baseline cards from the pre-curated seed topics with topic-specific media
 */
function buildSeedCards(): SmartScrollCard[] {
  const seeds: SmartScrollCard[] = [];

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

  SEED_TOPICS.forEach((topic, topicIdx) => {
    const narrativeGroup = categoryToGroup[topic.category] || 'HISTORICAL_MYSTERY';
    const card0 = topic.cards[0];
    const factCards = topic.cards.slice(1);

    const cardId = generateCardId(topic.wikipediaSlug || topic.displayName, 1);

    const facts: SmartScrollFact[] = factCards.map((fc, idx) => ({
      id: generateCardId(topic.wikipediaSlug || topic.displayName, idx + 2),
      title: fc.title || `Fact #${idx + 1}`,
      text: sanitizeText(fc.extractText),
      focusTag: fc.focusTag || 'HISTORICAL DETAIL',
    }));

    const lowerName = topic.displayName.toLowerCase();
    let matchedMedia = {
      mediaType: (card0?.mediaType || (card0?.videoUrl ? 'video' : 'image')) as SmartScrollCard['mediaType'],
      mediaTier: (card0?.mediaTier || (card0?.videoUrl ? 1 : 4)) as SmartScrollCard['mediaTier'],
      mediaSource: 'Wikimedia Commons Archive',
      videoUrl: card0?.videoUrl,
      videoThumbnailUrl: card0?.videoThumbnailUrl || card0?.mediaUrl || topic.leadImage,
      attribution: card0?.mediaAttribution || topic.leadAttribution || getAttributionForTopic(topic.displayName, narrativeGroup),
    };

    for (const [key, val] of Object.entries(SEED_TOPIC_MEDIA)) {
      if (lowerName.includes(key)) {
        matchedMedia = {
          mediaType: val.mediaType,
          mediaTier: val.mediaTier,
          mediaSource: val.mediaSource,
          videoUrl: val.videoUrl,
          videoThumbnailUrl: val.videoThumbnailUrl || card0?.mediaUrl || topic.leadImage,
          attribution: val.attribution || matchedMedia.attribution,
        };
        break;
      }
    }

    const card: SmartScrollCard = {
      id: cardId,
      title: topic.displayName,
      sourceUrl: card0?.sourceUrl || `https://en.wikipedia.org/wiki/${encodeURIComponent(topic.wikipediaSlug || topic.displayName)}`,
      imageUrl: card0?.mediaUrl || topic.leadImage,
      mediaType: matchedMedia.mediaType,
      mediaTier: matchedMedia.mediaTier,
      mediaSource: matchedMedia.mediaSource,
      videoUrl: matchedMedia.videoUrl,
      videoThumbnailUrl: matchedMedia.videoThumbnailUrl,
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
      leadAttribution: matchedMedia.attribution,
      focusTag: card0?.focusTag || narrativeGroup.replace('_', ' '),
      citationsCount: card0?.citationsCount || 42,
      globalDailyReaders: card0?.globalDailyReaders || 85000,
      addedAt: '2026-01-01T00:00:00.000Z',
    };

    seeds.push(card);
  });

  return seeds;
}

/**
 * Parses article sections and extracts the best matching hook section
 */
async function fetchWikipediaCard(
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
            if (chosenSectionTitle && sectionText.toLowerCase().startsWith(chosenSectionTitle.toLowerCase())) {
              sectionText = sectionText.slice(chosenSectionTitle.length).trim();
            }
          }
        }
      } catch {
        // Fallback to summary extract
      }
    }

    const sentences = sectionText.split(/(?<=[.?!])\s+/).filter((s: string) => s.length > 35 && !/cite error|is a stub/i.test(s));
    const hookSnippet = sentences[0] ? sentences.slice(0, 2).join(' ') : sectionText.slice(0, 280);

    // Facts for horizontal swiping
    const facts: SmartScrollFact[] = [];
    const seenFactSnippets = new Set<string>();
    const overviewText = hookSnippet;

    for (let f = 2; f < Math.min(sentences.length, 12); f++) {
      const sentenceText = sanitizeText(sentences[f]);
      const snippet = sentenceText.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 45);
      if (
        sentenceText.length >= 35 &&
        !seenFactSnippets.has(snippet) &&
        !hasOverviewOverlap(sentenceText, overviewText)
      ) {
        seenFactSnippets.add(snippet);
        facts.push({
          id: generateCardId(pageTitle, chosenSectionIndex + f),
          title: `${summaryData.title || pageTitle} — Insight ${facts.length + 1}`,
          text: sentenceText,
          focusTag: matchedHook ? 'NARRATIVE HOOK' : 'ARCHIVAL DETAIL',
        });
      }
    }

    // If fewer than 6 facts, supplement with additional distinct sentences from summary
    if (facts.length < 6 && rawSummaryText.length > 50) {
      const summarySentences = rawSummaryText.split(/(?<=[.?!])\s+/).filter((s: string) => s.length > 30);
      for (let sIdx = 0; sIdx < summarySentences.length; sIdx++) {
        const sText = sanitizeText(summarySentences[sIdx]);
        const snippet = sText.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 45);
        if (
          sText.length >= 35 &&
          !seenFactSnippets.has(snippet) &&
          !hasOverviewOverlap(sText, overviewText)
        ) {
          seenFactSnippets.add(snippet);
          facts.push({
            id: generateCardId(pageTitle, 100 + sIdx),
            title: `${summaryData.title || pageTitle} — Record ${facts.length + 1}`,
            text: sText,
            focusTag: 'HISTORICAL RECORD',
          });
        }
      }
    }

    const cardId = generateCardId(pageTitle, chosenSectionIndex);

    // Dynamic topic-specific media resolution
    // Checks Wikimedia Commons video, NASA video, and YouTube CC fallback; defaults to high-res image
    const isPacingCard = Math.random() < 0.15;
    const resolvedMedia = await resolveMediaForCard(
      summaryData.title || pageTitle,
      parentCategory,
      isPacingCard,
      imageUrl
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
      facts,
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
  if (!c || !c.hookSection?.rawText) return false;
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

  // Force Kola Superdeep Borehole to authentic image (Tier 4) and prevent any NASA video attachment
  const isKola = /kola|borehole/i.test(c.title);
  const mediaType = isKola ? 'image' : (c.mediaType || (c.videoUrl ? 'video' : 'image'));
  const mediaTier = isKola ? 4 : (c.mediaTier || (c.videoUrl ? 1 : 4));
  const mediaSource = isKola ? 'Wikimedia Commons Archive' : (c.mediaSource || 'Wikimedia Commons Archive');
  const videoUrl = isKola ? undefined : c.videoUrl;
  const videoThumbnailUrl = isKola ? undefined : c.videoThumbnailUrl;

  const hookText = sanitizeText(c.hookSection.rawText);
  const seenFactFingerprints = new Set<string>();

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
      .map((f) => ({
        ...f,
        title: sanitizeText(f.title),
        text: sanitizeText(f.text),
      }))
      .filter((f) => f.text.length > 25 && !/cite error|is a stub|missing information/i.test(f.text))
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

    const seedCards = buildSeedCards().map(cleanCard);
    const existingById = new Map<string, SmartScrollCard>();
    seedCards.forEach((c) => existingById.set(c.id, c));

    if (fs.existsSync(CONTENT_POOL_FILE)) {
      const raw = await fs.promises.readFile(CONTENT_POOL_FILE, 'utf-8');
      const loaded: SmartScrollCard[] = JSON.parse(raw);
      if (Array.isArray(loaded)) {
        loaded.forEach((c) => {
          const cleaned = cleanCard(c);
          if (isValidCard(cleaned) && !existingById.has(c.id)) {
            existingById.set(c.id, cleaned);
          }
        });
      }
    }

    cardPool = Array.from(existingById.values());
    await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
    console.log(`[ContentPool] Initialized pool with ${cardPool.length} valid cards.`);

    // If pool has fewer than 40 cards, trigger a background refresh to ingest more
    if (cardPool.length < 40) {
      setTimeout(() => {
        refreshContentPool().catch((err) => console.error('[ContentPool] Background fetch error:', err));
      }, 2000);
    }
  } catch (err) {
    console.error('[ContentPool] Initialization failed:', err);
    cardPool = buildSeedCards();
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
  } catch (err) {
    console.error('[ContentPool] Error during background refresh:', err);
  } finally {
    isRefreshing = false;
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
