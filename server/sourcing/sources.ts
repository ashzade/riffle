/**
 * Source fetchers for the Content Sourcing pipeline (PRD §3/§6).
 *
 * Each fetcher samples a batch of *raw items* from its source for one round
 * and returns SourcedCandidates carrying the verbatim passage (whole first
 * paragraph / whole text field — never trimmed). All filtering happens in
 * the pipeline, cheap filters first (PRD §6).
 *
 * Wikipedia (Simple + English) uses the public MediaWiki action API:
 *   - sampling: random pages, category members, and/or the Featured/Good
 *     article lists (lists are en-wiki only — Simple does not serve them)
 *   - text: `prop=extracts&exintro=1&explaintext=1` → first paragraph
 *   - categories: `prop=categories` (fetched lazily for survivors only)
 *
 * Cleveland Museum of Art uses the public collection API
 * (api.clevelandart.org, CC0). Field names are config-driven because the
 * API is versioned and its schema is not guaranteed stable.
 */

import { SourcingConfig, SourcingSourceConfig } from './config.js';
import { SourcedCandidate, SourcingSourceName } from './types.js';
import { countWords } from './filters.js';

const WIKI_UA = 'Riffle/1.0 (educational archive; https://riffle.local; ash@lemonlimedesigns.ca)';
const WIKI_ENDPOINTS: Record<'simple' | 'en', string> = {
  simple: 'https://simple.wikipedia.org/w/api.php',
  en: 'https://en.wikipedia.org/w/api.php',
};

const CMA_ENDPOINT = 'https://api.clevelandart.org/api/v1/artworks';

/** Fetch with a timeout; returns parsed JSON or null on any failure. */
async function fetchJson(url: string, timeoutMs = 20_000): Promise<Record<string, unknown> | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': WIKI_UA },
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function wikiUrl(domain: 'simple' | 'en', params: Record<string, string | number>): string {
  const url = new URL(WIKI_ENDPOINTS[domain]);
  url.searchParams.set('action', 'query');
  url.searchParams.set('format', 'json');
  url.searchParams.set('formatversion', '2');
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  return url.toString();
}

interface WikiPage {
  pageid: number;
  title: string;
  extract: string;
}

/**
 * Fetches intro extracts for a batch of titles. `exintro` returns the
 * pre-first-heading section; the first paragraph is selected by the caller.
 * Pages that resolve to no extract (empty, disambig shells) are omitted.
 */
async function fetchWikiExtracts(
  domain: 'simple' | 'en',
  titles: string[],
  batchSize: number
): Promise<WikiPage[]> {
  const pages: WikiPage[] = [];
  for (let i = 0; i < titles.length; i += batchSize) {
    const batch = titles.slice(i, i + batchSize);
    const data = await fetchJson(
      wikiUrl(domain, {
        prop: 'extracts',
        exintro: 1,
        explaintext: 1,
        titles: batch.join('|'),
      })
    );
    const result = data?.query as { pages?: Array<Record<string, unknown>> } | undefined;
    for (const p of result?.pages ?? []) {
      if (p.missing !== undefined || p.invalid !== undefined) continue;
      const extract = typeof p.extract === 'string' ? p.extract : '';
      if (!extract.trim()) continue;
      pages.push({
        pageid: Number(p.pageid ?? 0),
        title: typeof p.title === 'string' ? p.title : '',
        extract,
      });
    }
  }
  return pages;
}

