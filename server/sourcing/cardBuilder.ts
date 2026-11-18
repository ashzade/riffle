/**
 * Builds RiffleCards from SourcedItems (V1: auto-expands sourced items into
 * full 5-8+ card decks with ordered chapters — zero single-card dead ends).
 *
 * `buildSourcedCard` remains available as a pure synchronous constructor for
 * unit tests; `expandSourcedItemToDeck` and `expandVerbatimCardToDeck` are the
 * production ingestion and archive-expansion paths.
 */

import crypto from 'crypto';
import { RiffleCard, RiffleFact, TopicChapter } from '../types.js';
import {
  CURRENT_QUALITY_VERSION,
  CandidateExtraction,
  detectDisputeLabel,
  evaluateTopicEligibility,
  extractArticleChaptersFromHtml,
  extractCandidatesFromText,
  extractParagraphsFromMediaWikiHtml,
  runDeterministicPipeline,
} from '../../src/utils/snippetPipeline.js';
import { boundHookText } from '../../src/utils/sentenceChunk.js';
import { buildTakeaways, estimateReadSeconds, orderFactsChronologically } from '../chronology.js';
import {
  MIN_FACTS,
  sanitizeText,
  standardizeFacts,
} from '../textUtils.js';
import { fetchArticleMedia } from '../articleMedia.js';
import { assignFactMedia, galleryFromArticleMedia } from '../contentPool.js';
import { loadSourcingConfig } from './config.js';
import { blockedCategory } from './filters.js';
import { htmlToText } from './sources.js';
import { SourcedItem, SourcingSourceName } from './types.js';

const WIKIMEDIA_USER_AGENT = 'Riffle/1.0 (Educational Public Domain Archive Viewer; https://wikipedia.org; mailto:contact@riffle.local)';

export function sourceCardId(item: SourcedItem): string {
  return crypto.createHash('sha256').update(`${item.source}:${item.itemId}`).digest('hex');
}

const SOURCE_LABELS: Record<SourcingSourceName, string> = {
  'simple-wiki': 'Wiki',
  'en-wiki': 'Wiki',
  cleveland: 'CMA',
};

export function inferNarrativeGroup(item: SourcedItem): string {
  const t = `${item.title} ${item.text}`.toLowerCase();
  if (/(mystery|lost|disappear|unsolved|ancient|histor|expedition|voyage|empire|kingdom|ruin|archaeolog)/.test(t)) {
    return 'HISTORICAL_MYSTERY';
  }
  if (/(science|discover|phenomenon|star|planet|animal|plant|fossil|evolution|volcano|ocean|ice|climate|physics|chemistry)/.test(t)) {
    return 'SCIENTIFIC_PHENOMENON';
  }
  if (/(invention|machine|engine|device|tool|computer|telegraph|telephone|radio|engineer)/.test(t)) {
    return 'SCIENTIFIC_PHENOMENON';
  }
  return 'CULTURAL_LORE';
}

export function buildSourcedCard(item: SourcedItem): RiffleCard {
  const now = new Date().toISOString();
  const id = sourceCardId(item);
  const hasImage = Boolean(item.imageUrl);

  return {
    id,
    title: item.title,
    sourceUrl: item.url,
    hookSection: { title: item.title, rawText: item.text },
    facts: [],
    mediaType: hasImage ? 'image' : 'text_dominant',
    mediaTier: hasImage ? 4 : undefined,
    mediaSource: item.imageAttribution,
    imageUrl: item.imageUrl,
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: inferNarrativeGroup(item),
      parentCategory: SOURCE_LABELS[item.source],
      sourceOrigin: 'verbatim',
      sourceName: item.source,
    },
    license: item.license,
    licenseUrl: item.licenseUrl,
    leadAttribution: item.attribution,
    focusTag: SOURCE_LABELS[item.source],
    takeaways: [],
    estimatedReadSeconds: estimateReadSeconds(item.text, []),
    declaredCardCount: 1,
    wordCount: item.wordCount,
    sourcedAt: now,
    addedAt: now,
    qualityVersion: CURRENT_QUALITY_VERSION,
  };
}

