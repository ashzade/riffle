/**
 * TopicPicker — the first-run topic picker overlay (ADR-0013 §5.5; story
 * e12s04; ADR-0015 refine-surface amendment + phone-parity addendum; story
 * t_2cde5434). Full-screen modal: headline, progress chrome, SKIP, a
 * single centred column of topic cards aligned with the header and footer,
 * and the footer CTA.
 *
 * One light theme at EVERY breakpoint (ADR-0015 addendum): paper ground
 * #F7F5EE, forest-ink text, moss secondary copy (DESIGN.md) — the phone's
 * dark canvas and slide-up sheet are retired. Refining is an inline accordion
 * at every breakpoint: the refining card expands in place to span the grid
 * (2px riffle-green border, mint fill, chip tray, collapse control) — no
 * portal, no nested trap; the overlay's trap contains it. Esc collapses the
 * expanded panel at every breakpoint. Both modes (onboarding + edit) share
 * one code path.
 *
 * Recorded breakpoint divergences (ADR-0015 addendum §5, flagged for the
 * owner): the phone caption reads the bare tally ("N OF M SUBTOPICS" /
 * "ALL M SUBTOPICS", no "· FEED TUNED" suffix) and the phone collapse
 * control is triangle-only (accessible name via aria-label) where md+ shows
 * "Collapse ▲". The footer also splits: phone = tally above a full-width CTA
 * (no hairline divider, no embedded counts); md+ = tally left, CTA right,
 * hairline divider. All values are runtime-derived from the count helpers —
 * nothing is hardcoded.
 *
 * Presentation only — this component never saves, closes itself, or fetches.
 * The single exit is `onDone(filter)`: CONTINUE mints
 * `buildTopicFilter(selection)` and SKIP routes through the SAME builder
 * with an empty selection, so both paths share one result builder (D8:
 * zero groups ≡ no filter ≡ SKIP ≡ `{ groups: [] }`).
 *
 * Focus containment (e07s02 seam): the overlay holds a focus trap while
 * open, and at every breakpoint that trap also contains the inline accordion
 * (inside this subtree) — the phone sheet's nested trap is retired. The
 * picker itself only closes via SKIP or CONTINUE.
 *
 * `mode` selects the chrome: `onboarding` (e12s04 — STEP 2 OF 3, SKIP, CONTINUE)
 * or `edit` (e12s05 — "Your topics", an UNSAVED CHANGES indicator, CANCEL and
 * APPLY). The selection machine, card grid and refine surface are shared
 * verbatim; only the header/footer chrome and the dirty-check differ.
 */

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';
import {
  DISCOVERY_CATEGORIES,
  TOPIC_PICKER_SHORT_LABELS,
} from '../data/curationConfig';
import type { NarrativeGroup } from '../data/curationConfig';
import type { RankedTopicCatalog } from '../services/topicCatalog';
import type { TopicFilter } from '../services/topicPrefs';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useMediaQuery } from '../hooks/useMediaQuery';
import {
  EMPTY_SELECTION,
  buildTopicFilter,
  closeRefine,
  createTopicPickerState,
  getFooterScopeCounts,
  getGroupState,
  getGroupSubtopicCount,
  getRefineCaption,
  getRefineCounts,
  openRefine,
  resolveVisibleGroups,
  selectionFromFilter,
  selectionsEqual,
  toggleGroup,
  toggleRefinePick,
} from '../services/topicPickerState';
import type { TopicPickerState } from '../services/topicPickerState';

export interface TopicPickerProps {
  /** Overlay visibility. The picker re-initialises from `initialFilter`
   *  each time it opens (e12s05 reopens with current prefs). */
  open: boolean;
  /** Frozen for e12s05 edit-mode reuse; not consumed by e12s04. */
  mode: 'onboarding' | 'edit';
  /** Pre-population: the filter the picker opens reflecting (e12s05 passes
   *  current prefs; onboarding passes `{ groups: [] }` — key is absent). */
  initialFilter: TopicFilter;
  /** Serving catalog (decision D11): groups with ≥1 servable card. Null or
   *  empty fails open to the full taxonomy (decision D-b). */
  servingGroups: NarrativeGroup[] | null;
  /** Optional score-free ranked ordering for groups and subcategories.
   *  Snapshotted on each open transition so cards/chips never jump mid-edit. */
  rankedOrder?: RankedTopicCatalog | null;
  /** The single exit — CONTINUE/APPLY mints the filter here; SKIP (or, in
   *  edit mode, an empty selection) routes through the SAME builder. The
   *  caller persists it (saveTopicFilter) and closes the overlay. */
  onDone: (filter: TopicFilter) => void;
  /** e12s05 edit mode only: the CANCEL exit. Discards the live selection
   *  without saving. Onboarding ignores it (SKIP mints `{ groups: [] }`). */
  onCancel?: () => void;
  /** SSR test seam (ADR-0015 addendum): seed the picker into the refining
   *  state for this group so renderToStaticMarkup tests can pin the expanded
   *  card at mobile width. The app never passes it — refining is reached by
   *  user interaction only. Routing goes through openRefine, so the seeded
   *  group carries the machine's normal ALL-first selection. */
  initialRefiningGroup?: NarrativeGroup | null;
}

