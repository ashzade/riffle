/**
 * topicPickerState — PURE selection state machine for the topic picker
 * (ADR-0013 §5.10 decision C; story e12s04).
 *
 * This module owns the picker's selection lifecycle and nothing else: no
 * React, no localStorage, no network. TopicPicker.tsx renders it; App.tsx
 * persists what `buildTopicFilter` returns through the landed
 * `saveTopicFilter` API (topicPrefs.ts — consumed, never patched here).
 *
 * Semantics (plan §2.6):
 *  - A group with NO pick entry means "ALL subtopics" (mirrors the
 *    categories-absent convention in topicPrefs.ts). A pick list equal to
 *    the full DISCOVERY_CATEGORIES list is normalised to absent on save
 *    (staleness rule: a future category addition is then inherited).
 *  - Deselecting a group clears its picks (reselect = ALL again).
 *  - Zero selected groups, or every visible group selected, both build to
 *    `{ groups: [] }` (decision D8): the picker can never mint a dead-end
 *    or full-coverage filter that means "unfiltered" by accident.
 *  - `deriveTelemetryPayload` reads the BUILT filter, not the transient
 *    selection — the frozen `onDone(filter)` contract only carries the
 *    persisted record, and TOPICS_SAVED should describe what was saved.
 *    Consequence (documented): the all-selected normalisation reports
 *    0/0/0, because `{ groups: [] }` is what gets saved.
 */

import {
  NARRATIVE_GROUPS,
  DISCOVERY_CATEGORIES,
} from '../data/curationConfig';
import type { NarrativeGroup } from '../data/curationConfig';
import type { TopicFilter } from './topicPrefs';

/** The four card states of the picker grid (plan §2.6). `refining` is the
 *  active sub-state of a selected group whose refine surface is open. */
export type TopicPickerGroupState =
  | 'unselected'
  | 'selected-all'
  | 'selected-refined'
  | 'refining';

/** Transient selection held by the picker UI. */
export interface TopicPickerSelection {
  /** Selected groups, always in NARRATIVE_GROUPS catalog order. */
  selected: NarrativeGroup[];
  /** Refined picks per group. Absent (or empty) = ALL subtopics. */
  picks: Partial<Record<NarrativeGroup, string[]>>;
  /** Group whose refine surface is open, or null. */
  refiningGroup: NarrativeGroup | null;
}

export interface TopicPickerState {
  /** Groups the grid may offer: the serving catalog (decision D11 — groups
   *  with zero servable cards are hidden) or, when the catalog is null
   *  (fetch failed / empty), the full taxonomy (decision D-b fail-open). */
  visibleGroups: NarrativeGroup[];
  selection: TopicPickerSelection;
}

/** Empty selection — the state SKIP routes through (single result builder). */
export const EMPTY_SELECTION: TopicPickerSelection = {
  selected: [],
  picks: {},
  refiningGroup: null,
};

const isNarrativeGroup = (value: string): value is NarrativeGroup =>
  (NARRATIVE_GROUPS as readonly string[]).includes(value);

const isDiscoveryCategory = (
  group: NarrativeGroup,
  value: string
): boolean => DISCOVERY_CATEGORIES[group].includes(value);

/** Drop unknown group names and normalise to catalog order. */
function normalizeSelectedGroups(
  groups: readonly string[]
): NarrativeGroup[] {
  const known = groups.filter(isNarrativeGroup);
  return NARRATIVE_GROUPS.filter((group) => known.includes(group));
}

/** Normalise a persisted/initial filter into picker selection state.
 *  Unknown groups and categories are dropped (staleness rule, §2.7);
 *  a full-category pick list collapses to absent (ALL). */
export function selectionFromFilter(
  filter: TopicFilter,
  visibleGroups: readonly NarrativeGroup[] = NARRATIVE_GROUPS
): TopicPickerSelection {
  const selected = normalizeSelectedGroups(filter.groups ?? []).filter(
    (group) => visibleGroups.includes(group)
  );
  const picks: Partial<Record<NarrativeGroup, string[]>> = {};
  const categories = filter.categories ?? {};
  for (const group of selected) {
    const raw = categories[group];
    if (!Array.isArray(raw)) continue;
    const valid = [
      ...new Set(raw.filter((cat) => isDiscoveryCategory(group, cat))),
    ];
    const full = DISCOVERY_CATEGORIES[group];
    if (valid.length === 0 || valid.length === full.length) continue; // ALL
    picks[group] = full.filter((cat) => valid.includes(cat)); // catalog order
  }
  return { selected, picks, refiningGroup: null };
}

/** Resolve the grid's offer set from the serving catalog. A null or
 *  empty catalog fails open to the full taxonomy (decision D-b); unknown
 *  names in the catalog are ignored (staleness rule). */
export function resolveVisibleGroups(
  servingGroups: readonly string[] | null | undefined
): NarrativeGroup[] {
  if (!servingGroups || servingGroups.length === 0) return [...NARRATIVE_GROUPS];
  const known = servingGroups.filter(isNarrativeGroup);
  if (known.length === 0) return [...NARRATIVE_GROUPS];
  return NARRATIVE_GROUPS.filter((group) => known.includes(group));
}

