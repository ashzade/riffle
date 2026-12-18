/**
 * TopicPicker — the first-run topic picker overlay (ADR-0013 §5.5; story
 * e12s04). Full-screen modal on the app's dark canvas: headline, progress
 * chrome, SKIP, a responsive card grid (3/2/1 columns), per-group refine
 * surfaces, and the CONTINUE footer CTA.
 *
 * Presentation only — this component never saves, closes itself, or fetches.
 * The single exit is `onDone(filter)`: CONTINUE mints
 * `buildTopicFilter(selection)` and SKIP routes through the SAME builder
 * with an empty selection, so both paths share one result builder (D8:
 * zero groups ≡ no filter ≡ SKIP ≡ `{ groups: [] }`).
 *
 * Focus containment (e07s02 seam): the overlay holds a focus trap while
 * open; the refine surface — portaled to document.body so it sits OUTSIDE
 * the overlay subtree — holds its own trap while open, inerting the overlay
 * behind it. Esc closes the surface only (the picker closes via SKIP or
 * CONTINUE). The surface also carries an explicit close button because Esc
 * is unreachable on touch devices and the sheet would otherwise trap them.
 *
 * `mode` selects the chrome: `onboarding` (e12s04 — STEP 2 OF 3, SKIP, CONTINUE)
 * or `edit` (e12s05 — "Your topics", an UNSAVED CHANGES indicator, CANCEL and
 * APPLY · N TOPICS). The selection machine, card grid and refine surface are
 * shared verbatim; only the header/footer chrome and the dirty-check differ.
 */

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, X } from 'lucide-react';
import {
  DISCOVERY_CATEGORIES,
  TOPIC_PICKER_SHORT_LABELS,
} from '../data/curationConfig';
import type { NarrativeGroup } from '../data/curationConfig';
import type { TopicFilter } from '../services/topicPrefs';
import { useFocusTrap } from '../hooks/useFocusTrap';
import {
  EMPTY_SELECTION,
  buildTopicFilter,
  closeRefine,
  createTopicPickerState,
  getFooterCounts,
  getGroupState,
  getGroupSubtopicCount,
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
  /** The single exit — CONTINUE/APPLY mints the filter here; SKIP (or, in
   *  edit mode, an empty selection) routes through the SAME builder. The
   *  caller persists it (saveTopicFilter) and closes the overlay. */
  onDone: (filter: TopicFilter) => void;
  /** e12s05 edit mode only: the CANCEL exit. Discards the live selection
   *  without saving. Onboarding ignores it (SKIP mints `{ groups: [] }`). */
  onCancel?: () => void;
}

/** Strip the raw Wikipedia "Category:" prefix so chips read cleanly
 *  (same pattern as feedService's parentCategory display). */
function stripCategoryPrefix(category: string): string {
  return category.replace(/^Category:\s*/i, '');
}

