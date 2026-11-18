/**
 * Shared Structure-Aware Extraction, Quality Gate, Scoring, MMR, and Labeling Pipeline
 *
 * Single source of truth consumed by:
 *  - Server Wikipedia harvesting (`server/contentPool.ts`)
 *  - Pre-narrated archive ingestion (`server/preNarrated.ts`)
 *  - Client live discovery & "load more facts" (`src/services/wikipediaService.ts`)
 *  - Startup pool cleaner & quality evaluation (`server/evalQuality.ts`)
 */

export const CURRENT_QUALITY_VERSION = 2;

export type RejectReason =
  | 'boilerplate'
  | 'too_short'
  | 'too_long'
  | 'title_echo'
  | 'no_verb'
  | 'metadata'
  | 'dangling_pronoun';

export type LabelSource = 'llm' | 'section' | 'content' | 'default';

export type SnippetSourceKind =
  | 'wikipedia_html'
  | 'wikipedia_summary'
  | 'dyk'
  | 'featured'
  | 'apod'
  | 'dpla';

export interface CandidateExtraction {
  text: string;
  priorSentence?: string;
  sectionTitle: string;
  sectionIndex?: number;
  paragraphIndex: number;
  orderIndex?: number;
  sourceKind: SnippetSourceKind;
  isLeadParagraph?: boolean;
}

export interface GateResult {
  passed: boolean;
  rejectReason?: RejectReason;
  text: string;
}

export interface CandidateFeatures {
  meaningfulSpecific: number;
  causalContrast: number;
  anomalyDiscovery: number;
  hookSection: number;
  curatedSource: number;
  noveltyVsLead: number;
  definitionalOpener: number;
  dateOnlyOrBirthDeath: number;
  broadcastProduction: number;
  leadRestatement: number;
  nameListPenalty: number;
  dryKeywordDampener: number;
}

export interface ScoringWeights {
  meaningfulSpecific: number;
  causalContrast: number;
  anomalyDiscovery: number;
  hookSection: number;
  curatedSource: number;
  noveltyVsLead: number;
  definitionalOpener: number;
  dateOnlyOrBirthDeath: number;
  broadcastProduction: number;
  leadRestatement: number;
  nameListPenalty: number;
  dryKeywordDampener: number;
}

export const DEFAULT_SCORING_WEIGHTS: ScoringWeights = {
  meaningfulSpecific: 2.0,
  causalContrast: 2.4,
  anomalyDiscovery: 2.1,
  hookSection: 1.5,
  curatedSource: 2.0,
  noveltyVsLead: 2.5,
  definitionalOpener: -3.5,
  dateOnlyOrBirthDeath: -3.0,
  broadcastProduction: -3.2,
  leadRestatement: -3.0,
  nameListPenalty: -2.5,
  dryKeywordDampener: -1.8,
};

export const DEFAULT_MIN_FACT_SCORE = 1.25;
export const TOPIC_QUALITY_THRESHOLD = 28;

export interface ScoredCandidate {
  text: string;
  sectionTitle: string;
  sectionIndex?: number;
  paragraphIndex?: number;
  orderIndex?: number;
  sourceKind: SnippetSourceKind;
  score: number;
  features: CandidateFeatures;
  label: string;
  labelSource: LabelSource;
}

// ---------------------------------------------------------------------------
// 1. Disambiguator Stripping & Safe Text Cleanup
// ---------------------------------------------------------------------------

/**
 * Strips parenthetical Wikipedia disambiguators such as "(game show)",
 * "(1998 film)", "(planet)", etc., before any title comparison or display match.
 */
export function stripDisambiguator(title: string): string {
  if (!title) return '';
  return title.replace(/\s*\([^)]+\)\s*$/, '').trim();
}

export function decodeHtmlEntities(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/&#91;/gi, '[')
    .replace(/&#93;/gi, ']')
    .replace(/&#160;|&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;|&#x27;/gi, "'")
    .replace(/&ndash;|&#8211;/gi, '–')
    .replace(/&mdash;|&#8212;/gi, '—')
    .replace(/&hellip;|&#8230;/gi, '…')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code >= 32 ? String.fromCharCode(code) : '';
    });
}

/**
 * Safe text cleanup only: decodes entities, removes MediaWiki markup/citations/CSS,
 * and collapses whitespace. Never invents or substitutes referents.
 */
export function cleanSnippetText(raw: string): string {
  if (!raw) return '';
  let text = decodeHtmlEntities(raw);

  text = text
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/\.mw-parser-output\b[^{]*\{[^}]*\}/gi, '')
    .replace(/<h[1-6]\b[^>]*>[\s\S]*?<\/h[1-6]>/gi, ' ')
    .replace(/<div\s[^>]*mw-heading[^>]*>[\s\S]*?<\/div>/gi, ' ')
    .replace(/<figure\b[^>]*>[\s\S]*?<\/figure>/gi, ' ')
    .replace(/<div\s[^>]*hatnote[^>]*>[\s\S]*?<\/div>/gi, ' ')
    .replace(/<div\s[^>]*mw-hatnote[^>]*>[\s\S]*?<\/div>/gi, ' ')
    .replace(/\^?\s*Cite error:[^.!?\n]*([.!?\n]|$)/gi, '')
    .replace(/The named reference:[^\s]+ was invoked but never defined[^\n.]*\.?/gi, '')
    .replace(/\(see the help page \)\.?/gi, '')
    .replace(/\bMain articles?:\s*[^.]*\./gi, ' ')
    .replace(/\bMain topics?:\s*[^.]*\./gi, ' ')
    .replace(/\bFor other uses?,\s*see\s*[^.]*\./gi, ' ')
    .replace(/\bThis article is about\s*[^.]*\./gi, ' ')
    .replace(/\[\s*edit(?:\s*\|\s*edit source)?\s*\]/gi, '')
    .replace(/\[\s*\d+(?:\s*[,–-]\s*\d+)*\s*\]/g, '')
    .replace(/\[\s*\]/g, '')
    .replace(/\[\s*[a-z]\s*\]/gi, '')
    .replace(
      /\[\s*(?:better source needed|citation needed|page needed|clarification needed|verification needed|original research\?|dead link|when\?|who\?|by whom\?|note\s*\d+|nb\s*\d+|dubious|disputed|self-published source|further explanation needed)[^\]]*\]/gi,
      ''
    )
    .replace(/\[\s*[^\]]*(?:needed|citation|source|reference|clarification|when\?|who\?)[^\]]*\]/gi, '')
    .replace(/@media[^{]*\{[^}]*\}/gi, ' ')
    .replace(/\b(?:body|html)\.skin-[^\s]+/gi, '')
    .replace(/\b(?:skin-theme-clientpref|skin-vector)[^\s]*/gi, '')
    .replace(/\bv\s+t\s+e\b/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/Coordinates:\s*[\d.°NSEW\s,;-]+/gi, '')
    .replace(/^\s*\^?:\s*\d+\s*/g, '')
    .replace(/\bdoi:\s*10\.[^\s]+/gi, '')
    .replace(/\bisbn\s*[\d-]{10,}/gi, '')
    .replace(/\s+([,.:;?!])/g, '$1')
    .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return text;
}

// ---------------------------------------------------------------------------
// 2. Title & Abbreviation-Aware Sentence Segmenter
// ---------------------------------------------------------------------------

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const ABBREV_REGEX =
  /\b(Jr\.|Sr\.|Dr\.|Mr\.|Mrs\.|Ms\.|Prof\.|St\.|Gen\.|Col\.|Capt\.|Lt\.|Sgt\.|Rev\.|Hon\.|Pres\.|Gov\.|Sen\.|Rep\.|No\.|Vol\.|Fig\.|Eq\.|Ch\.|Sec\.|Art\.|U\.S\.|U\.K\.|U\.N\.|E\.U\.|Inc\.|Ltd\.|Co\.|Corp\.)/g;
const LOWER_ABBREV_REGEX = /\b(vs\.|etc\.|e\.g\.|i\.e\.|approx\.|ca\.|cf\.|viz\.|a\.m\.|p\.m\.|et al\.)/gi;

/**
 * Splits prose into sentences while protecting:
 *  - Common abbreviations ("Jr.", "U.S.", "e.g.", "Dr.") and initials ("J. R. R.")
 *  - Article titles containing `?` or `!` (e.g. "Where in the World Is Carmen Sandiego?")
 *  - Quoted titles ending in `?` or `!` followed by continuing prose
 */
