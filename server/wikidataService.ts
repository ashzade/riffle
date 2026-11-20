/**
 * Wikidata entity layer (docs/media-improvements.md Phase 3.1).
 *
 * `resolveEntity(title)` resolves the Wikipedia page -> QID
 * (`prop=pageprops&ppprop=wikibase_item`), then fetches the entity
 * (`wbgetentities`) for the signals the media pipeline uses:
 *   - `instanceOf` (P31)  — the type signal for adapter routing (Phase 6)
 *   - P18 image / P10 video — highest-precision Commons media
 *   - P373 Commons category — structured-data lookups
 *   - aliases + sitelink count — the query ladder and topic weight
 *
 * Entities are cached on disk (data/entityCache.json, 30-day TTL) and are
 * persisted on the card (qid, instanceOf) for reuse.
 */

import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './paths.js';
import { WIKIMEDIA_USER_AGENT } from './wikimediaShared.js';

const ENTITY_CACHE_FILE = path.resolve(DATA_DIR, 'entityCache.json');
const ENTITY_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export interface WikidataEntity {
  qid: string;
  instanceOf: string[];
  partOf?: string[];
  p18Image?: string; // Commons filename (File: prefix stripped)
  p10Video?: string;
  /**
   * P569 date of birth, full year (V1 gap F-03: the living-person gate needs
   * vitality data for person-shaped titles whose Wikipedia categories were
   * truncated or missing).
   */
  birthYear?: number;
  /** P570 date of death, full year. Absent = no recorded death (living). */
  deathYear?: number;
  /**
   * True when the entity is not a human (P31 outside the person QIDs). Persons
   * without a death year are the fail-closed case in the eligibility gate.
   */
  isPerson?: boolean;
  /** `depicts` (P180) depicted-entity QIDs — resolved to labels by the caller (Phase 3.2). */
  depictsQids?: string[];
  /** `depicts` (P180) English labels (Phase 3.2). */
  depicts?: string[];
  commonsCategory?: string; // 'Category:...' 
  aliases: string[];
  sitelinksCount: number;
  resolvedAt: string;
}

type EntityCache = Record<string, WikidataEntity & { at: number }>;

let cache: EntityCache | null = null;
let cacheLoadedAt = 0;

function loadCache(): EntityCache {
  if (cache && Date.now() - cacheLoadedAt < 5 * 60 * 1000) return cache;
  let parsed: EntityCache;
  try {
    parsed = JSON.parse(fs.readFileSync(ENTITY_CACHE_FILE, 'utf-8'));
  } catch {
    parsed = {};
  }
  cache = parsed;
  cacheLoadedAt = Date.now();
  return parsed;
}

function saveCache(): void {
  if (!cache) return;
  // Evict stale entries on save to bound file size.
  const now = Date.now();
  const pruned: EntityCache = {};
  for (const [k, v] of Object.entries(cache)) {
    if (now - v.at < ENTITY_TTL_MS) pruned[k] = v;
  }
  cache = pruned;
  fs.mkdir(path.dirname(ENTITY_CACHE_FILE), { recursive: true }, () => {
    fs.writeFile(ENTITY_CACHE_FILE, JSON.stringify(pruned), (err) => {
      if (err) console.warn('[Wikidata] Failed to persist entity cache:', err.message);
    });
  });
}

/**
 * Resolves the entity for a topic title. Returns null when the page has no
 * wikibase item (most pages) — callers must treat that as normal, not an
 * error. Never throws.
 */
