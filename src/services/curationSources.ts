/**
 * Curation Sources — single source of truth for the SmartScroll topic-selection
 * engine, driven by `docs/mixed-topics.md`.
 *
 * Three content paths:
 *   1. Discovery Categories  — 16 MediaWiki categories in 4 narrative groups
 *                              (automatic feed seeds)
 *   2. Semantic Target Classes — 4 Wikidata entity types (themed-feed gating)
 *   3. Section Header Hooks    — 10-word dictionary (text extraction)
 */

// ────────────────────────────────────────────────────────────────────────────
// 1. Discovery Categories (Automatic Feed Seeds)
// ────────────────────────────────────────────────────────────────────────────

export const NARRATIVE_GROUPS = [
  'HISTORICAL_MYSTERY',
  'SCIENTIFIC_PHENOMENON',
  'BIOGRAPHICAL_INTRIGUE',
  'CULTURAL_LORE',
] as const;

export type NarrativeGroup = (typeof NARRATIVE_GROUPS)[number];

export interface NarrativeGroupMeta {
  label: NarrativeGroup;
  displayLabel: string;
  categories: string[];
}

/**
 * The four narrative groupings from `docs/mixed-topics.md` §3.2 (1),
 * each segmented into its MediaWiki child categories.
 */
export const DISCOVERY_GROUPS: NarrativeGroupMeta[] = [
  {
    label: 'HISTORICAL_MYSTERY',
    displayLabel: 'Historical Anomalies & Mysteries',
    categories: [
      'Category:Historical mysteries',
      'Category:Anomalies',
      'Category:Lost cities and towns',
      'Category:Unsolved problems in history',
      'Category:Archaeological mysteries',
    ],
  },
  {
    label: 'SCIENTIFIC_PHENOMENON',
    displayLabel: 'Scientific Phenomena & Oddities',
    categories: [
      'Category:Fringe science',
      'Category:Accidental discoveries',
      'Category:Unexplained phenomena',
      'Category:Cryptids',
    ],
  },
  {
    label: 'BIOGRAPHICAL_INTRIGUE',
    displayLabel: 'Biographical Intrigue & High Drama',
    categories: [
      'Category:Lists of unusual deaths',
      'Category:Impostors',
      'Category:Hermits',
      'Category:People who disappeared mysteriously',
    ],
  },
  {
    label: 'CULTURAL_LORE',
    displayLabel: 'Cultural Myths, Hoaxes & Lore',
    categories: [
      'Category:Common misconceptions',
      'Category:Mythological objects',
      'Category:Literary hoaxes',
      'Category:Urban legends',
    ],
  },
];

/**
 * Flat, ordered list of {group, category} pairs. The rotation cursor walks
 * this list so consecutive "load more" batches draw from a *different*
 * category and, by extension, a different narrative type.
 */
export interface DiscoveryTarget {
  group: NarrativeGroup;
  displayLabel: string;
  category: string;
}

export const DISCOVERY_TARGETS: DiscoveryTarget[] = DISCOVERY_GROUPS.flatMap(
  (g) => g.categories.map((category) => ({
    group: g.label,
    displayLabel: g.displayLabel,
    category,
  }))
);

// ────────────────────────────────────────────────────────────────────────────
// 2. Semantic Target Classes (Theme Feed Constraints)
// ────────────────────────────────────────────────────────────────────────────

export interface SemanticTargetClass {
  wdId: string;
  label: string;
}

/**
 * Wikidata structural identifiers from `docs/mixed-topics.md` §3.2 (2).
 * Used to gate themed feeds to tangible subjects rather than high-level
 * academic theory.
 */
export const SEMANTIC_TARGET_CLASSES: SemanticTargetClass[] = [
  { wdId: 'Q220659', label: 'Archaeological artifact' },
  { wdId: 'Q11654', label: 'Historical monument' },
  { wdId: 'Q5', label: 'Human (biographical entity)' },
  { wdId: 'Q11446', label: 'Cultural artifact' },
];

// ────────────────────────────────────────────────────────────────────────────
// 3. Section Header Hooks (Text Extractor Filtering)
// ────────────────────────────────────────────────────────────────────────────

/**
 * Case-insensitive header dictionary from `docs/mixed-topics.md` §3.2 (3).
 * When evaluating an article's section tree, headers matching any of these
 * words are prioritised for fact extraction.
 *
 * Order matters: higher-priority keywords appear first so the extraction
 * prefers, e.g., a "Controversy" section over a generic "Origin" one.
 */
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
] as const;

// ────────────────────────────────────────────────────────────────────────────
// Rotation cursor
// ────────────────────────────────────────────────────────────────────────────

/**
 * Module-level round-robin pointer into DISCOVERY_TARGETS. Each "load more"
 * batch advances it by one so the feed rotates through all 16 categories
 * (and their four narrative groups) before repeating.
 */
let discoveryCursor = 0;

export function nextDiscoveryTarget(): DiscoveryTarget {
  const target = DISCOVERY_TARGETS[discoveryCursor % DISCOVERY_TARGETS.length];
  discoveryCursor += 1;
  return target;
}

export function resetDiscoveryCursor(): void {
  discoveryCursor = 0;
}