export function splitSentencesSafe(text: string, articleTitle?: string): string[] {
  if (!text) return [];
  let protectedText = text
    .replace(ABBREV_REGEX, (m) => m.replace(/\./g, '§DOT§'))
    .replace(LOWER_ABBREV_REGEX, (m) => m.replace(/\./g, '§DOT§'))
    .replace(/([A-Z])\.(?:\s+([A-Z])\.)+/g, (m) => m.replace(/\./g, '§DOT§'))
    .replace(/\b([A-Z])\.([A-Z])\./g, '$1§DOT§$2§DOT§');

  // Protect occurrences of the article title (with disambiguator stripped) when it contains ? or !
  const titleVariants = new Set<string>();
  if (articleTitle) {
    const rawTitle = articleTitle.trim();
    const baseTitle = stripDisambiguator(rawTitle);
    if (/[?!]/.test(rawTitle)) titleVariants.add(rawTitle);
    if (/[?!]/.test(baseTitle)) titleVariants.add(baseTitle);
  }
  for (const variant of titleVariants) {
    if (variant.length < 4) continue;
    const re = new RegExp(escapeRegex(variant), 'gi');
    protectedText = protectedText.replace(re, (match, offset, full) => {
      // Only protect if followed by more words in the same sentence or inside quotes
      const after = full.slice(offset + match.length);
      const before = offset > 0 ? full.slice(Math.max(0, offset - 2), offset) : '';
      const insideQuotes = /["'“‘]$/.test(before) || /^["'”’]/.test(after);
      const followedByClause = /^\s+(?:[a-z]|was|is|were|are|aired|debuted|premiered|became|had|has|won|ran|featured)\b/.test(after);
      if (insideQuotes || followedByClause || /^\s*[,;:\-–—)]/.test(after)) {
        return match.replace(/\?/g, '§QMARK§').replace(/!/g, '§BANG§');
      }
      return match;
    });
  }

  // Also protect quoted phrases containing ? or ! followed by a lowercase word or continuing verb
  protectedText = protectedText.replace(
    /(["“][^"”\n]{3,90}[?!]["”])(?=\s+(?:[a-z]|was|is|were|are|aired|debuted|premiered|became|had|has|won|ran|featured)\b)/g,
    (m) => m.replace(/\?/g, '§QMARK§').replace(/!/g, '§BANG§')
  );

  const raw = protectedText.split(/([.!?]+["'’”)\]]*\s+)/);
  const parts: string[] = [];
  for (let i = 0; i < raw.length; i += 2) {
    const segment = (raw[i] ?? '') + (raw[i + 1] ?? '');
    const restored = segment
      .replace(/§DOT§/g, '.')
      .replace(/§QMARK§/g, '?')
      .replace(/§BANG§/g, '!')
      .replace(/\s+/g, ' ')
      .trim();
    if (restored) parts.push(restored);
  }
  return parts.length > 0 ? parts : [text.trim()].filter(Boolean);
}

// ---------------------------------------------------------------------------
// 3. HTML-Structured Candidate Extraction (No Raw-Text Slicing)
// ---------------------------------------------------------------------------

const EXCLUDED_SECTION_RE =
  /^(references|external links|see also|further reading|cast|cast and characters|track listing|tracklist|filmography|selected filmography|episodes|episode list|list of episodes|bibliography|notes|sources|discography|awards|awards and nominations|citations|footnotes|gallery|navigation menu|contents|works cited|selected works|publications|further information)$/i;

const NON_PROSE_TAGS = new Set([
  'table',
  'figure',
  'figcaption',
  'ul',
  'ol',
  'dl',
  'nav',
  'aside',
  'sup',
  'style',
  'script',
  'noscript',
]);

const NON_PROSE_CLASS_RE =
  /\b(?:infobox|navbox|vertical-navbox|sidebar|hatnote|mw-hatnote|dablink|rellink|mw-editsection|reflist|references|mw-references-wrap|thumb|tright|tleft|gallery|toc|metadata|ambox|mbox|ombox|tmbox|cmbox|fmbox|imbox|shortdescription|nomobile|noprint|catlinks|mw-empty-elt|listen|side-box)\b/i;

/**
 * Strips non-prose HTML elements using a tag-depth scanner so nested tables,
 * infobox divs, navboxes, lists, figures, and superscripts are cleanly removed.
 */
function stripNonProseContainers(html: string): string {
  let out = html.replace(/<!--[\s\S]*?-->/g, ' ');
  const tagRe = /<\/?([a-zA-Z0-9]+)(\s[^>]*)?>/g;
  const result: string[] = [];
  let cursor = 0;
  let skipStack: string[] = [];

  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(out)) !== null) {
    const fullTag = m[0];
    const tagName = m[1].toLowerCase();
    const attrs = m[2] || '';
    const isClosing = fullTag.startsWith('</');
    const isSelfClosing = fullTag.endsWith('/>') || tagName === 'br' || tagName === 'hr' || tagName === 'img';

    if (skipStack.length > 0) {
      if (!isClosing && !isSelfClosing && tagName === skipStack[skipStack.length - 1]) {
        skipStack.push(tagName);
      } else if (isClosing && tagName === skipStack[skipStack.length - 1]) {
        skipStack.pop();
        if (skipStack.length === 0) {
          cursor = m.index + fullTag.length;
        }
      }
      continue;
    }

    let shouldSkip = !isClosing && !isSelfClosing && NON_PROSE_TAGS.has(tagName);
    if (!shouldSkip && !isClosing && !isSelfClosing && (tagName === 'div' || tagName === 'span' || tagName === 'section')) {
      const classMatch = attrs.match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const classVal = classMatch ? (classMatch[1] ?? classMatch[2] ?? '') : '';
      if (classVal && NON_PROSE_CLASS_RE.test(classVal)) {
        shouldSkip = true;
      }
    }

    if (shouldSkip) {
      result.push(out.slice(cursor, m.index));
      skipStack.push(tagName);
      cursor = m.index + fullTag.length;
    }
  }

  if (skipStack.length === 0) {
    result.push(out.slice(cursor));
  }
  return result.join(' ');
}

function isExcludedSection(sectionTitle: string): boolean {
  const clean = cleanSnippetText(sectionTitle).toLowerCase();
  if (!clean) return false;
  if (EXCLUDED_SECTION_RE.test(clean)) return true;
  if (/^(?:list of |selected |external |further )/.test(clean) && /(?:episodes|works|reading|links|discography|filmography)/.test(clean)) {
    return true;
  }
  return false;
}

/**
 * Extracts prose `<p>` candidates from Wikipedia / MediaWiki HTML (both Action
 * API `parse.text` and REST `page/html`), skipping infoboxes, tables, lists,
 * captions, navboxes, and excluded sections. Preserves paragraph boundaries
 * so each sentence carries its `priorSentence` from the same `<p>`.
 */
export function extractParagraphsFromMediaWikiHtml(
  html: string,
  articleTitle: string,
  sourceKind: SnippetSourceKind = 'wikipedia_html'
): CandidateExtraction[] {
  if (!html) return [];
  const proseHtml = stripNonProseContainers(html);
  const candidates: CandidateExtraction[] = [];

  // Match headings (h2-h4) and paragraphs (<p>) in document order
  const blockRe = /<(h[2-4]|p)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let currentSection = 'Lead';
  let currentSectionIndex = 0;
  let paragraphIndex = 0;
  let orderIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = blockRe.exec(proseHtml)) !== null) {
    const tag = m[1].toLowerCase();
    const inner = m[2];
    if (tag.startsWith('h')) {
      const heading = cleanSnippetText(inner);
      if (heading) {
        currentSection = heading;
        currentSectionIndex += 1;
        paragraphIndex = 0;
      }
      continue;
    }

    if (isExcludedSection(currentSection)) {
      continue;
    }

    const paragraphText = cleanSnippetText(inner);
    if (paragraphText.length < 40) continue;

    const sentences = splitSentencesSafe(paragraphText, articleTitle)
      .map((s) => cleanSnippetText(s))
      .filter(Boolean);

    if (sentences.length === 0) continue;

    const isLead = currentSection === 'Lead' && paragraphIndex === 0;

    for (let i = 0; i < sentences.length; i++) {
      const s = sentences[i];
      const prior = i > 0 ? sentences[i - 1] : undefined;
      candidates.push({
        text: s,
        priorSentence: prior,
        sectionTitle: currentSection,
        sectionIndex: currentSectionIndex,
        paragraphIndex,
        orderIndex: orderIndex++,
        sourceKind,
        isLeadParagraph: isLead,
      });

      // Also offer a natural 2-sentence combined candidate when both sentences
      // are compact (~120–240 chars total), preserving prose flow without cutting.
      if (
        i + 1 < sentences.length &&
        s.length < 130 &&
        s.length + 1 + sentences[i + 1].length <= 240
      ) {
        candidates.push({
          text: `${s} ${sentences[i + 1]}`,
          priorSentence: prior,
          sectionTitle: currentSection,
          sectionIndex: currentSectionIndex,
          paragraphIndex,
          orderIndex: orderIndex++,
          sourceKind,
          isLeadParagraph: isLead,
        });
      }
    }

    paragraphIndex += 1;
  }

  return candidates;
}

export interface ExtractedChapter {
  sectionIndex: number;
  sectionTitle: string;
  passages: string[];
  mediaUrl?: string;
  mediaType?: 'image' | 'video' | 'none';
  mediaAttribution?: string;
}

export interface ChapterMediaCandidate {
  section?: string;
  url: string;
  thumbUrl?: string;
  type: string;
  license?: string;
  artist?: string;
  attribution?: string;
  filename?: string;
}

/**
 * Extracts ordered H2/H3/H4 prose chapters from MediaWiki HTML for Keep Reading
 * article continuation beyond the initial 5-8 fact cards. Excludes references,
 * lead paragraphs, and sentences already covered in `excludeTexts`.
 * When `mediaItems` is passed, attaches verified section-matched images/videos.
 */
export function extractArticleChaptersFromHtml(
  html: string,
  articleTitle: string,
  excludeTexts: string[] = [],
  mediaItems: ChapterMediaCandidate[] = [],
  excludeMediaUrls: Set<string> = new Set()
): ExtractedChapter[] {
  if (!html) return [];
  const proseHtml = stripNonProseContainers(html);
  const blockRe = /<(h[2-4]|p)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let currentSection = 'Lead';
  let currentSectionIndex = 0;
  let m: RegExpExecArray | null;

  const excludedFps = new Set<string>(
    excludeTexts
      .map((t) => cleanSnippetText(t).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 64))
      .filter((fp) => fp.length >= 20)
  );

  const chapterMap = new Map<number, ExtractedChapter>();

  while ((m = blockRe.exec(proseHtml)) !== null) {
    const tag = m[1].toLowerCase();
    const inner = m[2];
    if (tag.startsWith('h')) {
      const heading = cleanSnippetText(inner);
      if (heading) {
        currentSection = heading;
        currentSectionIndex += 1;
      }
      continue;
    }

    if (currentSectionIndex === 0 || isExcludedSection(currentSection)) continue;

    const paragraphText = cleanSnippetText(inner);
    if (paragraphText.length < 45) continue;

    const sentences = splitSentencesSafe(paragraphText, articleTitle)
      .map((s) => cleanSnippetText(s))
      .filter(Boolean);

    if (sentences.length === 0) continue;

    for (let i = 0; i < sentences.length; i++) {
      const raw = sentences[i];
      const prior = i > 0 ? sentences[i - 1] : undefined;
      const opener = resolveOpenerConservatively(raw, prior);
      if (!opener.resolved) continue;
      const gate = evaluateStructuralGate(opener.resolved, articleTitle);
      if (!gate.passed) continue;

      const fp = gate.text.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 64);
      if (!fp || excludedFps.has(fp)) continue;
      excludedFps.add(fp);

      let entry = chapterMap.get(currentSectionIndex);
      if (!entry) {
        entry = {
          sectionIndex: currentSectionIndex,
          sectionTitle: currentSection,
          passages: [],
        };
        chapterMap.set(currentSectionIndex, entry);
      }
      if (entry.passages.length < 5) {
        entry.passages.push(gate.text);
      }
    }
  }

  const chapters = Array.from(chapterMap.values())
    .filter((ch) => ch.passages.length > 0)
    .sort((a, b) => a.sectionIndex - b.sectionIndex);

  if (mediaItems.length > 0) {
    const usedMedia = new Set(excludeMediaUrls);
    for (const ch of chapters) {
      const secNorm = ch.sectionTitle.toLowerCase().trim();
      const match = mediaItems.find((it) => {
        if (!it.url || usedMedia.has(it.url) || (it.thumbUrl && usedMedia.has(it.thumbUrl))) return false;
        if (it.type !== 'image' && it.type !== 'video') return false;
        const itemSec = (it.section || '').toLowerCase().trim();
        return Boolean(itemSec && (itemSec === secNorm || itemSec.includes(secNorm) || secNorm.includes(itemSec)));
      });
      if (match) {
        const chosenUrl = match.type === 'video' ? match.url : match.thumbUrl || match.url;
        usedMedia.add(match.url);
        if (match.thumbUrl) usedMedia.add(match.thumbUrl);
        ch.mediaUrl = chosenUrl;
        ch.mediaType = match.type === 'video' ? 'video' : 'image';
        ch.mediaAttribution =
          match.attribution ||
          (match.artist
            ? `${match.artist} · ${match.license || 'Wikimedia Commons'} · via Wikipedia`
            : `Wikimedia Commons · ${match.license || 'Public Domain'}`);
      }
    }
  }

  return chapters;
}