export function TopicPicker({
  open,
  mode,
  initialFilter,
  servingGroups,
  onDone,
  onCancel,
}: TopicPickerProps) {
  const [state, setState] = useState<TopicPickerState>(() =>
    createTopicPickerState(servingGroups, initialFilter)
  );
  const overlayRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const chipAreaRef = useRef<HTMLDivElement>(null);
  const wasOpenRef = useRef(false);

  const refiningGroup = state.selection.refiningGroup;
  const surfaceOpen = refiningGroup !== null;

  // Re-initialise from props on each open transition (e12s05 reopens the
  // picker with current prefs; onboarding opens once per device).
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      setState(createTopicPickerState(servingGroups, initialFilter));
    } else if (!open) {
      wasOpenRef.current = false;
    }
    // servingGroups/initialFilter are intentionally not dependencies: the
    // re-init fires on the open transition only; a late catalog arrival is
    // handled by the pruning effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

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
  // full-screen overlay plus aria-modal already cover pointer and AT.
  useFocusTrap(overlayRef, {
    active: open,
    getBackground: () => null,
    initialFocus: () =>
      overlayRef.current?.querySelector<HTMLElement>(
        '[data-topic-card] button[aria-pressed]'
      ) ?? null,
  });

  // Refine-surface containment: the surface is portaled OUTSIDE the overlay
  // subtree, so inerting the overlay here cannot swallow the surface.
  useFocusTrap(surfaceRef, {
    active: surfaceOpen,
    getBackground: () => overlayRef.current,
    initialFocus: () =>
      chipAreaRef.current?.querySelector<HTMLElement>('button') ?? null,
  });

  // Esc closes the sheet/panel only — never the picker itself.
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

  const { groupCount, pickCount } = getFooterCounts(state);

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
        {/* Check circle — the SOLE select target (≥48px hit area). */}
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
        {/* Card body — opens the refine surface; never toggles selection.
            On mobile the whole body (incl. the count line) is the REFINE
            target; the REFINE pill shows on md+ for selected groups. */}
        <button
          type="button"
          aria-label={`${label}, ${countText}, opens subtopic refine`}
          onClick={() => setState((s) => openRefine(s, group))}
          className="flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-1 rounded-r-[16px] py-3 pr-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F7A4D]"
        >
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
          {isSelected && (
            <span
              className={`hidden items-center gap-1 rounded-full px-2.5 py-1 font-mono text-[11px] font-medium uppercase tracking-[0.12em] md:inline-flex ${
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

  const renderSurface = () => {
    if (!refiningGroup) return null;
    const label = TOPIC_PICKER_SHORT_LABELS[refiningGroup];
    const { picked, total } = getRefineCounts(state, refiningGroup);
    const currentPicks = state.selection.picks[refiningGroup] ?? [];
    return createPortal(
      <div
        ref={surfaceRef}
        role="group"
        aria-label={`Refine ${label} subtopics`}
        className="fixed inset-x-0 bottom-0 z-[90] max-h-[75dvh] overflow-y-auto rounded-t-[24px] bg-white p-5 shadow-[0_-8px_24px_rgba(16,35,26,0.25)] md:inset-x-0 md:rounded-none md:border-t md:border-[#10231A]/12 lg:inset-y-0 lg:left-auto lg:right-0 lg:w-[26rem] lg:max-h-none lg:overflow-y-auto lg:rounded-none lg:border-t-0 lg:border-l"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#10231A]">
            REFINE · {picked} OF {total} PICKED
          </h2>
          {/* Explicit close path for touch devices (Esc is keyboard-only);
              the house pattern gives every overlay a visible close. */}
          <button
            type="button"
            aria-label="Close refine"
            onClick={() => setState((s) => closeRefine(s))}
            className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#10231A]/60 transition-colors hover:bg-[#10231A]/10 hover:text-[#10231A] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F7A4D]"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div ref={chipAreaRef} className="mt-3 flex flex-wrap gap-2">
          {DISCOVERY_CATEGORIES[refiningGroup].map((category) => {
            const isPicked = currentPicks.includes(category);
            return (
              <button
                key={category}
                type="button"
                aria-pressed={isPicked}
                onClick={() =>
                  setState((s) => toggleRefinePick(s, refiningGroup, category))
                }
                className={`min-h-[44px] cursor-pointer rounded-full border px-4 font-sans text-[12px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F7A4D] ${
                  isPicked
                    ? 'border-[#18623D] bg-[#CFE8D5] font-medium text-[#10231A]'
                    : 'border-[#10231A]/12 bg-white text-[#10231A] hover:border-[#1F7A4D]'
                }`}
              >
                {stripCategoryPrefix(category)}
              </button>
            );
          })}
        </div>
        <div className="mt-4 border-t border-[#10231A]/12 pt-3">
          <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
            YOUR FEED SO FAR
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {currentPicks.length === 0 ? (
              <span className="rounded-full bg-[#CFE8D5] px-2.5 py-1 font-mono text-[11px] uppercase tracking-[0.1em] text-[#10231A]">
                All {total} subtopics
              </span>
            ) : (
              DISCOVERY_CATEGORIES[refiningGroup]
                .filter((category) => currentPicks.includes(category))
                .map((category) => (
                  <span
                    key={category}
                    className="rounded-full bg-[#CFE8D5] px-2.5 py-1 font-mono text-[11px] uppercase tracking-[0.1em] text-[#10231A]"
                  >
                    {stripCategoryPrefix(category)}
                  </span>
                ))
            )}
          </div>
        </div>
      </div>,
      document.body
    );
  };

  return (
    <div
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'edit' ? 'Edit your topics' : 'Choose your topics'}
      className="fixed inset-0 z-[85] flex flex-col bg-[#10231A]"
    >
      <header className="flex shrink-0 items-start justify-between gap-4 px-5 pb-4 pt-5 md:px-8 md:pt-7">
        <div className="min-w-0">
          {mode === 'edit' ? (
            <>
              <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#F7F5EE]/60">
                EDIT
              </p>
              <h1 className="mt-2 font-display text-[clamp(24px,4vw,38px)] font-semibold leading-[1.05] tracking-[-0.03em] text-[#F7F5EE]">
                Your topics
              </h1>
              <p className="mt-2 font-sans text-[15px] leading-snug text-[#CFE8D5]">
                Your feed only shows these topics.
              </p>
              {dirty && (
                <p
                  role="status"
                  className="mt-2.5 inline-flex items-center gap-1.5 font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-[#E8B84B]"
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-[#E8B84B]"
                    aria-hidden="true"
                  />
                  Unsaved changes
                </p>
              )}
            </>
          ) : (
            <>
              <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#F7F5EE]/60">
                STEP 2 OF 3
              </p>
              <h1 className="mt-2 font-display text-[clamp(24px,4vw,38px)] font-semibold leading-[1.05] tracking-[-0.03em] text-[#F7F5EE]">
                What pulls you down the rabbit hole?
              </h1>
              <p className="mt-2 font-sans text-[15px] leading-snug text-[#CFE8D5]">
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
            className="h-11 min-h-[44px] shrink-0 cursor-pointer rounded-full px-3 font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#F7F5EE]/60 transition-colors hover:text-[#F7F5EE] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F7A4D]"
          >
            Skip
          </button>
        )}
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto px-5 pb-6 md:px-8">
        <div className="mx-auto grid max-w-4xl grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {state.visibleGroups.map(renderCard)}
        </div>
      </main>

      <footer className="flex shrink-0 items-center justify-center gap-3 border-t border-[#F7F5EE]/12 px-5 py-4 md:px-8">
        {mode === 'edit' && (
          <button
            type="button"
            onClick={onCancel}
            className="h-12 min-h-[44px] cursor-pointer rounded-full border border-[#F7F5EE]/25 px-6 font-mono text-[13px] font-medium uppercase tracking-[0.12em] text-[#F7F5EE]/80 transition-colors hover:border-[#F7F5EE]/50 hover:text-[#F7F5EE] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F7A4D] active:scale-[0.98]"
          >
            Cancel
          </button>
        )}
        <button
          type="button"
          onClick={() => finishWith(state)}
          className="h-12 min-h-[44px] cursor-pointer rounded-full bg-[#18623D] px-8 font-mono text-[13px] font-medium uppercase tracking-[0.12em] text-[#F7F5EE] transition-colors hover:bg-[#134C2F] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F7A4D] active:scale-[0.98]"
        >
          {mode === 'edit' ? (
            <>
              APPLY · {groupCount} {groupCount === 1 ? 'TOPIC' : 'TOPICS'}
              <span className="hidden md:inline"> →</span>
            </>
          ) : (
            <>
              CONTINUE · {groupCount} TOPICS
              <span className="md:hidden"> · {pickCount} PICKS</span>
              <span className="hidden md:inline"> →</span>
            </>
          )}
        </button>
      </footer>

      {renderSurface()}
    </div>
  );
}