/** Create the picker state for a fresh open. */
export function createTopicPickerState(
  servingGroups: readonly string[] | null | undefined,
  initialFilter: TopicFilter
): TopicPickerState {
  const visibleGroups = resolveVisibleGroups(servingGroups);
  return {
    visibleGroups,
    selection: selectionFromFilter(initialFilter, visibleGroups),
  };
}

const withSelection = (
  state: TopicPickerState,
  selection: TopicPickerSelection
): TopicPickerState => ({ visibleGroups: state.visibleGroups, selection });

/** Toggle a group's selection. Deselecting clears its picks and closes its
 *  refine surface; selecting an unselected group selects ALL (no picks). */
export function toggleGroup(
  state: TopicPickerState,
  group: NarrativeGroup
): TopicPickerState {
  const { selected, picks, refiningGroup } = state.selection;
  const isSelected = selected.includes(group);
  if (isSelected) {
    const nextPicks = { ...picks };
    delete nextPicks[group];
    return withSelection(state, {
      selected: selected.filter((g) => g !== group),
      picks: nextPicks,
      refiningGroup: refiningGroup === group ? null : refiningGroup,
    });
  }
  return withSelection(state, {
    selected: normalizeSelectedGroups([...selected, group]),
    picks,
    refiningGroup,
  });
}

/** Open the refine surface for a group. An unselected group becomes
 *  selected (ALL) first, so the surface always shows a live selection. */
export function openRefine(
  state: TopicPickerState,
  group: NarrativeGroup
): TopicPickerState {
  const { selected, picks } = state.selection;
  const nextSelected = selected.includes(group)
    ? selected
    : normalizeSelectedGroups([...selected, group]);
  return withSelection(state, {
    selected: nextSelected,
    picks,
    refiningGroup: group,
  });
}

/** Close the refine surface. Selection and picks are preserved as-is. */
export function closeRefine(state: TopicPickerState): TopicPickerState {
  if (state.selection.refiningGroup === null) return state;
  return withSelection(state, {
    ...state.selection,
    refiningGroup: null,
  });
}

/** Toggle one subcategory pick inside the refine surface. An empty pick
 *  list removes the entry (ALL semantics). Toggling a pick for an
 *  unselected group selects it first (defensive — the UI only offers this
 *  for selected groups). */
export function toggleRefinePick(
  state: TopicPickerState,
  group: NarrativeGroup,
  category: string
): TopicPickerState {
  if (!isDiscoveryCategory(group, category)) return state;
  const { selected, picks, refiningGroup } = state.selection;
  const isSelected = selected.includes(group);
  const nextSelected = isSelected
    ? selected
    : normalizeSelectedGroups([...selected, group]);
  const current = picks[group] ?? [];
  const next = current.includes(category)
    ? current.filter((cat) => cat !== category)
    : [...current, category];
  const nextPicks = { ...picks };
  const full = DISCOVERY_CATEGORIES[group];
  if (next.length === 0 || next.length === full.length) {
    delete nextPicks[group]; // ALL
  } else {
    nextPicks[group] = full.filter((cat) => next.includes(cat));
  }
  return withSelection(state, {
    selected: nextSelected,
    picks: nextPicks,
    refiningGroup,
  });
}

/** Clear a group entirely: deselect, drop picks, close its refine surface. */
export function clearGroup(
  state: TopicPickerState,
  group: NarrativeGroup
): TopicPickerState {
  const { selected, picks, refiningGroup } = state.selection;
  const nextPicks = { ...picks };
  delete nextPicks[group];
  return withSelection(state, {
    selected: selected.filter((g) => g !== group),
    picks: nextPicks,
    refiningGroup: refiningGroup === group ? null : refiningGroup,
  });
}

/** Subtopic count for a group's badge/count line. Unknown groups: 0. */
export function getGroupSubtopicCount(group: string): number {
  return isNarrativeGroup(group) ? DISCOVERY_CATEGORIES[group].length : 0;
}

/** The four card states (plan §2.6). `refining` wins over the selected
 *  sub-states while the group's refine surface is open. */
export function getGroupState(
  state: TopicPickerState,
  group: NarrativeGroup
): TopicPickerGroupState {
  const { selected, picks, refiningGroup } = state.selection;
  if (!selected.includes(group)) return 'unselected';
  if (refiningGroup === group) return 'refining';
  return picks[group] && picks[group]!.length > 0
    ? 'selected-refined'
    : 'selected-all';
}

/** Refine-surface header counts: "REFINE · {picked} OF {total} PICKED".
 *  Zero picks means ALL, reported as the full count. */
export function getRefineCounts(
  state: TopicPickerState,
  group: NarrativeGroup
): { picked: number; total: number } {
  const total = getGroupSubtopicCount(group);
  const picks = state.selection.picks[group];
  return { picked: picks && picks.length > 0 ? picks.length : total, total };
}

