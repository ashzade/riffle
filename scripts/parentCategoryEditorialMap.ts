/**
 * Owner-approved editorial mapping table — e12s02 Phase B (ADR-0013, decision D12).
 *
 * PURE module: no I/O, no DB, no fs. The literal allowlist the owner approved
 * on 2026-12-17 (kanban card t_c2a1ed0c) — 25 (group, parent) pairs across
 * decisions M1–M9 (265 cards at the 2026-12-17 measurement). This table is
 * the ONLY sanctioned source of editorial parentCategory writes:
 * scripts/parentCategoryEditorialBackfill.ts is the single write path, and
 * tests/parentCategoryEditorialMap.test.ts pins table integrity (exactly 25
 * entries, M1–M9 all present, no duplicate (group, parent) keys, no dead
 * entries) and the taxonomy guard (every target canonical within its entry's
 * group).
 *
 * Matching is exact and case-sensitive on BOTH group and parent — no fuzzy
 * matching, no prefix heuristics, no cross-group remapping. A card whose
 * (group, parent) does not exactly match an entry stays an editorial skip.
 */
import { DISCOVERY_CATEGORIES, type NarrativeGroup } from '../src/data/curationConfig.ts';
import { isNarrativeGroup, type ParentClassificationInput } from './parentCategoryClassify.ts';

export interface ApprovedEditorialMapping {
  /** Owner decision id (M1–M9) from the approved 2026-12-17 table. */
  decision: string;
  /** The card's narrative group — exact, case-sensitive. */
  group: NarrativeGroup;
  /** The card's current `metadata.parentCategory` — exact, case-sensitive. */
  parent: string;
  /** Canonical target within the entry's own group taxonomy. */
  target: string;
}

/**
 * The approved M1–M9 allowlist — EXACTLY the 25 entries the owner approved
 * (card t_c2a1ed0c, 2026-12-17), nothing else. Frozen: this module is a pure
 * constant; the backfill script must never mutate it at runtime.
 */
export const APPROVED_EDITORIAL_MAPPINGS: readonly ApprovedEditorialMapping[] = Object.freeze([
  { decision: 'M1', group: 'SCIENTIFIC_PHENOMENON', parent: 'Category:Pseudoscience', target: 'Category:Fringe science' },
  { decision: 'M2', group: 'SCIENTIFIC_PHENOMENON', parent: 'Category:Fringe physics', target: 'Category:Fringe science' },
  { decision: 'M2', group: 'SCIENTIFIC_PHENOMENON', parent: 'Category:Quantum mind', target: 'Category:Fringe science' },
  { decision: 'M2', group: 'SCIENTIFIC_PHENOMENON', parent: 'Category:Fringe science journals', target: 'Category:Fringe science' },
  { decision: 'M3', group: 'SCIENTIFIC_PHENOMENON', parent: 'Category:Obsolete biology theories', target: 'Category:Obsolete scientific theories' },
  { decision: 'M3', group: 'SCIENTIFIC_PHENOMENON', parent: 'Category:Disproved conjectures', target: 'Category:Obsolete scientific theories' },
  { decision: 'M3', group: 'SCIENTIFIC_PHENOMENON', parent: 'Category:Obsolete theories in chemistry', target: 'Category:Obsolete scientific theories' },
  { decision: 'M4', group: 'SCIENTIFIC_PHENOMENON', parent: 'Category:Archaeological forgery', target: 'Category:Hoaxes in science' },
  { decision: 'M4', group: 'SCIENTIFIC_PHENOMENON', parent: 'Category:Fossil forgeries', target: 'Category:Hoaxes in science' },
  { decision: 'M5', group: 'INTERNET_FOLKLORE', parent: 'Category:Promotional alternate reality games', target: 'Category:Alternate reality games' },
  { decision: 'M5', group: 'INTERNET_FOLKLORE', parent: 'Category:Tie-in alternate reality games', target: 'Category:Alternate reality games' },
  { decision: 'M6', group: 'BIOGRAPHICAL_INTRIGUE', parent: 'Category:Christian hermits', target: 'Category:Hermits' },
  { decision: 'M6', group: 'BIOGRAPHICAL_INTRIGUE', parent: 'Category:Women hermits', target: 'Category:Hermits' },
  { decision: 'M7', group: 'HISTORICAL_MYSTERY', parent: 'Category:Linear A', target: 'Category:Undeciphered writing systems' },
  { decision: 'M7', group: 'HISTORICAL_MYSTERY', parent: 'Category:Inscriptions in undeciphered writing systems', target: 'Category:Undeciphered writing systems' },
  { decision: 'M7', group: 'HISTORICAL_MYSTERY', parent: 'Category:Malaysia Airlines Flight 370', target: 'Category:Missing aircraft' },
  { decision: 'M7', group: 'HISTORICAL_MYSTERY', parent: 'Category:Phantom islands of the Atlantic Ocean', target: 'Category:Phantom islands' },
  { decision: 'M7', group: 'HISTORICAL_MYSTERY', parent: 'Category:Phantom subantarctic islands', target: 'Category:Phantom islands' },
  { decision: 'M7', group: 'HISTORICAL_MYSTERY', parent: 'Category:Environmental disaster ghost towns', target: 'Category:Ghost towns' },
  { decision: 'M7', group: 'HISTORICAL_MYSTERY', parent: 'Category:Fictional ghost towns', target: 'Category:Ghost towns' },
  { decision: 'M7', group: 'HISTORICAL_MYSTERY', parent: 'Category:Legendary ghost ships', target: 'Category:Ghost ships' },
  { decision: 'M7', group: 'HISTORICAL_MYSTERY', parent: 'Category:Mary Celeste', target: 'Category:Ghost ships' },
  { decision: 'M7', group: 'HISTORICAL_MYSTERY', parent: 'Category:Treasure hunting', target: 'Category:Treasure' },
  { decision: 'M8', group: 'CRIME_AND_DECEPTION', parent: 'Category:Confidence tricksters', target: 'Category:Confidence tricks' },
  { decision: 'M9', group: 'CULTURAL_LORE', parent: 'Category:Curse tablets', target: 'Category:Curses' },
]);

/**
 * What the backfill would write for this pair. `null` = no approved mapping —
 * the card stays an editorial skip. The ONLY conditions for a plan:
 *  1. exact, case-sensitive match of group AND parent against an entry, and
 *  2. the entry's target is canonical in the entry's own group taxonomy
 *     (DISCOVERY_CATEGORIES) — a dead entry can never write.
 */
export interface EditorialMappingPlan {
  action: 'map';
  /** New `metadata.parentCategory` value — the entry's target. */
  value: string;
  /** The owner decision (M1–M9) that sanctioned this mapping. */
  decision: string;
}

export function planEditorialMapping(input: ParentClassificationInput): EditorialMappingPlan | null {
  const { group, parent } = input;
  if (typeof parent !== 'string' || !isNarrativeGroup(group)) return null;
  const entry = APPROVED_EDITORIAL_MAPPINGS.find((m) => m.group === group && m.parent === parent);
  if (entry === undefined) return null;
  if (!DISCOVERY_CATEGORIES[entry.group].includes(entry.target)) return null;
  return { action: 'map', value: entry.target, decision: entry.decision };
}