export async function resolveEntity(
  title: string,
  opts: { signal?: AbortSignal; force?: boolean } = {}
): Promise<WikidataEntity | null> {
  const key = title.trim();
  if (!key) return null;

  const c = loadCache();
  const cached = c[key];
  if (!opts.force && cached && Date.now() - cached.at < ENTITY_TTL_MS) {
    const { at: _at, ...entity } = cached;
    return entity;
  }

  try {
    // 1. Page -> QID
    const propsUrl =
      `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(key)}` +
      `&prop=pageprops&ppprop=wikibase_item&format=json&formatversion=2&redirects=1`;
    const res = await fetch(propsUrl, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT }, signal: opts.signal });
    if (!res.ok) return null;
    const data = await res.json();
    const page = data?.query?.pages?.[0];
    const qid: string | undefined = page?.pageprops?.wikibase_item;
    if (!qid) return null;

    // 2. Entity properties
    const entityUrl =
      `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(qid)}` +
      `&props=claims|aliases|sitelinks&languages=en&format=json`;
    const eres = await fetch(entityUrl, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT }, signal: opts.signal });
    if (!eres.ok) return null;
    const edata = await eres.json();
    const entity = edata?.entities?.[qid];
    if (!entity) return null;

    const claims = entity.claims || {};
    const qidsFor = (prop: string): string[] =>
      (claims[prop] || [])
        .map((c: any) => c?.mainsnak?.datavalue?.value?.['wb-entity']['id'])
        .filter((v: any): v is string => typeof v === 'string');

    /** P569/P570 time claims: `+1965-01-01T00:00:00Z` → 1965. */
    const yearFor = (prop: string): number | undefined => {
      const raw = (claims[prop] || [])[0]?.mainsnak?.datavalue?.value?.time;
      if (typeof raw !== 'string') return undefined;
      const m = /^([+-]?\d{3,4})/.exec(raw.trim());
      if (!m) return undefined;
      const y = Number(m[1]);
      return Number.isFinite(y) ? y : undefined;
    };

    const textFor = (prop: string): string | undefined => {
      const v = (claims[prop] || [])[0]?.mainsnak?.datavalue?.value;
      if (typeof v === 'string') return v;
      if (v?.['wb-entity']?.id) return v['wb-entity'].id; // category entity
      return undefined;
    };

    const commonsCategoryQid = textFor('P373');
    let commonsCategory: string | undefined;
    if (commonsCategoryQid) {
      // Resolve the category QID to its label (one extra call, cached).
      try {
        const catUrl =
          `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(commonsCategoryQid)}` +
          `&props=labels&languages=en&format=json`;
        const catRes = await fetch(catUrl, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT }, signal: opts.signal });
        if (catRes.ok) {
          const catData = await catRes.json();
          const label = catData?.entities?.[commonsCategoryQid]?.labels?.en?.value;
          if (label) commonsCategory = `Category:${label}`;
        }
      } catch { /* non-fatal */ }
    }

    const depictsQids = qidsFor('P180').slice(0, 4);
    let depicts: string[] | undefined;
    if (depictsQids.length > 0) {
      try {
        const dUrl =
          `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(depictsQids.join('|'))}` +
          `&props=labels&languages=en&format=json`;
        const dRes = await fetch(dUrl, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT }, signal: opts.signal });
        if (dRes.ok) {
          const dData = await dRes.json();
          depicts = depictsQids
            .map((id) => dData?.entities?.[id]?.labels?.en?.value)
            .filter((v: any): v is string => typeof v === 'string' && v.length > 0)
            .slice(0, 4);
          if (depicts.length === 0) depicts = undefined;
        }
      } catch { /* non-fatal */ }
    }

    const instanceOf = qidsFor('P31');
    const result: WikidataEntity = {
      qid,
      instanceOf,
      partOf: qidsFor('P279'),
      birthYear: yearFor('P569'),
      deathYear: yearFor('P570'),
      isPerson: isPersonEntity(instanceOf),
      p18Image: textFor('P18')?.replace(/^File:/i, ''),
      p10Video: textFor('P10')?.replace(/^File:/i, ''),
      depictsQids,
      depicts,
      commonsCategory,
      aliases: ((entity.aliases as any[]) || []).map((a) => a.value).filter((v) => v && v !== key).slice(0, 5),
      sitelinksCount: Object.keys(entity.sitelinks || {}).length,
      resolvedAt: new Date().toISOString(),
    };

    c[key] = { ...result, at: Date.now() };
    saveCache();
    return result;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Entity-type routing helpers (docs/v2/phase_7 shims for mediaSources/routing)
// ---------------------------------------------------------------------------

/**
 * `WikidataEntityInfo` — a resolved entity with the P10/P18 file lists
 * pre-extracted into arrays for the Commons adapter (the resolver keeps the
 * raw single-value fields; the adapter wants file lists).
 */
export interface WikidataEntityInfo extends Omit<WikidataEntity, 'p18Image' | 'p10Video'> {
  p18Images: string[];
  p10Videos: string[];
}

const SPACE_QIDS = new Set([
  'Q30205', // space
  'Q44110', // outer space
  'Q1074', // planet
  'Q1268', // moon
  'Q22351', // asteroid
  'Q183177', // star
  'Q5119', // galaxy
  'Q7042207', // black hole
]);

const ART_QIDS = new Set([
  'Q3884', // painting
  'Q51822', // sculpture
  'Q3305213', // artwork
  'Q386724', // mosaic
]);

const TAXON_QIDS = new Set([
  'Q7433', // species
  'Q27069304', // genus
  'Q1671526', // biological classification
  'Q41298', // organism
  'Q18035919', // animalia
]);

const PERSON_QIDS = new Set(['Q5', 'Q3624078', 'Q19088']);

export const EARTH_SCIENCE_QIDS = new Set([
  'Q41242', // volcano
  'Q175504', // glacier
  'Q852841', // earthquake
  'Q852090', // hurricane
  'Q1458682', // tsunami
  'Q1195', // mountain
  'Q12264', // river
  'Q126838', // ocean
  'Q170073', // coral reef
  'Q144688', // tornado
]);

export function isSpaceEntity(
  instanceOf: string[],
  _category: string,
  _title: string,
  _labels: string[] = []
): boolean {
  return instanceOf.some((q) => SPACE_QIDS.has(q));
}

export function isArtEntity(instanceOf: string[], _category: string, _title: string): boolean {
  return instanceOf.some((q) => ART_QIDS.has(q));
}

export function isTaxonEntity(instanceOf: string[], _category: string, _title: string): boolean {
  return instanceOf.some((q) => TAXON_QIDS.has(q));
}

export function isPersonEntity(instanceOf: string[]): boolean {
  return instanceOf.some((q) => PERSON_QIDS.has(q));
}

/**
 * Vitality probe (V1 gap F-03): birth/death years + personhood for a page
 * title, from Wikidata P569/P570. Returns null when the page has no entity or
 * the entity has no recorded dates — callers must treat `null` as UNKNOWN
 * (fail closed on publication paths), never as "deceased".
 */
export async function resolveVitalYears(
  title: string,
  opts: { signal?: AbortSignal } = {}
): Promise<{ birthYear: number | null; deathYear: number | null; isPerson: boolean; qid: string } | null> {
  const entity = await resolveEntity(title, opts);
  if (!entity) return null;
  return {
    birthYear: entity.birthYear ?? null,
    deathYear: entity.deathYear ?? null,
    isPerson: entity.isPerson ?? isPersonEntity(entity.instanceOf),
    qid: entity.qid,
  };
}
