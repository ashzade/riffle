import React from 'react';
import { ArrowDown, ArrowLeft, ArrowRight } from 'lucide-react';

export interface TopicCardFooterProps {
  currentIndex: number;       // 0 for Overview/Hook, 1..N for Facts
  totalCards: number;         // Total cards in topic row
  onPrevFact?: () => void;
  onNextFact?: () => void;
  onScrollNextTopic: () => void;
  isLoadingNextTopic?: boolean;
}

export const TopicCardFooter: React.FC<TopicCardFooterProps> = ({
  currentIndex,
  totalCards,
  onPrevFact,
  onNextFact,
  onScrollNextTopic,
  isLoadingNextTopic = false,
}) => {
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex < totalCards - 1;
  const isLastCard = currentIndex >= totalCards - 1;

  return (
    <footer className="flex items-center justify-between shrink-0 pt-3 pb-[max(0.25rem,env(safe-area-inset-bottom))] z-20 w-full select-none">
      {/* LEFT CLUSTER: Fixed-coordinate horizontal fact navigation */}
      <div className="flex items-center gap-1.5 sm:gap-2">
        {/* Slot 1: Previous Fact
            Uses fixed width (w-[82px] sm:w-[104px]) and invisible on Card 0
            so that Slot 2 (Next Fact) NEVER moves by even 1px across cards. */}
        <button
          onClick={onPrevFact}
          disabled={!hasPrev}
          aria-hidden={!hasPrev}
          tabIndex={hasPrev ? 0 : -1}
          className={`h-8 w-[82px] sm:w-[104px] inline-flex items-center justify-center gap-1 sm:gap-1.5 rounded-lg text-xs font-mono transition-all ${
            hasPrev
              ? 'text-neutral-600 hover:text-neutral-950 hover:bg-neutral-100 cursor-pointer active:scale-95'
              : 'invisible pointer-events-none'
          }`}
          title="Return to previous fact"
        >
          <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden sm:inline">Previous</span>
          <span className="sm:hidden">Prev</span>
        </button>

        {/* Slot 2: Next Fact
            Fixed width (w-[88px] sm:w-[108px]), locked at the exact same horizontal position. */}
        <button
          onClick={hasNext ? onNextFact : onScrollNextTopic}
          className={`h-8 w-[96px] sm:w-[108px] inline-flex items-center justify-center gap-1 sm:gap-1.5 rounded-lg text-xs font-mono font-medium transition-all cursor-pointer active:scale-95 ${
            hasNext
              ? 'bg-neutral-950 text-white hover:bg-neutral-800 shadow-2xs'
              : 'bg-neutral-100 text-neutral-600 hover:bg-neutral-200 hover:text-neutral-950 border border-neutral-200/80'
          }`}
          title={hasNext ? "Advance to next fact" : "Finished facts — jump to next topic"}
        >
          <span className="hidden sm:inline whitespace-nowrap">{hasNext ? 'Next Fact' : 'Next Topic'}</span>
          <span className="sm:hidden whitespace-nowrap">{hasNext ? 'Next' : 'Next Topic'}</span>
          {hasNext ? (
            <ArrowRight className="w-3.5 h-3.5 shrink-0" />
          ) : isLoadingNextTopic ? (
            <div className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin shrink-0" />
          ) : (
            <ArrowDown className="w-3.5 h-3.5 shrink-0 animate-soft-bounce" />
          )}
        </button>
      </div>

      {/* RIGHT: Next Topic button moved to the bottom right in place of wiki link */}
      <button
        onClick={onScrollNextTopic}
        className={`h-8 px-3 sm:px-3.5 inline-flex items-center gap-1.5 rounded-full border text-xs font-mono uppercase tracking-wider transition-all cursor-pointer active:scale-95 shrink-0 whitespace-nowrap ${
          isLastCard
            ? 'border-neutral-950 bg-neutral-950 text-white font-medium shadow-xs'
            : 'border-neutral-200 text-neutral-600 hover:text-neutral-950 hover:border-neutral-400 bg-white'
        }`}
        title="Jump down to next topic in feed"
      >
        <span className="hidden sm:inline">Next Topic</span>
        <span className="sm:hidden">Topic</span>
        {isLoadingNextTopic ? (
          <div className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin shrink-0" />
        ) : (
          <ArrowDown className="w-3.5 h-3.5 shrink-0 animate-soft-bounce" />
        )}
      </button>
    </footer>
  );
};
