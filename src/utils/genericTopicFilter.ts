/**
 * Generic / broad topic filter — SINGLE SOURCE OF TRUTH.
 *
 * Excludes overly broad umbrella, dictionary, discipline, and category-head
 * Wikipedia articles (e.g. "History", "Imposters", "Impostor", "Impersonator",
 * "Hermit", "Urban legend", "History of Rome") so the feed stays focused on
 * specific, surprising stories rather than textbook overviews.
 *
 * Pure and dependency-free (only reads `DISCOVERY_CATEGORIES`) so the server
 * (feed engine, serving index, harvest) and client (live discovery fallback,
 * topic quality scorer) apply the exact same rules.
 */

import { DISCOVERY_CATEGORIES } from '../data/curationConfig';

export type GenericTopicReason = 'allowed_override' | 'blocked_term' | 'category_head' | 'broad_pattern';

export interface GenericTopicFilterOptions {
  /** Extra broad/generic titles to exclude (case-insensitive, trimmed). */
  blockedTitles?: string[];
  /** Specific titles to explicitly keep even if they match a rule. */
  allowedTitles?: string[];
}

export interface GenericTopicVerdict {
  excluded: boolean;
  reason?: Exclude<GenericTopicReason, 'allowed_override'>;
  /** Matched term or pattern description, useful for logs and tests. */
  rule?: string;
}

/**
 * Normalizes a title for exact umbrella-term comparison:
 *  - trims whitespace and collapses internal runs,
 *  - converts underscores to spaces,
 *  - strips a trailing parenthetical disambiguator (e.g. " (impostor)")
 *    so specific subjects like "Sarah Wilson (impostor)" resolve to
 *    "sarah wilson" and are NOT falsely flagged as broad,
 *  - strips a leading English article ("the ", "a ", "an "),
 *  - lowercases.
 */
export function normalizeGenericTopicTitle(title: string): string {
  const cleaned = (title || '')
    .replace(/_/g, ' ')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return cleaned.replace(/^(?:the|a|an)\s+/i, '');
}

