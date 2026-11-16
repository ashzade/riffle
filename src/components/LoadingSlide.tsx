import React, { useEffect, useState } from 'react';
import { ArrowUp, RotateCw } from 'lucide-react';

interface LoadingSlideProps {
  readTodayCount?: number;
  isLoadingMoreTopics?: boolean;
  isWaitingForNextTopic?: boolean;
  loadMoreFailed?: boolean;
  canRevisitLastTopic?: boolean;
  completing?: boolean;
  onRevisitLastTopic: () => void;
  onRetryLoadMoreTopics: () => void;
}

const UPCOMING_CATEGORIES = [
  { label: 'History', active: true },
  { label: 'Science', active: false },
  { label: 'Archives', active: false },
] as const;

export const LoadingSlide: React.FC<LoadingSlideProps> = ({
  readTodayCount = 0,
  isLoadingMoreTopics = false,
  isWaitingForNextTopic = false,
  loadMoreFailed = false,
  canRevisitLastTopic = true,
  completing = false,
  onRevisitLastTopic,
  onRetryLoadMoreTopics,
}) => {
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

  const showErrorState = loadMoreFailed && !isLoadingMoreTopics;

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

          <h3 className="mt-1.5 text-[27px] sm:text-[31px] font-display font-bold text-[#10231A] leading-[1.14] tracking-tight text-balance">
            {showErrorState ? 'Archive temporarily quiet' : 'Shuffling new stories'}
          </h3>

          <p className="mt-1.5 text-[14.5px] sm:text-[15px] font-sans font-normal text-[#5B6B61] leading-[1.45]">
            {showErrorState
              ? 'No new stories arrived right now. Try loading again or revisit a previous topic.'
              : 'Next card is ready in a few seconds.'}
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
          <div className="mt-5 text-left">
            <p className="text-[13.5px] font-sans font-semibold text-[#47574E] mb-2.5">
              Coming up
            </p>
            <div className="flex flex-wrap items-center gap-2.5">
              {UPCOMING_CATEGORIES.map((item) => (
                <span
                  key={item.label}
                  className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#E6EFE6] text-[13px] font-sans font-medium text-[#10231A] whitespace-nowrap shrink-0"
                >
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      item.active ? 'bg-[#1F7A4D]' : 'bg-[#A6BFA9]'
                    }`}
                    aria-hidden="true"
                  />
                  <span>{item.label}</span>
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* Bottom CTA: Arrow pointing up to revisit the last topic */}
        <div className="w-full pt-2">
          <button
            type="button"
            onClick={onRevisitLastTopic}
            disabled={!canRevisitLastTopic}
            className="w-full h-[52px] rounded-[14px] bg-[#1F7A4D] hover:bg-[#18623D] disabled:opacity-50 text-[#F7F5EE] font-sans font-semibold text-[14.5px] sm:text-[15px] inline-flex items-center justify-center gap-2 shadow-sm active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
            title="Go back up to the previous topic"
          >
            <ArrowUp className="w-4 h-4 shrink-0 stroke-[2.25]" />
            <span>Revisit previous topics while you wait</span>
          </button>
        </div>
      </div>
    </div>
  );
};
