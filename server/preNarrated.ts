/**
 * Pre-narrated media sources (docs/more-media.md, plan:
 * docs/pre-narrated-sources-plan.md).
 *
 * Three open, editorially-narrated feeds — NASA APOD (harvested from
 * science.nasa.gov; the planetary API's image fields broke in the 2026 site
 * migration), DPLA, and the Wikipedia main page "Did you know" section — are
 * harvested into standard `RiffleCard`s. Each card runs
 * through the exact same text rules as the Wikipedia pipeline (sanitizeText,
 * protected sentence splitting, pronoun resolution, fingerprint dedupe,
 * 800x600 quality threshold) and enters the pool via `refreshContentPool`,
 * so the feed engine, client transform, and media rules apply unchanged.
 *
 * Facts on these cards are text-dominant by design: each source supplies a
 * single image per item, and the mixed-media rule forbids a fact card from
 * repeating the hook card's media.
 *
 * DPLA (docs/more-media.md §3.2) is key-gated: the fetcher is implemented but
 * returns [] unless DPLA_API_KEY is set.
 */

import crypto from 'crypto';
import { RiffleCard, RiffleFact, RiffleCardMetadata } from './types.js';
import { NarrativeGroup } from './contentPool.js';
import {
  sanitizeText,
  normalizeContentFingerprint,
  hasOverviewOverlap,
  standardizeFacts,
  extractHookRemainder,
  MIN_FACTS,
} from './textUtils.js';
import {
  CURRENT_QUALITY_VERSION,
  splitSentencesSafe,
  truncateApodExplanation,
  evaluateTopicEligibility,
  runDeterministicPipeline,
  extractParagraphsFromMediaWikiHtml,
  extractCandidatesFromText,
  extractArticleChaptersFromHtml,
  detectDisputeLabel,
  BOILERPLATE_PATTERNS,
  CandidateExtraction,
  DEFAULT_MIN_FACT_SCORE,
  SnippetSourceKind,
} from '../src/utils/snippetPipeline.js';
import type { TopicChapter } from './types.js';
import { boundHookText } from '../src/utils/sentenceChunk.js';
import { meetsQualityThreshold } from './mediaResolver.js';
import { buildTakeaways, estimateReadSeconds, orderFactsChronologically } from './chronology.js';
import { fetchArticleMedia } from './articleMedia.js';
import { fetchClevelandCandidates } from './sourcing/sources.js';
import { loadSourcingConfig } from './sourcing/config.js';
import { expandSourcedItemToDeck } from './sourcing/cardBuilder.js';

const WIKIMEDIA_USER_AGENT = 'Riffle/1.0 (Educational Public Domain Archive Viewer; https://wikipedia.org; mailto:contact@riffle.local)';

/** Which upstream produced a card — used by the dead-media re-resolution pass. */
export type PreNarratedSourceName = 'apod' | 'wiki-dyk' | 'cleveland';

interface PreNarratedInput {
  id: string;
  title: string;
  sourceUrl: string;
  /** Raw narrative (may contain HTML — e.g. main-page markup). */
  narrative: string;
  /** Optional explicit hook text (e.g. Wikipedia DYK statement), keeping all narrative sentences as facts. */
  hookOverride?: string;
  group: NarrativeGroup;
  mediaUrl?: string;
  mediaWidth?: number;
  mediaHeight?: number;
  mediaSource: string;
  attribution: string;
  sourceName: PreNarratedSourceName;
  /** Display label for metadata.parentCategory (e.g. "NASA APOD"). */
  sourceLabel: string;
  /** APOD only: PRD §3.1 caps the hook at 15 words. */
  hookMaxWords?: number;
  /** Optional rich article candidates (e.g. HTML paragraphs for DYK articles). */
  extraCandidates?: CandidateExtraction[];
  /** Optional ordered article chapters for Keep Reading. */
  chapters?: TopicChapter[];
  /** Optional categories for safety and Legend/Disputed/Myth classification. */
  categories?: string[];
}

function preNarratedCap(): number {
  const raw = process.env.PRE_NARRATED_CAP;
  const parsed = raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isFinite(parsed) ? Math.max(1, Math.min(180, Math.round(parsed))) : 80;
}

