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
    <footer className="w-full shrink-0 z-30 select-none px-4 sm:px-6 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white/95 backdrop-blur-md border-t border-neutral-200/90 shadow-2xs">
      {/* Set 1 § 3.1: Fixed 3-Column Docked Layout with ZERO horizontal layout shift */}
      <div className="grid grid-cols-[5rem_1fr_5rem] items-center gap-2 max-w-xl mx-auto w-full">
        {/* Set 1 § 3.2: Persistent Left Slot (← Back, fixed-width w-20).
            On Slide 1, set opacity: 0 / pointer-events: none so space is preserved and neighboring elements never jump. */}
        <div className="w-20 flex justify-start shrink-0">
          <button
            onClick={onPrevFact}
            disabled={!hasPrev}
            aria-hidden={!hasPrev}
            tabIndex={hasPrev ? 0 : -1}
            className={`w-20 h-9 inline-flex items-center justify-center gap-1 rounded-xl text-xs font-mono font-medium border border-neutral-200/90 bg-white hover:bg-neutral-100 hover:text-neutral-950 text-neutral-700 transition-all cursor-pointer active:scale-95 shadow-2xs ${
              hasPrev ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
            }`}
            title="Go to previous slide"
          >
            <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
            <span>Back</span>
          </button>
        </div>

        {/* Set 1 § 3.3: Center Slot (Topic Selector + Scaling Dots) */}
        <div className="flex-1 min-w-0 flex items-center justify-center gap-1.5 sm:gap-2 overflow-hidden px-1">
          {/* Topic ↓ selector */}
          <button
            onClick={onScrollNextTopic}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-mono font-medium text-neutral-700 hover:text-neutral-950 hover:bg-neutral-100 transition-colors cursor-pointer shrink-0 border border-transparent hover:border-neutral-200"
            title="Jump down to next topic in feed"
          >
            <span>Topic</span>
            <ArrowDown className="w-3.5 h-3.5 shrink-0 text-neutral-500 animate-soft-bounce" />
          </button>

          <span className="text-neutral-300 font-mono text-xs select-none">·</span>

          {/* Scaling Dots:
              <= 7 slides: Render fixed dot indicators.
              > 7 slides: Auto-switch to Instagram-style shrinking dots with numerical count. */}
          {totalCards <= 7 ? (
            <div className="flex items-center gap-1.5 shrink-0" role="tablist" aria-label="Topic slides">
              {Array.from({ length: totalCards }).map((_, i) => (
                <button
                  key={i}
                  onClick={() => onSelectCardIndex?.(i)}
                  aria-label={`Slide ${i + 1} of ${totalCards}`}
                  className={`block rounded-full transition-all duration-200 cursor-pointer ${
                    i === currentIndex
                      ? 'w-3.5 h-1.5 bg-neutral-950'
                      : 'w-1.5 h-1.5 bg-neutral-300 hover:bg-neutral-500'
                  }`}
                />
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-1.5 shrink-0" role="tablist" aria-label="Topic slides">
              <div className="flex items-center gap-1">
                {getInstagramDotIndices(currentIndex, totalCards).map(({ index, scaleClass, opacityClass }) => (
                  <button
                    key={index}
                    onClick={() => onSelectCardIndex?.(index)}
                    aria-label={`Slide ${index + 1} of ${totalCards}`}
                    className={`block rounded-full transition-all duration-200 cursor-pointer ${scaleClass} ${opacityClass} ${
                      index === currentIndex
                        ? 'w-3.5 h-1.5 bg-neutral-950'
                        : 'w-1.5 h-1.5 bg-neutral-400 hover:bg-neutral-600'
                    }`}
                  />
                ))}
              </div>
              <span className="text-[11px] font-mono text-neutral-500 tabular-nums ml-0.5 select-none">
                {currentIndex + 1}/{totalCards}
              </span>
            </div>
          )}
        </div>

        {/* Set 1 § 3.4: Persistent Right Slot (Next →, fixed-width w-20).
            On the final card, the text updates in place to Done ✓ without altering button width or bar structure. */}
        <div className="w-20 flex justify-end shrink-0">
          <button
            onClick={hasNext ? onNextFact : onScrollNextTopic}
            className="w-20 h-9 inline-flex items-center justify-center gap-1 rounded-xl text-xs font-mono font-medium transition-all cursor-pointer active:scale-95 shadow-2xs bg-neutral-950 text-white hover:bg-neutral-800"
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
