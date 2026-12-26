import React, { useEffect, useState } from 'react';
import { ArrowUp, RotateCw } from 'lucide-react';
import { TopBar } from './TopBar';
import { useLayoutMode } from '../hooks/useLayoutMode';
import {
  NARRATIVE_GROUPS,
  TOPIC_PICKER_SHORT_LABELS,
} from '../data/curationConfig';
import type { NarrativeGroup } from '../data/curationConfig';

export const MAX_UPCOMING_CHIPS = 3;

export interface UpcomingGroupsResult {
  groups: NarrativeGroup[];
  overflowCount: number;
}

/**
 * Derive accurate "Coming up" topic chips for LoadingSlide.
 *
 * - When the user has an active topic selection (`selectedGroups`), show those
 *   groups (in catalog order), intersected with `servingGroups` when the live
 *   catalog is available so zero-card groups are never promised.
 * - When unfiltered (`selectedGroups` empty), show the live `servingGroups`
 *   catalog. If the catalog is unavailable/pending, return empty rather than
 *   fabricating hardcoded placeholder labels.
 */
// eslint-disable-next-line react-refresh/only-export-components -- tested directly in tests/loadingSlide.test.ts
export function resolveUpcomingGroups({
  selectedGroups,
  servingGroups,
  rankedGroups,
  limit = MAX_UPCOMING_CHIPS,
}: {
  selectedGroups?: readonly NarrativeGroup[];
  servingGroups?: readonly NarrativeGroup[] | null;
  rankedGroups?: readonly NarrativeGroup[] | null;
  limit?: number;
}): UpcomingGroupsResult {
  const validSelected = selectedGroups?.length
    ? NARRATIVE_GROUPS.filter((group) => selectedGroups.includes(group))
    : [];
  const validServing =
    servingGroups && servingGroups.length > 0
      ? NARRATIVE_GROUPS.filter((group) => servingGroups.includes(group))
      : null;

  const validRanked: NarrativeGroup[] = [];
  if (rankedGroups && rankedGroups.length > 0) {
    const seen = new Set<NarrativeGroup>();
    for (const group of rankedGroups) {
      if (
        (NARRATIVE_GROUPS as readonly string[]).includes(group) &&
        !seen.has(group)
      ) {
        seen.add(group);
        validRanked.push(group);
      }
    }
  }

  let pool: NarrativeGroup[];
  if (validSelected.length > 0) {
    const filtered = validServing
      ? validSelected.filter((group) => validServing.includes(group))
      : validSelected;
    if (validRanked.length > 0) {
      const rankIdx = new Map(validRanked.map((g, i) => [g, i]));
      pool = [...filtered].sort(
        (a, b) => (rankIdx.get(a) ?? Number.MAX_SAFE_INTEGER) - (rankIdx.get(b) ?? Number.MAX_SAFE_INTEGER)
      );
    } else {
      pool = filtered;
    }
  } else if (validRanked.length > 0) {
    const servingSet = validServing ? new Set<NarrativeGroup>(validServing) : null;
    const rankedOrdered = servingSet
      ? validRanked.filter((group) => servingSet.has(group))
      : validRanked;
    const placed = new Set<NarrativeGroup>(rankedOrdered);
    const remainder = validServing
      ? validServing.filter((group) => !placed.has(group))
      : [];
    pool = [...rankedOrdered, ...remainder];
  } else {
    pool = validServing ?? [];
  }

  return {
    groups: pool.slice(0, limit),
    overflowCount: Math.max(0, pool.length - limit),
  };
}

interface LoadingSlideProps {
  readTodayCount?: number;
  isLoadingMoreTopics?: boolean;
  isWaitingForNextTopic?: boolean;
  loadMoreFailed?: boolean;
  canRevisitLastTopic?: boolean;
  completing?: boolean;
  /**
   * Boot screen (empty feed — the next live batch is still loading). The
   * "revisit previous topics" escape hatch has nothing to go back to, so it is
   * swapped for a quiet hint instead of rendering a dead button.
   */
  booting?: boolean;
  /** Active topic filter groups selected by the user (empty/omitted = unfiltered). */
  selectedTopicGroups?: readonly NarrativeGroup[];
  /** Live servable topic groups from `/api/topics/serving-groups` (null while pending/unavailable). */
  servingTopicGroups?: readonly NarrativeGroup[] | null;
  /** Optional score-free ranked group order from `/api/topics/ranked-catalog`. */
  rankedTopicGroups?: readonly NarrativeGroup[] | null;
  onRevisitLastTopic: () => void;
  onRetryLoadMoreTopics: () => void;
}