/**
 * Extracts prose candidates from plain summary or narrative paragraphs when
 * full HTML is unavailable (e.g. REST summary, DYK, DPLA).
 */
export function extractCandidatesFromText(
  text: string,
  articleTitle: string,
  sectionTitle = 'Lead',
  sourceKind: SnippetSourceKind = 'wikipedia_summary'
): CandidateExtraction[] {
  if (!text) return [];
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => cleanSnippetText(p))
    .filter((p) => p.length >= 30);

  const candidates: CandidateExtraction[] = [];
  paragraphs.forEach((p, paragraphIndex) => {
    const sentences = splitSentencesSafe(p, articleTitle);
    for (let i = 0; i < sentences.length; i++) {
      candidates.push({
        text: sentences[i],
        priorSentence: i > 0 ? sentences[i - 1] : undefined,
        sectionTitle,
        paragraphIndex,
        sourceKind,
        isLeadParagraph: sectionTitle === 'Lead' && paragraphIndex === 0,
      });
    }
  });
  return candidates;
}

// ---------------------------------------------------------------------------
// 4. Pre-Narrated Archive Whitelist Truncation (NASA APOD)
// ---------------------------------------------------------------------------

export const APOD_BOILERPLATE_MARKERS: RegExp[] = [
  /tomorrow'?s\s+picture\s*:/i,
  /authors\s*(?:&|and)\s*editors\s*:/i,
  /image\s+credit(?:\s*(?:&|and)\s*copyright)?\s*:/i,
  /explanation\s+credit\s*:/i,
  /free\s+lecture\s*:/i,
  /explore\s+(?:the\s+|your\s+)?(?:universe|more)\s*:/i,
  /astrophysics\s+browse\s*:/i,
  /nasa\s+official\s*:/i,
  /apod\s+is\s+available/i,
  /follow\s+apod/i,
  /notice\s*:/i,
  /\bsubscribe\s+to\b/i,
];

/**
 * APOD whitelist strategy (Decision 6):
 *  - Truncate everything from the first boilerplate marker onward (treat tail as untrusted)
 *  - Take only the first 1 to 2 sentences of the `explanation` field
 */
export function truncateApodExplanation(rawExplanation: string): {
  safeText: string;
  sentences: string[];
  truncatedBoilerplate: boolean;
} {
  let cleaned = cleanSnippetText(rawExplanation).replace(/^explanation:\s*/i, '').trim();
  let cutIndex = cleaned.length;
  for (const marker of APOD_BOILERPLATE_MARKERS) {
    const m = marker.exec(cleaned);
    if (m && m.index < cutIndex) {
      cutIndex = m.index;
    }
  }
  const truncatedBoilerplate = cutIndex < cleaned.length;
  const safePrefix = cleaned.slice(0, cutIndex).trim();
  const sentences = splitSentencesSafe(safePrefix)
    .map((s) => cleanSnippetText(s))
    .filter(Boolean)
    .slice(0, 2);

  return {
    safeText: sentences.join(' '),
    sentences,
    truncatedBoilerplate,
  };
}

// ---------------------------------------------------------------------------
// 5. Conservative Opener & Pronoun Handling (Decision 5)
// ---------------------------------------------------------------------------

const UNRESOLVED_OPENER_RE =
  /^(?:he|she|it|they|his|her|its|their|this|that|these|those|such|the\s+former|the\s+latter)\b/i;

const DANGLING_CONNECTIVE_RE =
  /^(?:(?:however|therefore|meanwhile|thus|consequently|nevertheless|nonetheless|conversely|similarly|accordingly|otherwise)(?:,|\s+)|instead(?:,|\s+(?!of\b))|(?:yet|still),)/i;

const HARMLESS_DISCOURSE_OPENER_RE = /^(?:additionally|moreover|furthermore|in addition),?\s+/i;

/**
 * Conservative opener handling:
 *  - Never substitutes a guessed referent for pronouns.
 *  - Allows safe removal of harmless additive discourse markers only if the remaining
 *    sentence begins cleanly with a non-pronoun subject.
 *  - If a candidate starts with a pronoun or connective, prepends `priorSentence` from
 *    the same paragraph if combined length fits within bounds (~320 chars / 55 words),
 *    otherwise returns `{ resolved: null, rejectReason: 'dangling_pronoun' }`.
 */
export function resolveOpenerConservatively(
  candidateText: string,
  priorSentence?: string,
  maxCombinedChars = 320,
  maxCombinedWords = 55
): { resolved: string | null; rejectReason?: RejectReason } {
  let text = cleanSnippetText(candidateText);
  if (!text) return { resolved: null, rejectReason: 'too_short' };

  // Strip harmless additive discourse opener only if remainder is safe and non-pronominal
  if (HARMLESS_DISCOURSE_OPENER_RE.test(text)) {
    const stripped = text.replace(HARMLESS_DISCOURSE_OPENER_RE, '').trim();
    if (
      stripped.length >= 40 &&
      !UNRESOLVED_OPENER_RE.test(stripped) &&
      !DANGLING_CONNECTIVE_RE.test(stripped)
    ) {
      text = stripped.charAt(0).toUpperCase() + stripped.slice(1);
    }
  }

  const startsWithUnresolved =
    (UNRESOLVED_OPENER_RE.test(text) && !/^there\s+(?:is|are|was|were|has|have|had)\b/i.test(text)) ||
    DANGLING_CONNECTIVE_RE.test(text);

  if (!startsWithUnresolved) {
    return { resolved: text };
  }

  // Try pairing with the immediately preceding sentence from the same paragraph
  if (priorSentence) {
    const cleanPrior = cleanSnippetText(priorSentence);
    const priorStartsUnresolved =
      (UNRESOLVED_OPENER_RE.test(cleanPrior) && !/^there\s+(?:is|are|was|were)\b/i.test(cleanPrior)) ||
      DANGLING_CONNECTIVE_RE.test(cleanPrior);

    if (cleanPrior.length >= 25 && !priorStartsUnresolved) {
      const combined = `${cleanPrior} ${text}`.replace(/\s+/g, ' ').trim();
      const wordCount = combined.split(/\s+/).filter(Boolean).length;
      if (combined.length <= maxCombinedChars && wordCount <= maxCombinedWords) {
        return { resolved: combined };
      }
    }
  }

  return { resolved: null, rejectReason: 'dangling_pronoun' };
}

// ---------------------------------------------------------------------------
// 6. Structural Quality Gate With Logged Reject Reasons (Decision 3)
// ---------------------------------------------------------------------------

export const BOILERPLATE_PATTERNS: RegExp[] = [
  ...APOD_BOILERPLATE_MARKERS,
  /\bcite\s+error\b/i,
  /\bis\s+a\s+stub\b/i,
  /\bmissing\s+information\b/i,
  /\bmay\s+refer\s+to:/i,
  /\barchived\s+from\s+the\s+original\b/i,
  /\bwayback\s+machine\b/i,
  /\bfor\s+other\s+uses,\s+see\b/i,
  /\bthis\s+article\s+is\s+about\b/i,
  /^(?:see\s+also|main\s+article|further\s+information)\s*:/i,
  /\bhelp\s+wikipedia\s+by\b/i,
];

const TITLE_STOPWORDS = new Set([
  'the', 'a', 'an', 'in', 'on', 'at', 'of', 'to', 'for', 'with', 'from', 'by',
  'and', 'or', 'is', 'are', 'was', 'were', 'as', 'it', 'its', 'that', 'this',
]);

