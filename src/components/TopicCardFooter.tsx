import React from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, Check } from 'lucide-react';

export interface TopicCardFooterProps {
  currentIndex: number;       // 0 for Overview/Hook, 1..N for Facts
  totalCards: number;         // Total cards in topic row
  onPrevFact?: () => void;
  onNextFact?: () => void;
  onScrollNextTopic: () => void;
  onSelectCardIndex?: (index: number) => void;
  isLoadingNextTopic?: boolean;
}

/**
 * Calculates window of dots for Instagram-style shrinking dot progress
 */
function getInstagramDotIndices(currentIndex: number, totalCards: number) {
  const windowSize = 5;
  const half = Math.floor(windowSize / 2);
  let start = Math.max(0, Math.min(currentIndex - half, totalCards - windowSize));
  const end = Math.min(start + windowSize, totalCards);

  const dots = [];
  for (let i = start; i < end; i++) {
    const dist = Math.abs(i - currentIndex);
    let scaleClass = 'scale-100';
    let opacityClass = 'opacity-100';

    if (dist === 1) {
      scaleClass = 'scale-90';
      opacityClass = 'opacity-80';
    } else if (dist >= 2) {
      scaleClass = 'scale-70';
      opacityClass = 'opacity-60';
    }

    dots.push({ index: i, scaleClass, opacityClass });
  }
  return dots;
}

export const TopicCardFooter: React.FC<TopicCardFooterProps> = ({
  currentIndex,
  totalCards,
  onPrevFact,
  onNextFact,
  onScrollNextTopic,
  onSelectCardIndex,
  isLoadingNextTopic = false,
}) => {
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex < totalCards - 1;

  return (
    <footer className="w-full shrink-0 z-30 select-none px-5 sm:px-6 pt-2.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] bg-[#FAFAFA]">
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 w-full">
        {/* Left: Compact Back button pinned to the far left (shown on slide > 0) */}
        <div className="flex items-center justify-start gap-1.5 min-w-0">
          {hasPrev && (
            <button
              type="button"
              onClick={onPrevFact}
              className="w-9 h-9 inline-flex items-center justify-center rounded-full border border-[#E5E5E5] bg-white hover:bg-neutral-100 text-neutral-700 hover:text-neutral-950 transition-colors cursor-pointer shrink-0 active:scale-95"
              title="Go to previous slide"
              aria-label="Go to previous slide"
            >
              <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
            </button>
          )}
        </div>

        {/* Center: Topic ↓ + progress dot bar indicator + 1/N monospace counter */}
        <div className="flex items-center justify-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onScrollNextTopic}
            className="inline-flex items-center gap-1 h-9 px-3 rounded-full border border-[#E5E5E5] bg-white hover:bg-neutral-100 text-xs font-mono font-medium text-neutral-700 hover:text-neutral-950 transition-colors cursor-pointer shrink-0 active:scale-95"
            title="Jump down to next topic in feed"
          >
            <span>Topic</span>
            <ArrowDown className="w-3.5 h-3.5 shrink-0 text-neutral-500 animate-soft-bounce" />
          </button>

          <div className="flex items-center gap-1.5 shrink-0" role="tablist" aria-label="Topic slides">
          {totalCards <= 7 ? (
            <div className="flex items-center gap-1.5 shrink-0">
              {Array.from({ length: totalCards }).map((_, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => onSelectCardIndex?.(i)}
                  aria-label={`Slide ${i + 1} of ${totalCards}`}
                  className={`block rounded-full transition-all duration-200 cursor-pointer ${
                    i === currentIndex
                      ? 'w-4 h-1.5 bg-[#141414]'
                      : 'w-1.5 h-1.5 bg-neutral-300 hover:bg-neutral-500'
                  }`}
                />
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-1 shrink-0">
              {getInstagramDotIndices(currentIndex, totalCards).map(({ index, scaleClass, opacityClass }) => (
                <button
                  key={index}
                  type="button"
                  onClick={() => onSelectCardIndex?.(index)}
                  aria-label={`Slide ${index + 1} of ${totalCards}`}
                  className={`block rounded-full transition-all duration-200 cursor-pointer ${scaleClass} ${opacityClass} ${
                    index === currentIndex
                      ? 'w-4 h-1.5 bg-[#141414]'
                      : 'w-1.5 h-1.5 bg-neutral-300 hover:bg-neutral-500'
                  }`}
                />
              ))}
            </div>
          )}
          <span className="text-[11px] font-mono text-neutral-500 tabular-nums ml-0.5 select-none">
            {currentIndex + 1}/{totalCards}
          </span>
          </div>
        </div>

        {/* Right: Primary CTA pill button (Next → / Done ✓) */}
        <div className="flex items-center justify-end shrink-0">
          <button
            type="button"
            onClick={hasNext ? onNextFact : onScrollNextTopic}
            className="h-9 px-4 inline-flex items-center justify-center gap-1.5 rounded-full text-xs font-mono font-medium transition-all cursor-pointer active:scale-95 bg-[#141414] text-white hover:bg-neutral-800 shrink-0"
            title={hasNext ? 'Advance to next slide' : 'Finished topic — jump to next topic'}
          >
            {isLoadingNextTopic && !hasNext ? (
              <div className="w-3.5 h-3.5 rounded-full border-2 border-white border-t-transparent animate-spin shrink-0" />
            ) : hasNext ? (
              <>
                <span>Next</span>
                <ArrowRight className="w-3.5 h-3.5 shrink-0" />
              </>
            ) : (
              <>
                <span>Done</span>
                <Check className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
              </>
            )}
          </button>
        </div>
      </div>
    </footer>
  );
};