/** Raw normalized form keeping any parenthetical (for allowlist/pattern checks). */
function normalizeRawTitle(title: string): string {
  return (title || '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Produces simple singular variants of a lowercase phrase so plural
 * MediaWiki category names like "Impostors", "Mysteries", "Phenomena",
 * and "Feral children" also block their singular head articles.
 */
function expandCategoryHeadForms(rawPhrase: string): string[] {
  const phrase = rawPhrase.replace(/^category:\s*/i, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!phrase) return [];
  const forms = new Set<string>([phrase]);

  const words = phrase.split(' ');
  const last = words[words.length - 1];
  const prefix = words.slice(0, -1);

  const pushLast = (replacement: string) => {
    forms.add([...prefix, replacement].join(' '));
  };

  if (last === 'children') {
    pushLast('child');
  } else if (last === 'phenomena') {
    pushLast('phenomenon');
  } else if (last === 'people') {
    pushLast('person');
  } else if (last.endsWith('ies') && last.length > 4) {
    pushLast(`${last.slice(0, -3)}y`);
  } else if (last.endsWith('xes') || last.endsWith('ches') || last.endsWith('shes') || last.endsWith('sses') || last.endsWith('zes')) {
    pushLast(last.slice(0, -2));
  } else if (last.endsWith('ses') && last.length > 4) {
    // Handles "curses" -> "curse", "hoaxes" -> "hoax" (above), "cases" -> "case"
    pushLast(last.slice(0, -1));
  } else if (last.endsWith('s') && !last.endsWith('ss') && !last.endsWith('us') && !last.endsWith('is') && last.length > 3) {
    pushLast(last.slice(0, -1));
  }

  return [...forms];
}

/** Head/umbrella articles derived directly from every discovery category. */
const CATEGORY_HEAD_TERMS: ReadonlySet<string> = new Set(
  Object.values(DISCOVERY_CATEGORIES)
    .flat()
    .flatMap((cat) => expandCategoryHeadForms(cat))
);

/**
 * Curated broad/generic umbrella terms, spelling variants, and academic
 * disciplines that are too wide to make a compelling standalone story card.
 */
const DEFAULT_BROAD_TOPIC_TERMS: ReadonlySet<string> = new Set([
  // Impostor / deception variants (including common "imposter" spelling)
  'imposter',
  'imposters',
  'impostor',
  'impostors',
  'impersonator',
  'impersonators',
  'impersonation',
  'pretender',
  'pretenders',
  'charlatan',
  'charlatans',
  'fraud',
  'frauds',
  'fraudster',
  'fraudsters',
  'hoax',
  'hoaxes',
  'hoaxer',
  'hoaxers',
  'scam',
  'scams',
  'swindler',
  'swindlers',
  'grifter',
  'grifters',
  'con artist',
  'con artists',
  'con man',
  'con men',
  'confidence trick',
  'confidence tricks',
  'deception',
  'forgery',
  'forgeries',
  'forger',
  'forgers',
  'prank',
  'pranks',
  'prankster',
  'pranksters',
  'fake',
  'fakes',

  // Broad history / discipline / encyclopedia umbrella topics
  'history',
  'ancient history',
  'world history',
  'modern history',
  'medieval history',
  'natural history',
  'human history',
  'oral history',
  'prehistory',
  'historiography',
  'science',
  'biology',
  'chemistry',
  'physics',
  'astronomy',
  'astrophysics',
  'cosmology',
  'mathematics',
  'geography',
  'geology',
  'archaeology',
  'anthropology',
  'sociology',
  'psychology',
  'philosophy',
  'religion',
  'theology',
  'literature',
  'art',
  'music',
  'architecture',
  'engineering',
  'technology',
  'medicine',
  'law',
  'politics',
  'economics',
  'culture',
  'society',
  'language',
  'linguistics',
  'education',
  'communication',
  'information',
  'knowledge',
  'nature',
  'universe',
  'space',
  'time',
  'life',
  'death',
  'war',
  'peace',
  'biography',
  'autobiography',
  'encyclopedia',
  'dictionary',
  'trivia',
  'overview',

  // Broad folklore / mystery / crime / disaster nouns
  'mystery',
  'mysteries',
  'myth',
  'myths',
  'mythology',
  'legend',
  'legends',
  'folklore',
  'urban myth',
  'urban myths',
  'folk tale',
  'folk tales',
  'fable',
  'fables',
  'tradition',
  'traditions',
  'custom',
  'customs',
  'ritual',
  'rituals',
  'superstition',
  'superstitions',
  'curse',
  'curses',
  'prophecy',
  'prophecies',
  'magic',
  'occult',
  'paranormal',
  'supernatural',
  'pseudoscience',
  'conspiracy',
  'conspiracies',
  'conspiracy theory',
  'conspiracy theories',
  'propaganda',
  'censorship',
  'espionage',
  'sabotage',
  'spy',
  'spies',
  'recluse',
  'recluses',
  'hermit',
  'hermits',
  'ascetic',
  'ascetics',
  'missing person',
  'missing persons',
  'disappearance',
  'disappearances',
  'fugitive',
  'fugitives',
  'defector',
  'defectors',
  'escapee',
  'escapees',
  'outlaw',
  'outlaws',
  'bandit',
  'bandits',
  'pirate',
  'pirates',
  'crime',
  'crimes',
  'murder',
  'murders',
  'robbery',
  'robberies',
  'theft',
  'heist',
  'heists',
  'disaster',
  'disasters',
  'accident',
  'accidents',
  'failure',
  'failures',
  'shipwreck',
  'shipwrecks',
  'plague',
  'plagues',
  'pandemic',
  'pandemics',
  'epidemic',
  'epidemics',
  'outbreak',
  'outbreaks',
  'misconception',
  'misconceptions',
  'anomaly',
  'anomalies',
  'phenomenon',
  'phenomena',
  'lost city',
  'lost cities',
  'ancient technology',
  'meme',
  'memes',
  'troll',
  'trolling',
  'reliquary',
  'relic',
  'relics',
  'artifact',
  'artifacts',
  'treasure',
  'treasures',
]);

/** Overview / index / namespace title shapes that are too broad for a single story deck. */
const BROAD_TOPIC_PATTERNS: ReadonlyArray<{ pattern: RegExp; label: string }> = [
  {
    pattern:
      /^(?:history|outline|glossary|index|bibliography|timeline|chronology|overview|summary|introduction|lists?|types?|examples?|categories?|compendium|encyclopedia)\s+of\b/i,
    label: 'overview_of_pattern',
  },
  {
    pattern: /^(?:portal|category|template|help|wikipedia|file|special|talk):/i,
    label: 'non_article_namespace',
  },
  {
    pattern: /\((?:disambiguation|overview)\)\s*$/i,
    label: 'disambiguation_or_overview',
  },
  {
    pattern: /\bdisambiguation$/i,
    label: 'disambiguation',
  },
  {
    pattern:
      /^(?:ancient|modern|medieval|early|world|human|natural|social|political|military|economic|cultural|art|music|science|scientific|technological)\s+(?:history|science|art|music|literature|philosophy|religion|culture|society|technology)$/i,
    label: 'broad_discipline_phrase',
  },
];

/**
 * Evaluates whether a topic title is too generic/broad to appear in the feed.
 * Specific stories that merely reference a broad word in a disambiguator
 * (e.g. "Sarah Wilson (impostor)", "Polybius (urban legend)") or as part of a
 * specific proper name ("The Great Impostor", "North Pond Hermit") pass.
 */
export function evaluateGenericTopic(
  title: string,
  options: GenericTopicFilterOptions = {}
): GenericTopicVerdict {
  const raw = normalizeRawTitle(title);
  if (!raw) return { excluded: false };

  const base = normalizeGenericTopicTitle(title);

  // Explicit allowlist wins over every rule (raw or normalized base match).
  if (options.allowedTitles?.length) {
    for (const entry of options.allowedTitles) {
      const allowedRaw = normalizeRawTitle(entry);
      const allowedBase = normalizeGenericTopicTitle(entry);
      if (allowedRaw && (raw === allowedRaw || base === allowedBase)) {
        return { excluded: false };
      }
    }
  }

  // Operator-configured custom blocked titles (exact match on raw or base).
  if (options.blockedTitles?.length) {
    for (const entry of options.blockedTitles) {
      const blockedRaw = normalizeRawTitle(entry);
      const blockedBase = normalizeGenericTopicTitle(entry);
      if (blockedRaw && (raw === blockedRaw || base === blockedBase)) {
        return { excluded: true, reason: 'blocked_term', rule: blockedRaw };
      }
    }
  }

  // Overview / index / disambiguation patterns check the raw title (so
  // "(disambiguation)" is caught before parenthetical stripping).
  for (const { pattern, label } of BROAD_TOPIC_PATTERNS) {
    if (pattern.test(raw)) {
      return { excluded: true, reason: 'broad_pattern', rule: label };
    }
  }

  // Built-in generic/broad term blocklist.
  if (base && DEFAULT_BROAD_TOPIC_TERMS.has(base)) {
    return { excluded: true, reason: 'blocked_term', rule: base };
  }

  // Category-head articles derived from DISCOVERY_CATEGORIES.
  if (base && CATEGORY_HEAD_TERMS.has(base)) {
    return { excluded: true, reason: 'category_head', rule: base };
  }

  return { excluded: false };
}

/** Convenience boolean wrapper around {@link evaluateGenericTopic}. */
export function isGenericTopicTitle(
  title: string,
  options: GenericTopicFilterOptions = {}
): boolean {
  return evaluateGenericTopic(title, options).excluded;
}
