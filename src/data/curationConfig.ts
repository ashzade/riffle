/**
 * Curation configuration — SINGLE SOURCE OF TRUTH.
 *
 * Owns: narrative groups, their display labels, the discovery (MediaWiki)
 * categories per group, and the section-header hook dictionary.
 *
 * Phase 0 of docs/v2/v2-categories.md: the client (`src/services/
 * curationSources.ts`) and the server (`server/contentPool.ts`) previously
 * each carried their own copy of the group/category lists and had drifted
 * (the client listed `Category:Lists of unusual deaths`, the server did
 * not). Both now derive from this module so they can't drift again.
 *
 * MediaWiki category names must start with `Category:`.
 */

export const NARRATIVE_GROUPS = [
  'HISTORICAL_MYSTERY',
  'SCIENTIFIC_PHENOMENON',
  'BIOGRAPHICAL_INTRIGUE',
  'CULTURAL_LORE',
  'CRIME_AND_DECEPTION',
  'DISASTERS_AND_FAILURES',
] as const;

export type NarrativeGroup = (typeof NARRATIVE_GROUPS)[number];

export interface NarrativeGroupMeta {
  label: NarrativeGroup;
  displayLabel: string;
  categories: string[];
}

/**
 * Display labels per group (client-facing feed tags / share labels).
 */
export const NARRATIVE_GROUP_DISPLAY_LABELS: Record<NarrativeGroup, string> = {
  HISTORICAL_MYSTERY: 'Historical Anomalies & Mysteries',
  SCIENTIFIC_PHENOMENON: 'Scientific Phenomena & Oddities',
  BIOGRAPHICAL_INTRIGUE: 'Biographical Intrigue & High Drama',
  CULTURAL_LORE: 'Cultural Myths, Hoaxes & Lore',
  CRIME_AND_DECEPTION: 'Crimes, Cons & Cover-ups',
  DISASTERS_AND_FAILURES: 'Disasters & Near-Misses',
};

/**
 * MediaWiki child categories per narrative group. Every category is
 * reachable through exactly one group (enforced by
 * tests/curationConfig.test.ts).
 *
 * Every name was verified against the live en.wikipedia API (2026-11):
 * each category exists and has page members.
 *
 * Editorial decisions per docs/v2/v2-categories.md:
 * - `Category:Cryptids` moved to CULTURAL_LORE (folklore/sightings, not
 *   science) and absorbed into the Legendary creatures theme.
 * - `Category:Lists of unusual deaths` deliberately excluded — its members
 *   are list articles, not narratives (weak cards).
 * - "Conspiracy theories" deliberately excluded — contentious, risks
 *   surfacing misinformation.
 * - No Wikipedia category exists for: "unexplained radio signals" (its
 *   articles live under `Category:Unexplained phenomena`), "failed
 *   predictions" (covered by `Category:Prophecy`), "last known survivors"
 *   (only weak list/subcategory content).
 * - "Con artists" has no biographical category — `Category:Fraudsters` is the
 *   closest fit.
 *
 * New groups (docs/v2/v2-categories.md "New groups worth considering"),
 * verified against the live API (2026-11):
 * - CRIME_AND_DECEPTION absorbs `Impostors` (from BIOGRAPHICAL_INTRIGUE) and
 *   the literary-forgery category, per the doc's suggestion. NOTE: the old
 *   `Category:Literary hoaxes` entry was a dead end — the page exists with
 *   ZERO members; the canonical category is `Category:Literary forgeries`
 *   (30 members), which replaces it.
 * - DISASTERS_AND_FAILURES sticks to historical/engineering categories.
 *   Aviation-collision categories were deliberately skipped: they surface
 *   recent real victims, and the pipeline has no recency/sensitivity filter
 *   yet (docs/v2/v2-categories.md "Things to watch").
 * - `Category:Industrial disasters` exists but has no members of its own
 *   (content lives under year-specific subcategories) — skipped in favor of
 *   `Chemical disasters`.
 *
 * Trend additions (2026-12-15 — specs/adr/ADR-0009-discovery-category-additions.md,
 * evidence: docs/hermes/2026-12-15/01-discovery-trend-research.md): added
 * `Category:Mass disappearances` (BIOGRAPHICAL_INTRIGUE),
 * `Category:Confidence tricks` (CRIME_AND_DECEPTION), and
 * `Category:Maritime disasters` (DISASTERS_AND_FAILURES) per December 2026
 * trend research (con-artist/scam, mass-disappearance, and maritime-disaster
 * themes). Skipped: `Category:Forensic genetics` (recent-victim sensitivity
 * until the recency filter lands) and `Category:Unidentified flying objects`
 * (conspiracy-theory members conflict with the exclusion above).
 */
export const DISCOVERY_CATEGORIES: Record<NarrativeGroup, string[]> = {
  HISTORICAL_MYSTERY: [
    'Category:Historical mysteries',
    'Category:Anomalies',
    'Category:Lost cities and towns',
    'Category:Unsolved problems in history',
    'Category:Archaeological mysteries',
    'Category:Ghost ships',
    'Category:Phantom islands',
    'Category:Treasure',
    'Category:Undeciphered historical codes and ciphers',
    'Category:Undeciphered writing systems',
    'Category:Missing aircraft',
    'Category:Ghost towns',
  ],
  SCIENTIFIC_PHENOMENON: [
    'Category:Fringe science',
    'Category:Accidental discoveries',
    'Category:Unexplained phenomena',
    'Category:Hoaxes in science',
    'Category:Obsolete scientific theories',
    'Category:Unidentified sounds',
    'Category:Mass psychogenic illness',
  ],
  BIOGRAPHICAL_INTRIGUE: [
    'Category:Hermits',
    'Category:People who disappeared mysteriously',
    'Category:Mass disappearances',
    'Category:Feral children',
    'Category:Fraudsters',
    'Category:Defectors',
    'Category:Fugitives',
    'Category:Escapees',
    'Category:People who faked their own death',
  ],
  CULTURAL_LORE: [
    'Category:Common misconceptions',
    'Category:Mythological objects',
    'Category:Urban legends',
    'Category:Curses',
    'Category:Prophecy',
    'Category:Superstitions',
    'Category:Cargo cults',
    'Category:Legendary creatures',
    'Category:Cryptids',
  ],
  CRIME_AND_DECEPTION: [
    'Category:Unsolved murders',
    'Category:Confidence tricks',
    'Category:Robberies',
    'Category:Art forgeries',
    'Category:Literary forgeries',
    'Category:Impostors',
  ],
  DISASTERS_AND_FAILURES: [
    'Category:Engineering failures',
    'Category:Building and structure collapses',
    'Category:Chemical disasters',
    'Category:Dam failures',
    'Category:Maritime disasters',
  ],
};

/**
 * Group metadata in canonical group order (derives label + displayLabel
 * + categories from the records above so they can't disagree).
 */
export const NARRATIVE_GROUP_META: NarrativeGroupMeta[] = NARRATIVE_GROUPS.map(
  (label) => ({
    label,
    displayLabel: NARRATIVE_GROUP_DISPLAY_LABELS[label],
    categories: DISCOVERY_CATEGORIES[label],
  })
);

/**
 * Case-insensitive section-header dictionary used to prioritise fact
 * extraction (docs/mixed-topics.md §3.2 (3)). Order matters: higher-
 * priority keywords appear first.
 *
 * Previously duplicated in `src/services/curationSources.ts` and
 * `server/contentPool.ts`; both now re-export this list.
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
