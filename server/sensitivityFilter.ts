/**
 * Harvest-time sensitivity filter (ADR-0011).
 *
 * Platform-wide, config-driven gate that runs on all group titles in
 * `refreshContentPool` before they enter the content pool. Two rejection
 * rules:
 *
 * 1. `recent_sensitive_event` — a four-digit year ≥ `currentYear −
 *    recencyWindowYears` AND a sensitive-context keyword (case-insensitive
 *    substring) both appear in the title or any complete category.
 *    Recency-coupled on purpose: ADR-0004 keeps historical
 *    violence/disaster topics eligible with a content note, so only RECENT
 *    sensitive events are rejected at harvest (ADR-0011 "Why recency-coupled,
 *    not unconditional"). Known limitation: decade-only year signals ("in
 *    the 2010s") do not fire the rule — accepted in the ADR.
 * 2. `excluded_category` — any category string contains an excluded category
 *    rule (case-insensitive substring of the raw category string).
 *    Unconditional; wins when both rules fire (the stronger signal).
 *
 * Defense in depth, NOT a replacement for `server/eligibility.ts` — the
 * downstream hard-ban + advisory tiers remain the sensitivity authority for
 * every ingest source. `currentYear` is injected by the caller; this module
 * never reads the clock, so verdicts are deterministic and testable.
 *
 * Config shape (`DATA_DIR/sensitivityConfig.json`, re-read on every harvest
 * run; missing or malformed → built-in defaults, never throws):
 *
 *   {
 *     "recencyWindowYears": 15,                        // number; year cutoff = currentYear − N
 *     "sensitiveKeywords": ["kidnapping", "abduct"],   // case-insensitive stems (substring)
 *     "excludedCategoryRules": ["satanic ritual abuse"] // case-insensitive substrings
 *   }
 *
 * Each present, well-typed key replaces its default; missing keys fall back
 * to defaults; malformed JSON or wrong-typed values fall back per key (or to
 * all defaults for unparseable files) with a warn-level log. Deliberately
 * absent from `paths.ts` SEEDABLE_FILES — a missing file simply means
 * defaults; there is no repo-snapshot seeding.
 */

import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './paths.js';

export interface SensitivityConfig {
  /** Years within this window of `currentYear` count as recent. Default 12. */
  recencyWindowYears: number;
  /** Case-insensitive words/stems; word-boundary match against title/categories. */
  sensitiveKeywords: string[];
  /** Case-insensitive substrings matched against raw category strings. */
  excludedCategoryRules: string[];
}

export type SensitivityReason = 'recent_sensitive_event' | 'excluded_category';

export interface SensitivityVerdict {
  excluded: boolean;
  /** Set when excluded — which rule fired. */
  reason?: SensitivityReason;
  /** What matched, readable: "2014+kidnapping" or the matched category rule. */
  rule?: string;
}

/** Four-digit year tokens (1900–2099). "2010s" does NOT match: the trailing
 *  word boundary fails between the last digit and the "s". */
const YEAR_PATTERN = /\b(?:19|20)\d{2}\b/g;

/** True stems that intentionally match derived forms (e.g. abduct → abduction). */
const PREFIX_STEM_KEYWORDS = new Set(['abduct', 'disappear', 'abuse', 'terror', 'violenc']);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildKeywordRegex(needle: string): RegExp {
  const escaped = escapeRegExp(needle);
  if (PREFIX_STEM_KEYWORDS.has(needle)) {
    return new RegExp(`\\b${escaped}`, 'i');
  }
  return new RegExp(`\\b${escaped}(?:s|es|ed|ing)?\\b`, 'i');
}