/** Samples page titles from one Wikipedia domain for a given round. */
async function sampleWikiTitles(
  domain: 'simple' | 'en',
  srcCfg: SourcingSourceConfig,
  cfg: SourcingConfig,
  round: number
): Promise<string[]> {
  const titles = new Set<string>();
  const perSource = Math.max(10, Math.ceil(cfg.batchSize / 2));

  // Category sampling: rotate through the configured categories so rounds
  // cover different topic areas (PRD §6: sample from diverse categories).
  const cats = srcCfg.categories ?? [];
  if (cats.length > 0) {
    const cat = cats[round % cats.length];
    const data = await fetchJson(
      wikiUrl(domain, {
        list: 'categorymembers',
        cmtitle: cat,
        cmlimit: perSource,
        cmnamespace: 0,
        cmtype: 'page',
      })
    );
    const members = (data?.query as { categorymembers?: Array<{ title: string }> } | undefined)
      ?.categorymembers;
    for (const m of members ?? []) titles.add(m.title);
  }

  // Random sampling (mainly Simple Wikipedia).
  if (srcCfg.useRandom) {
    const data = await fetchJson(
      wikiUrl(domain, { list: 'random', rnnamespace: 0, rnlimit: perSource })
    );
    const random = (data?.query as { random?: Array<{ title: string }> } | undefined)?.random;
    for (const r of random ?? []) titles.add(r.title);
  }

  // Featured / Good article lists (English Wikipedia only — the Simple
  // API does not serve them; the config defaults keep them off there).
  if (srcCfg.useFeatured) {
    const data = await fetchJson(wikiUrl(domain, { list: 'featuredarticles', falimit: 200 }));
    const fas = (data?.query as { featuredarticles?: Array<{ title: string }> } | undefined)
      ?.featuredarticles;
    // Slide a window through the list so rounds see different articles.
    const window = (fas ?? []).slice(round * perSource, (round + 1) * perSource);
    for (const f of window.length > 0 ? window : (fas ?? []).slice(0, perSource)) {
      titles.add(f.title);
    }
  }
  if (srcCfg.useGood) {
    const data = await fetchJson(wikiUrl(domain, { list: 'goodarticles', gallimit: 500 }));
    const gas = (data?.query as { goodarticles?: Array<{ title: string }> } | undefined)
      ?.goodarticles;
    const window = (gas ?? []).slice(round * perSource, (round + 1) * perSource);
    for (const g of window.length > 0 ? window : (gas ?? []).slice(0, perSource)) {
      titles.add(g.title);
    }
  }

  // Drop list/appendix shells outright (they never yield a narrative).
  return [...titles].filter((t) => !/^(List|Appendix|Template|Talk|File|Help|Portal|Draft):/i.test(t));
}

/**
 * Fetches Wikipedia candidates for one round: sample titles → intro extracts
 * → first paragraph (the verbatim passage). Category data is NOT fetched
 * here — the pipeline fetches it only for candidates that survive the cheap
 * filters (PRD §6: cheap filters first, expensive filters later).
 */
export async function fetchWikiCandidates(
  source: SourcingSourceName,
  cfg: SourcingConfig,
  round: number
): Promise<SourcedCandidate[]> {
  const domain = source === 'simple-wiki' ? 'simple' : 'en';
  const srcCfg = cfg.sources[source];
  const titles = await sampleWikiTitles(domain, srcCfg, cfg, round);
  if (titles.length === 0) return [];

  const pages = await fetchWikiExtracts(domain, titles, 20);
  const domainLabel = domain === 'simple' ? 'Simple English Wikipedia' : 'Wikipedia';

  return pages
    .map((p): SourcedCandidate | null => {
      // First paragraph of the intro, byte-for-byte (PRD §3.2).
      const paragraph = p.extract.split(/\n\s*\n/)[0]?.trim() ?? '';
      if (!paragraph) return null;
      return {
        source,
        itemId: String(p.pageid),
        title: p.title,
        url: `https://${domain}.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, '_'))}`,
        text: paragraph,
        wordCount: countWords(paragraph),
        license: 'CC BY-SA 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
        attribution: `Via ${domainLabel} (CC BY-SA 4.0)`,
      };
    })
    .filter((c): c is SourcedCandidate => c !== null);
}

/**
 * Fetches categories for a batch of Wikipedia pages (the expensive filter
 * input, PRD §6). Returns a map of pageid → category names.
 */
export async function fetchWikiCategories(
  source: SourcingSourceName,
  candidates: SourcedCandidate[]
): Promise<Map<string, string[]>> {
  const domain = source === 'simple-wiki' ? 'simple' : 'en';
  const result = new Map<string, string[]>();
  const titles = candidates.map((c) => c.title);
  for (let i = 0; i < titles.length; i += 20) {
    const batch = titles.slice(i, i + 20);
    const data = await fetchJson(
      wikiUrl(domain, {
        prop: 'categories',
        titles: batch.join('|'),
        pclimit: 50,
      })
    );
    const pages = (data?.query as { pages?: Array<Record<string, unknown>> } | undefined)?.pages;
    for (const p of pages ?? []) {
      const cats = (p.categories as Array<{ title: string }> | undefined)?.map((c) => c.title) ?? [];
      result.set(String(p.pageid ?? ''), cats);
    }
  }
  return result;
}

/** Strips inline HTML markup and decodes entities — the only transformation
 *  applied to museum text fields (which arrive as HTML). */