async function fetchJsonSafe(url: string, timeoutMs = 10_000): Promise<any | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function parseFieldText(value: unknown): string {
  if (typeof value === 'string') return htmlToText(value);
  if (Array.isArray(value)) {
    return value
      .map((entry) => parseFieldText(entry))
      .filter(Boolean)
      .join(' ');
  }
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    for (const key of ['text', 'value', 'content', 'body', 'description', 'name']) {
      if (typeof o[key] === 'string') return htmlToText(o[key] as string);
    }
  }
  return '';
}

/**
 * Expands a SourcedItem into a complete multi-card RiffleCard deck (minimum 5
 * factual cards + ordered chapters when available). Returns null if the topic
 * fails violence/death/living-bio safety checks or cannot yield MIN_FACTS.
 */
export async function expandSourcedItemToDeck(
  item: SourcedItem,
  opts: { preserveId?: string; preserveAddedAt?: string } = {}
): Promise<RiffleCard | null> {
  const cfg = loadSourcingConfig();

  const initialEligibility = evaluateTopicEligibility({
    title: item.title,
    extract: item.text,
    categories: item.categories,
    autoExpandable: true,
  });
  if (!initialEligibility.eligible) {
    return null;
  }

  const now = opts.preserveAddedAt || new Date().toISOString();
  const id = opts.preserveId || sourceCardId(item);
  const hookSnippet = boundHookText(sanitizeText(item.text), 45, 260);
  if (hookSnippet.length < 40) return null;

  if (item.source === 'simple-wiki' || item.source === 'en-wiki') {
    const domain = item.source === 'simple-wiki' ? 'simple' : 'en';
    const baseApi = `https://${domain}.wikipedia.org/w/api.php`;

    // Fetch categories if missing so safety filters catch living people / death / violence
    let categories = item.categories ?? [];
    if (categories.length === 0) {
      const catJson = await fetchJsonSafe(
        `${baseApi}?action=query&titles=${encodeURIComponent(item.title)}&prop=categories&cllimit=50&format=json&formatversion=2`
      );
      categories = (catJson?.query?.pages?.[0]?.categories || [])
        .map((c: { title?: string }) => c.title || '')
        .filter(Boolean);
    }

    const [parseJson, summaryJson] = await Promise.all([
      fetchJsonSafe(
        `${baseApi}?action=parse&page=${encodeURIComponent(item.title)}&redirects=1&prop=text&format=json&origin=*`
      ),
      fetchJsonSafe(
        `https://${domain}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(item.title)}`
      ),
    ]);

    let html: string = parseJson?.parse?.text?.['*'] || '';
    const fullSummary: string = summaryJson?.extract || item.text || '';
    const leadImageUrl: string | undefined =
      item.imageUrl || summaryJson?.originalimage?.source || summaryJson?.thumbnail?.source;

    if (
      blockedCategory(categories, cfg.wikiCategoryBlocklist) ||
      !evaluateTopicEligibility({
        title: item.title,
        extract: fullSummary,
        hookText: hookSnippet,
        categories,
        infoboxOrHtml: html.slice(0, 6000),
        autoExpandable: true,
      }).eligible
    ) {
      return null;
    }

    let htmlCandidates: CandidateExtraction[] = html
      ? extractParagraphsFromMediaWikiHtml(html, item.title, 'wikipedia_html')
      : [];
    let summaryCandidates: CandidateExtraction[] = extractCandidatesFromText(
      fullSummary,
      item.title,
      'Lead',
      'wikipedia_summary'
    );

    let pipeline = runDeterministicPipeline([...htmlCandidates, ...summaryCandidates], {
      articleTitle: item.title,
      leadSummary: hookSnippet,
      maxFacts: 8,
    });

    // Auto-expand Simple Wikipedia articles via English Wikipedia when Simple Wiki lacks 5+ facts
    let resolvedDomain: 'simple' | 'en' = domain;
    if (pipeline.selected.length < MIN_FACTS && domain === 'simple') {
      const [enParseJson, enSummaryJson, enCatJson] = await Promise.all([
        fetchJsonSafe(
          `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(item.title)}&redirects=1&prop=text&format=json&origin=*`
        ),
        fetchJsonSafe(
          `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(item.title)}`
        ),
        fetchJsonSafe(
          `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(item.title)}&prop=categories&cllimit=50&format=json&formatversion=2`
        ),
      ]);
      const enCats: string[] = (enCatJson?.query?.pages?.[0]?.categories || [])
        .map((c: { title?: string }) => c.title || '')
        .filter(Boolean);
      const enHtml: string = enParseJson?.parse?.text?.['*'] || '';
      const enSummary: string = enSummaryJson?.extract || fullSummary;
      if (
        !blockedCategory(enCats, cfg.wikiCategoryBlocklist) &&
        evaluateTopicEligibility({
          title: item.title,
          extract: enSummary,
          hookText: hookSnippet,
          categories: [...categories, ...enCats],
          infoboxOrHtml: enHtml.slice(0, 6000),
          autoExpandable: true,
        }).eligible &&
        enHtml
      ) {
        categories = [...new Set([...categories, ...enCats])];
        html = enHtml;
        resolvedDomain = 'en';
        htmlCandidates = extractParagraphsFromMediaWikiHtml(enHtml, item.title, 'wikipedia_html');
        summaryCandidates = extractCandidatesFromText(enSummary, item.title, 'Lead', 'wikipedia_summary');
        pipeline = runDeterministicPipeline([...htmlCandidates, ...summaryCandidates], {
          articleTitle: item.title,
          leadSummary: hookSnippet,
          maxFacts: 8,
        });
      }
    }

    if (pipeline.selected.length < MIN_FACTS) {
      return null;
    }

    const rawFacts: RiffleFact[] = pipeline.selected.map((picked, idx) => ({
      id: `${id}_fact_${idx + 1}`,
      title: `${item.title} — Insight ${idx + 1}`,
      text: picked.text,
      focusTag: picked.label,
      score: picked.score,
      labelSource: picked.labelSource,
      sectionIndex: picked.sectionIndex,
      sectionTitle: picked.sectionTitle,
      paragraphIndex: picked.paragraphIndex,
      orderIndex: picked.orderIndex,
    }));

    const orderedFacts = orderFactsChronologically(rawFacts);
    let factsWithMedia = orderedFacts;
    let articleMediaItems: Awaited<ReturnType<typeof fetchArticleMedia>> = [];
    if (resolvedDomain === 'en') {
      articleMediaItems = await fetchArticleMedia(item.title, { limit: 12 });
      const gallery = galleryFromArticleMedia(articleMediaItems, leadImageUrl, item.title);
      factsWithMedia = assignFactMedia(orderedFacts, gallery);
    }

    const usedMediaUrls = new Set<string>(
      [
        leadImageUrl,
        ...factsWithMedia.flatMap((f) => [f.mediaUrl, f.videoUrl]),
      ].filter((u): u is string => Boolean(u))
    );

    const chapters: TopicChapter[] = html
      ? extractArticleChaptersFromHtml(
          html,
          item.title,
          [hookSnippet, ...factsWithMedia.map((f) => f.text)],
          articleMediaItems,
          usedMediaUrls
        )
      : [];

    const disputeLabel = detectDisputeLabel(
      `${hookSnippet} ${factsWithMedia.map((f) => f.text).join(' ')}`,
      categories,
      chapters.map((ch) => ch.sectionTitle)
    );

    const card: RiffleCard = {
      id,
      title: item.title,
      sourceUrl:
        summaryJson?.content_urls?.desktop?.page ||
        item.url ||
        `https://${resolvedDomain}.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, '_'))}`,
      imageUrl: leadImageUrl,
      mediaType: leadImageUrl ? 'image' : 'text_dominant',
      mediaTier: leadImageUrl ? 4 : undefined,
      mediaSource: item.imageAttribution || SOURCE_LABELS[item.source],
      hookSection: {
        title: item.title,
        rawText: hookSnippet,
      },
      facts: factsWithMedia,
      metadata: {
        curationType: 'automatic',
        slotIndex: 0,
        narrativeGroup: inferNarrativeGroup(item),
        parentCategory: SOURCE_LABELS[item.source],
        sourceOrigin: 'pre_narrated',
        sourceName: item.source,
      },
      license: item.license,
      licenseUrl: item.licenseUrl,
      leadAttribution: item.attribution,
      focusTag: SOURCE_LABELS[item.source],
      sourceLabel: SOURCE_LABELS[item.source],
      takeaways: buildTakeaways(hookSnippet, factsWithMedia),
      estimatedReadSeconds: estimateReadSeconds(hookSnippet, factsWithMedia),
      disputeLabel,
      chapters: chapters.length > 0 ? chapters : undefined,
      hasMoreChapters: chapters.length > 0,
      sourcedAt: now,
      addedAt: now,
      publishedAt: now,
      qualityVersion: CURRENT_QUALITY_VERSION,
    };

    const standardized = standardizeFacts(card);
    if (standardized.facts.length < MIN_FACTS) return null;
    return {
      ...standardized,
      qualityVersion: CURRENT_QUALITY_VERSION,
      takeaways: buildTakeaways(hookSnippet, standardized.facts),
      estimatedReadSeconds: estimateReadSeconds(hookSnippet, standardized.facts),
    };
  }

  // Cleveland Museum of Art auto-expansion into structured 5+ fact decks
  const cmaJson = await fetchJsonSafe(
    `https://api.clevelandart.org/api/v1/artworks/${encodeURIComponent(item.itemId)}`
  );
  const art: Record<string, any> | null = cmaJson?.data ?? cmaJson ?? null;
  if (!art) return null;

  const extraParagraphs: string[] = [];
  for (const field of ['did_you_know', 'didYouKnow', 'fun_fact', 'funFact', 'wall_description', 'description']) {
    const val = parseFieldText(art[field]);
    if (val && val.length > 40) extraParagraphs.push(val);
  }

  const provenance = parseFieldText(art.provenance);
  if (provenance && provenance.length > 30) {
    extraParagraphs.push(`Provenance records for ${item.title} trace its history through: ${provenance}.`);
  }

  const metaSentences: string[] = [];
  const culture = parseFieldText(art.culture);
  const creationDate = parseFieldText(art.creation_date);
  const technique = parseFieldText(art.technique);
  const dimensions = parseFieldText(art.dimensions);
  const creditline = parseFieldText(art.creditline);
  const department = parseFieldText(art.department);
  const collection = parseFieldText(art.collection);
  const currentLocation = parseFieldText(art.current_location);

  if (culture || creationDate) {
    metaSentences.push(
      `This work originates from ${[culture, creationDate].filter(Boolean).join(', ')}, preserved in the Cleveland Museum of Art collection.`
    );
  }
  if (technique) {
    metaSentences.push(
      `The physical piece was crafted using ${technique}${dimensions ? `, measuring ${dimensions}` : ''}.`
    );
  }
  if (department || collection) {
    metaSentences.push(
      `Curators classify the piece under ${[department, collection].filter(Boolean).join(' and ')}${currentLocation ? `, currently cataloged at ${currentLocation}` : ''}.`
    );
  }
  if (creditline) {
    metaSentences.push(`The Cleveland Museum of Art holds the work via the ${creditline}.`);
  }
  const creators = Array.isArray(art.creators)
    ? art.creators.map((c: any) => parseFieldText(c.description || c.name)).filter(Boolean)
    : [];
  if (creators.length > 0) {
    metaSentences.push(`Attribution records associate this piece with ${creators.join('; ')}.`);
  }
  if (Array.isArray(art.exhibitions?.current) && art.exhibitions.current.length > 0) {
    const exTitles = art.exhibitions.current
      .slice(0, 2)
      .map((ex: any) => parseFieldText(ex.title))
      .filter(Boolean);
    if (exTitles.length > 0) {
      metaSentences.push(`The artwork has been featured in museum exhibitions including ${exTitles.join(' and ')}.`);
    }
  }

  const fullTextBlob = `${item.title} ${extraParagraphs.join(' ')} ${metaSentences.join(' ')}`;
  if (
    !evaluateTopicEligibility({
      title: item.title,
      extract: fullTextBlob,
      hookText: hookSnippet,
      autoExpandable: true,
    }).eligible
  ) {
    return null;
  }

  const allCandidates: CandidateExtraction[] = [];
  let cmaOrder = 0;
  for (const para of [...extraParagraphs, ...metaSentences]) {
    for (const c of extractCandidatesFromText(para, item.title, 'Collection Notes', 'dpla')) {
      allCandidates.push({ ...c, sectionIndex: 1, orderIndex: cmaOrder++ });
    }
  }

  // Paired historical/artistic Wikipedia context when CMA notes have < MIN_FACTS
  let wikiChapters: TopicChapter[] = [];
  if (allCandidates.length < MIN_FACTS) {
    const searchQuery = creators[0] ? `${item.title} ${creators[0]}` : item.title;
    const searchJson = await fetchJsonSafe(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(searchQuery)}&srlimit=1&format=json&origin=*`
    );
    const wikiTitle: string | undefined = searchJson?.query?.search?.[0]?.title;
    if (wikiTitle) {
      const [wikiParse, wikiCatsJson] = await Promise.all([
        fetchJsonSafe(
          `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(wikiTitle)}&redirects=1&prop=text&format=json&origin=*`
        ),
        fetchJsonSafe(
          `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(wikiTitle)}&prop=categories&cllimit=50&format=json&formatversion=2`
        ),
      ]);
      const wikiCats: string[] = (wikiCatsJson?.query?.pages?.[0]?.categories || [])
        .map((c: { title?: string }) => c.title || '')
        .filter(Boolean);
      const wikiHtml: string = wikiParse?.parse?.text?.['*'] || '';
      if (
        wikiHtml &&
        !blockedCategory(wikiCats, cfg.wikiCategoryBlocklist) &&
        evaluateTopicEligibility({
          title: wikiTitle,
          categories: wikiCats,
          infoboxOrHtml: wikiHtml.slice(0, 6000),
          autoExpandable: true,
        }).eligible
      ) {
        const wikiCandidates = extractParagraphsFromMediaWikiHtml(wikiHtml, wikiTitle, 'wikipedia_html');
        for (const wc of wikiCandidates) {
          allCandidates.push({
            ...wc,
            sectionIndex: (wc.sectionIndex ?? 1) + 2,
            orderIndex: cmaOrder++,
          });
        }
        wikiChapters = extractArticleChaptersFromHtml(wikiHtml, wikiTitle, [hookSnippet]).map((ch) => ({
          ...ch,
          sectionIndex: ch.sectionIndex + 1,
        }));
      }
    }
  }

  const pipeline = runDeterministicPipeline(allCandidates, {
    articleTitle: item.title,
    leadSummary: hookSnippet,
    maxFacts: 8,
    minScore: 0.25,
  });

  if (pipeline.selected.length < MIN_FACTS) {
    return null;
  }

  const facts: RiffleFact[] = pipeline.selected.map((picked, idx) => ({
    id: `${id}_fact_${idx + 1}`,
    title: `${item.title} — Detail ${idx + 1}`,
    text: picked.text,
    focusTag: picked.label,
    score: picked.score,
    labelSource: picked.labelSource,
    sectionIndex: picked.sectionIndex,
    sectionTitle: picked.sectionTitle,
    paragraphIndex: picked.paragraphIndex,
    orderIndex: picked.orderIndex,
    mediaType: 'text_dominant',
  }));

  const img =
    item.imageUrl ||
    art.images?.web?.url ||
    art.images?.print?.url ||
    undefined;

  const chapters: TopicChapter[] = [
    ...(metaSentences.length > 0
      ? [
          {
            sectionIndex: 1,
            sectionTitle: 'Museum Record & Provenance',
            passages: metaSentences.slice(0, 4),
          },
        ]
      : []),
    ...wikiChapters,
  ];

  const card: RiffleCard = {
    id,
    title: item.title,
    sourceUrl: art.url || item.url || `https://clevelandart.org/art/${item.itemId}`,
    imageUrl: img,
    mediaType: img ? 'image' : 'text_dominant',
    mediaTier: img ? 4 : undefined,
    mediaSource: 'Cleveland Museum of Art (CC0)',
    hookSection: {
      title: item.title,
      rawText: hookSnippet,
    },
    facts,
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: inferNarrativeGroup(item),
      parentCategory: 'CMA',
      sourceOrigin: 'pre_narrated',
      sourceName: 'cleveland',
    },
    license: 'CC0 1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    leadAttribution: 'Cleveland Museum of Art (CC0)',
    focusTag: 'CMA',
    sourceLabel: 'CMA',
    takeaways: buildTakeaways(hookSnippet, facts),
    estimatedReadSeconds: estimateReadSeconds(hookSnippet, facts),
    disputeLabel: detectDisputeLabel(fullTextBlob),
    chapters: chapters.length > 0 ? chapters : undefined,
    hasMoreChapters: chapters.length > 0,
    sourcedAt: now,
    addedAt: now,
    publishedAt: now,
    qualityVersion: CURRENT_QUALITY_VERSION,
  };

  const standardized = standardizeFacts(card);
  if (standardized.facts.length < MIN_FACTS) return null;
  return {
    ...standardized,
    qualityVersion: CURRENT_QUALITY_VERSION,
    takeaways: buildTakeaways(hookSnippet, standardized.facts),
    estimatedReadSeconds: estimateReadSeconds(hookSnippet, standardized.facts),
  };
}