const FINITE_AUX_AND_MODALS = new Set([
  'is', 'are', 'was', 'were', 'am', 'has', 'have', 'had', 'do', 'does', 'did',
  'will', 'would', 'can', 'could', 'shall', 'should', 'may', 'might', 'must',
  'became', 'becomes', 'become', 'remained', 'remains', 'remain', 'seemed',
  'seems', 'seem', 'appeared', 'appears', 'appear', 'grew', 'felt',
]);

const IRREGULAR_FINITE_VERBS = new Set([
  'built', 'made', 'found', 'began', 'begun', 'broke', 'brought', 'bought',
  'came', 'caught', 'chose', 'cut', 'dealt', 'drew', 'driven', 'drove', 'dug',
  'ate', 'fell', 'fed', 'fought', 'flew', 'forgot', 'forgave', 'froze', 'gave',
  'went', 'held', 'kept', 'knew', 'laid', 'led', 'left', 'lent', 'let', 'lost',
  'meant', 'met', 'paid', 'put', 'ran', 'read', 'rode', 'rang', 'rose', 'said',
  'saw', 'sold', 'sent', 'set', 'shook', 'shone', 'shot', 'showed', 'shut',
  'sang', 'sank', 'sat', 'slept', 'slid', 'spoke', 'spent', 'stood', 'stole',
  'struck', 'swore', 'swept', 'swam', 'took', 'taught', 'told', 'thought',
  'threw', 'understood', 'woke', 'wore', 'won', 'wrote', 'bore', 'cast',
  'cost', 'burst', 'spread', 'split', 'sought',
  // Unambiguous finite present-tense forms
  'contains', 'includes', 'features', 'holds', 'shows', 'reveals', 'marks',
  'makes', 'takes', 'gives', 'keeps', 'leads', 'brings', 'runs',
  'stands', 'lies', 'exists', 'spans', 'hosts', 'produces', 'creates',
  'uses', 'means', 'represents', 'suggests', 'proves', 'indicates', 'dates',
  'orbits', 'rotates', 'flows', 'grows', 'lives', 'survives', 'operates',
  'airs', 'aired', 'debuts', 'debuted', 'premieres', 'premiered',
  'glows', 'weighs', 'interlocks', 'sits', 'manages', 'owns', 'inhabits',
  'consists', 'carves', 'buries', 'travels', 'lifts', 'boosts', 'dances',
  'erupts', 'emits', 'absorbs', 'reflects', 'encodes', 'tracks', 'predicts',
  'pierces', 'triggers', 'burns', 'melts', 'freezes', 'boils', 'collapses',
  'explodes', 'sinks', 'floats', 'flies', 'swims', 'strikes', 'pushes',
  'pulls', 'spins', 'turns', 'moves', 'drops', 'rises', 'climbs', 'divides',
  'separates', 'combines', 'protects', 'preserves', 'reduces', 'lowers',
  'raises', 'depends', 'relies', 'connects', 'links', 'stretches', 'extends',
  'crosses', 'reaches', 'enters', 'leaves', 'thrives', 'carries', 'allows',
  'provides', 'requires', 'enables', 'prevents', 'causes', 'drives', 'serves',
  'functions', 'measures', 'matches', 'powers', 'forms',
]);

// Base/plural verbs matched only when NOT preceded by a determiner/preposition/quantifier
const BASE_FINITE_VERBS = new Set([
  'contain', 'include', 'feature', 'hold', 'show', 'reveal', 'mark', 'form',
  'make', 'take', 'give', 'keep', 'lead', 'bring', 'run', 'stand', 'lie',
  'exist', 'span', 'host', 'produce', 'create', 'use', 'mean', 'represent',
  'suggest', 'prove', 'indicate', 'orbit', 'rotate', 'flow', 'grow', 'live',
  'survive', 'operate', 'glow', 'weigh', 'interlock', 'sit', 'manage', 'own',
  'inhabit', 'consist', 'carve', 'bury', 'travel', 'lift', 'boost', 'dance',
  'erupt', 'emit', 'absorb', 'reflect', 'encode', 'track', 'predict', 'pierce',
  'trigger', 'burn', 'melt', 'freeze', 'boil', 'collapse', 'explode', 'sink',
  'float', 'fly', 'swim', 'strike', 'push', 'pull', 'spin', 'turn', 'move',
  'drop', 'rise', 'climb', 'divide', 'separate', 'combine', 'protect',
  'preserve', 'reduce', 'lower', 'raise', 'depend', 'rely', 'connect', 'link',
  'stretch', 'extend', 'cross', 'reach', 'enter', 'leave', 'thrive', 'carry',
  'allow', 'provide', 'require', 'enable', 'prevent', 'cause', 'drive', 'serve',
  'measure', 'match', 'power', 'build', 'find', 'hear', 'see', 'send', 'wear',
  'speak', 'write', 'eat', 'drink', 'sleep', 'walk', 'stay', 'spend', 'lose',
  'win', 'begin', 'break', 'choose', 'draw', 'fall', 'fight', 'forget', 'hide',
  'know', 'ride', 'ring', 'shake', 'shine', 'shoot', 'sing', 'steal', 'teach',
  'tell', 'think', 'throw', 'understand', 'wake', 'rock',
]);

const NON_VERB_PRECEDERS_RE =
  /^(?:the|a|an|this|that|these|those|my|your|his|her|its|our|their|of|in|on|for|with|by|at|from|into|to|no|any|some|many|several|two|three|four|five|six|seven|eight|nine|ten)$/i;

const NON_VERB_ED_WORDS = new Set([
  'red', 'bed', 'shed', 'sled', 'hundred', 'sacred', 'wicked', 'naked',
  'rugged', 'crooked', 'aged', 'beloved', 'dogged', 'wretched', 'seed',
  'speed', 'need', 'deed', 'reed', 'feed', 'weed', 'steed', 'bleed',
  'creed', 'greed', 'breed', 'ahmed', 'mohammed', 'fred', 'ned', 'ted', 'ed',
]);

const NON_VERB_S_WORDS = new Set([
  'this', 'that', 'his', 'its', 'hers', 'theirs', 'ours', 'yours', 'thus',
  'plus', 'minus', 'versus', 'across', 'always', 'sometimes', 'perhaps',
  'years', 'months', 'days', 'hours', 'miles', 'kilometers', 'meters', 'feet',
  'times', 'states', 'united', 'series', 'species', 'news', 'physics',
  'mathematics', 'politics', 'economics', 'mars', 'venus', 'uranus', 'charles',
  'james', 'thomas', 'louis', 'paris', 'athens', 'greece', 'lens',
  'axis', 'basis', 'crisis', 'analysis', 'campus', 'status', 'focus', 'radius',
  'genius', 'virus', 'genus', 'atlas', 'canvas', 'chaos', 'gas', 'bus', 'yes',
  'features', 'structures', 'sculptures', 'creatures', 'figures', 'pictures',
  'temperatures', 'architectures', 'ventures', 'pressures', 'fractures',
  'textures', 'signatures', 'lectures', 'mixtures', 'fixtures', 'miniatures',
  'adventures', 'measures', 'statues', 'plates', 'forces', 'sources', 'places',
  'spaces', 'cases', 'bases', 'phases', 'causes', 'courses', 'houses', 'uses',
  'dates', 'rates', 'states', 'gates',
]);

const PLURAL_NOUN_ADJ_PRECEDERS_RE =
  /^(?:distinct|facial|various|numerous|multiple|different|ancient|wooden|bronze|iron|stone|golden|silver|armor|top|lower|upper|outer|inner|major|minor|key|unique|notable|prominent|defining|human|royal|military|carved|clay|painted)$/i;

const AMBIGUOUS_NOUN_OR_VERB_S = new Set([
  'features', 'shows', 'marks', 'holds', 'runs', 'stands', 'lies', 'hosts',
  'uses', 'means', 'dates', 'orbits', 'lives', 'glows', 'turns', 'moves',
  'drops', 'rises', 'climbs', 'links', 'reaches', 'leaves', 'causes', 'drives',
  'functions', 'measures', 'matches', 'powers', 'forms',
]);

/**
 * Lightweight POS heuristic to detect whether text contains at least one
 * finite verb (rejecting bare noun phrases, titles, and dangling "-ing" /
 * participial fragments such as "Not reemerging until fourteenth-century Europe.").
 */
export function hasFiniteVerb(text: string): boolean {
  if (!text) return false;
  // Strip parenthetical asides that might hide metadata, keep main prose
  const main = text.replace(/\([^)]{1,60}\)/g, ' ');
  const tokens = main
    .replace(/['’]s\b/g, '')
    .split(/\s+/)
    .map((t) => t.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9-]+$/g, ''))
    .filter(Boolean);

  if (tokens.length < 3) return false;

  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i];
    const lower = raw.toLowerCase();
    const prev = i > 0 ? tokens[i - 1] : '';

    if (FINITE_AUX_AND_MODALS.has(lower)) {
      // Bare sentence-initial question/title copula ("Is Carmen Sandiego?") is not a declarative fact
      if (i === 0) continue;
      return true;
    }
    if (IRREGULAR_FINITE_VERBS.has(lower)) {
      if (i === 0 && /^(built|made|found|held|led|kept|shown|known|seen|told|sold|born|aired|debuted|premiered)$/i.test(lower)) {
        // Sentence-initial participle ("Built in 1920, the tower...") needs a main verb later
        continue;
      }
      if (i > 0 && AMBIGUOUS_NOUN_OR_VERB_S.has(lower) && (NON_VERB_PRECEDERS_RE.test(prev) || PLURAL_NOUN_ADJ_PRECEDERS_RE.test(prev))) {
        continue;
      }
      if (i > 0 && NON_VERB_PRECEDERS_RE.test(prev) && !/^(built|made|found|held|led|kept|wrote|took|gave|ran|became|began|came|went|saw|knew|fell|flew|drove|grew|rose|sank|spoke|stood|struck|taught|told|thought|threw|wore|won)$/i.test(lower)) {
        continue;
      }
      return true;
    }
    if (i > 0 && BASE_FINITE_VERBS.has(lower) && !NON_VERB_PRECEDERS_RE.test(prev)) {
      return true;
    }
    // Regular past-tense -ed finite verb (not sentence-initial participle, not pure noun/adj)
    if (
      i > 0 &&
      /^[a-z]{2,}ed$/.test(raw) &&
      !NON_VERB_ED_WORDS.has(lower) &&
      !/^(?:the|a|an|this|that|these|those|my|your|his|her|its|our|their)$/i.test(prev)
    ) {
      return true;
    }
    // Regular 3rd-person singular -s / -es verb markers with clear verb morphology
    if (
      i > 0 &&
      /^[a-z]{3,}(?:izes|ises|ates|ifies|ects|acts|orts|ents|ends|olds|eeps|ears|eaves|oves|ives|omes|ins|aps|ops|ows|eals|eighs|ures|uces|oses)$/.test(
        raw
      ) &&
      !NON_VERB_S_WORDS.has(lower) &&
      !PLURAL_NOUN_ADJ_PRECEDERS_RE.test(prev) &&
      !/^(?:the|a|an|several|many|some|two|three|four|five|most|all|various|numerous)$/i.test(
        prev
      )
    ) {
      return true;
    }
  }

  return false;
}

