import {
  DISCOVERY_CATEGORIES,
  NARRATIVE_GROUPS,
  type NarrativeGroup,
} from '../src/data/curationConfig.js';

export interface SearchThemeSpec {
  query: string;
  group: NarrativeGroup;
  /** Canonical DISCOVERY_CATEGORIES entry (includes `Category:` prefix). */
  parentCategory: string;
}

export interface BackfillCandidate {
  title: string;
  group: NarrativeGroup;
  /** Canonical DISCOVERY_CATEGORIES entry (includes `Category:` prefix). */
  parentCategory: string;
  query: string;
}

/**
 * Curated query overrides for discovery categories whose raw title is either
 * too broad or returns weak/list-heavy Wikipedia search hits. Every key must
 * match a canonical entry in `DISCOVERY_CATEGORIES`.
 */
export const CATEGORY_QUERY_OVERRIDES: Record<string, string> = {
  'Category:Historical mysteries': 'historical mystery unexplained',
  'Category:Anomalies': 'historical anomaly mystery',
  'Category:Lost cities and towns': 'lost city archaeological discovery',
  'Category:Unsolved problems in history': 'unsolved historical enigma',
  'Category:Archaeological mysteries': 'lost artifact archaeology mystery',
  'Category:Ghost ships': 'ghost ship abandoned vessel',
  'Category:Phantom islands': 'phantom island historical map',
  'Category:Treasure': 'legendary lost treasure hoard',
  'Category:Undeciphered historical codes and ciphers': 'undeciphered cipher manuscript',
  'Category:Undeciphered writing systems': 'undeciphered ancient script',
  'Category:Missing aircraft': 'missing aircraft disappearance aviation',
  'Category:Ghost towns': 'abandoned ghost town history',
  'Category:Fringe science': 'fringe science disputed theory',
  'Category:Accidental discoveries': 'accidental discovery science',
  'Category:Unexplained phenomena': 'unexplained phenomenon mystery science',
  'Category:Hoaxes in science': 'scientific hoax debunked',
  'Category:Obsolete scientific theories': 'obsolete scientific theory history',
  'Category:Unidentified sounds': 'unidentified sound acoustic mystery',
  'Category:Mass psychogenic illness': 'mass psychogenic illness outbreak',
  'Category:Hermits': 'historical hermit recluse',
  'Category:People who disappeared mysteriously': 'mysterious disappearance person',
  'Category:Mass disappearances': 'mass disappearance vanished group',
  'Category:Feral children': 'feral child historical case',
  'Category:Fraudsters': 'historical fraudster con artist',
  'Category:Defectors': 'cold war defector historical',
  'Category:Fugitives': 'historical fugitive manhunt',
  'Category:Escapees': 'historic escape prison breakout',
  'Category:People who faked their own death': 'faked own death pseudocide',
  'Category:Common misconceptions': 'common misconception history myth',
  'Category:Mythological objects': 'mythological artifact legend object',
  'Category:Urban legends': 'urban legend folklore story',
  'Category:Curses': 'famous curse legend history',
  'Category:Prophecy': 'famous prophecy historical prediction',
  'Category:Superstitions': 'historical superstition belief folklore',
  'Category:Cargo cults': 'cargo cult anthropology island',
  'Category:Legendary creatures': 'legendary creature folklore myth',
  'Category:Cryptids': 'cryptid folklore sighting',
  'Category:Unsolved murders': 'unsolved historical murder mystery',
  'Category:Confidence tricks': 'confidence trick scam fraud scheme',
  'Category:Robberies': 'famous heist robbery vault',
  'Category:Art forgeries': 'art forgery masterpiece faker',
  'Category:Literary forgeries': 'literary forgery hoax manuscript',
  'Category:Impostors': 'impostor identity historical figure',
  'Category:Engineering failures': 'engineering failure structural collapse',
  'Category:Building and structure collapses': 'building collapse structural failure',
  'Category:Chemical disasters': 'industrial chemical disaster accident',
  'Category:Dam failures': 'dam failure flood disaster',
  'Category:Maritime disasters': 'maritime disaster shipwreck sinking',
  'Category:Ancient Greek technology': 'ancient Greek technology invention',
  'Category:Ancient Egyptian technology': 'ancient Egyptian technology engineering',
  'Category:Traditional knowledge': 'traditional knowledge indigenous engineering',
  'Category:Solar phenomena': 'solar phenomenon flare storm astronomy',
  'Category:Comets': 'famous comet historical astronomy',
  'Category:Meteorites': 'meteorite impact crater fall',
  'Category:Impact events': 'impact event crater asteroid earth',
  'Category:Internet culture': 'internet culture phenomenon history',
  'Category:Internet memes': 'internet meme viral phenomenon',
  'Category:Internet hoaxes': 'internet hoax viral story',
  'Category:Alternate reality games': 'alternate reality game mystery',
};

