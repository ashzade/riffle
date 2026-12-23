import React from 'react';
import { ArrowLeft } from 'lucide-react';
import { useReadingIdle } from '../hooks/useReadingIdle';
import { FooterProgressHairline } from './FooterProgressHairline';

interface WideBackButtonProps {
  currentIndex: number;
  onPrevFact?: () => void;
  isReading?: boolean;
}

export const WideBackButton: React.FC<WideBackButtonProps> = ({
  currentIndex,
  onPrevFact,
  isReading = false,
}) => {
  const hasPrev = currentIndex > 0 && Boolean(onPrevFact);
  const transition = isReading
    ? 'transition-[color,opacity,background-color] duration-500 ease-out'
    : 'transition-[color,opacity,background-color] duration-150 ease-out';

  return (
    <button
      type="button"
      onClick={hasPrev ? onPrevFact : undefined}
      disabled={!hasPrev}
      className={`w-11 h-11 xl:w-12 xl:h-12 rounded-full bg-transparent hover:bg-[#10231A]/5 disabled:hover:bg-transparent disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center justify-center cursor-pointer shrink-0 active:scale-95 disabled:active:scale-100 riffle-motion ${transition} ${
        isReading
          ? 'text-[#68756D] hover:text-[#10231A]'
          : 'text-[#4A5950] hover:text-[#10231A]'
      } focus-visible:outline-2 focus-visible:outline-[#18623D] focus-visible:outline-offset-2`}
      title="Previous slide (←)"
      aria-label="Previous slide"
    >
      <ArrowLeft className="w-5 h-5 shrink-0" strokeWidth={1.9} />
    </button>
  );
};

interface WideNextButtonProps {
  currentIndex: number;
  totalCards: number;
  onNextFact?: () => void;
  onScrollNextTopic: () => void;
  isLoadingNextTopic?: boolean;
  isReading?: boolean;
}

export const WideNextButton: React.FC<WideNextButtonProps> = ({
  currentIndex,
  totalCards,
  onNextFact,
  onScrollNextTopic,
  isLoadingNextTopic = false,
  isReading = false,
}) => {
  const hasNext = currentIndex < totalCards - 1;
  const transition = isReading
    ? 'transition-[color,opacity,background-color] duration-500 ease-out'
    : 'transition-[color,opacity,background-color] duration-150 ease-out';

  return (
    <button
      type="button"
      onClick={hasNext && onNextFact ? onNextFact : onScrollNextTopic}
      className={`min-h-[44px] xl:min-h-[48px] min-w-[104px] xl:min-w-[116px] px-7 xl:px-8 rounded-full font-sans font-semibold text-[15px] xl:text-[16px] tracking-[-0.01em] inline-flex items-center justify-center active:scale-95 cursor-pointer whitespace-nowrap shrink-0 riffle-motion ${transition} ${
        isReading
          ? 'bg-[#E8EFEA] text-[#18623D] hover:bg-[#18623D] hover:text-white'
          : 'bg-[#18623D] text-white hover:bg-[#134C2F]'
      } focus-visible:outline-2 focus-visible:outline-[#18623D] focus-visible:outline-offset-2`}
      title={hasNext ? 'Advance to next slide (→)' : 'Finished topic — jump to next topic (↓)'}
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
  );
};

interface WideTopicButtonProps {
  onScrollNextTopic: () => void;
  isReading?: boolean;
}

export const WideTopicButton: React.FC<WideTopicButtonProps> = ({
  onScrollNextTopic,
  isReading = false,
}) => {
  const transition = isReading
    ? 'transition-[color,opacity,background-color] duration-500 ease-out'
    : 'transition-[color,opacity,background-color] duration-150 ease-out';

  return (
    <button
      type="button"
      onClick={onScrollNextTopic}
      className={`min-h-[44px] xl:min-h-[48px] px-3.5 rounded-full bg-transparent hover:bg-[#10231A]/5 font-sans font-medium text-[15px] xl:text-[16px] tracking-[-0.01em] inline-flex items-center justify-center cursor-pointer whitespace-nowrap shrink-0 active:scale-95 riffle-motion ${transition} ${
        isReading
          ? 'text-[#68756D] hover:text-[#10231A]'
          : 'text-[#4A5950] hover:text-[#10231A]'
      } focus-visible:outline-2 focus-visible:outline-[#18623D] focus-visible:outline-offset-2`}
      title="Skip to the next topic (↓)"
    >
      Skip
    </button>
  );
};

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
}) => {
  const { isReading, restore } = useReadingIdle(`${currentIndex}:${totalCards}`);

  return (
    <div
      data-reading-state={isReading ? 'reading' : 'rest'}
      onPointerDown={restore}
      onPointerEnter={restore}
      onFocus={restore}
      className="shrink-0 mt-5 select-none"
    >
      <FooterProgressHairline
        currentIndex={currentIndex}
        totalCards={totalCards}
        isReading={isReading}
      />

      <div className="pt-4 flex items-center justify-between gap-3">
        <div className="flex items-center justify-start gap-2 sm:gap-3 shrink-0">
          <WideBackButton
            currentIndex={currentIndex}
            onPrevFact={onPrevFact}
            isReading={isReading}
          />
          {onScrollNextTopic && (
            <WideTopicButton
              onScrollNextTopic={onScrollNextTopic}
              isReading={isReading}
            />
          )}
        </div>

        {onScrollNextTopic && (
          <WideNextButton
            currentIndex={currentIndex}
            totalCards={totalCards}
            onNextFact={onNextFact}
            onScrollNextTopic={onScrollNextTopic}
            isLoadingNextTopic={isLoadingNextTopic}
            isReading={isReading}
          />
        )}
      </div>
    </div>
  );
};