function isMetadataOrList(text: string): boolean {
  if ((text.match(/[|•·]/g) || []).length >= 2) return true;
  if (/\b(?:ISBN|ISSN|DOI|OCLC|LCCN)\b/i.test(text)) return true;
  if (/\b\d+:\d{2}\b/.test(text) && /\b(?:track|side|disc|album|length|runtime)\b/i.test(text)) {
    return true;
  }
  if (/\b(?:season\s+\d+|episode\s+\d+|ep\.\s*\d+|episodes\s+aired)\b/i.test(text) && !/\b(?:because|despite|accidentally|discovered|invented)\b/i.test(text)) {
    return true;
  }

  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;

  // High ratio of numbers/symbols/years
  const numericTokens = words.filter((w) => /^[\d.,/%$€£°\-–—:;()]+$/.test(w)).length;
  if (numericTokens / words.length > 0.32) return true;

  // Dense name-list run: lots of commas + high capitalized ratio + very few verbs/lowercase words
  const commaCount = (text.match(/,/g) || []).length;
  const lowercaseWords = words.filter((w) => /^[a-z]/.test(w)).length;
  if (commaCount >= 4 && lowercaseWords / words.length < 0.38) return true;

  return false;
}

function tokenizeNonTitle(text: string): string[] {
  return (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !TITLE_STOPWORDS.has(w));
}

function isTitleEcho(text: string, articleTitle?: string): boolean {
  if (!articleTitle) return false;
  const cleanTitle = stripDisambiguator(articleTitle);
  const disambigMatch = articleTitle.match(/\(([^)]+)\)\s*$/);
  const disambigTokens = disambigMatch ? tokenizeNonTitle(disambigMatch[1]) : [];
  const normText = cleanSnippetText(text).toLowerCase().replace(/[^a-z0-9]/g, '');
  const normTitle = cleanTitle.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!normText || !normTitle) return false;
  if (normText === normTitle) return true;

  const titleSet = new Set(tokenizeNonTitle(cleanTitle));
  const candTokens = tokenizeNonTitle(text);
  if (candTokens.length === 0) return true;

  const outsideTitleCount = candTokens.filter((t) => !titleSet.has(t)).length;
  const outsideRatio = outsideTitleCount / candTokens.length;
  // Requirement: at least 40% of tokens must NOT appear in the article title
  if (outsideRatio < 0.4) return true;

  // Also reject pure tautological "<Title> is/was a/an <short generic/disambiguator phrase>"
  // sentences that add <= 3 non-disambiguator tokens and contain no digits/dates/clauses.
  const startsWithTitleCopula = new RegExp(
    `^${escapeRegex(cleanTitle)}\\s+(?:is|was|are|were)\\s+(?:an?|the)\\s+[^,;:.!?]+[.!?]?$`,
    'i'
  ).test(cleanSnippetText(text));
  if (startsWithTitleCopula && !/\d/.test(text)) {
    const titleAndDisambig = new Set([
      ...titleSet,
      ...disambigTokens,
      'tv',
      'television',
      'series',
      'show',
      'film',
      'movie',
      'album',
      'song',
      'book',
      'game',
    ]);
    const novelPredicateTokens = candTokens.filter((t) => !titleAndDisambig.has(t));
    if (novelPredicateTokens.length <= 3) {
      return true;
    }
  }

  return false;
}

/**
 * Structural Quality Gate (Decision 3).
 * Returns `{ passed, rejectReason, text }` for deterministic auditing & logging.
 */
export function evaluateStructuralGate(rawText: string, articleTitle?: string): GateResult {
  const rawTrimmed = (rawText || '').trim();
  if (!rawTrimmed) {
    return { passed: false, rejectReason: 'too_short', text: '' };
  }

  // 1. Boilerplate check (run against rawTrimmed before cleanSnippetText strips hatnotes/cite errors to empty)
  if (BOILERPLATE_PATTERNS.some((re) => re.test(rawTrimmed))) {
    return { passed: false, rejectReason: 'boilerplate', text: cleanSnippetText(rawTrimmed) || rawTrimmed };
  }

  const text = cleanSnippetText(rawTrimmed);
  if (!text) {
    return { passed: false, rejectReason: 'too_short', text: '' };
  }

  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 3 || text.length < 20) {
    return { passed: false, rejectReason: 'too_short', text };
  }

  if (BOILERPLATE_PATTERNS.some((re) => re.test(text))) {
    return { passed: false, rejectReason: 'boilerplate', text };
  }

  // 2. Title echo check (strip disambiguator before comparison)
  if (isTitleEcho(text, articleTitle)) {
    return { passed: false, rejectReason: 'title_echo', text };
  }

  // 3. Unresolved pronoun / dangling connective / broken lowercase fragment
  if (
    /^[a-z]/.test(text) ||
    (UNRESOLVED_OPENER_RE.test(text) && !/^there\s+(?:is|are|was|were|has|have|had)\b/i.test(text)) ||
    DANGLING_CONNECTIVE_RE.test(text)
  ) {
    return { passed: false, rejectReason: 'dangling_pronoun', text };
  }

  // 4. Metadata / list / name-run check (before no_verb so ISBN/pipe/numeric tables log 'metadata')
  if (isMetadataOrList(text)) {
    return { passed: false, rejectReason: 'metadata', text };
  }

  // 5. Participial / verbless fragment near length boundary (e.g. "Not reemerging until fourteenth-century Europe.")
  const hasVerb = hasFiniteVerb(text);
  if (!hasVerb && (text.length >= 45 || /^(?:not\s+\w+ing|\w+ing)\b/i.test(text))) {
    return { passed: false, rejectReason: 'no_verb', text };
  }

  // 6. Length bounds (~8 words and >= 50 chars)
  if (words.length < 8 || text.length < 50) {
    return { passed: false, rejectReason: 'too_short', text };
  }
  if (text.length > 440) {
    return { passed: false, rejectReason: 'too_long', text };
  }

  // 7. Finite verb POS check
  if (!hasVerb) {
    return { passed: false, rejectReason: 'no_verb', text };
  }

  return { passed: true, text };
}

// ---------------------------------------------------------------------------
// 7. Surprise Scoring, Novelty vs. Lead, MMR & Content-Derived Labels
// ---------------------------------------------------------------------------

const CAUSAL_CONTRAST_RE =
  /\b(?:because|despite|instead|contrary to|however|although|though|yet|unlike|rather than|unexpectedly|accidentally|mistakenly|ironically|secretly|nevertheless|even though|in reality|turns out|surprisingly|instead of)\b/i;

const ANOMALY_DISCOVERY_RE =
  /\b(?:discovered|unveiled|revealed|stumbled|baffled|puzzled|mystery|mysterious|anomaly|anomalous|paradox|hoax|forgery|fraud|misconception|myth|vanished|disappeared|decoded|excavated|unearthed|exploded|erupted|collapsed|surviving|survivor|survived|forbidden|secret|smuggled|disguised)\b/i;

const HOOK_SECTION_RE =
  /\b(?:controversy|mystery|mysteries|discovery|discoveries|misconception|misconceptions|hoax|anomaly|anomalies|investigation|legacy|curse|origin|origins|legend|legends|myth|myths|secret|scandal|aftermath|debate|criticism)\b/i;