/** Built-in defaults — tuned from ADR-0011 to cut false positives while keeping recent harm covered. */
export function defaultSensitivityConfig(): SensitivityConfig {
  return {
    recencyWindowYears: 12,
    sensitiveKeywords: [
      // victim-adjacent
      'kidnapping', 'abduct', 'disappear', 'missing', 'victim', 'hostage',
      'assault', 'abuse',
      // events
      'disaster', 'accident', 'crash', 'collision', 'explosion', 'sinking',
      'shipwreck', 'collapse', 'spill', 'terror', 'attack', 'shooting',
      'murder', 'killing', 'violence', 'fire',
    ],
    excludedCategoryRules: [
      'satanic ritual abuse',
      'day care sexual abuse allegations',
      'living people',
      'fictional characters',
      'fictional defectors',
      'fictional fraudsters',
      'fictional feral children',
      'fictional faked deaths',
      'fictional prison escapees',
      'fictional ghost towns',
      'fictional hermits',
      'fictional organizations',
      'fictional secret organizations',
      'fictional agencies',
      'fictional foundations',
      'fictional ninja',
      'collaborative fiction',
      'scp foundation',
      'naruto characters',
      'the simpsons episodes',
      'halloween television specials',
      'television specials',
      'video game characters',
      'characters in video games',
      'fiction about ',
    ],
  };
}

const CONFIG_FILE = path.join(DATA_DIR, 'sensitivityConfig.json');

function numOrWarn(v: unknown, fallback: number, key: string): number {
  if (v === undefined) return fallback;
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    console.warn(`[Sensitivity] Config key "${key}" has wrong type (expected number); using default`);
    return fallback;
  }
  return v;
}

function strArrayOrWarn(v: unknown, fallback: string[], key: string): string[] {
  if (v === undefined) return fallback;
  if (!Array.isArray(v)) {
    console.warn(`[Sensitivity] Config key "${key}" has wrong type (expected array); using default`);
    return fallback;
  }
  return v.filter((s): s is string => typeof s === 'string' && s.trim() !== '');
}

/**
 * Loads the sensitivity config, re-reading the JSON file on every call so
 * edits apply on the next harvest run without a restart (the harvest calls
 * this once per run). Mirrors `server/sourcing/config.ts`: per-key fallback
 * with a warn on wrong types, all defaults on malformed JSON, never throws.
 */
export function loadSensitivityConfig(): SensitivityConfig {
  const d = defaultSensitivityConfig();
  let parsed: unknown;
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
    }
  } catch (err) {
    console.warn('[Sensitivity] Could not parse sensitivity config, using defaults:', err);
    return d;
  }
  if (parsed !== undefined && (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))) {
    console.warn('[Sensitivity] Sensitivity config is not a JSON object; using defaults');
    return d;
  }
  const file = (parsed ?? {}) as Record<string, unknown>;
  return {
    recencyWindowYears: numOrWarn(file.recencyWindowYears, d.recencyWindowYears, 'recencyWindowYears'),
    sensitiveKeywords: strArrayOrWarn(file.sensitiveKeywords, d.sensitiveKeywords, 'sensitiveKeywords'),
    excludedCategoryRules: strArrayOrWarn(
      file.excludedCategoryRules,
      d.excludedCategoryRules,
      'excludedCategoryRules'
    ),
  };
}

/**
 * Wikipedia maintenance/housekeeping categories frequently carry recent years
 * (e.g. "Category:Use dmy dates from March 2014", "Category:Use Singapore
 * English from 2022") or housekeeping words like "missing" (e.g. "Category:CS1
 * errors: missing periodical", "Category:Pages with missing ...") that say
 * nothing about when or what an event was. Unconditional `excluded_category`
 * rules still inspect all raw categories.
 */
const MAINTENANCE_CATEGORY_PATTERN =
  /\b(?:articles (?:with|needing|lacking|containing|to be|marked|missing|incorporating|using)|all articles|all pages|use [a-z -]+(?:dates|english|spelling)|cs1\b|webarchive|wikipedia\b|pages (?:using|with|needing|missing|that)|short description|commons category|wikidata|engvarb|stubs?\b|redirects\b|harv and sfn|dead external links|permanent dead links|external links|bare urls?|citation|unsourced|cleanup|accuracy disputes|good articles|featured articles|infobox|templates?\b|coordinates|date format|disambiguation|maintenance|orphan|copy edit|self-contradictory|references\b|archived\b)\b/i;

function isMaintenanceCategory(category: string): boolean {
  return MAINTENANCE_CATEGORY_PATTERN.test(category);
}