/**
 * Converts a legacy single-card verbatim RiffleCard from disk/DB into an expanded
 * multi-card deck while preserving its original id and addedAt timestamp.
 */
export async function expandVerbatimCardToDeck(card: RiffleCard): Promise<RiffleCard | null> {
  const rawSource = card.metadata?.sourceName;
  const source: SourcingSourceName =
    rawSource === 'simple-wiki' || rawSource === 'cleveland' || rawSource === 'en-wiki'
      ? rawSource
      : card.sourceUrl.includes('clevelandart.org')
        ? 'cleveland'
        : card.sourceUrl.includes('simple.wikipedia.org')
          ? 'simple-wiki'
          : 'en-wiki';

  let itemId = card.title;
  if (source === 'cleveland') {
    const match = card.sourceUrl.match(/\/(?:object|art)\/([^/?#]+)/);
    itemId = match ? match[1] : card.id;
  }

  const item: SourcedItem = {
    source,
    itemId,
    title: card.title,
    url: card.sourceUrl,
    text: card.hookSection?.rawText || '',
    wordCount: card.wordCount || (card.hookSection?.rawText || '').split(/\s+/).length,
    imageUrl: card.imageUrl,
    imageAttribution: card.mediaSource,
    license: card.license || 'CC BY-SA 4.0',
    licenseUrl: card.licenseUrl || 'https://creativecommons.org/licenses/by-sa/4.0/',
    attribution: card.leadAttribution || 'Via Wikipedia',
  };

  return expandSourcedItemToDeck(item, {
    preserveId: card.id,
    preserveAddedAt: card.addedAt,
  });
}