const DEFINITIONAL_OPENER_RE =
  /^(?:[A-Z][^,.]{1,50})\s+(?:is|was)\s+(?:an?|the)\s+(?:American|British|English|French|German|Italian|Spanish|Japanese|Chinese|Canadian|Australian|children'?s|educational|american|annual|monthly|weekly|television|radio|board|video|musical|historical|scientific)?\s*(?:game show|television series|tv series|film|movie|novel|album|song|band|singer|actor|actress|writer|author|municipality|commune|village|town|city|river|genus|species)\b/i;

const BROADCAST_PRODUCTION_RE =
  /\b(?:aired on|premiered on|broadcast on|directed by|written by|produced by|starring|distributed by|episodes aired|ran for \d+ seasons?|charted at|peaked at|released on|published by|developed by|recorded at)\b/i;

const BIRTH_DEATH_RE =
  /\b(?:was born (?:on|in)|died (?:on|in)|\(\s*(?:c\.\s*)?\d{3,4}\s*[–—-]\s*\d{3,4}\s*\))/i;

const MEANINGFUL_SPECIFIC_RE =
  /(?:\b\d+(?:\.\d+)?%|\b\d+(?:,\d{3})+\b|\b\d+\s+(?:million|billion|thousand|times|percent|years|centuries|decades|miles|kilometers|km|meters|feet|inches|tons|kilograms|kg|degrees|ships|soldiers|people|passengers|days|hours)\b|\bin\s+\d{3,4}\b)/i;

function contentTokensList(text: string, title?: string): string[] {
  const titleWords = new Set(tokenizeNonTitle(stripDisambiguator(title || '')));
  return (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !TITLE_STOPWORDS.has(w) && !titleWords.has(w));
}

function contentWordSet(text: string, title?: string): Set<string> {
  return new Set(contentTokensList(text, title));
}

/**
 * Builds smoothed inverse-document-frequency (IDF) weights across an article's
 * extracted candidates + lead summary so TF-IDF novelty and MMR similarity
 * emphasize domain-specific terms over generic prose words.
 */
export function buildIdfMap(documents: string[], articleTitle?: string): Map<string, number> {
  const df = new Map<string, number>();
  const nonEmptyDocs = documents.filter((d) => Boolean(d && d.trim()));
  const docCount = Math.max(1, nonEmptyDocs.length);
  for (const doc of nonEmptyDocs) {
    const uniq = contentWordSet(doc, articleTitle);
    for (const token of uniq) {
      df.set(token, (df.get(token) || 0) + 1);
    }
  }
  const idf = new Map<string, number>();
  for (const [token, freq] of df.entries()) {
    idf.set(token, Math.log((docCount + 1) / (freq + 1)) + 1);
  }
  return idf;
}

function tfidfCosineSimilarity(
  a: string,
  b: string,
  articleTitle?: string,
  idfMap?: Map<string, number>
): number {
  const tokensA = contentTokensList(a, articleTitle);
  const tokensB = contentTokensList(b, articleTitle);
  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  const vecA = new Map<string, number>();
  const vecB = new Map<string, number>();
  for (const t of tokensA) vecA.set(t, (vecA.get(t) || 0) + 1);
  for (const t of tokensB) vecB.set(t, (vecB.get(t) || 0) + 1);

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (const [t, tf] of vecA.entries()) {
    const w = tf * (idfMap?.get(t) ?? 1);
    normA += w * w;
    const tfB = vecB.get(t);
    if (tfB) {
      const wB = tfB * (idfMap?.get(t) ?? 1);
      dot += w * wB;
    }
  }
  for (const [t, tf] of vecB.entries()) {
    const w = tf * (idfMap?.get(t) ?? 1);
    normB += w * w;
  }

  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

/**
 * TF-IDF semantic distance between a candidate and the article's lead
 * paragraph (0 = restatement of lead, 1 = completely novel concepts).
 */
export function computeNoveltyVsLead(
  candidateText: string,
  leadSummary: string,
  articleTitle?: string,
  idfMap?: Map<string, number>
): number {
  const candSet = contentWordSet(candidateText, articleTitle);
  const leadSet = contentWordSet(leadSummary, articleTitle);
  if (candSet.size === 0) return 0;
  if (leadSet.size === 0) return 0.7;

  let overlap = 0;
  for (const w of candSet) {
    if (leadSet.has(w)) overlap += 1;
  }
  const tokenNovelty = 1 - overlap / candSet.size;
  if (!idfMap || idfMap.size === 0) {
    return Math.max(0, Math.min(1, tokenNovelty));
  }
  const cosSim = tfidfCosineSimilarity(candidateText, leadSummary, articleTitle, idfMap);
  const tfidfNovelty = 1 - cosSim;
  return Math.max(0, Math.min(1, 0.55 * tfidfNovelty + 0.45 * tokenNovelty));
}

export function extractCandidateFeatures(
  candidate: CandidateExtraction,
  leadSummary: string,
  articleTitle?: string,
  idfMap?: Map<string, number>
): CandidateFeatures {
  const text = candidate.text;
  const hasBroadcast = BROADCAST_PRODUCTION_RE.test(text);
  const hasDefinitional = DEFINITIONAL_OPENER_RE.test(text);
  const hasBirthDeath = BIRTH_DEATH_RE.test(text);
  const isDry = hasBroadcast || hasDefinitional || hasBirthDeath;

  const hasSpecific = MEANINGFUL_SPECIFIC_RE.test(text) && !hasBirthDeath;
  const hasCausal = CAUSAL_CONTRAST_RE.test(text);
  const hasAnomaly = ANOMALY_DISCOVERY_RE.test(text);
  const hasHookSection = HOOK_SECTION_RE.test(candidate.sectionTitle || '');
  const isCuratedSource = candidate.sourceKind === 'dyk' || candidate.sourceKind === 'featured';

  const novelty = computeNoveltyVsLead(text, leadSummary, articleTitle, idfMap);
  const isLeadRestatement = novelty < 0.35 && !candidate.isLeadParagraph ? 1 : 0;

  // Dense proper-noun clustering relative to total words
  const words = text.split(/\s+/).filter(Boolean);
  const capitalizedMidSentence = words
    .slice(1)
    .filter((w) => /^[A-Z][a-z]{2,}/.test(w)).length;
  const nameDensity = words.length > 0 ? capitalizedMidSentence / words.length : 0;
  const hasNameList = nameDensity > 0.38 && (text.match(/,/g) || []).length >= 2 ? 1 : 0;

  const dryKeywordTrap = isDry && (hasCausal || hasAnomaly) ? 1 : 0;

  return {
    meaningfulSpecific: hasSpecific ? 1 : 0,
    causalContrast: hasCausal ? 1 : 0,
    anomalyDiscovery: hasAnomaly ? 1 : 0,
    hookSection: hasHookSection ? 1 : 0,
    curatedSource: isCuratedSource ? 1 : 0,
    noveltyVsLead: Number(novelty.toFixed(3)),
    definitionalOpener: hasDefinitional ? 1 : 0,
    dateOnlyOrBirthDeath: hasBirthDeath ? 1 : 0,
    broadcastProduction: hasBroadcast ? 1 : 0,
    leadRestatement: isLeadRestatement,
    nameListPenalty: hasNameList,
    dryKeywordDampener: dryKeywordTrap,
  };
}

export function scoreFeatures(
  features: CandidateFeatures,
  weights: ScoringWeights = DEFAULT_SCORING_WEIGHTS
): number {
  const raw =
    features.meaningfulSpecific * weights.meaningfulSpecific +
    features.causalContrast * weights.causalContrast +
    features.anomalyDiscovery * weights.anomalyDiscovery +
    features.hookSection * weights.hookSection +
    features.curatedSource * weights.curatedSource +
    features.noveltyVsLead * weights.noveltyVsLead +
    features.definitionalOpener * weights.definitionalOpener +
    features.dateOnlyOrBirthDeath * weights.dateOnlyOrBirthDeath +
    features.broadcastProduction * weights.broadcastProduction +
    features.leadRestatement * weights.leadRestatement +
    features.nameListPenalty * weights.nameListPenalty +
    features.dryKeywordDampener * weights.dryKeywordDampener;
  return Number(raw.toFixed(3));
}

/**
 * Derives a content-aware uppercase card label from the card text or its
 * source section heading. Never forces a label based on deck slot/position.
 * Falls back to neutral `FACT` when no specific role is confidently assignable.
 */
export function assignContentLabel(
  text: string,
  sectionTitle?: string
): { label: string; labelSource: LabelSource } {
  const sec = (sectionTitle || '').toLowerCase();
  const body = (text || '').toLowerCase();

  // Check section context first if clearly thematic
  if (/\b(?:controversy|scandal|hoax|forgery|debate|criticism|dispute)\b/.test(sec)) {
    return { label: 'CONTROVERSY', labelSource: 'section' };
  }
  if (/\b(?:misconception|myth|folklore|legend)\b/.test(sec)) {
    return { label: 'MISCONCEPTION', labelSource: 'section' };
  }
  if (/\b(?:mystery|unsolved|disappearance|enigma)\b/.test(sec)) {
    return { label: 'MYSTERY', labelSource: 'section' };
  }
  if (/\b(?:discovery|excavation|finding|exploration)\b/.test(sec)) {
    return { label: 'DISCOVERY', labelSource: 'section' };
  }
  if (/\b(?:origin|etymology|creation|founding|construction)\b/.test(sec)) {
    return { label: 'ORIGIN', labelSource: 'section' };
  }
  if (/\b(?:legacy|aftermath|impact|preservation)\b/.test(sec)) {
    return { label: 'LEGACY', labelSource: 'section' };
  }

  // Check content patterns
  if (/\b(?:hoax|forgery|fraud|falsely|scandal|banned|accused|disputed)\b/.test(body)) {
    return { label: 'CONTROVERSY', labelSource: 'content' };
  }
  if (/\b(?:contrary to|misconception|myth|mistakenly|wrongly|popularly believed)\b/.test(body)) {
    return { label: 'MISCONCEPTION', labelSource: 'content' };
  }
  if (/\b(?:anomaly|paradox|unexplained|baffled|puzzled|unprecedented|bizarre)\b/.test(body)) {
    return { label: 'ANOMALY', labelSource: 'content' };
  }
  if (/\b(?:vanished|disappeared|mystery|unsolved|missing|never found|unknown)\b/.test(body)) {
    return { label: 'MYSTERY', labelSource: 'content' };
  }
  if (/\b(?:discovered|unearthed|excavated|detected|decoded|identified|breakthrough)\b/.test(body)) {
    return { label: 'DISCOVERY', labelSource: 'content' };
  }
  if (/\b(?:mechanism|powered by|operates|gears?|algorithm|chemical|circuit|engineered|designed to)\b/.test(body)) {
    return { label: 'MECHANISM', labelSource: 'content' };
  }
  if (/\b(?:collapsed|erupted|sank|exploded|transformed|revolution|overturned)\b/.test(body)) {
    return { label: 'TURNING POINT', labelSource: 'content' };
  }
  if (/\b(?:founded|established|invented|originated|first built|constructed in|etymology)\b/.test(body)) {
    return { label: 'ORIGIN', labelSource: 'content' };
  }
  if (/\b(?:today|modern|preserved|survives|remains in|continues to|inspired)\b/.test(body)) {
    return { label: 'LEGACY', labelSource: 'content' };
  }

  return { label: 'FACT', labelSource: 'default' };
}

export function scoreCandidate(
  candidate: CandidateExtraction,
  leadSummary: string,
  articleTitle?: string,
  weights: ScoringWeights = DEFAULT_SCORING_WEIGHTS,
  idfMap?: Map<string, number>
): ScoredCandidate {
  const features = extractCandidateFeatures(candidate, leadSummary, articleTitle, idfMap);
  const score = scoreFeatures(features, weights);
  const { label, labelSource } = assignContentLabel(candidate.text, candidate.sectionTitle);
  return {
    text: candidate.text,
    sectionTitle: candidate.sectionTitle,
    sectionIndex: candidate.sectionIndex,
    paragraphIndex: candidate.paragraphIndex,
    orderIndex: candidate.orderIndex,
    sourceKind: candidate.sourceKind,
    score,
    features,
    label,
    labelSource,
  };
}

function candidateSimilarity(
  a: string,
  b: string,
  articleTitle?: string,
  idfMap?: Map<string, number>
): number {
  const setA = contentWordSet(a, articleTitle);
  const setB = contentWordSet(b, articleTitle);
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const w of setA) {
    if (setB.has(w)) inter += 1;
  }
  const jaccard = inter / (setA.size + setB.size - inter);
  if (!idfMap || idfMap.size === 0) return jaccard;
  const cos = tfidfCosineSimilarity(a, b, articleTitle, idfMap);
  return Math.max(jaccard, cos);
}

/**
 * Selects a diverse, high-scoring set of facts using Maximal Marginal Relevance (MMR).
 * Drops anything below `minScore` first, then iteratively balances quality against
 * TF-IDF / token similarity to already-selected facts.
 */
export function selectFactsWithMMR(
  scored: ScoredCandidate[],
  options: {
    maxFacts?: number;
    minScore?: number;
    lambda?: number;
    articleTitle?: string;
    leadSummary?: string;
    idfMap?: Map<string, number>;
  } = {}
): ScoredCandidate[] {
  const {
    maxFacts = 8,
    minScore = DEFAULT_MIN_FACT_SCORE,
    lambda = 0.72,
    articleTitle,
    leadSummary = '',
  } = options;

  const idfMap =
    options.idfMap ||
    buildIdfMap(
      [...scored.map((c) => c.text), ...(leadSummary ? [leadSummary] : [])],
      articleTitle
    );

  const eligible = scored.filter((c) => {
    if (c.score < minScore) return false;
    if (leadSummary && candidateSimilarity(c.text, leadSummary, articleTitle, idfMap) >= 0.55) {
      return false;
    }
    return true;
  });

  if (eligible.length === 0) return [];

  // Normalize scores to [0, 1] for stable MMR tradeoff
  const scores = eligible.map((c) => c.score);
  const minS = Math.min(...scores);
  const maxS = Math.max(...scores);
  const span = Math.max(0.001, maxS - minS);

  const remaining = [...eligible];
  const selected: ScoredCandidate[] = [];

  while (remaining.length > 0 && selected.length < maxFacts) {
    let bestIdx = 0;
    let bestMmr = -Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i];
      const normScore = (cand.score - minS) / span;
      let maxSim = 0;
      for (const s of selected) {
        const sim = candidateSimilarity(cand.text, s.text, articleTitle, idfMap);
        if (sim > maxSim) maxSim = sim;
      }
      // Skip near-duplicates outright
      if (maxSim >= 0.52) continue;
      const mmr = lambda * normScore - (1 - lambda) * maxSim;
      if (mmr > bestMmr) {
        bestMmr = mmr;
        bestIdx = i;
      }
    }

    if (bestMmr === -Infinity) break;
    const [picked] = remaining.splice(bestIdx, 1);
    selected.push(picked);
  }

  return selected;
}