/** Derives a reasonable Wikipedia search query from a canonical category name. */
export function buildSearchQueryFromCategory(category: string): string {
  const override = CATEGORY_QUERY_OVERRIDES[category];
  if (override) return override;
  return category.replace(/^Category:/i, '').trim().toLowerCase();
}

/**
 * Builds the full canonical search plan covering every narrative group and
 * every discovery category in `DISCOVERY_CATEGORIES`, ensuring every pulled
 * candidate receives an exact canonical `Category:...` parentCategory.
 */
export function buildCategorySearchPlan(
  groups: readonly NarrativeGroup[] = NARRATIVE_GROUPS,
  categoriesByGroup: Record<NarrativeGroup, string[]> = DISCOVERY_CATEGORIES
): SearchThemeSpec[] {
  const plan: SearchThemeSpec[] = [];
  for (const group of groups) {
    const categories = categoriesByGroup[group] || [];
    for (const parentCategory of categories) {
      plan.push({
        query: buildSearchQueryFromCategory(parentCategory),
        group,
        parentCategory,
      });
    }
  }
  return plan;
}

/**
 * Water-filling target allocation across narrative groups: groups that
 * currently have fewer active archive topics get priority budget until they
 * catch up, then remaining slots split evenly.
 */
export function computeGroupTargets(params: {
  totalLimit: number;
  existingCounts: Partial<Record<NarrativeGroup, number>>;
  groups?: readonly NarrativeGroup[];
  focusGroup?: NarrativeGroup;
}): Record<NarrativeGroup, number> {
  const groups = params.groups ?? NARRATIVE_GROUPS;
  const targets = {} as Record<NarrativeGroup, number>;
  for (const g of groups) targets[g] = 0;

  const limit = Math.max(0, Math.floor(params.totalLimit));
  if (limit === 0) return targets;

  if (params.focusGroup && groups.includes(params.focusGroup)) {
    targets[params.focusGroup] = limit;
    return targets;
  }

  if (groups.length === 0) return targets;

  for (let i = 0; i < limit; i++) {
    let pick = groups[0];
    let pickDepth = (params.existingCounts[pick] ?? 0) + targets[pick];
    for (let j = 1; j < groups.length; j++) {
      const g = groups[j];
      const depth = (params.existingCounts[g] ?? 0) + targets[g];
      if (depth < pickDepth) {
        pick = g;
        pickDepth = depth;
      }
    }
    targets[pick] += 1;
  }

  return targets;
}

/**
 * Round-robin interleaves candidates across groups (prioritizing groups with
 * larger remaining targets first) so bounded runs and mid-run rate limits
 * leave the archive balanced instead of filling one group before the rest.
 */
export function interleaveCandidatesByGroup(
  candidates: BackfillCandidate[],
  targets: Partial<Record<NarrativeGroup, number>>,
  groups: readonly NarrativeGroup[] = NARRATIVE_GROUPS
): BackfillCandidate[] {
  const buckets = new Map<NarrativeGroup, BackfillCandidate[]>();
  for (const g of groups) buckets.set(g, []);
  for (const c of candidates) {
    const list = buckets.get(c.group);
    if (list) list.push(c);
    else buckets.set(c.group, [c]);
  }

  // Order groups by descending target need so under-represented groups go first.
  const orderedGroups = [...buckets.keys()].sort(
    (a, b) => (targets[b] ?? 0) - (targets[a] ?? 0)
  );

  const out: BackfillCandidate[] = [];
  const cursors = new Map<NarrativeGroup, number>();
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const g of orderedGroups) {
      const list = buckets.get(g) || [];
      const idx = cursors.get(g) ?? 0;
      if (idx < list.length) {
        out.push(list[idx]);
        cursors.set(g, idx + 1);
        progressed = true;
      }
    }
  }
  return out;
}

/** Parses a CLI `--flag value` pair safely as a non-negative integer. */
export function parseIntFlag(
  argv: readonly string[],
  flag: string,
  fallback: number,
  min = 0
): number {
  const idx = argv.indexOf(flag);
  if (idx < 0 || idx + 1 >= argv.length) return fallback;
  const n = Number(argv[idx + 1]);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.floor(n));
}

/**
 * Picks the canonical parentCategory for a candidate fetched from a group,
 * falling back to the group's first canonical discovery category if needed.
 */
export function resolveCanonicalParentCategory(
  group: NarrativeGroup,
  candidateCategory?: string
): string {
  const allowed = DISCOVERY_CATEGORIES[group] || [];
  if (candidateCategory && allowed.includes(candidateCategory)) {
    return candidateCategory;
  }
  return allowed[0] ?? `Category:${group}`;
}
