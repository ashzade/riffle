/**
 * Curation configuration — SINGLE SOURCE OF TRUTH.
 *
 * Owns: narrative groups, their display labels, the discovery (MediaWiki)
 * categories per group, the per-group harvest exclusion patterns, and the
 * section-header hook dictionary.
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
  'LOST_INGENUITY',
  'CELESTIAL_ODDITIES',
  'INTERNET_FOLKLORE',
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
  LOST_INGENUITY: 'Lost Knowledge & Ancient Ingenuity',
  CELESTIAL_ODDITIES: 'Cosmic Oddities',
  INTERNET_FOLKLORE: 'Internet Folklore',
};

/**
 * Short display labels for the topic picker cards (ADR-0013 D6 — the picker
 * uses short labels, not enum names; feed card category chips keep the long
 * `NARRATIVE_GROUP_DISPLAY_LABELS` above). Values extracted verbatim from the
 * approved mockups (docs/assets/onboarding/onboarding-desktop.png + the
 * mobile/card-states cross-check). Counts are runtime-derived (plan §2.6) and
 * deliberately NOT in this map; e12s04 renders them.
 */
export const TOPIC_PICKER_SHORT_LABELS: Record<NarrativeGroup, string> = {
  HISTORICAL_MYSTERY: 'Historical Mysteries',
  SCIENTIFIC_PHENOMENON: 'Science Oddities',
  BIOGRAPHICAL_INTRIGUE: 'Biographical Intrigue',
  CULTURAL_LORE: 'Myths & Lore',
  CRIME_AND_DECEPTION: 'Crimes & Cons',
  DISASTERS_AND_FAILURES: 'Disasters & Failures',
  LOST_INGENUITY: 'Lost Ingenuity',
  CELESTIAL_ODDITIES: 'Cosmic Oddities',
  INTERNET_FOLKLORE: 'Internet Folklore',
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
 *
 * New narrative groups (2026-12-15 — specs/adr/ADR-0010-new-narrative-groups.md,
 * evidence: docs/hermes/2026-12-15/02-new-group-proposals.md): added
 * LOST_INGENUITY, CELESTIAL_ODDITIES, and INTERNET_FOLKLORE per the owner
 * ruling (six → nine groups; 48 → 58 categories). INTERNET_FOLKLORE carries
 * the harvest exclusion patterns below, per the ruling's sensitivity
 * requirement. ADR-0012 adds `Category:Alternate reality games` as the
 * group's 4th; living-person ARG creators remain blocked by the existing
 * eligibility gate (specs/adr/ADR-0012-alternate-reality-games.md).
 * Skipped: `Category:Unidentified flying objects` (same conspiracy-theory
 * conflict recorded above).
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
  LOST_INGENUITY: [
    'Category:Ancient Greek technology',
    'Category:Ancient Egyptian technology',
    'Category:Traditional knowledge',
  ],
  CELESTIAL_ODDITIES: [
    'Category:Solar phenomena',
    'Category:Comets',
    'Category:Meteorites',
    'Category:Impact events',
  ],
  INTERNET_FOLKLORE: [
    'Category:Internet culture',
    'Category:Internet memes',
    'Category:Internet hoaxes',
    'Category:Alternate reality games',
  ],
};

/**
 * Per-group harvest exclusion patterns (ADR-0010 sensitivity rules —
 * "maintain content sensitivity rules for this category"). The harvest loop
 * (`server/contentPool.ts` refreshContentPool) skips candidate titles
 * matching any pattern for the group being harvested. Group-scoped and
 * data-driven — not a platform-wide filter: the generic recency/sensitivity
 * filter remains ADR-0009 gap #2, a separate story.
 *
 * INTERNET_FOLKLORE coverage (titles/samples verified in the group's
 * categories): addiction / mental-health discourse ("Internet addiction
 * camp", "Internet addiction disorder"), sexual content ("69 (sex position)"
 * misfiled under Internet memes), and list pages — the harvest loop's
 * existing "List of" prefix gate plus this /list of/i backstop ("List of
 * viral videos", "List of internet challenges", "List of viral music
 * videos").
 */
export const GROUP_EXCLUSION_PATTERNS: Partial<Record<NarrativeGroup, RegExp[]>> = {
  INTERNET_FOLKLORE: [
    /addiction/i,
    /disorder/i,
    /sex position/i,
    /list of/i,
  ],
};

/** True when `title` matches an exclusion pattern for `group` (harvest skip). */
export function isTitleExcludedForGroup(group: NarrativeGroup, title: string): boolean {
  return (GROUP_EXCLUSION_PATTERNS[group] ?? []).some((pattern) => pattern.test(title));
}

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
