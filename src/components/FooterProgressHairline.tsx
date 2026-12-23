import React from 'react';

export interface FooterProgressHairlineProps {
  currentIndex: number;
  totalCards: number;
  isReading: boolean;
}

/**
 * Full-width hairline progress bar replacing the footer divider, dots, and
 * slide counter. Fill tracks completed cards only (first card = 0%); the
 * green fill softens while reading. No bead/scrubber affordance.
 */
export const FooterProgressHairline: React.FC<FooterProgressHairlineProps> = ({
  currentIndex,
  totalCards,
  isReading,
}) => {
  const safeTotal = Math.max(1, totalCards);
  // Completed cards = cards before the current (0-based) card.
  const completed = Math.min(safeTotal, Math.max(0, currentIndex));
  const progressPct = Math.min(100, Math.max(0, (completed / safeTotal) * 100));
  const fillOffsetPct = 100 - progressPct;
  const readingTransition = isReading
    ? 'transition-[opacity,transform] duration-500 ease-out'
    : 'transition-[opacity,transform] duration-150 ease-out';

  return (
    <div
      role="progressbar"
      aria-label="Deck progress"
      aria-valuemin={0}
      aria-valuemax={safeTotal}
      aria-valuenow={completed}
      className="relative w-full h-[2px] bg-[#10231A]/10"
    >
      <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
        <div
          className={`h-full w-full bg-[#18623D] riffle-motion ${readingTransition} ${
            isReading ? 'opacity-40' : 'opacity-100'
          }`}
          style={{ transform: `translateX(-${fillOffsetPct}%)` }}
        />
      </div>
    </div>
  );
};
