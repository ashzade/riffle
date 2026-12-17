/**
 * parentCategory classification — e12s02 Phase A (ADR-0013, decision D12).
 *
 * PURE module: no I/O, no DB, no fs. ONE implementation shared by
 * scripts/parentCategoryAudit.ts (measurement), scripts/parentCategoryRepair.ts
 * (mechanical repair), and tests/parentCategoryClassify.test.ts.
 *
 * The ONLY source of canonical names is DISCOVERY_CATEGORIES in
 * src/data/curationConfig.ts (9 groups, 59 categories).
 *
 * Classification order is part of the contract (e12s02 Phase A brief):
 *
 *  1. canonical           parent ∈ DISCOVERY_CATEGORIES[group] → no action.
 *  2. unrefined           parent is a bare NarrativeGroup enum name, or
 *                         null/empty → already group-level; no action.
 *                         NOT junk — do not count as editorial.
 *  3. source-marker       parent ∈ SOURCE_MARKER_PARENTS → mechanical repair
 *                         (repair class b: bare group name).
 *  4. prefix-fixable      `Category:<parent>` ∈ DISCOVERY_CATEGORIES[group] →
 *                         mechanical repair (repair class a: re-prefix).
 *  5. editorial-candidate everything else → SKIP; the editorial mapping table
 *                         needs owner approval before any backfill (D12).
 *
 * Matching is exact and case-sensitive: MediaWiki category names and group
 * enum names are canonical as written in curationConfig.ts. A lowercase
 * `category:` prefix or a mis-cased name is not canonical and falls through
 * to editorial-candidate (conservative: never repaired blindly).
 */

import {
  DISCOVERY_CATEGORIES,
  NARRATIVE_GROUPS,
  type NarrativeGroup,
} from '../src/data/curationConfig.ts';

/**
 * Source markers observed in the 2026-12-16 serving-set measurement
 * (docs/hermes/2026-12-16/01-serving-set-measurement.md, Fix class table).
 * Harvest/pre-narrated source labels that leaked into metadata.parentCategory
 * — e.g. preNarrated.ts stamps the source label ('Wikipedia DYK') and
 * archiveStore's DEFAULT_SOURCE label ('Wiki'). Hardcoded allowlist per the
 * e12s02 brief; anything not listed here is editorial, never repaired.
 */
export const SOURCE_MARKER_PARENTS: readonly string[] = [
  'Wikipedia DYK',
  'Wiki',
  'Historical Archive',
  'Notable Historical Figures',
  'Historical Economics',
  'Global Exploration',
  'Ancient Engineering',
  'Extreme Earth',
  'Cosmic Anomalies',
  'Historical Enigmas',
];

export type ParentClass =
  | 'canonical'
  | 'unrefined'
  | 'source-marker'
  | 'prefix-fixable'
  | 'editorial-candidate';

const GROUP_NAMES: ReadonlySet<string> = new Set<string>(NARRATIVE_GROUPS);
const SOURCE_MARKERS: ReadonlySet<string> = new Set<string>(SOURCE_MARKER_PARENTS);

/** True when `value` is exactly one of the nine NarrativeGroup enum names. */
export function isNarrativeGroup(value: unknown): value is NarrativeGroup {
  return typeof value === 'string' && GROUP_NAMES.has(value);
}

export interface ParentClassificationInput {
  /**
   * The card's narrative group (`metadata.narrativeGroup`, or the archive
   * row's `category`). May be missing or an unknown string — classification
   * stays total (no throw).
   */
  group: string | null | undefined;
  /**
   * Effective parent: `metadata.parentCategory ?? tags[1] ?? tags[0]` — the
   * same fallback archiveStubCard() uses. May be null/empty (unrefined).
   */
  parent: string | null | undefined;
}

/** Classify one (group, parent) pair. The header comment owns the rule order. */
export function classifyParent(input: ParentClassificationInput): ParentClass {
  const { group, parent } = input;
  // Rule 2 (null/empty half): no parent at all → already group-level.
  if (typeof parent !== 'string' || parent.trim() === '') return 'unrefined';
  const categories = isNarrativeGroup(group) ? DISCOVERY_CATEGORIES[group] : undefined;
  // Rule 1: canonical — exact match in the card's OWN group taxonomy.
  if (categories !== undefined && categories.includes(parent)) return 'canonical';
  // Rule 2 (bare group name half): a bare NarrativeGroup enum name.
  if (isNarrativeGroup(parent)) return 'unrefined';
  // Rule 3: source marker.
  if (SOURCE_MARKERS.has(parent)) return 'source-marker';
  // Rule 4: prefix-fixable — re-adding `Category:` lands in the same group.
  if (categories !== undefined && categories.includes(`Category:${parent}`)) {
    return 'prefix-fixable';
  }
  // Rule 5: everything else — owner-approval gate.
  return 'editorial-candidate';
}

/**
 * What (if anything) the mechanical repair would write for this pair.
 * `null` = no action (canonical or unrefined). Mirrors the repair script's
 * classes:
 *  - reprefix  (class a): `Category:<name>` re-added,
 *  - set-group (class b): bare group name replaces a source marker,
 *  - skip: editorial-candidate (owner approval), or a source marker whose
 *    group is missing/unknown (no bare group name to fall back to — the
 *    conservative no-write choice).
 */
export interface ParentRepairPlan {
  action: 'reprefix' | 'set-group' | 'skip';
  /** New `metadata.parentCategory` value (reprefix / set-group only). */
  value?: string;
  /** Why nothing is written (skip only). */
  reason?: string;
}

export function planParentRepair(input: ParentClassificationInput): ParentRepairPlan | null {
  const klass = classifyParent(input);
  if (klass === 'canonical' || klass === 'unrefined') return null;
  const parent = input.parent;
  if (typeof parent !== 'string') {
    // Unreachable for the rules below (they require a string parent), but
    // keeps the types honest without a non-null assertion.
    return { action: 'skip', reason: 'no parent value to repair' };
  }
  if (klass === 'prefix-fixable') {
    return { action: 'reprefix', value: `Category:${parent}` };
  }
  if (klass === 'source-marker') {
    if (!isNarrativeGroup(input.group)) {
      return {
        action: 'skip',
        reason: 'source-marker without a valid narrative group — no bare group name to repair to',
      };
    }
    return { action: 'set-group', value: input.group };
  }
  return { action: 'skip', reason: 'editorial-candidate — owner approval required (ADR-0013 D12)' };
}