/**
 * Runs the full deterministic extraction pipeline on candidate blocks:
 * conservative opener -> structural gate (with logged reject reasons) ->
 * TF-IDF surprise scoring -> MMR selection.
 */
export function runDeterministicPipeline(
  rawCandidates: CandidateExtraction[],
  options: {
    articleTitle: string;
    leadSummary: string;
    maxFacts?: number;
    minScore?: number;
    weights?: ScoringWeights;
  }
): {
  selected: ScoredCandidate[];
  shortlisted: ScoredCandidate[];
  gatedCount: number;
  rejectCounts: Partial<Record<RejectReason, number>>;
} {
  const rejectCounts: Partial<Record<RejectReason, number>> = {};
  const recordReject = (reason: RejectReason) => {
    rejectCounts[reason] = (rejectCounts[reason] || 0) + 1;
  };

  const gated: CandidateExtraction[] = [];
  const seenNorm = new Set<string>();

  for (const cand of rawCandidates) {
    const opener = resolveOpenerConservatively(cand.text, cand.priorSentence);
    if (!opener.resolved) {
      recordReject(opener.rejectReason || 'dangling_pronoun');
      continue;
    }

    const gate = evaluateStructuralGate(opener.resolved, options.articleTitle);
    if (!gate.passed) {
      recordReject(gate.rejectReason || 'metadata');
      continue;
    }

    const fp = gate.text.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 80);
    if (!fp || seenNorm.has(fp)) continue;
    seenNorm.add(fp);

    gated.push({ ...cand, text: gate.text });
  }

  const idfMap = buildIdfMap(
    [...gated.map((g) => g.text), ...(options.leadSummary ? [options.leadSummary] : [])],
    options.articleTitle
  );

  const scored = gated
    .map((c) => scoreCandidate(c, options.leadSummary, options.articleTitle, options.weights, idfMap))
    .sort((a, b) => b.score - a.score);

  const shortlisted = scored.slice(0, 20);
  const selectedMmr = selectFactsWithMMR(scored, {
    maxFacts: options.maxFacts ?? 8,
    minScore: options.minScore ?? DEFAULT_MIN_FACT_SCORE,
    articleTitle: options.articleTitle,
    leadSummary: options.leadSummary,
    idfMap,
  });

  // Sort selected cards strictly by original article structural order
  // (Lead/Early -> Mid -> Late: Setup -> Turn -> Consequence).
  const selected = [...selectedMmr].sort((a, b) => {
    const secA = typeof a.sectionIndex === 'number' ? a.sectionIndex : Number.MAX_SAFE_INTEGER;
    const secB = typeof b.sectionIndex === 'number' ? b.sectionIndex : Number.MAX_SAFE_INTEGER;
    if (secA !== secB) return secA - secB;
    const parA = typeof a.paragraphIndex === 'number' ? a.paragraphIndex : 0;
    const parB = typeof b.paragraphIndex === 'number' ? b.paragraphIndex : 0;
    if (parA !== parB) return parA - parB;
    return (a.orderIndex ?? 0) - (b.orderIndex ?? 0);
  });

  return {
    selected,
    shortlisted,
    gatedCount: gated.length,
    rejectCounts,
  };
}

// ---------------------------------------------------------------------------
// 8. Topic Quality Score (Decision 1)
// ---------------------------------------------------------------------------

export interface TopicQualitySignals {
  title: string;
  extract?: string;
  isFeatured?: boolean;
  isGood?: boolean;
  lengthBytes?: number;
  langLinksCount?: number;
  recentPageviews?: number;
  sectionTitles?: string[];
}

export interface TopicQualityResult {
  score: number;
  passed: boolean;
  reasons: string[];
}

const LOW_YIELD_TOPIC_RE =
  /(?:\((?:game show|tv series|television series|episode|season \d+|song|album|ep|single|video game|comic|character)\)|discography|filmography|^list of |episode list)/i;

const HOOK_SECTION_TITLE_RE =
  /\b(?:controversy|mystery|mysteries|discovery|discoveries|misconception|misconceptions|hoax|anomaly|anomalies|investigation|legacy|curse|origin|origins|legend|myth|scandal)\b/i;

/**
 * Scores a candidate Wikipedia topic BEFORE expensive HTML/media extraction
 * (Decision 1). Skips stubs, game shows, discographies, and low-depth pages.
 */
export function scoreTopicQuality(
  signals: TopicQualitySignals,
  threshold = TOPIC_QUALITY_THRESHOLD
): TopicQualityResult {
  const reasons: string[] = [];
  let score = 0;

  if (LOW_YIELD_TOPIC_RE.test(signals.title || '')) {
    reasons.push('low_yield_title_pattern');
    score -= 35;
  }

  if (signals.extract && /\b(?:is a stub|may refer to:)\b/i.test(signals.extract)) {
    reasons.push('stub_or_disambig');
    return { score: 0, passed: false, reasons };
  }

  if (signals.isFeatured) {
    score += 30;
    reasons.push('featured_article');
  } else if (signals.isGood) {
    score += 22;
    reasons.push('good_article');
  }

  const len = signals.lengthBytes ?? 0;
  if (len > 0 && len < 3000) {
    reasons.push('stub_length');
    score -= 25;
  } else if (len >= 40000) {
    score += 24;
    reasons.push('deep_article');
  } else if (len >= 15000) {
    score += 18;
    reasons.push('substantial_article');
  } else if (len >= 6000) {
    score += 10;
  }

  const langs = signals.langLinksCount ?? 0;
  if (langs >= 30) {
    score += 16;
    reasons.push('wide_multilingual_coverage');
  } else if (langs >= 10) {
    score += 10;
  } else if (langs >= 3) {
    score += 4;
  }

  const views = signals.recentPageviews ?? 0;
  if (views >= 20000) {
    score += 14;
    reasons.push('high_reader_interest');
  } else if (views >= 2000) {
    score += 9;
  } else if (views >= 300) {
    score += 4;
  }

  const hookSections = (signals.sectionTitles || []).filter((s) =>
    HOOK_SECTION_TITLE_RE.test(s)
  ).length;
  if (hookSections > 0) {
    score += Math.min(20, hookSections * 8);
    reasons.push('hook_sections');
  }

  // If optional metadata wasn't available (e.g. direct title fetch), avoid false rejection
  // unless explicit negative signals fired
  const hasRichSignals =
    signals.isFeatured !== undefined ||
    signals.isGood !== undefined ||
    signals.lengthBytes !== undefined ||
    signals.langLinksCount !== undefined ||
    signals.recentPageviews !== undefined;

  if (!hasRichSignals && !LOW_YIELD_TOPIC_RE.test(signals.title || '')) {
    score = Math.max(score, threshold);
  }

  return {
    score: Math.max(0, Math.min(100, Math.round(score))),
    passed: score >= threshold,
    reasons,
  };
}