/** Order visible groups by a ranked snapshot, appending any visible groups
 *  missing from the snapshot in their existing canonical order. */
function orderGroupsByRank(
  visibleGroups: readonly NarrativeGroup[],
  rankedOrder: RankedTopicCatalog | null | undefined
): NarrativeGroup[] {
  if (!rankedOrder || rankedOrder.groups.length === 0) {
    return [...visibleGroups];
  }
  const visibleSet = new Set<NarrativeGroup>(visibleGroups);
  const placed = new Set<NarrativeGroup>();
  const result: NarrativeGroup[] = [];
  for (const group of rankedOrder.groups) {
    if (visibleSet.has(group) && !placed.has(group)) {
      placed.add(group);
      result.push(group);
    }
  }
  for (const group of visibleGroups) {
    if (!placed.has(group)) {
      result.push(group);
    }
  }
  return result;
}

/** Order a group's subcategories by a ranked snapshot, appending any canonical
 *  subcategories missing from the snapshot in their original catalog order. */
function orderSubcategoriesByRank(
  group: NarrativeGroup,
  rankedOrder: RankedTopicCatalog | null | undefined
): readonly string[] {
  const canonical = DISCOVERY_CATEGORIES[group];
  const ranked = rankedOrder?.categories[group];
  if (!ranked || ranked.length === 0) {
    return canonical;
  }
  const allowed = new Set<string>(canonical);
  const placed = new Set<string>();
  const result: string[] = [];
  for (const cat of ranked) {
    if (allowed.has(cat) && !placed.has(cat)) {
      placed.add(cat);
      result.push(cat);
    }
  }
  for (const cat of canonical) {
    if (!placed.has(cat)) {
      result.push(cat);
    }
  }
  return result;
}

/** Strip the raw Wikipedia "Category:" prefix so chips read cleanly
 *  (same pattern as feedService's parentCategory display). */
function stripCategoryPrefix(category: string): string {
  return category.replace(/^Category:\s*/i, '');
}

/** Apply the SSR test seam (the app never passes initialRefiningGroup):
 *  route a seeded refining group through openRefine so it carries the
 *  machine's normal ALL-first selection. Groups outside the visible set are
 *  ignored (the pruning effect handles late catalog arrivals). */
function withSeededRefining(
  s: TopicPickerState,
  group: NarrativeGroup | null | undefined
): TopicPickerState {
  if (!group || !s.visibleGroups.includes(group)) return s;
  return openRefine(s, group);
}

