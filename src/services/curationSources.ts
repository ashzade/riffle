/**
 * Curation Sources — single source of truth for the Riffle topic-selection
 * engine, driven by `docs/mixed-topics.md`.
 *
 * Two content paths:
 *   1. Discovery Categories  — MediaWiki categories grouped into 4
 *                              narrative groups (automatic feed seeds)
 *   2. Section Header Hooks    — 10-word dictionary (text extraction)
 */

// ────────────────────────────────────────────────────────────────────────────
// 1. Discovery Categories (Automatic Feed Seeds)
// ────────────────────────────────────────────────────────────────────────────

// Group + category definitions live in the shared module (Phase 0 of
// docs/v2/v2-categories.md) so the client and server can't drift.
export {
  NARRATIVE_GROUPS,
  DISCOVERY_CATEGORIES,
  NARRATIVE_GROUP_DISPLAY_LABELS,
  NARRATIVE_GROUP_META,
  SECTION_HEADER_HOOKS,
} from '../data/curationConfig.js';
export type { NarrativeGroup, NarrativeGroupMeta } from '../data/curationConfig.js';

import {
  NARRATIVE_GROUPS,
  DISCOVERY_CATEGORIES,
  NARRATIVE_GROUP_DISPLAY_LABELS,
  NARRATIVE_GROUP_META,
} from '../data/curationConfig.js';
import type { NarrativeGroup, NarrativeGroupMeta } from '../data/curationConfig.js';

/**
 * The narrative groupings from `docs/mixed-topics.md` §3.2 (1), each
 * segmented into its MediaWiki child categories (shared module).
 */
export const DISCOVERY_GROUPS: NarrativeGroupMeta[] = NARRATIVE_GROUP_META;

/**
 * Flat, ordered list of {group, category} pairs (used for hop budgets and
 * coverage checks). The rotation itself uses the two-level cursor below.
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
// 2. Section Header Hooks (Text Extractor Filtering)
// ────────────────────────────────────────────────────────────────────────────

// SECTION_HEADER_HOOKS: re-exported from the shared module
// (see imports above).

// ────────────────────────────────────────────────────────────────────────────
// Rotation cursor (two-level round-robin)
// ────────────────────────────────────────────────────────────────────────────

/**
 * Group-weighted rotation (docs/v2/v2-categories.md): the old flat cursor
 * walked {group, category} pairs evenly, so a group with more categories
 * took a larger share of the feed. Now each "load more" hop picks the next
 * GROUP in round-robin (equal feed share per group) and the next category
 * WITHIN that group — so every category still rotates before repeating, but
 * group share no longer depends on category count.
 */
let groupCursor = 0;
const categoryCursor: Partial<Record<NarrativeGroup, number>> = {};

export function nextDiscoveryTarget(): DiscoveryTarget {
  const group = NARRATIVE_GROUPS[groupCursor % NARRATIVE_GROUPS.length];
  groupCursor += 1;
  const categories = DISCOVERY_CATEGORIES[group];
  const idx = (categoryCursor[group] ?? 0) % categories.length;
  categoryCursor[group] = idx + 1;
  return {
    group,
    displayLabel: NARRATIVE_GROUP_DISPLAY_LABELS[group],
    category: categories[idx],
  };
}

/** Test-only: returns the rotation to its initial state. */
export function __resetDiscoveryRotationForTesting(): void {
  groupCursor = 0;
  for (const key of Object.keys(categoryCursor) as NarrativeGroup[]) {
    delete categoryCursor[key];
  }
}
