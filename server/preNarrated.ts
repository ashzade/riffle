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
import { buildDeckFromStructured, reassembleStructuredProse } from '../src/utils/cardFlow.js';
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
  resolveOpenerConservatively,
  evaluateStructuralGate,
  scoreCandidate,
  selectFactsWithMMR,
  runDeterministicPipeline,
  extractParagraphsFromMediaWikiHtml,
  extractCandidatesFromText,
  CandidateExtraction,
  DEFAULT_MIN_FACT_SCORE,
  SnippetSourceKind,
} from '../src/utils/snippetPipeline.js';
import { boundHookText } from '../src/utils/sentenceChunk.js';
import { meetsQualityThreshold } from './mediaResolver.js';
import { classifyUnsafeMedia } from './mediaScoring.js';
import { buildTakeaways, estimateReadSeconds } from './chronology.js';
import { evaluateTopicEligibility, detectDisputeLabel, SAFETY_SIGNALS_VERSION } from './eligibility.js';
import { assessTopicsSafety } from './wikiSafety.js';

const WIKIMEDIA_USER_AGENT = 'Riffle/1.0 (Educational Public Domain Archive Viewer; https://wikipedia.org; mailto:contact@riffle.local)';

/** Which upstream produced a card — used by the dead-media re-resolution pass. */
export type PreNarratedSourceName = 'apod' | 'dpla' | 'wiki-dyk';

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

  // Phase 2 hard eligibility gate (docs/v2/phase_2): pre-narrated sources
  // (APOD / DYK / DPLA) go through the SAME zero-violence / zero-living-
  // person validator as the Wikipedia harvest, before any work is spent.
  const eligibility = evaluateTopicEligibility({ title: input.title, text: clean });
  if (!eligibility.ok) {
    console.log(`[PreNarrated] Rejected "${input.title}": ${eligibility.reasons.join(', ')}`);
    return null;
  }
  const sensitiveSubject = Boolean(eligibility.contentNote);

  // Media gates (PRD §5.2 + the app's 800x600 rule, which wins over the PRD's 600px).
  let mediaUrl: string | undefined = input.mediaUrl || undefined;
  if (!mediaUrl) return null;
  const unsafe = classifyUnsafeMedia({
    url: mediaUrl,
    topicTitle: input.title,
    sensitiveSubject,
  });
  if (unsafe) {
    if (sensitiveSubject) {
      // Fall back cleanly to a text-only card when no safe image exists (vision §6.3)
      mediaUrl = undefined;
    } else {
      return null;
    }
  }
  if (mediaUrl && (input.mediaWidth || input.mediaHeight)) {
    if (!meetsQualityThreshold({ width: input.mediaWidth, height: input.mediaHeight })) return null;
  }

  const maxHookWords = input.hookMaxWords ?? 45;
  const sourceKind: SnippetSourceKind =
    input.sourceName === 'wiki-dyk' ? 'dyk' : input.sourceName === 'apod' ? 'apod' : 'dpla';

  const collectFacts = (hookText: string, candidates: string[]): RiffleFact[] => {
    const baseCandidates: CandidateExtraction[] = candidates.map((text, i) => ({
      text,
      priorSentence: i > 0 ? candidates[i - 1] : undefined,
      sectionTitle: input.sourceLabel,
      paragraphIndex: 0,
      sourceKind,
      sourceOrder: i,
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

    return pipeline.selected.map((item, idx) => ({
      id: `${input.id}_fact_${idx + 1}`,
      title: `${input.title} — Insight ${idx + 1}`,
      text: item.text,
      focusTag: item.label,
      score: item.score,
      labelSource: item.labelSource,
      sourceSection: item.sectionTitle,
      mediaType: 'text_dominant', // single-image sources: facts never repeat the hook media
    }));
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
    disputeLabel: detectDisputeLabel(input.title, clean) ?? undefined,
    contentNote: eligibility.contentNote ?? undefined,
  };

  // Standardized 5–10 fact structure + declared total
  const standardized = standardizeFacts({
    id: input.id,
    title: sanitizeText(input.title) || input.title,
    sourceUrl: input.sourceUrl,
    imageUrl: mediaUrl,
    mediaType: mediaUrl ? 'image' : 'text_dominant',
    mediaTier: mediaUrl ? 4 : undefined,
    mediaSource: mediaUrl ? input.mediaSource : undefined,
    hookSection: {
      title: sanitizeText(input.title),
      rawText: hook,
    },
    metadata,
    facts,
    contentNote: eligibility.contentNote ?? undefined,
    leadAttribution: mediaUrl ? input.attribution : undefined,
    focusTag: input.group.replace('_', ' '),
    addedAt: new Date().toISOString(),
    qualityVersion: CURRENT_QUALITY_VERSION,
  });
  // Hard 5-fact floor: APOD/DPLA/DYK items that cannot yield MIN_FACTS gated facts are rejected.
  if (standardized.facts.length < MIN_FACTS) return null;

  const finished: RiffleCard = {
    ...standardized,
    contentNote: eligibility.contentNote ?? undefined,
    qualityVersion: CURRENT_QUALITY_VERSION,
    takeaways: buildTakeaways(hook, standardized.facts),
    estimatedReadSeconds: estimateReadSeconds(hook, standardized.facts),
  };

  if (input.extraCandidates && input.extraCandidates.length > 0) {
    try {
      const structured = reassembleStructuredProse(input.extraCandidates, input.title);
      const deck = buildDeckFromStructured(structured, input.title);
      if (deck.published) finished.deck = deck.cards;
    } catch {
      // Deck build is best-effort; fallback fact cards remain continuity-filtered at transform time.
    }
  }

  return finished;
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

/** Parses one APOD page: JSON-LD (headline/date/image) + Explanation paragraph. */
function parseApodPage(html: string, fallbackDate: string): {
  title: string;
  date: string;
  explanation: string;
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
      // The DAM rendition query (?w=..&h=..) tells us the served size.
      const q = new URLSearchParams(imageUrl.split('?')[1] || '');
      const w = Number(q.get('w'));
      const h = Number(q.get('h'));
      if (Number.isFinite(w) && w > 0) width = w;
      if (Number.isFinite(h) && h > 0) height = h;
    }
  }

  // Explanation paragraph: the first <p> containing "Explanation: ...",
  // strictly truncated at the first boilerplate marker and limited to 1–2 sentences.
  let explanation = '';
  for (const p of html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)) {
    const text = decodeEntities(p[1].replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (/^explanation:/i.test(text)) {
      explanation = truncateApodExplanation(text).safeText;
      break;
    }
  }

  if (!imageUrl || explanation.length < 50) return null;
  // "APOD: 2026 November 10 – Saturn Behind the Moon" → "Saturn Behind the Moon"
  const title = headline.replace(/^apod:\s*/i, '').replace(/^\d{4}\s+[A-Za-z]+\s+\d{1,2}\s*[–—-]?\s*/, '').trim() || 'Astronomy Picture of the Day';
  return { title, date, explanation, imageUrl, width, height };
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
      const { title, date, explanation, imageUrl, width, height } = p.value;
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
// Source 2: DPLA (docs/more-media.md §3.2) — key-gated
// ---------------------------------------------------------------------------

// The v2 API returns JSON-LD docs with a different shape than the v1 API this
// was originally written against: `docs[]` (not `items[]`), `id` (not
// `uuid`), title/description/type nested under `sourceResource` (as
// string-or-array fields), and the media URL at the top-level `object` field.
// `q` is full-text search only (2-200 chars; field filters like
// `type:Image` return 0 hits) and the page size is fixed at 10, so we fan
// out across a few topic queries and filter image-type items client-side.
interface DplaItem {
  id?: string;
  /** Digital object URL (the media). */
  object?: string;
  /** Provider record page (good sourceUrl). */
  isShownAt?: string;
  dataProvider?: { name?: string };
  sourceResource?: {
    title?: string | string[];
    description?: string | string[];
    type?: string | string[];
  };
}

const DPLA_QUERIES: Array<{ q: string; group: NarrativeGroup }> = [
  { q: 'civil war', group: 'HISTORICAL_MYSTERY' },
  { q: 'moon', group: 'SCIENTIFIC_PHENOMENON' },
  { q: 'ocean', group: 'SCIENTIFIC_PHENOMENON' },
  { q: 'egypt', group: 'HISTORICAL_MYSTERY' },
  { q: 'jazz', group: 'CULTURAL_LORE' },
  { q: 'space', group: 'SCIENTIFIC_PHENOMENON' },
];

function dplaFirstString(value?: string | string[]): string | undefined {
  if (Array.isArray(value)) {
    return value.find((s) => typeof s === 'string' && s.trim())?.trim() || undefined;
  }
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function dplaIsImage(item: DplaItem): boolean {
  const types = item.sourceResource?.type;
  const list = Array.isArray(types) ? types : types ? [types] : [];
  return list.some((t) => /image|still/i.test(t));
}

// Known thumbnail endpoints — too small for the app's 800x600 rule.
function dplaIsThumbnail(url: string): boolean {
  return /\/clip\/\d+x\d+\/|getthumbnail|\/thumb\/|thumbnail/i.test(url);
}

export async function fetchDpla(): Promise<RiffleCard[]> {
  const apiKey = (process.env.DPLA_API_KEY || '').trim();
  if (!apiKey) {
    return []; // source skipped — the API requires a key
  }
  const cards: RiffleCard[] = [];
  const TARGET = 10;
  for (const { q, group } of DPLA_QUERIES) {
    if (cards.length >= TARGET) break;
    try {
      const res = await fetchWithTimeout(
        `https://api.dp.la/v2/items?q=${encodeURIComponent(q)}&page=1&api_key=${encodeURIComponent(apiKey)}`,
        8000
      );
      if (!res.ok) {
        console.warn(`[PreNarrated] DPLA fetch failed (${res.status}) for q="${q}"; skipping query.`);
        continue;
      }
      const data = await res.json();
      const items: DplaItem[] = data?.docs || [];
      for (const item of items) {
        if (cards.length >= TARGET) break;
        if (!item?.id || !dplaIsImage(item)) continue;
        const title = dplaFirstString(item.sourceResource?.title);
        const description = dplaFirstString(item.sourceResource?.description);
        const mediaUrl = item.object;
        if (!title || !mediaUrl || dplaIsThumbnail(mediaUrl)) continue;
        const card = buildPreNarratedCard({
          id: `dpla-${item.id}`,
          title,
          sourceUrl: item.isShownAt || `https://www.dp.la/record/${item.id}`,
          narrative: `${title}. ${description || ''}`,
          group,
          mediaUrl,
          mediaSource: 'DPLA',
          attribution: `DPLA / ${item.dataProvider?.name || 'Digital Public Library of America'}`,
          sourceName: 'dpla',
          sourceLabel: 'DPLA Archive',
        });
        if (card) cards.push(card);
      }
    } catch (err: any) {
      console.warn(`[PreNarrated] DPLA fetch error for q="${q}":`, err?.message || err);
    }
  }
  return cards;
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

        // Fetch full article HTML so DYK entries pass the 5-fact floor with genuine prose facts
        let extraCandidates: CandidateExtraction[] = [];
        try {
          const parseRes = await fetchWithTimeout(
            `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(canonicalTitle)}&redirects=1&prop=text&format=json&origin=*`,
            5000,
            WIKIMEDIA_USER_AGENT
          );
          if (parseRes.ok) {
            const parseData = await parseRes.json();
            const articleHtml: string = parseData?.parse?.text?.['*'] || '';
            if (articleHtml) {
              extraCandidates = extractParagraphsFromMediaWikiHtml(articleHtml, canonicalTitle, 'dyk');
            }
          }
        } catch {
          // Summary-only fallback
        }

        const card = buildPreNarratedCard({
          id: `wiki-dyk-${crypto.createHash('sha256').update(canonicalTitle).digest('hex').slice(0, 12)}`,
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
 * Fetches all pre-narrated sources in parallel, dedupes against the pool's
 * existing ids (the source-native id schemes are stable across days), and
 * returns up to `cap` new cards. Every source degrades to [] on failure.
 */
export async function harvestPreNarrated(
  existingIds: Set<string>,
  cap: number = preNarratedCap()
): Promise<RiffleCard[]> {
  const results = await Promise.allSettled([fetchApod(), fetchDpla(), fetchDyk()]);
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
  if (cards.length === 0) return cards;

  // V1 gap F-03: the pre-narrated sources used to call the pure gate with NO
  // categories at all, which silently skipped the living-person rule. Every
  // harvested item now runs the SAME hydrated gate as the Wikipedia harvest
  // (complete categories + `Category:Living people` membership + Wikidata
  // vitality for person-shaped titles) before it can reach the pool.
  const verdicts = await assessTopicsSafety(
    cards.map((c) => ({ title: c.title, text: c.hookSection?.rawText || '' })),
    { strict: true }
  );
  const safe: RiffleCard[] = [];
  for (const card of cards) {
    const verdict = verdicts.get(card.title.trim());
    if (verdict && !verdict.ok) {
      console.log(`[PreNarrated] Safety gate rejected "${card.title}": ${verdict.reasons.join(', ')}`);
      continue;
    }
    if (verdict) {
      card.metadata = {
        ...card.metadata,
        categories: verdict.signals.categories,
        safetyVerified: verdict.signals.categoriesComplete || verdict.signals.vitalityVerified,
        safetySignalsVersion: SAFETY_SIGNALS_VERSION,
        birthYear: verdict.signals.birthYear,
        deathYear: verdict.signals.deathYear,
        personEntity: verdict.signals.personEntity,
        vitalityVerified: verdict.signals.vitalityVerified,
        contentNote: verdict.contentNote ?? card.metadata?.contentNote,
      };
      if (verdict.contentNote) card.contentNote = verdict.contentNote;
    }
    safe.push(card);
  }
  if (safe.length !== cards.length) {
    console.log(`[PreNarrated] ${cards.length - safe.length} item(s) dropped by the safety gate.`);
  }
  if (safe.length > 0) {
    console.log(`[PreNarrated] Harvested ${safe.length} pre-narrated cards (cap ${cap}).`);
  }
  return safe;
}

// ---------------------------------------------------------------------------
// Dead-media re-resolution support (plan §4)
// ---------------------------------------------------------------------------

/**
 * Re-fetches the source media for a pre-narrated card whose media URL died.
 * APOD and DPLA items are re-queryable by id; DYK items are not (daily
 * rotating content), so those return null and the caller degrades the card to
 * a text-dominant pacing card.
 */
export async function refetchPreNarratedMedia(
  card: RiffleCard
): Promise<{ mediaUrl: string; attribution: string } | null> {
  const sourceName = card.metadata?.sourceName;
  try {
    if (sourceName === 'apod') {
      // The planetary API's image fields are broken post-migration (they
      // return the NASA logo), so re-locate the APOD page on science.nasa.gov:
      // the /apod/ section page lists recent APODs with date-bearing slugs.
      const date = card.id.replace(/^apod-/, '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
      const res = await fetchWithTimeout(APOD_SECTION_URL, 25000, APOD_PAGE_UA);
      if (!res.ok) return null;
      const ref = parseApodSection(await res.text()).find((r) => r.slugDate === date);
      if (!ref) return null; // no longer listed — degrade
      const pageRes = await fetchWithTimeout(ref.url, 20000, APOD_PAGE_UA);
      if (!pageRes.ok) return null;
      const parsed = parseApodPage(await pageRes.text(), date);
      return parsed
        ? { mediaUrl: parsed.imageUrl, attribution: 'NASA APOD (Public Domain)' }
        : null;
    }

    if (sourceName === 'dpla') {
      const apiKey = (process.env.DPLA_API_KEY || '').trim();
      if (!apiKey) return null;
      const id = card.id.replace(/^dpla-/, '');
      const res = await fetchWithTimeout(
        `https://api.dp.la/v2/items?id=${encodeURIComponent(id)}&api_key=${encodeURIComponent(apiKey)}`,
        8000
      );
      if (!res.ok) return null;
      const data = await res.json();
      const item: DplaItem | undefined = data?.docs?.[0];
      // v2 exposes the media at the top-level `object` field.
      return item?.object
        ? { mediaUrl: item.object, attribution: `DPLA / ${item?.dataProvider?.name || 'Digital Public Library of America'}` }
        : null;
    }

    return null; // wiki-dyk: not re-queryable
  } catch {
    return null;
  }
}