/** Footer counts: selected group count + total subtopic picks
 *  (ALL groups contribute 0 picks — they pick everything implicitly). */
export function getFooterCounts(state: TopicPickerState): {
  groupCount: number;
  pickCount: number;
} {
  const { selected, picks } = state.selection;
  let pickCount = 0;
  for (const group of selected) {
    pickCount += picks[group]?.length ?? 0;
  }
  return { groupCount: selected.length, pickCount };
}

/** Footer scope counts (ADR-0015, md+ inline footer): selected group count +
 *  the EFFECTIVE subtopic scope the feed will cover — "N TOPIC(S) · M
 *  SUBTOPIC(S)". Unlike getFooterCounts (the frozen mobile "· N PICKS"
 *  suffix, where ALL groups contribute 0), an ALL group contributes its FULL
 *  subtopic count here: selecting a group without refining it feeds everything
 *  in it. Explicit picks replace the full count for that group. */
export function getFooterScopeCounts(state: TopicPickerState): {
  groupCount: number;
  subtopicCount: number;
} {
  const { selected, picks } = state.selection;
  let subtopicCount = 0;
  for (const group of selected) {
    subtopicCount += picks[group]?.length ?? getGroupSubtopicCount(group);
  }
  return { groupCount: selected.length, subtopicCount };
}

/** Expanded-card caption (ADR-0015, md+ accordion header): explicit picks read
 *  "{picked} OF {total} SUBTOPICS · FEED TUNED"; an ALL group reads
 *  "ALL {total} SUBTOPICS". Derived from getRefineCounts (zero picks report
 *  the full count), so nothing is hardcoded. */
export function getRefineCaption(
  state: TopicPickerState,
  group: NarrativeGroup
): string {
  const { picked, total } = getRefineCounts(state, group);
  return picked < total
    ? `${picked} OF ${total} SUBTOPICS · FEED TUNED`
    : `ALL ${total} SUBTOPICS`;
}

/** Build the persisted TopicFilter from the current selection.
 *
 *  - Zero selected groups → `{ groups: [] }` (D8; same shape SKIP sends).
 *  - Every VISIBLE group selected → `{ groups: [] }` (all-selected
 *    normalisation: full coverage IS the unfiltered feed).
 *  - Selected groups outside the visible set (hidden by the serving
 *    catalog) are dropped — a group with zero servable cards would mint a
 *    dead-end filter.
 *  - Group order follows the catalog; category order follows
 *    DISCOVERY_CATEGORIES; full-list picks are omitted (ALL).
 */
export function buildTopicFilter(state: TopicPickerState): TopicFilter {
  const visible = state.visibleGroups;
  const selected = state.selection.selected.filter((group) =>
    visible.includes(group)
  );
  if (selected.length === 0 || selected.length === visible.length) {
    return { groups: [] };
  }
  const categories: Record<string, string[]> = {};
  for (const group of selected) {
    const picks = state.selection.picks[group];
    if (picks && picks.length > 0) {
      categories[group] = [...picks];
    }
  }
  return Object.keys(categories).length > 0
    ? { groups: selected, categories }
    : { groups: selected };
}

/** TOPICS_SAVED telemetry payload (decision D-g) — derived from the BUILT
 *  filter that gets persisted, per the frozen onDone(filter) contract.
 *  The all-selected / zero-selection normalisation reports 0/0/0. */
export function deriveTelemetryPayload(filter: TopicFilter): {
  groupCount: number;
  refinedGroupCount: number;
  subtopicPickCount: number;
} {
  const categories = filter.categories ?? {};
  let subtopicPickCount = 0;
  for (const picks of Object.values(categories)) {
    if (Array.isArray(picks)) subtopicPickCount += picks.length;
  }
  return {
    groupCount: filter.groups.length,
    refinedGroupCount: Object.keys(categories).length,
    subtopicPickCount,
  };
}

/** e12s05: equality of two picker selections (selected groups + refinements),
 *  order-insensitive — the editor's “unsaved changes” dirty check. Both sides
 *  are expected to already be projected onto the same visible-group set (the
 *  caller passes `selectionFromFilter(initialFilter, visibleGroups)` as the
 *  baseline), so a serving-catalog prune or catalog-order normalisation never
 *  reads as a user change — only an actual edit does. */
export function selectionsEqual(
  a: TopicPickerSelection,
  b: TopicPickerSelection
): boolean {
  const selKey = (s: TopicPickerSelection): string =>
    [...new Set(s.selected)].sort().join('|');
  if (selKey(a) !== selKey(b)) return false;
  const picksKey = (s: TopicPickerSelection): string =>
    NARRATIVE_GROUPS.filter((g) => (s.picks[g]?.length ?? 0) > 0)
      .map(
        (g) =>
          `${g}:${[...new Set(s.picks[g] ?? [])].sort().join(',')}`
      )
      .join('|');
  return picksKey(a) === picksKey(b);
}