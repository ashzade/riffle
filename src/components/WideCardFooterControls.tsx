import React from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, Check } from 'lucide-react';

interface WideBackButtonProps {
  currentIndex: number;
  onPrevFact?: () => void;
}

export const WideBackButton: React.FC<WideBackButtonProps> = ({
  currentIndex,
  onPrevFact,
}) => {
  const hasPrev = currentIndex > 0 && Boolean(onPrevFact);

  return (
    <button
      type="button"
      onClick={hasPrev ? onPrevFact : undefined}
      disabled={!hasPrev}
      className="min-h-[44px] xl:min-h-[48px] px-3.5 xl:px-[18px] rounded-full border border-[#C9CFC8] hover:border-[#18623D] bg-transparent text-[#5B6B61] hover:text-[#10231A] disabled:opacity-35 disabled:hover:border-[#C9CFC8] disabled:hover:text-[#5B6B61] disabled:cursor-not-allowed font-mono font-medium text-[12px] uppercase tracking-[0.08em] inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 active:scale-95 disabled:active:scale-100 focus-visible:outline-2 focus-visible:outline-[#18623D] focus-visible:outline-offset-2"
      title="Previous slide (←)"
      aria-label="Previous slide"
    >
      <ArrowLeft className="w-4 h-4 shrink-0" />
      <span>Back</span>
    </button>
  );
};

interface WideNextButtonProps {
  currentIndex: number;
  totalCards: number;
  onNextFact?: () => void;
  onScrollNextTopic: () => void;
  isLoadingNextTopic?: boolean;
}

export const WideNextButton: React.FC<WideNextButtonProps> = ({
  currentIndex,
  totalCards,
  onNextFact,
  onScrollNextTopic,
  isLoadingNextTopic = false,
}) => {
  const hasNext = currentIndex < totalCards - 1;

  return (
    <button
      type="button"
      onClick={hasNext && onNextFact ? onNextFact : onScrollNextTopic}
      className="min-h-[44px] xl:min-h-[48px] px-5 xl:px-7 rounded-full bg-[#18623D] hover:bg-[#134C2F] text-white font-mono font-semibold text-[13px] xl:text-[14px] uppercase tracking-[0.1em] inline-flex items-center justify-center gap-2 transition-colors active:scale-95 cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#18623D] focus-visible:outline-offset-2"
      title={hasNext ? 'Advance to next slide (→)' : 'Finished topic — jump to next topic (↓)'}
    >
      {isLoadingNextTopic && !hasNext ? (
        <span className="w-4 h-4 rounded-full border-2 border-white border-t-transparent animate-spin riffle-motion shrink-0" />
      ) : hasNext ? (
        <>
          <span>Next</span>
          <ArrowRight className="w-4 h-4 shrink-0" />
        </>
      ) : (
        <>
          <span>Done</span>
          <Check className="w-4 h-4 shrink-0 text-[#C6F04A]" />
        </>
      )}
    </button>
  );
};

interface WideTopicButtonProps {
  onScrollNextTopic: () => void;
}

export const WideTopicButton: React.FC<WideTopicButtonProps> = ({ onScrollNextTopic }) => (
  <button
    type="button"
    onClick={onScrollNextTopic}
    className="min-h-[44px] xl:min-h-[48px] px-3.5 xl:px-[18px] rounded-full border border-[#C9CFC8] hover:border-[#18623D] bg-transparent text-[#10231A] hover:text-[#18623D] font-mono font-medium text-[12px] uppercase tracking-[0.08em] inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 active:scale-95 focus-visible:outline-2 focus-visible:outline-[#18623D] focus-visible:outline-offset-2"
    title="Skip to the next topic (↓)"
  >
    <span>Skip</span>
    <ArrowDown className="w-4 h-4 shrink-0" />
  </button>
);

interface WideCardFooterProps {
  currentIndex: number;
  totalCards: number;
  onPrevFact?: () => void;
  onNextFact?: () => void;
  onScrollNextTopic?: () => void;
  isLoadingNextTopic?: boolean;
}

export const WideCardFooter: React.FC<WideCardFooterProps> = ({
  currentIndex,
  totalCards,
  onPrevFact,
  onNextFact,
  onScrollNextTopic,
  isLoadingNextTopic = false,
}) => (
  <div className="shrink-0 border-t border-[#E1E3DC] pt-5 mt-5 flex items-center justify-between gap-2.5 flex-wrap">
    <WideBackButton currentIndex={currentIndex} onPrevFact={onPrevFact} />

    {onScrollNextTopic && (
      <div className="inline-flex items-center gap-2.5 ml-auto shrink-0">
        <WideTopicButton onScrollNextTopic={onScrollNextTopic} />
        <WideNextButton
          currentIndex={currentIndex}
          totalCards={totalCards}
          onNextFact={onNextFact}
          onScrollNextTopic={onScrollNextTopic}
          isLoadingNextTopic={isLoadingNextTopic}
        />
      </div>
    )}
  </div>
);