async function fetchWithTimeout(url: string, timeoutMs = 4000, userAgent?: string): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { headers: userAgent ? { 'User-Agent': userAgent } : {} });
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Shared card builder (docs/pre-narrated-sources-plan.md §2.1). Applies the
 * same acceptance rules as `fetchWikipediaCard`:
 *  - sanitized narrative >= 50 chars and >= 2 sentences
 *  - facts: 35+ chars, pronoun-resolved, fingerprint-deduped, no hook overlap
 *  - media present and (when dimensions are known) >= 800x600
 * Returns null when the item fails any rule — the source degrades, never crashes.
 */
export function buildPreNarratedCard(input: PreNarratedInput): RiffleCard | null {
  if (
    !evaluateTopicEligibility({
      title: input.title,
      extract: input.narrative,
      hookText: input.hookOverride || input.narrative,
      categories: input.categories,
      autoExpandable: true,
    }).eligible
  ) {
    return null;
  }
  const isApod = input.sourceName === 'apod';
  let clean = sanitizeText(input.narrative);
  let sentences: string[];

  if (isApod) {
    // Decision 6: APOD whitelist — truncate at first boilerplate marker and keep only 1–2 sentences
    const apodSafe = truncateApodExplanation(input.narrative);
    clean = apodSafe.safeText;
    sentences = apodSafe.sentences;
  } else {
    sentences = splitSentencesSafe(clean, input.title)
      .map((s) => sanitizeText(s))
      .filter((s) => s.length > 30 && !/cite error|is a stub/i.test(s));
  }

  if (clean.length < 50 || sentences.length < 2) return null;

  // Media gates (PRD §5.2 + the app's 800x600 rule).
  const mediaUrl = input.mediaUrl || undefined;
  if (!mediaUrl) return null;
  if (input.mediaWidth || input.mediaHeight) {
    if (!meetsQualityThreshold({ width: input.mediaWidth, height: input.mediaHeight })) return null;
  }

  const maxHookWords = input.hookMaxWords ?? 45;
  const sourceKind: SnippetSourceKind =
    input.sourceName === 'wiki-dyk' ? 'dyk' : input.sourceName === 'apod' ? 'apod' : 'wikipedia_html';

  const collectFacts = (hookText: string, candidates: string[]): RiffleFact[] => {
    const baseCandidates: CandidateExtraction[] = candidates.map((text, i) => ({
      text,
      priorSentence: i > 0 ? candidates[i - 1] : undefined,
      sectionTitle: input.sourceLabel,
      sectionIndex: 0,
      paragraphIndex: i,
      orderIndex: i,
      sourceKind,
    }));

    const combinedCandidates: CandidateExtraction[] = [
      ...baseCandidates,
      ...(input.extraCandidates || []),
    ].filter((c) => !hasOverviewOverlap(c.text, hookText, input.title));

    const pipeline = runDeterministicPipeline(combinedCandidates, {
      articleTitle: input.title,
      leadSummary: hookText,
      maxFacts: 8,
      minScore: DEFAULT_MIN_FACT_SCORE,
    });

    const rawFacts: RiffleFact[] = pipeline.selected.map((item, idx) => ({
      id: `${input.id}_fact_${idx + 1}`,
      title: `${input.title} — Insight ${idx + 1}`,
      text: item.text,
      focusTag: item.label,
      score: item.score,
      labelSource: item.labelSource,
      sectionIndex: item.sectionIndex,
      sectionTitle: item.sectionTitle,
      paragraphIndex: item.paragraphIndex,
      orderIndex: item.orderIndex,
      mediaType: 'text_dominant', // single-image sources: facts never repeat the hook media
    }));

    return orderFactsChronologically(rawFacts);
  };

  let hook: string;
  let facts: RiffleFact[];

  if (input.hookOverride) {
    hook = boundHookText(sanitizeText(input.hookOverride), maxHookWords, 260);
    facts = collectFacts(hook, sentences);
  } else {
    hook = boundHookText(clean, maxHookWords, 260);
    const openingRemainder = extractHookRemainder(sentences[0], hook);
    const primaryCandidates = [
      ...(openingRemainder ? [openingRemainder] : []),
      ...sentences.slice(1),
    ];
    facts = collectFacts(hook, primaryCandidates);

    // If packing multiple short sentences into the hook left zero fact cards,
    // keep only the opening sentence in Card 0 so subsequent sentences become facts.
    if (facts.length === 0) {
      hook = boundHookText(sentences[0], maxHookWords, 260);
      const singleRemainder = extractHookRemainder(sentences[0], hook);
      facts = collectFacts(hook, [
        ...(singleRemainder ? [singleRemainder] : []),
        ...sentences.slice(1),
      ]);
    }
  }

  if (facts.length === 0) return null;

  const metadata: RiffleCardMetadata = {
    curationType: 'automatic',
    slotIndex: 0,
    narrativeGroup: input.group,
    parentCategory: input.sourceLabel,
    sourceOrigin: 'pre_narrated',
    sourceName: input.sourceName,
  };

  const nowIso = new Date().toISOString();
  const compactSourceLabel =
    input.sourceName === 'apod' ? 'NASA' : input.sourceName === 'cleveland' ? 'CMA' : 'Wiki';

  // Standardized 5–8 fact structure + declared total
  const standardized = standardizeFacts({
    id: input.id,
    title: sanitizeText(input.title) || input.title,
    sourceUrl: input.sourceUrl,
    imageUrl: mediaUrl,
    mediaType: 'image',
    mediaTier: 4,
    mediaSource: input.mediaSource,
    hookSection: {
      title: sanitizeText(input.title),
      rawText: hook,
    },
    metadata,
    facts,
    leadAttribution: input.attribution,
    focusTag: input.group.replace('_', ' '),
    sourceLabel: compactSourceLabel,
    addedAt: nowIso,
    publishedAt: nowIso,
    qualityVersion: CURRENT_QUALITY_VERSION,
  });
  // Hard 5-fact floor: items that cannot yield MIN_FACTS gated facts are rejected.
  if (standardized.facts.length < MIN_FACTS) return null;

  return {
    ...standardized,
    qualityVersion: CURRENT_QUALITY_VERSION,
    takeaways: buildTakeaways(hook, standardized.facts),
    estimatedReadSeconds: estimateReadSeconds(hook, standardized.facts),
    disputeLabel: detectDisputeLabel(`${hook} ${standardized.facts.map((f) => f.text).join(' ')}`, input.categories),
    chapters: input.chapters && input.chapters.length > 0 ? input.chapters : undefined,
    hasMoreChapters: Boolean(input.chapters && input.chapters.length > 0),
  };
}

