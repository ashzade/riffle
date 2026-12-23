import React from 'react';
import { ArrowLeft } from 'lucide-react';
import { useReadingIdle } from '../hooks/useReadingIdle';
import { FooterProgressHairline } from './FooterProgressHairline';

export interface TopicCardFooterProps {
  currentIndex: number;       // 0 for Overview/Hook, 1..N for Facts
  totalCards: number;         // Total cards in topic row
  onPrevFact?: () => void;
  onNextFact?: () => void;
  onScrollNextTopic: () => void;
  onSelectCardIndex?: (index: number) => void;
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
  const hasPrev = currentIndex > 0 && Boolean(onPrevFact);
  const hasNext = currentIndex < totalCards - 1;
  const { isReading, restore } = useReadingIdle(`${currentIndex}:${totalCards}`);

  const quietTransition = isReading
    ? 'transition-[color,opacity,background-color] duration-500 ease-out'
    : 'transition-[color,opacity,background-color] duration-150 ease-out';

  const secondaryColor = isReading
    ? 'text-[#68756D] hover:text-[#10231A]'
    : 'text-[#4A5950] hover:text-[#10231A]';

  return (
    <footer
      data-reading-state={isReading ? 'reading' : 'rest'}
      onPointerDown={restore}
      onPointerEnter={restore}
      onFocus={restore}
      className="w-full shrink-0 z-30 select-none bg-white"
    >
      <FooterProgressHairline
        currentIndex={currentIndex}
        totalCards={totalCards}
        isReading={isReading}
      />

      <div className="flex items-center justify-between gap-3 w-full px-3.5 sm:px-6 pt-2.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]">
        {/* Left: Back arrow + Skip text link (borderless quiet controls) */}
        <div className="flex items-center justify-start gap-2 sm:gap-3 shrink-0">
          <button
            type="button"
            onClick={hasPrev ? onPrevFact : undefined}
            disabled={!hasPrev}
            className={`relative w-11 h-11 inline-flex items-center justify-center rounded-full bg-transparent hover:bg-[#10231A]/5 disabled:hover:bg-transparent disabled:cursor-not-allowed cursor-pointer shrink-0 active:scale-95 disabled:active:scale-100 riffle-motion ${quietTransition} ${secondaryColor} disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2`}
            title="Go to previous slide"
            aria-label="Go to previous slide"
          >
            <ArrowLeft className="w-5 h-5 shrink-0" strokeWidth={1.9} />
          </button>

          <button
            type="button"
            onClick={onScrollNextTopic}
            className={`relative min-h-[44px] px-3 inline-flex items-center justify-center rounded-full bg-transparent hover:bg-[#10231A]/5 text-[15px] font-sans font-medium tracking-[-0.01em] cursor-pointer shrink-0 whitespace-nowrap active:scale-95 riffle-motion ${quietTransition} ${secondaryColor} focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2`}
            title="Skip to the next topic"
          >
            Next
          </button>
        </div>

        {/* Right: Single solid primary CTA (softens to tinted green while reading) */}
        <div className="flex items-center justify-end shrink-0">
          <button
            type="button"
            onClick={hasNext ? onNextFact : onScrollNextTopic}
            className={`relative min-h-[44px] min-w-[96px] px-7 inline-flex items-center justify-center rounded-full text-[15px] font-sans font-semibold tracking-[-0.01em] cursor-pointer whitespace-nowrap shrink-0 active:scale-95 riffle-motion ${quietTransition} ${
              isReading
                ? 'bg-[#E8EFEA] text-[#18623D] hover:bg-[#18623D] hover:text-white'
                : 'bg-[#18623D] text-white hover:bg-[#134C2F]'
            } focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2`}
            title={hasNext ? 'Advance to next slide' : 'Finished topic — jump to next topic'}
          >
            {isLoadingNextTopic && !hasNext ? (
              <span
                aria-label="Loading next topic"
                className={`w-4 h-4 rounded-full border-2 border-t-transparent animate-spin riffle-motion shrink-0 ${
                  isReading ? 'border-[#18623D]' : 'border-white'
                }`}
              />
            ) : hasNext ? (
              'Next'
            ) : (
              'Done'
            )}
          </button>
        </div>
      </div>
    </footer>
  );
};