export function htmlToText(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      try {
        return String.fromCodePoint(Number(n));
      } catch {
        return ' ';
      }
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/** Extracts a string from a possibly-nested CMA field value. */
function fieldText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    for (const key of ['text', 'value', 'content', 'body']) {
      if (typeof o[key] === 'string') return o[key] as string;
    }
  }
  return '';
}

/** Extracts an image URL from a possibly-nested CMA image value. */
function imageUrl(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    for (const key of ['url', 'thumbnail', 'src', 'full']) {
      if (typeof o[key] === 'string') return o[key] as string;
    }
  }
  return undefined;
}

function licenseAllowsReuse(value: unknown): boolean {
  if (value === undefined || value === null) return true; // CMA public API is CC0
  const s = String(value).toLowerCase();
  return /cc0|cc0 1\.0|public domain|cc-by|cc by|cc by-sa|open/i.test(s);
}

/**
 * Fetches Cleveland Museum of Art candidates for one round. Samples a
 * diverse offset into the collection (the API returns ~300k artworks;
 * sequential paging would cluster on one era of the collection). For each
 * artwork, the first configured text field that is non-empty is the
 * candidate passage — at most one card per artwork (PRD §3.2).
 */
export async function fetchClevelandCandidates(
  cfg: SourcingConfig,
  round: number
): Promise<SourcedCandidate[]> {
  const srcCfg = cfg.sources.cleveland;
  const fields =
    srcCfg.fields && srcCfg.fields.length > 0
      ? srcCfg.fields
      : ['did_you_know', 'didYouKnow', 'fun_fact', 'funFact', 'wall_description', 'description'];

  // Deterministic-but-spread offset per round (PRD §6: sample from diverse
  // offsets to avoid result clustering), restricted to CC0 items with images.
  const offset = (round * 4000 + ((round * 7919) % 4000)) % 120_000;
  const data = await fetchJson(`${CMA_ENDPOINT}?limit=100&offset=${offset}&has_image=1&cc0=1`);
  if (!data) return [];

  // The API shape has varied across versions; accept the common envelopes.
  const list = Array.isArray(data)
    ? (data as Array<Record<string, unknown>>)
    : Array.isArray(data.data)
      ? (data.data as Array<Record<string, unknown>>)
      : Array.isArray(data.artworks)
        ? (data.artworks as Array<Record<string, unknown>>)
        : [];

  const candidates: SourcedCandidate[] = [];
  for (const art of list) {
    const id = String(art.id ?? art.objectId ?? art._id ?? '');
    const title = fieldText(art.title) || fieldText(art.name) || 'Artwork';
    if (!id) continue;

    // License gate: if the record carries a license field or share_license_status, it must permit reuse.
    const license =
      art.share_license_status ??
      art.license ??
      art.imageLicense ??
      (art.image as Record<string, unknown> | undefined)?.license;
    if (!licenseAllowsReuse(license)) continue;

    // First non-empty configured field is the passage (at most one per artwork).
    let text = '';
    for (const f of fields) {
      const t = htmlToText(fieldText(art[f]));
      if (t) {
        text = t;
        break;
      }
    }
    if (!text) continue;

    const imagesObj = art.images as Record<string, Record<string, unknown> | undefined> | undefined;
    const img =
      (typeof imagesObj?.web?.url === 'string' ? (imagesObj.web.url as string) : undefined) ??
      (typeof imagesObj?.print?.url === 'string' ? (imagesObj.print.url as string) : undefined) ??
      imageUrl(art.image) ??
      imageUrl(art.imagePath) ??
      imageUrl(art.thumbnail);

    candidates.push({
      source: 'cleveland',
      itemId: id,
      title,
      url: typeof art.url === 'string' ? art.url : `https://clevelandart.org/art/${id}`,
      text,
      wordCount: countWords(text),
      imageUrl: img,
      imageAttribution: 'Cleveland Museum of Art (CC0)',
      license: 'CC0 1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      attribution: 'Cleveland Museum of Art (CC0)',
    });
  }
  return candidates;
}

/** Dispatch table used by the pipeline (and overridden in tests). */
export type SourceFetcher = (cfg: SourcingConfig, round: number) => Promise<SourcedCandidate[]>;

/** Dispatch table used by the pipeline (and overridden in tests). */
export const sourceFetchers: Record<SourcingSourceName, SourceFetcher> = {
  'simple-wiki': (cfg, round) => fetchWikiCandidates('simple-wiki', cfg, round),
  'en-wiki': (cfg, round) => fetchWikiCandidates('en-wiki', cfg, round),
  cleveland: (cfg, round) => fetchClevelandCandidates(cfg, round),
};