// ---------------------------------------------------------------------------
// Source 1: NASA Astronomy Picture of the Day (docs/more-media.md §3.1)
// ---------------------------------------------------------------------------
// NOTE: APOD moved to science.nasa.gov (WordPress) in 2026. The planetary API
// (api.nasa.gov/planetary/apod) still serves the real explanation text but its
// image fields now return the NASA logo for every date, so we harvest the new
// site directly: the /apod/ section page lists recent APODs, and each APOD
// page carries a NewsArticle JSON-LD block (headline, date, DAM image) plus
// the explanation paragraph.

const APOD_SECTION_URL = 'https://science.nasa.gov/apod/';
const APOD_PAGE_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36';

const APOD_MONTHS: Record<string, string> = {
  january: '01', february: '02', march: '03', april: '04', may: '05', june: '06',
  july: '07', august: '08', september: '09', october: '10', november: '11', december: '12',
};

interface ApodRef {
  url: string;
  /** YYYY-MM-DD parsed from the slug, for sorting + the stable card id. */
  slugDate: string;
}

/** Extracts recent APOD page links from the section page, newest first. */
function parseApodSection(html: string): ApodRef[] {
  const seen = new Set<string>();
  const refs: ApodRef[] = [];
  for (const m of html.matchAll(/href="(https:\/\/science\.nasa\.gov\/image-article\/apod(?:\/apod)?-[^"']+?)"/g)) {
    const url = m[1];
    if (seen.has(url)) continue;
    seen.add(url);
    // slug: apod-2026-november-10-saturn-behind-the-moon
    const slug = url.split('/').filter(Boolean).pop() || '';
    const dm = slug.match(/^apod-(\d{4})-([a-z]+)-(\d{1,2})-/);
    const month = dm ? APOD_MONTHS[dm[2]] : undefined;
    if (!dm || !month) continue;
    const day = dm[3].padStart(2, '0');
    refs.push({ url, slugDate: `${dm[1]}-${month}-${day}` });
  }
  refs.sort((a, b) => b.slugDate.localeCompare(a.slugDate));
  return refs;
}

/** Parses one APOD page: JSON-LD (headline/date/image) + Explanation prose + linked Wikipedia subjects. */
function parseApodPage(html: string, fallbackDate: string): {
  title: string;
  date: string;
  explanation: string;
  extraSentences: string[];
  wikiTitles: string[];
  imageUrl: string;
  width?: number;
  height?: number;
} | null {
  let headline = '';
  let date = fallbackDate;
  let imageUrl = '';
  let width: number | undefined;
  let height: number | undefined;

  for (const m of html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
    let d: any;
    try {
      d = JSON.parse(m[1]);
    } catch {
      continue;
    }
    if (d?.['@type'] !== 'NewsArticle') continue;
    if (d.headline) headline = decodeEntities(String(d.headline));
    if (d.datePublished) date = String(d.datePublished).slice(0, 10);
    const img = d.image;
    const imgUrl = typeof img === 'string' ? img : img?.url;
    if (imgUrl) {
      imageUrl = String(imgUrl);
      const q = new URLSearchParams(imageUrl.split('?')[1] || '');
      const w = Number(q.get('w'));
      const h = Number(q.get('h'));
      if (Number.isFinite(w) && w > 0) width = w;
      if (Number.isFinite(h) && h > 0) height = h;
    }
  }

  let explanation = '';
  const extraSentences: string[] = [];
  const wikiTitles: string[] = [];
  let capturedExplanation = false;
  for (const p of html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)) {
    const rawInner = p[1];
    const text = decodeEntities(rawInner.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (!capturedExplanation && /^explanation:/i.test(text)) {
      const stripped = text.replace(/^explanation:\s*/i, '');
      const cleanFull = sanitizeText(stripped);
      const allSents = splitSentencesSafe(cleanFull).filter(
        (s) => s.length >= 35 && !BOILERPLATE_PATTERNS.some((re) => re.test(s))
      );
      explanation = truncateApodExplanation(text).safeText;
      extraSentences.push(...allSents);
      for (const lm of rawInner.matchAll(/href="https?:\/\/en\.wikipedia\.org\/wiki\/([^"#?]+)"/gi)) {
        try {
          wikiTitles.push(decodeURIComponent(lm[1]).replace(/_/g, ' '));
        } catch {
          wikiTitles.push(lm[1].replace(/_/g, ' '));
        }
      }
      capturedExplanation = true;
      continue;
    }
    if (capturedExplanation) {
      if (BOILERPLATE_PATTERNS.some((re) => re.test(text)) || /tomorrow'?s\s+picture|image\s+credit|authors\s*&/i.test(text)) {
        break;
      }
      const cleanP = sanitizeText(text);
      if (cleanP.length >= 40) {
        extraSentences.push(...splitSentencesSafe(cleanP).filter((s) => s.length >= 35));
      }
    }
  }

  if (!imageUrl || explanation.length < 50) return null;
  const title = headline.replace(/^apod:\s*/i, '').replace(/^\d{4}\s+[A-Za-z]+\s+\d{1,2}\s*[–—-]?\s*/, '').trim() || 'Astronomy Picture of the Day';
  return { title, date, explanation, extraSentences, wikiTitles, imageUrl, width, height };
}

async function expandApodWithWikipediaContext(
  title: string,
  wikiTitles: string[],
  hookText: string
): Promise<{ candidates: CandidateExtraction[]; chapters: TopicChapter[]; categories: string[] }> {
  try {
    let targetTitle = wikiTitles[0];
    if (!targetTitle) {
      const searchRes = await fetchWithTimeout(
        `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(title)}&srlimit=1&format=json&origin=*`,
        5000,
        WIKIMEDIA_USER_AGENT
      );
      if (searchRes.ok) {
        const searchJson = await searchRes.json();
        targetTitle = searchJson?.query?.search?.[0]?.title;
      }
    }
    if (!targetTitle) return { candidates: [], chapters: [], categories: [] };

    const [parseRes, catRes] = await Promise.all([
      fetchWithTimeout(
        `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(targetTitle)}&redirects=1&prop=text&format=json&origin=*`,
        5000,
        WIKIMEDIA_USER_AGENT
      ),
      fetchWithTimeout(
        `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(targetTitle)}&prop=categories&cllimit=50&format=json&formatversion=2`,
        5000,
        WIKIMEDIA_USER_AGENT
      ),
    ]);

    const catJson = catRes.ok ? await catRes.json() : null;
    const categories: string[] = (catJson?.query?.pages?.[0]?.categories || [])
      .map((c: { title?: string }) => c.title || '')
      .filter(Boolean);

    const parseJson = parseRes.ok ? await parseRes.json() : null;
    const html: string = parseJson?.parse?.text?.['*'] || '';
    if (!html) return { candidates: [], chapters: [], categories };

    if (!evaluateTopicEligibility({ title: targetTitle, categories, infoboxOrHtml: html.slice(0, 5000), autoExpandable: true }).eligible) {
      return { candidates: [], chapters: [], categories };
    }

    const candidates = extractParagraphsFromMediaWikiHtml(html, targetTitle, 'apod').map((c) => ({
      ...c,
      sectionIndex: (c.sectionIndex ?? 0) + 1,
    }));
    const chapters = extractArticleChaptersFromHtml(html, targetTitle, [hookText]);
    return { candidates, chapters, categories };
  } catch {
    return { candidates: [], chapters: [], categories: [] };
  }
}

export async function fetchApod(): Promise<RiffleCard[]> {
  try {
    const res = await fetchWithTimeout(APOD_SECTION_URL, 25000, APOD_PAGE_UA);
    if (!res.ok) return [];
    const sectionHtml = await res.text();
    const refs = parseApodSection(sectionHtml).slice(0, 10);
    if (refs.length === 0) return [];

    const pages = await Promise.allSettled(
      refs.map(async (ref) => {
        const r = await fetchWithTimeout(ref.url, 20000, APOD_PAGE_UA);
        if (!r.ok) throw new Error(`APOD page ${r.status}`);
        return parseApodPage(await r.text(), ref.slugDate);
      })
    );

    const cards: RiffleCard[] = [];
    for (const p of pages) {
      if (p.status !== 'fulfilled' || !p.value) continue;
      const { title, date, explanation, extraSentences, wikiTitles, imageUrl, width, height } = p.value;
      const extraCandidates: CandidateExtraction[] = extraSentences.map((text, idx) => ({
        text,
        priorSentence: idx > 0 ? extraSentences[idx - 1] : undefined,
        sectionTitle: 'NASA APOD Explanation',
        sectionIndex: 0,
        paragraphIndex: idx,
        orderIndex: idx,
        sourceKind: 'apod',
      }));

      let chapters: TopicChapter[] = [];
      let categories: string[] = [];
      if (extraSentences.length < 7) {
        const wikiCtx = await expandApodWithWikipediaContext(title, wikiTitles, explanation);
        extraCandidates.push(...wikiCtx.candidates);
        chapters = wikiCtx.chapters;
        categories = wikiCtx.categories;
      }

      const card = buildPreNarratedCard({
        id: `apod-${date}`,
        title,
        sourceUrl: `https://apod.nasa.gov/apod/ap${date.replace(/-/g, '')}.html`,
        narrative: explanation,
        group: 'SCIENTIFIC_PHENOMENON',
        mediaUrl: imageUrl,
        mediaWidth: width,
        mediaHeight: height,
        mediaSource: 'NASA APOD',
        attribution: 'NASA APOD (Public Domain)',
        sourceName: 'apod',
        sourceLabel: 'NASA APOD',
        extraCandidates,
        chapters,
        categories,
      });
      if (card) cards.push(card);
    }
    return cards;
  } catch (err: any) {
    console.warn('[PreNarrated] APOD fetch error:', err?.message || err);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Source 2: Cleveland Museum of Art Open Access (CC0)
// ---------------------------------------------------------------------------

export async function fetchClevelandArtCards(round = 0): Promise<RiffleCard[]> {
  try {
    const cfg = loadSourcingConfig();
    const candidates = await fetchClevelandCandidates(cfg, round);
    const cards: RiffleCard[] = [];
    for (const item of candidates.slice(0, 14)) {
      const deck = await expandSourcedItemToDeck(item);
      if (deck) cards.push(deck);
      if (cards.length >= 8) break;
    }
    return cards;
  } catch (err: any) {
    console.warn('[PreNarrated] Cleveland CC0 fetch error:', err?.message || err);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Source 3: Wikipedia main page "Did you know" (docs/more-media.md §3.3)
// ---------------------------------------------------------------------------
// The PRD's `action=featuredfeed&feed=dyk` Atom endpoint is not served by the
// public Action API (it returns ApiHelp HTML), and the api.wikimedia.org feed
// service 404s. The main page's "Did you know" section is the same curated
// content in a stable, parseable structure: <div id="mp-dyk"> … <li> items,
// each with a lead wiki link. Per item we fetch the linked article's REST
// summary for the 2–3 sentence body + lead image (same pattern as
// fetchWikipediaCard).

interface DykEntry {
  statement: string; // the "... that ..." claim, verbatim
  articleTitle: string;
  articleUrl: string;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return code >= 32 ? String.fromCharCode(code) : '';
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseDykEntries(mainPageHtml: string): DykEntry[] {
  const sectionStart = mainPageHtml.indexOf('id="mp-dyk"');
  if (sectionStart === -1) return [];
  const sectionEnd = mainPageHtml.indexOf('<h2', sectionStart);
  const section = mainPageHtml.slice(sectionStart, sectionEnd === -1 ? sectionStart + 20000 : sectionEnd);

  const entries: DykEntry[] = [];
  for (const liMatch of section.matchAll(/<li>([\s\S]*?)<\/li>/g)) {
    const li = liMatch[1];
    const linkMatch = li.match(/<a[^>]+href="(https:\/\/en\.wikipedia\.org\/wiki\/[^"]+)"[^>]*title="([^"]+)"[^>]*>/);
    if (!linkMatch) continue;
    const text = decodeEntities(
      li.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
    );
    if (text.length < 40) continue;
    entries.push({
      statement: text,
      articleTitle: decodeEntities(linkMatch[2]),
      articleUrl: linkMatch[1],
    });
    if (entries.length >= 15) break;
  }
  return entries;
}

/** Maps a DYK entry to one of the 4 narrative groups (plan §1 heuristic). */
function groupForDyk(title: string, summary: string): NarrativeGroup {
  const text = `${title} ${summary}`.toLowerCase();
  if (/(astronom|astrophys|cosmic|galaxy|nebula|supernova|planet|moon|mars|jupiter|saturn|telescope|star\b|space)/.test(text)) {
    return 'SCIENTIFIC_PHENOMENON';
  }
  if (/(born |died |president|writer|artist|scientist|engineer|politician|musician|athlete|actress|actor|philosopher|explorer|pioneer)/.test(text)) {
    return 'BIOGRAPHICAL_INTRIGUE';
  }
  if (/(war|battle|ancient|medieval|revolution|empire|century|siege|treaty)/.test(text)) {
    return 'HISTORICAL_MYSTERY';
  }
  return 'CULTURAL_LORE';
}

export async function fetchDyk(): Promise<RiffleCard[]> {
  try {
    const res = await fetchWithTimeout(
      'https://en.wikipedia.org/wiki/Main_Page',
      25000,
      WIKIMEDIA_USER_AGENT
    );
    if (!res.ok) return [];
    const html = await res.text();
    const entries = parseDykEntries(html);
    if (entries.length === 0) return [];

    const cards: RiffleCard[] = [];
    for (const entry of entries) {
      try {
        const summaryRes = await fetchWithTimeout(
          `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(entry.articleTitle)}`,
          4000,
          WIKIMEDIA_USER_AGENT
        );
        if (!summaryRes.ok) continue;
        const summary = await summaryRes.json();
        const extract: string = summary?.extract || '';
        if (extract.length < 110) continue;
        if (/is a stub\b|may refer to:\b/i.test(extract)) continue;

        const mediaUrl = summary?.originalimage?.source || summary?.thumbnail?.source;
        const hook = entry.statement.replace(/^…?\s*that\s+/i, 'Did you know — ').replace(/\s+/g, ' ').trim();
        // `entry.articleTitle` is the exact page title (action=parse needs it);
        // the REST summary's display title ("The X") is user-facing only.
        const displayTitle = summary?.title || entry.articleTitle;
        const canonicalTitle = entry.articleTitle;

        // Fetch full article HTML so DYK entries pass the 5-fact floor with genuine prose facts and chapters
        let extraCandidates: CandidateExtraction[] = [];
        let chapters: TopicChapter[] = [];
        let articleMediaItems: Awaited<ReturnType<typeof fetchArticleMedia>> = [];
        try {
          const [parseRes, mediaRes] = await Promise.all([
            fetchWithTimeout(
              `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(canonicalTitle)}&redirects=1&prop=text&format=json&origin=*`,
              5000,
              WIKIMEDIA_USER_AGENT
            ),
            fetchArticleMedia(canonicalTitle, { limit: 10 }),
          ]);
          articleMediaItems = mediaRes;
          if (parseRes.ok) {
            const parseData = await parseRes.json();
            const articleHtml: string = parseData?.parse?.text?.['*'] || '';
            if (articleHtml) {
              extraCandidates = extractParagraphsFromMediaWikiHtml(articleHtml, canonicalTitle, 'dyk');
              chapters = extractArticleChaptersFromHtml(
                articleHtml,
                canonicalTitle,
                [extract, hook],
                articleMediaItems,
                new Set(mediaUrl ? [mediaUrl] : [])
              );
            }
          }
        } catch {
          // Summary-only fallback
        }

        const card = buildPreNarratedCard({
          id: `wiki-dyk-${crypto.createHash('sha256').update(entry.statement).digest('hex').slice(0, 12)}`,
          title: displayTitle,
          sourceUrl: summary?.content_urls?.desktop?.page || entry.articleUrl,
          narrative: extract,
          hookOverride: hook,
          group: groupForDyk(entry.articleTitle, extract),
          mediaUrl,
          mediaSource: 'Wikipedia',
          attribution: 'Wikipedia (Did you know)',
          sourceName: 'wiki-dyk',
          sourceLabel: 'Wikipedia DYK',
          extraCandidates: [
            ...extractCandidatesFromText(extract, canonicalTitle, 'Lead', 'dyk'),
            ...extraCandidates,
          ],
          chapters,
        });
        if (card) {
          cards.push(card);
        }
      } catch {
        continue; // per-entry failure never kills the batch
      }
    }
    return cards;
  } catch (err: any) {
    console.warn('[PreNarrated] DYK fetch error:', err?.message || err);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Harvest entry point (plan §2.3)
// ---------------------------------------------------------------------------

/**
 * Fetches active V1 pre-narrated sources in parallel (NASA APOD + Wikipedia DYK
 * + Cleveland Museum of Art CC0; DPLA removed), dedupes against existing ids,
 * and returns up to `cap` new cards.
 */
export async function harvestPreNarrated(
  existingIds: Set<string>,
  cap: number = preNarratedCap()
): Promise<RiffleCard[]> {
  const cmaRound = Math.floor(Date.now() / 600_000) % 25;
  const results = await Promise.allSettled([
    fetchApod(),
    fetchDyk(),
    fetchClevelandArtCards(cmaRound),
  ]);
  const cards: RiffleCard[] = [];
  const seen = new Set(existingIds);
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const card of r.value) {
      if (cards.length >= cap) break;
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      cards.push(card);
    }
  }
  if (cards.length > 0) {
    console.log(`[PreNarrated] Harvested ${cards.length} pre-narrated cards (cap ${cap}).`);
  }
  return cards;
}

// ---------------------------------------------------------------------------
// Dead-media re-resolution support (plan §4)
// ---------------------------------------------------------------------------

/**
 * Re-fetches the source media for a pre-narrated card whose media URL died.
 * APOD items are re-queryable by date; DYK/retired DPLA return null and degrade cleanly.
 */
export async function refetchPreNarratedMedia(
  card: RiffleCard
): Promise<{ mediaUrl: string; attribution: string } | null> {
  const sourceName = card.metadata?.sourceName;
  try {
    if (sourceName === 'apod') {
      const date = card.id.replace(/^apod-/, '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
      const res = await fetchWithTimeout(APOD_SECTION_URL, 25000, APOD_PAGE_UA);
      if (!res.ok) return null;
      const ref = parseApodSection(await res.text()).find((r) => r.slugDate === date);
      if (!ref) return null;
      const pageRes = await fetchWithTimeout(ref.url, 20000, APOD_PAGE_UA);
      if (!pageRes.ok) return null;
      const parsed = parseApodPage(await pageRes.text(), date);
      return parsed
        ? { mediaUrl: parsed.imageUrl, attribution: 'NASA APOD (Public Domain)' }
        : null;
    }

    return null;
  } catch {
    return null;
  }
}