export const LoadingSlide: React.FC<LoadingSlideProps> = ({
  readTodayCount = 0,
  isLoadingMoreTopics = false,
  isWaitingForNextTopic = false,
  loadMoreFailed = false,
  canRevisitLastTopic = true,
  completing = false,
  booting = false,
  selectedTopicGroups,
  servingTopicGroups = null,
  rankedTopicGroups = null,
  onRevisitLastTopic,
  onRetryLoadMoreTopics,
}) => {
  const { isWide, isTabletPortrait } = useLayoutMode();
  const isActivelyLoading = isLoadingMoreTopics || isWaitingForNextTopic || !loadMoreFailed;
  const [progress, setProgress] = useState(completing ? 1 : 0.24);

  useEffect(() => {
    if (completing) {
      setProgress(1);
      return;
    }
    if (loadMoreFailed && !isLoadingMoreTopics) {
      setProgress(0.2);
      return;
    }
    if (!isActivelyLoading) return;

    setProgress(0.22);
    const timers: Array<ReturnType<typeof setTimeout>> = [
      setTimeout(() => setProgress(0.48), 180),
      setTimeout(() => setProgress(0.68), 650),
      setTimeout(() => setProgress(0.84), 1450),
      setTimeout(() => setProgress(0.91), 2800),
    ];

    return () => {
      timers.forEach((t) => clearTimeout(t));
    };
  }, [completing, isActivelyLoading, loadMoreFailed, isLoadingMoreTopics]);

  const upcoming = resolveUpcomingGroups({
    selectedGroups: selectedTopicGroups,
    servingGroups: servingTopicGroups,
    rankedGroups: rankedTopicGroups,
  });

  const showErrorState = loadMoreFailed && !isLoadingMoreTopics;
  const headline = showErrorState ? 'Archive temporarily quiet' : 'Shuffling new stories';
  const subtext = showErrorState
    ? 'No new stories arrived right now. Try loading again or revisit a previous topic.'
    : booting
      ? 'Fresh stories are picked and ready in a moment.'
      : 'Next card is ready in a few seconds.';

  if (isWide || isTabletPortrait) {
    const skeletonCard = (
      <div
        className="w-full bg-white rounded-[28px] p-5 flex flex-col gap-4 shadow-[0_8px_28px_rgba(16,35,26,0.06)] min-w-0"
        aria-hidden="true"
      >
        <div className="w-full h-[220px] rounded-[16px] riffle-skeleton-shimmer" />
        <div className="h-[14px] w-[110px] rounded-[7px] riffle-skeleton-shimmer" />
        <div className="flex flex-col gap-2.5">
          <div className="h-[24px] w-full rounded-[6px] riffle-skeleton-shimmer" />
          <div className="h-[24px] w-[70%] rounded-[6px] riffle-skeleton-shimmer" />
        </div>
        <div className="flex flex-col gap-2">
          <div className="h-[14px] w-full rounded-[7px] riffle-skeleton-shimmer" />
          <div className="h-[14px] w-[84%] rounded-[7px] riffle-skeleton-shimmer" />
        </div>
      </div>
    );

    return (
      <div
        className="w-full h-full snap-start bg-[#F7F6F1] flex flex-col select-none relative overflow-hidden"
        role="status"
        aria-live="polite"
      >
        <TopBar />

        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar max-w-[760px] mx-auto w-full flex flex-col items-stretch justify-center gap-6 px-6 pb-8">
          {/* Progress & Copy */}
          <div className="w-full flex flex-col text-left gap-4">
            <p className="text-[14px] font-sans font-normal text-[#4F5F55] tabular-nums">
              {readTodayCount} read today
            </p>

            <h1 className="font-display font-semibold text-[#10231A] leading-[1.08] tracking-[-0.02em] text-[36px] lg:text-[44px] xl:text-[56px] text-balance">
              {headline}
            </h1>

            <p className="text-[16px] lg:text-[18px] xl:text-[19px] font-sans font-normal text-[#4F5F55] leading-[1.5]">
              {subtext}
            </p>

            <div
              role="progressbar"
              aria-label="Loading next stories"
              aria-valuenow={Math.round(progress * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
              className="w-full h-[6px] rounded-[3px] bg-[#DDE4D8] overflow-hidden"
            >
              <div
                className={`h-full w-full rounded-[3px] origin-left transition-transform duration-700 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                  showErrorState ? 'bg-[#5B6B61]/45' : 'bg-[#3E7B52]'
                }`}
                style={{ transform: `scaleX(${progress})` }}
              />
            </div>

            {showErrorState && (
              <button
                type="button"
                onClick={onRetryLoadMoreTopics}
                className="self-start inline-flex items-center gap-2 min-h-[44px] px-5 rounded-[14px] bg-[#E8EFE4] hover:bg-[#CFE8D5] text-[#10231A] text-[14px] font-sans font-semibold transition-colors cursor-pointer active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
              >
                <RotateCw className="w-4 h-4 shrink-0 text-[#1F7A4D]" />
                <span>Try again</span>
              </button>
            )}

            {upcoming.groups.length > 0 && (
              <div className="flex flex-col gap-2.5">
                <p className="text-[14px] font-sans font-semibold text-[#4F5F55]">
                  Coming up
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {upcoming.groups.map((group, idx) => (
                    <span
                      key={group}
                      className="inline-flex items-center gap-2 px-3.5 py-2 lg:px-4 lg:py-2.5 rounded-full bg-[#E8EFE4] text-[14px] lg:text-[15px] font-sans font-medium text-[#25422F] whitespace-nowrap shrink-0"
                    >
                      <span
                        className="w-2 h-2 rounded-full shrink-0 bg-[#3E7B52] riffle-dot-pulse"
                        style={{ animationDelay: `${idx * 0.3}s` }}
                        aria-hidden="true"
                      />
                      <span>{TOPIC_PICKER_SHORT_LABELS[group]}</span>
                    </span>
                  ))}
                  {upcoming.overflowCount > 0 && (
                    <span className="inline-flex items-center px-3.5 py-2 lg:px-4 lg:py-2.5 rounded-full bg-[#E8EFE4] text-[14px] lg:text-[15px] font-sans font-medium text-[#4F5F55] whitespace-nowrap shrink-0 tabular-nums">
                      +{upcoming.overflowCount} more
                    </span>
                  )}
                </div>
              </div>
            )}

            {!booting && (
              <button
                type="button"
                onClick={onRevisitLastTopic}
                disabled={!canRevisitLastTopic}
                className="self-start mt-1 xl:mt-3 min-h-[52px] px-5 lg:px-6 xl:px-7 py-2.5 rounded-[14px] bg-[#18623D] hover:bg-[#134C2F] disabled:opacity-50 text-white font-sans font-semibold text-[15px] xl:text-[16px] inline-flex items-center justify-center gap-2 active:scale-[0.98] transition-colors cursor-pointer lg:whitespace-nowrap max-w-full focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
                title="Go back up to the previous topic"
              >
                <ArrowUp className="w-4 h-4 shrink-0 stroke-[2.25]" />
                <span>Revisit previous topics while you wait</span>
              </button>
            )}
          </div>

          {skeletonCard}
        </div>
      </div>
    );
  }

  return (
    <div
      className="w-full h-full snap-start bg-[#F7F5EE] flex flex-col select-none relative overflow-hidden"
      role="status"
      aria-live="polite"
    >
      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col justify-between px-6 sm:px-8 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] max-w-xl mx-auto w-full">
        {/* Top Section: Read count, headline, subtext, progress bar */}
        <div className="w-full text-left pt-1">
          <p className="text-[13px] font-sans font-normal text-[#5B6B61] tabular-nums">
            {readTodayCount} read today
          </p>

          <h2 className="mt-1.5 text-[27px] sm:text-[31px] font-display font-bold text-[#10231A] leading-[1.14] tracking-tight text-balance">
            {headline}
          </h2>

          <p className="mt-1.5 text-[14.5px] sm:text-[15px] font-sans font-normal text-[#5B6B61] leading-[1.45]">
            {subtext}
          </p>

          {/* Linear Progress Track */}
          <div className="mt-3.5 w-full h-[5px] rounded-full bg-[#DCE6DC] overflow-hidden">
            <div
              className={`h-full w-full rounded-full origin-left transition-transform duration-700 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                showErrorState ? 'bg-[#5B6B61]/45' : 'bg-[#1F7A4D]'
              }`}
              style={{ transform: `scaleX(${progress})` }}
            />
          </div>

          {showErrorState && (
            <button
              type="button"
              onClick={onRetryLoadMoreTopics}
              className="mt-3.5 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#E6EFE6] hover:bg-[#CFE8D5] text-[#10231A] text-[13px] font-sans font-semibold transition-colors cursor-pointer active:scale-[0.98]"
            >
              <RotateCw className="w-3.5 h-3.5 shrink-0 text-[#1F7A4D]" />
              <span>Try again</span>
            </button>
          )}
        </div>

        {/* Middle Section: Skeleton Preview Card + Coming Up */}
        <div className="w-full my-3 sm:my-4 flex flex-col">
          <div
            className="w-full rounded-[22px] bg-white p-4 sm:p-5 border border-[#10231A]/5 shadow-[0_8px_28px_rgba(16,35,26,0.06)]"
            aria-hidden="true"
          >
            {/* Media Skeleton */}
            <div className="w-full aspect-[16/9] rounded-[14px] riffle-skeleton-shimmer" />

            {/* Kicker Skeleton */}
            <div className="mt-3.5 h-3 w-24 rounded-full riffle-skeleton-shimmer" />

            {/* Headline Skeleton (2 lines) */}
            <div className="mt-3 h-5 w-full rounded-[6px] riffle-skeleton-shimmer" />
            <div className="mt-2 h-5 w-[72%] rounded-[6px] riffle-skeleton-shimmer" />

            {/* Body Summary Skeleton (2 lines) */}
            <div className="mt-3.5 h-3 w-full rounded-full riffle-skeleton-shimmer" />
            <div className="mt-2 h-3 w-[84%] rounded-full riffle-skeleton-shimmer" />
          </div>

          {/* Coming up categories */}
          {upcoming.groups.length > 0 && (
            <div className="mt-5 text-left">
              <p className="text-[13.5px] font-sans font-semibold text-[#47574E] mb-2.5">
                Coming up
              </p>
              <div className="flex flex-wrap items-center gap-2.5">
                {upcoming.groups.map((group, idx) => (
                  <span
                    key={group}
                    className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#E6EFE6] text-[13px] font-sans font-medium text-[#10231A] whitespace-nowrap shrink-0"
                  >
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        idx === 0 ? 'bg-[#1F7A4D]' : 'bg-[#A6BFA9]'
                      }`}
                      aria-hidden="true"
                    />
                    <span>{TOPIC_PICKER_SHORT_LABELS[group]}</span>
                  </span>
                ))}
                {upcoming.overflowCount > 0 && (
                  <span className="inline-flex items-center px-3.5 py-1.5 rounded-full bg-[#E6EFE6] text-[13px] font-sans font-medium text-[#47574E] whitespace-nowrap shrink-0 tabular-nums">
                    +{upcoming.overflowCount} more
                  </span>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Bottom CTA: Arrow pointing up to revisit the last topic. On the boot
            screen there is nothing above to revisit, so the CTA is replaced by
            a quiet line instead of a dead button. */}
        {booting ? (
          <p className="w-full pt-2 text-[13px] font-sans text-[#5B6B61]">
            Loading fresh stories…
          </p>
        ) : (
          <div className="w-full pt-2">
            <button
              type="button"
              onClick={onRevisitLastTopic}
              disabled={!canRevisitLastTopic}
              className="w-full h-[52px] rounded-[14px] bg-[#18623D] hover:bg-[#134C2F] disabled:opacity-50 text-[#F7F5EE] font-sans font-semibold text-[14.5px] sm:text-[15px] inline-flex items-center justify-center gap-2 shadow-sm active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
              title="Go back up to the previous topic"
            >
              <ArrowUp className="w-4 h-4 shrink-0 stroke-[2.25]" />
              <span>Revisit previous topics while you wait</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