/** All four-digit year tokens (1900–2099) found in `text`. */
function findYears(text: string): number[] {
  const years: number[] = [];
  for (const match of text.matchAll(YEAR_PATTERN)) {
    years.push(Number.parseInt(match[0], 10));
  }
  return years;
}

/** First recent year (≥ cutoff) across texts in order, or null. */
function findRecentYear(texts: string[], cutoffYear: number): number | null {
  for (const text of texts) {
    for (const year of findYears(text)) {
      if (year >= cutoffYear) return year;
    }
  }
  return null;
}

/** First keyword (config order) found in any text via word-boundary match, or null. */
function findKeyword(texts: string[], keywords: string[]): string | null {
  for (const keyword of keywords) {
    const needle = keyword.trim().toLowerCase();
    if (!needle) continue;
    const re = buildKeywordRegex(needle);
    for (const text of texts) {
      if (re.test(text)) return needle;
    }
  }
  return null;
}

/** First category rule (config order) contained in any category, or null. */
function findExcludedCategory(categories: string[], rules: string[]): string | null {
  for (const rule of rules) {
    const needle = rule.trim().toLowerCase();
    if (!needle) continue;
    for (const cat of categories) {
      if (cat.toLowerCase().includes(needle)) return needle;
    }
  }
  return null;
}

/**
 * Evaluates one title (plus its complete categories, when known) against the
 * sensitivity rules. Pass `[]` for categories at the title-only stage.
 * `currentYear` is injected — never read the clock inside the filter.
 */
export function isTitleSensitivityExcluded(
  title: string,
  categories: string[],
  config: SensitivityConfig,
  currentYear: number
): SensitivityVerdict {
  // Rule 2 first: the unconditional rule is the stronger signal and wins
  // when both rules fire.
  const categoryRule = findExcludedCategory(categories, config.excludedCategoryRules);
  if (categoryRule !== null) {
    return { excluded: true, reason: 'excluded_category', rule: categoryRule };
  }

  // Rule 1: recency-coupled — a recent year AND a sensitive keyword.
  const cutoffYear = currentYear - config.recencyWindowYears;
  const titleYears = findYears(title);
  // If the title itself explicitly dates the event before the cutoff (e.g.
  // "1953 Skyways Avro York disappearance"), do not let a later year found
  // only in a category (e.g. a later memorial, link, or cleanup tag) reclassify
  // the historical event as recent.
  if (titleYears.length > 0 && titleYears.every((y) => y < cutoffYear)) {
    return { excluded: false };
  }

  const eventCategories = categories.filter((c) => !isMaintenanceCategory(c));
  const texts = [title, ...eventCategories];

  // Do NOT stitch a recent year from Category A with a keyword from a
  // completely different Category B (e.g. "Singapore Stone" matching 2022 in
  // one category + "missing" in another). Require either the title to supply
  // at least one signal, or a single event category to contain both signals.
  const titleRecentYear = findRecentYear([title], cutoffYear);
  const titleKeyword = findKeyword([title], config.sensitiveKeywords);

  if (titleRecentYear !== null) {
    const keyword = findKeyword(texts, config.sensitiveKeywords);
    if (keyword !== null) {
      return { excluded: true, reason: 'recent_sensitive_event', rule: `${titleRecentYear}+${keyword}` };
    }
    return { excluded: false };
  }

  if (titleKeyword !== null) {
    const recentYear = findRecentYear(eventCategories, cutoffYear);
    if (recentYear !== null) {
      return { excluded: true, reason: 'recent_sensitive_event', rule: `${recentYear}+${titleKeyword}` };
    }
    return { excluded: false };
  }

  for (const cat of eventCategories) {
    const catRecentYear = findRecentYear([cat], cutoffYear);
    if (catRecentYear === null) continue;
    const catKeyword = findKeyword([cat], config.sensitiveKeywords);
    if (catKeyword !== null) {
      return { excluded: true, reason: 'recent_sensitive_event', rule: `${catRecentYear}+${catKeyword}` };
    }
  }

  return { excluded: false };
}