export function TopicPicker({
  open,
  mode,
  initialFilter,
  servingGroups,
  rankedOrder = null,
  onDone,
  onCancel,
  initialRefiningGroup,
}: TopicPickerProps) {
  const [state, setState] = useState<TopicPickerState>(() =>
    withSeededRefining(
      createTopicPickerState(servingGroups, initialFilter),
      initialRefiningGroup
    )
  );
  // Snapshot ranked display order on each open transition so cards and
  // subcategory chips never reorder while the user is interacting.
  const [orderSnapshot, setOrderSnapshot] = useState<RankedTopicCatalog | null>(
    () => rankedOrder
  );
  const overlayRef = useRef<HTMLDivElement>(null);
  const wasOpenRef = useRef(false);

  // ADR-0015 addendum: the refine surface is an inline accordion at EVERY
  // breakpoint — one render path, no sheet. isMdUp now only drives the
  // recorded divergences: the caption text ("· FEED TUNED" suffix at md+),
  // the collapse control's label (word + glyph vs triangle-only), and the
  // footer layout (stacked full-width CTA vs tally-left row).
  const isMdUp = useMediaQuery('(min-width: 768px)');

  const refiningGroup = state.selection.refiningGroup;
  const surfaceOpen = refiningGroup !== null;

  // Re-initialise from props on each open transition (e12s05 reopens the
  // picker with current prefs; onboarding opens once per device).
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      setOrderSnapshot(rankedOrder);
      setState(
        withSeededRefining(
          createTopicPickerState(servingGroups, initialFilter),
          initialRefiningGroup
        )
      );
    } else if (!open) {
      wasOpenRef.current = false;
    }
    // servingGroups/initialFilter/rankedOrder are intentionally not dependencies:
    // the re-init & rank snapshot fire on the open transition only so items never
    // jump mid-interaction; late serving catalog arrivals are handled by the
    // pruning effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // If the picker opened on a cold boot before `/api/topics/ranked-catalog`
  // resolved, accept the FIRST non-null ranked arrival and freeze it for the
  // rest of this open so items never jump once a ranked order is displayed.
  useEffect(() => {
    if (!open || orderSnapshot !== null || !rankedOrder) return;
    setOrderSnapshot(rankedOrder);
  }, [open, orderSnapshot, rankedOrder]);

  // The serving catalog arrives asynchronously (fail-open null → data):
  // re-derive the offer set and prune the selection to what is visible.
  useEffect(() => {
    setState((prev) => {
      const visibleGroups = resolveVisibleGroups(servingGroups);
      const unchanged =
        visibleGroups.length === prev.visibleGroups.length &&
        visibleGroups.every((g, i) => g === prev.visibleGroups[i]);
      if (unchanged) return prev;
      const selection = selectionFromFilter(
        {
          groups: prev.selection.selected,
          categories: prev.selection.picks as Record<string, string[]>,
        },
        visibleGroups
      );
      if (
        prev.selection.refiningGroup &&
        visibleGroups.includes(prev.selection.refiningGroup)
      ) {
        selection.refiningGroup = prev.selection.refiningGroup;
      }
      return { visibleGroups, selection };
    });
  }, [servingGroups]);

  // Overlay containment: Tab stays inside the picker while open. The
  // background getter returns null because the picker renders inside the
  // app root (inerting it would inert the picker itself); the fixed
  // full-screen overlay plus aria-modal already cover pointer and AT. At
  // EVERY breakpoint this trap also contains the inline accordion (inside
  // this subtree) — the phone sheet's nested trap is retired.
  useFocusTrap(overlayRef, {
    active: open,
    getBackground: () => null,
    initialFocus: () =>
      overlayRef.current?.querySelector<HTMLElement>(
        '[data-topic-card] button[aria-pressed]'
      ) ?? null,
  });

  // Esc collapses the expanded accordion — never the picker itself. Same
  // behaviour at every breakpoint (the phone sheet is retired;
  // ADR-0015 addendum).
  useEffect(() => {
    if (!surfaceOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setState((s) => closeRefine(s));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [surfaceOpen]);

  if (!open) return null;

  // Single result builder (D8): CONTINUE and SKIP both mint through
  // buildTopicFilter; SKIP passes the empty selection, which always builds
  // to { groups: [] }.
  const finishWith = (s: TopicPickerState): void => {
    onDone(buildTopicFilter(s));
  };

  // Footer counter (ADR-0015 + addendum; both footers use it): the EFFECTIVE
  // scope — an ALL group contributes its full subtopic count, not 0 picks.
  const scope = getFooterScopeCounts(state);

  // e12s05 editor: dirty = the live selection diverged from the persisted
  // filter. Both sides are projected onto the CURRENT visible-group set (the
  // baseline is `selectionFromFilter(initialFilter, visibleGroups)`), so a
  // serving-catalog prune or catalog-order normalisation never reads as an
  // edit — only an actual change does. Onboarding never shows the indicator.
  const dirty =
    mode === 'edit' &&
    !selectionsEqual(
      state.selection,
      selectionFromFilter(initialFilter, state.visibleGroups)
    );

  const renderCard = (group: NarrativeGroup) => {
    const label = TOPIC_PICKER_SHORT_LABELS[group];
    const groupState = getGroupState(state, group);
    const isSelected = groupState !== 'unselected';
    const isRefining = groupState === 'refining';
    const picks = state.selection.picks[group];
    const total = getGroupSubtopicCount(group);
    const countText = !isSelected
      ? `${total} subtopics`
      : picks && picks.length > 0
        ? `${picks.length} of ${total} picked`
        : `all ${total} subtopics`;

    // Check circle — the SOLE select target (≥48px hit area), shared by the
    // compact card and the expanded accordion header.
    const checkCircle = (
      <button
        type="button"
        aria-pressed={isSelected}
        aria-label={isSelected ? `Deselect ${label}` : `Select ${label}`}
        onClick={() => setState((s) => toggleGroup(s, group))}
        className="flex h-12 w-12 shrink-0 cursor-pointer items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F7A4D]"
      >
        <span
          className={`flex h-[26px] w-[26px] items-center justify-center rounded-full border-2 transition-colors ${
            isSelected
              ? 'border-[#18623D] bg-[#18623D]'
              : 'border-[#10231A]/25'
          }`}
        >
          {isSelected && (
            <Check size={15} strokeWidth={3} aria-hidden="true" className="text-[#F7F5EE]" />
          )}
        </span>
      </button>
    );

    // Inline accordion (ADR-0015 + addendum): the refining card expands in
    // place and spans the full grid width IN DOCUMENT ORDER — no reordering,
    // no portal, no second chip tray in the DOM. Same code path at EVERY
    // breakpoint. Picked chips read solid ink on white; in ALL state (zero
    // explicit picks — the default when a topic first expands) EVERY chip
    // renders included, because a strikethrough wall beside "ALL N SUBTOPICS"
    // read as everything excluded (owner ruling 2026-12-19). In partial
    // selections, unpicked chips are struck through and muted, but every chip
    // stays a real aria-pressed toggle (never a disabled element).
    if (isRefining) {
      // Caption divergence (ADR-0015 addendum §5, flagged for the owner):
      // phones read the bare tally per the phone mockup; md+ keeps the
      // ADR-0015 caption with its "· FEED TUNED" suffix. Both are
      // runtime-derived from getRefineCounts — nothing is hardcoded.
      const { picked: refinePicked, total: refineTotal } = getRefineCounts(
        state,
        group
      );
      const caption = isMdUp
        ? getRefineCaption(state, group)
        : refinePicked < refineTotal
          ? `${refinePicked} OF ${refineTotal} SUBTOPICS`
          : `ALL ${refineTotal} SUBTOPICS`;
      const currentPicks = picks ?? [];
      const allState = currentPicks.length === 0;
      return (
        <article
          key={group}
          data-topic-card={group}
          className="rounded-[20px] border-2 border-[#1F7A4D] bg-[#CFE8D5] transition-colors md:col-span-full"
        >
          <div className="flex items-center gap-1 pr-4">
            {checkCircle}
            {/* Body re-click collapses the panel (Esc does the same). */}
            <button
              type="button"
              aria-label={`${label}, ${caption}, collapses subtopic refine`}
              onClick={() => setState((s) => closeRefine(s))}
              className="flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-1 rounded-r-[16px] py-3 pr-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F7A4D]"
            >
              <span className="font-display text-[15px] font-semibold leading-tight text-[#10231A]">
                {label}
              </span>
              <span className="font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-[#18623D]">
                {caption}
              </span>
            </button>
            {/* Collapse control — recorded divergence (addendum §5): md+
                shows "Collapse ▲"; phones are triangle-only (44px target)
                with the accessible name carried by aria-label. */}
            <button
              type="button"
              aria-label={`Collapse ${label} subtopics`}
              onClick={() => setState((s) => closeRefine(s))}
              className={`flex h-11 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#18623D] transition-colors hover:bg-[#18623D]/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F7A4D] ${
                isMdUp ? 'px-3' : 'w-11'
              }`}
            >
              {isMdUp && 'Collapse'}
              <span aria-hidden="true">▲</span>
            </button>
          </div>
          <div
            role="group"
            aria-label={`Refine ${label} subtopics`}
            className="flex flex-wrap gap-2 px-4 pb-4 pt-1"
          >
            {orderSubcategoriesByRank(group, orderSnapshot).map((category) => {
              const isPicked = currentPicks.includes(category);
              // ALL state renders every chip included; partial selections
              // strike only genuine non-picks (owner ruling, ADR-0015).
              const included = isPicked || allState;
              return (
                <button
                  key={category}
                  type="button"
                  aria-pressed={included}
                  onClick={() =>
                    setState((s) => toggleRefinePick(s, group, category))
                  }
                  className={`min-h-[44px] cursor-pointer rounded-full border px-4 font-sans text-[12px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F7A4D] ${
                    included
                      ? 'border-[#1F7A4D] bg-white font-medium text-[#10231A]'
                      : 'line-through border-[#10231A]/25 bg-[#10231A]/10 text-[#10231A]/70 hover:border-[#1F7A4D]'
                  }`}
                >
                  {stripCategoryPrefix(category)}
                </button>
              );
            })}
          </div>
        </article>
      );
    }

    return (
      <article
        key={group}
        data-topic-card={group}
        className={`flex items-center gap-1 rounded-[20px] border pr-4 transition-colors ${
          isSelected
            ? 'border-[#1F7A4D]'
            : 'border-[#10231A]/12'
        } ${isRefining ? 'bg-[#CFE8D5]' : 'bg-white'}`}
      >
        {checkCircle}
        {/* Card body — opens the refine surface; never toggles selection.
            The whole body (incl. the count line) is the REFINE target at
            every breakpoint; the REFINE pill shows on md+ for selected
            groups. */}
        <button
          type="button"
          aria-label={`${label}, ${countText}, opens subtopic refine`}
          onClick={() => setState((s) => openRefine(s, group))}
          className="flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-1 rounded-r-[16px] py-3 pr-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F7A4D] md:flex-row md:items-center md:justify-between md:gap-3"
        >
          <span className="flex min-w-0 flex-col items-start gap-1">
            <span className="font-display text-[15px] font-semibold leading-tight text-[#10231A]">
              {label}
            </span>
            <span
              className={`font-mono text-[11px] font-medium uppercase tracking-[0.12em] ${
                isSelected ? 'text-[#18623D]' : 'text-[#5B6B61]'
              }`}
            >
              {countText}
            </span>
          </span>
          {isSelected && (
            <span
              className={`hidden shrink-0 items-center gap-1 rounded-full px-2.5 py-1 font-mono text-[11px] font-medium uppercase tracking-[0.12em] md:inline-flex ${
                isRefining
                  ? 'bg-[#18623D] text-[#F7F5EE]'
                  : 'border border-[#18623D]/40 text-[#18623D]'
              }`}
            >
              REFINE{isRefining ? '' : ' →'}
            </span>
          )}
        </button>
      </article>
    );
  };

  const dialog = (
    <div
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'edit' ? 'Edit your topics' : 'Choose your topics'}
      className="fixed inset-0 z-[85] flex flex-col bg-[#F7F5EE]"
    >
      <header className="shrink-0">
        <div className="mx-auto flex w-full max-w-3xl items-start justify-between gap-4 px-5 pb-4 pt-5 md:px-8 md:pt-7">
          <div className="min-w-0">
            {mode === 'edit' ? (
              <>
                <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
                  EDIT
                </p>
                <h1 className="mt-2 font-display text-[clamp(24px,4vw,38px)] font-semibold leading-[1.05] tracking-[-0.03em] text-[#10231A]">
                  Your topics
                </h1>
                <p className="mt-2 font-sans text-[15px] leading-snug text-[#5B6B61]">
                  Your feed only shows these topics.
                </p>
                {dirty && (
                  <p
                    role="status"
                    className="mt-2.5 inline-flex items-center gap-1.5 font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-[#10231A]"
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-[#10231A]"
                      aria-hidden="true"
                    />
                    Unsaved changes
                  </p>
                )}
              </>
            ) : (
              <>
                <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
                  STEP 2 OF 3
                </p>
                <h1 className="mt-2 font-display text-[clamp(24px,4vw,38px)] font-semibold leading-[1.05] tracking-[-0.03em] text-[#10231A]">
                  What pulls you down the rabbit hole?
                </h1>
                <p className="mt-2 font-sans text-[15px] leading-snug text-[#5B6B61]">
                  Pick a few topics. Riffle learns the rest as you flip.
                </p>
              </>
            )}
          </div>
          {mode !== 'edit' && (
            <button
              type="button"
              aria-label="Skip topic selection"
              onClick={() => finishWith({ visibleGroups: state.visibleGroups, selection: EMPTY_SELECTION })}
              className="h-11 min-h-[44px] shrink-0 cursor-pointer rounded-full px-3 font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#5B6B61] transition-colors hover:text-[#10231A] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F7A4D]"
            >
              Skip
            </button>
          )}
        </div>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid w-full max-w-3xl grid-cols-1 gap-3 px-5 pb-6 md:px-8">
          {orderGroupsByRank(state.visibleGroups, orderSnapshot).map(renderCard)}
        </div>
      </main>

      {isMdUp ? (
        // md+ footer (ADR-0015): hairline border, LEFT mono-uppercase scope
        // counter (runtime-derived; ALL groups count whole), RIGHT the CTA
        // group. The CTA drops the embedded count — the counter carries it.
        <footer className="shrink-0 border-t border-[#10231A]/12">
          <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-3 px-5 py-4 md:px-8">
            <p className="min-w-0 font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
              {scope.groupCount} {scope.groupCount === 1 ? 'TOPIC' : 'TOPICS'}
              {' · '}
              {scope.subtopicCount}{' '}
              {scope.subtopicCount === 1 ? 'SUBTOPIC' : 'SUBTOPICS'}
            </p>
            <div className="flex shrink-0 items-center gap-3">
              {mode === 'edit' && (
                <button
                  type="button"
                  onClick={onCancel}
                  className="h-12 min-h-[44px] cursor-pointer rounded-full border border-[#10231A]/25 px-6 font-mono text-[13px] font-medium uppercase tracking-[0.12em] text-[#10231A]/70 transition-colors hover:border-[#10231A]/50 hover:text-[#10231A] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F7A4D] active:scale-[0.98]"
                >
                  Cancel
                </button>
              )}
              <button
                type="button"
                onClick={() => finishWith(state)}
                className="h-12 min-h-[44px] cursor-pointer rounded-full bg-[#18623D] px-8 font-mono text-[13px] font-medium uppercase tracking-[0.12em] text-[#F7F5EE] transition-colors hover:bg-[#134C2F] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F7A4D] active:scale-[0.98]"
              >
                {mode === 'edit' ? 'APPLY' : 'CONTINUE'}
                <span className="ml-1" aria-hidden="true">
                  →
                </span>
              </button>
            </div>
          </div>
        </footer>
      ) : (
        // Phone footer (ADR-0015 addendum): the scope tally ABOVE a
        // full-width CTA — no hairline divider, no embedded counts (the
        // "· N PICKS" suffix is retired; the tally carries the counts).
        // Edit mode puts CANCEL + APPLY on the same pattern; APPLY fills the
        // row beside CANCEL (the mockup covers onboarding only).
        <footer className="shrink-0">
          <div className="mx-auto w-full max-w-3xl px-5 pb-5 pt-1">
            <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
              {scope.groupCount} {scope.groupCount === 1 ? 'TOPIC' : 'TOPICS'}
              {' · '}
              {scope.subtopicCount}{' '}
              {scope.subtopicCount === 1 ? 'SUBTOPIC' : 'SUBTOPICS'}
            </p>
            <div className="mt-3 flex items-center gap-3">
              {mode === 'edit' && (
                <button
                  type="button"
                  onClick={onCancel}
                  className="h-12 min-h-[44px] shrink-0 cursor-pointer rounded-full border border-[#10231A]/25 px-6 font-mono text-[13px] font-medium uppercase tracking-[0.12em] text-[#10231A]/70 transition-colors hover:border-[#10231A]/50 hover:text-[#10231A] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F7A4D] active:scale-[0.98]"
                >
                  Cancel
                </button>
              )}
              <button
                type="button"
                onClick={() => finishWith(state)}
                className="h-12 min-h-[44px] flex-1 cursor-pointer rounded-xl bg-[#18623D] px-8 font-mono text-[13px] font-medium uppercase tracking-[0.12em] text-[#F7F5EE] transition-colors hover:bg-[#134C2F] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F7A4D] active:scale-[0.98]"
              >
                {mode === 'edit' ? 'APPLY' : 'CONTINUE'}
                <span className="ml-1" aria-hidden="true">
                  →
                </span>
              </button>
            </div>
          </div>
        </footer>
      )}
    </div>
  );

  // ADR-0015: portal the dialog to document.body in the browser. The editor
  // flow (Saved drawer -> Edit topics) leaves the drawer open behind the
  // picker, and an ancestor stacking context in the App tree trapped the
  // inline z-[85] dialog below the drawer's z-[80] portal — its full-bleed
  // scrim intercepted every card click (found via a Playwright
  // elementFromPoint probe; SSR/source-read tests never click, so the trap
  // predates this story). renderToStaticMarkup does not support portals, so
  // the contract tests keep the inline mount; the markup is identical either
  // way. Precedent for the env guard: TopicRow, RiffleMediaViewer.
  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body);
}