/**
 * Shared living-person and contemporary-celebrity exclusion filter used across
 * server harvesting, sourcing, cleanup, and client live discovery (V1 strictly
 * excludes biographies of living people).
 */
export function isDisallowedContemporaryTopic(
  text: string,
  categories: string[] = [],
  infoboxOrHtml = ''
): boolean {
  const catText = categories.join(' | ');
  if (
    /\b(?:living\s+people|possibly\s+living\s+people|living\s+(?:politicians|actors|musicians|writers|athletes|scientists|artists|people))\b/i.test(
      catText
    )
  ) {
    return true;
  }

  // Birth-year category without any death-year category for recent eras (>= 1910 or 20th/21st-century)
  const hasDeathsCategory = /\b\d{3,4}s?\s+deaths\b|\b\d+(?:st|nd|rd|th)-century\s+deaths\b/i.test(catText);
  if (!hasDeathsCategory) {
    const birthYearMatch = catText.match(/\b(\d{4})\s+births\b/i);
    const minLivingYear = new Date().getFullYear() - 115;
    if (birthYearMatch && Number(birthYearMatch[1]) >= minLivingYear) {
      return true;
    }
    if (/\b(?:20th|21st)-century\s+births\b/i.test(catText) && !/\b(?:died|deceased)\b/i.test(text)) {
      return true;
    }
  }

  // Infobox / HTML living-person cues: birth date present without any death date
  if (infoboxOrHtml) {
    const hasBirthCue = /\b(?:birth_date|born\s*[:=]|bday)\b/i.test(infoboxOrHtml);
    const hasDeathCue = /\b(?:death_date|died\s*[:=]|dday)\b/i.test(infoboxOrHtml);
    if (hasBirthCue && !hasDeathCue) return true;
  }

  if (!text) return false;
  if (
    /\b(born\s+(?:19[2-9]\d|20\d\d)|living\s+people|pop\s+star|reality\s+television|influencer|tiktoker|youtuber)\b/i.test(
      text
    )
  ) {
    return true;
  }
  // Living-person bio pattern: "Name (born YYYY)" without a closing death year,
  // or "Name is a/an <nationality> <occupation>" without past-tense death indicator.
  if (/\(\s*born\s+(?:[A-Za-z]+\s+\d{1,2},?\s+)?\d{4}\s*\)/i.test(text)) {
    return true;
  }
  if (
    /^[A-Z][^\n(]{2,60}\bis\s+(?:an?|the)\s+(?:[A-Z][a-z]+\s+){0,3}(?:author|writer|scientist|professor|engineer|artist|musician|politician|activist|athlete|journalist|actor|actress|entrepreneur|physicist|composer|director|chef|founder|singer|painter|philosopher|architect|astronaut|programmer|physician)\b/i.test(
      text.trim()
    ) &&
    !/\b(died|deceased|mythological|fictional)\b/i.test(text)
  ) {
    return true;
  }
  return false;
}

const DISALLOWED_CATEGORY_OR_TITLE_RE =
  /\b(?:death|deaths|unusual deaths|died of|causes of death|suicide|suicides|murder|murders|murdered|homicide|homicides|manslaughter|massacre|massacres|genocide|genocides|atrocity|atrocities|violence|violent|war\s+crime|war\s+crimes|execution|executions|executed|torture|tortured|assassination|assassinations|lynching|holocaust|slaughter|mass\s+killing|serial\s+killer|serial\s+killers|bombing|bombings|terrorism|terrorist|capital\s+punishment|death\s+row|human\s+sacrifice|mass\s+grave|mass\s+graves|ethnic\s+cleansing|concentration\s+camp|extermination\s+camp|school\s+shooting|mass\s+shooting|mass\s+fatality|fatal\s+disaster)\b/i;

const DISALLOWED_PROSE_ATROCITY_RE =
  /\b(?:massacre|massacres|genocide|war\s+crime|war\s+crimes|atrocity|atrocities|serial\s+killer|mass\s+murder|mass\s+killing|unusual\s+deaths|died\s+by\s+suicide|committed\s+suicide|public\s+execution|tortured\s+to\s+death|ethnic\s+cleansing|human\s+sacrifice|extermination\s+camp|concentration\s+camp|death\s+toll|mass\s+casualt(?:y|ies)|deadliest\s+(?:disaster|accident|earthquake|fire|crash|shooting)|fatal\s+(?:crash|sinking|disaster))\b/i;

const DISALLOWED_MASS_CASUALTY_PROSE_RE =
  /\b\d[\d,]*\s+(?:people|passengers|victims|civilians|crew|residents|workers|soldiers)\s+(?:died|were\s+killed|perished)\b/i;

/**
 * Strictly excludes topics categorized as violence, atrocity, or death.
 */
export function isDisallowedViolenceOrDeathTopic(
  title: string,
  hookText = '',
  categories: string[] = []
): boolean {
  const joinedCats = categories.join(' | ');
  if (DISALLOWED_CATEGORY_OR_TITLE_RE.test(joinedCats)) return true;
  if (DISALLOWED_CATEGORY_OR_TITLE_RE.test(title || '')) return true;
  if (DISALLOWED_PROSE_ATROCITY_RE.test(hookText || '')) return true;
  if (DISALLOWED_MASS_CASUALTY_PROSE_RE.test(hookText || '')) return true;
  return false;
}

export interface TopicEligibilityInput {
  title: string;
  extract?: string;
  hookText?: string;
  categories?: string[];
  infoboxOrHtml?: string;
  lengthBytes?: number;
  vettedPassagesCount?: number;
  autoExpandable?: boolean;
}

export type TopicEligibilityRejectReason =
  | 'living_person'
  | 'violence_or_death'
  | 'stub_or_disambig'
  | 'insufficient_depth';

export interface TopicEligibilityResult {
  eligible: boolean;
  reason?: TopicEligibilityRejectReason;
  detail?: string;
}

/**
 * Unified V1 topic safety & eligibility validator used across all ingestion
 * pipelines, live discovery, and archive cleanup.
 */
export function evaluateTopicEligibility(rawArticle: TopicEligibilityInput): TopicEligibilityResult {
  const title = (rawArticle.title || '').trim();
  const extract = (rawArticle.extract || '').trim();
  const hookText = (rawArticle.hookText || extract || '').trim();
  const categories = rawArticle.categories || [];

  if (!title) {
    return { eligible: false, reason: 'stub_or_disambig', detail: 'missing_title' };
  }

  if (/\b(?:is\s+a\s+stub|may\s+refer\s+to:|could\s+refer\s+to:|disambiguation\s+page)\b/i.test(`${title} ${extract} ${hookText}`)) {
    return { eligible: false, reason: 'stub_or_disambig', detail: 'stub_or_disambiguation' };
  }

  if (isDisallowedViolenceOrDeathTopic(title, `${extract} ${hookText}`, categories)) {
    return { eligible: false, reason: 'violence_or_death', detail: 'violence_atrocity_or_death' };
  }

  if (isDisallowedContemporaryTopic(`${title} ${extract} ${hookText}`, categories, rawArticle.infoboxOrHtml)) {
    return { eligible: false, reason: 'living_person', detail: 'living_person_or_contemporary' };
  }

  if (
    !rawArticle.autoExpandable &&
    typeof rawArticle.lengthBytes === 'number' &&
    rawArticle.lengthBytes > 0 &&
    rawArticle.lengthBytes < 2500
  ) {
    return { eligible: false, reason: 'insufficient_depth', detail: 'stub_length' };
  }

  if (
    !rawArticle.autoExpandable &&
    typeof rawArticle.vettedPassagesCount === 'number' &&
    rawArticle.vettedPassagesCount < 5
  ) {
    return { eligible: false, reason: 'insufficient_depth', detail: 'below_5_vetted_passages' };
  }

  return { eligible: true };
}

/**
 * Deterministic framing label for topics involving mythology, folklore/legend,
 * or actively disputed historical/scientific claims.
 */
export function detectDisputeLabel(
  text: string,
  categories: string[] = [],
  sectionTitles: string[] = []
): 'Legend' | 'Disputed' | 'Myth' | null {
  const joinedCats = categories.join(' ').toLowerCase();
  const joinedSecs = sectionTitles.join(' ').toLowerCase();
  const body = (text || '').toLowerCase();

  if (/\b(myth|myths|mythology|mythological|urban legend|urban legends|pseudohistory)\b/.test(`${joinedCats} ${joinedSecs}`)) {
    return /\bmyth/i.test(`${joinedCats} ${joinedSecs}`) ? 'Myth' : 'Legend';
  }
  if (/\b(popularly\s+believed|common\s+misconception|falsely\s+attributed|apocryphal|debunked|urban\s+legend|hoax|myth)\b/.test(body)) {
    return 'Myth';
  }
  if (/\b(folklore|legend|legends|legendary|fabled)\b/.test(`${joinedCats} ${joinedSecs} ${body}`)) {
    return 'Legend';
  }
  if (
    /\b(disputed|controversy|controversies|unverified|inconclusive|scholars\s+debate|historians\s+debate|remains\s+uncertain)\b/.test(
      `${joinedCats} ${joinedSecs} ${body}`
    )
  ) {
    return 'Disputed';
  }
  return null;
}
