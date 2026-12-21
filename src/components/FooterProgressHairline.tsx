import React from 'react';

export interface FooterProgressHairlineProps {
  currentIndex: number;
  totalCards: number;
  isReading: boolean;
}

/**
 * Full-width hairline progress bar replacing the footer divider, dots, and
 * slide counter. Shows a solid forest-green indicator bead at rest; softens
 * and hides the bead while reading.
 */
export const FooterProgressHairline: React.FC<FooterProgressHairlineProps> = ({
  currentIndex,
  totalCards,
  isReading,
}) => {
  const safeTotal = Math.max(1, totalCards);
  const safeCurrent = Math.min(safeTotal, Math.max(1, currentIndex + 1));
  const progressPct = Math.min(100, Math.max(0, (safeCurrent / safeTotal) * 100));
  const fillOffsetPct = 100 - progressPct;
  const readingTransition = isReading
    ? 'transition-[opacity,transform] duration-500 ease-out'
    : 'transition-[opacity,transform] duration-150 ease-out';

  return (
    <div
      role="progressbar"
      aria-label="Deck progress"
      aria-valuemin={1}
      aria-valuemax={safeTotal}
      aria-valuenow={safeCurrent}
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
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 w-full riffle-motion transition-transform duration-150 ease-out"
        style={{ transform: `translateX(${progressPct}%)` }}
      >
        <span
          className={`block w-2 h-2 rounded-full bg-[#18623D] absolute top-1/2 left-0 -translate-y-1/2 -translate-x-1/2 riffle-motion ${readingTransition} ${
            isReading ? 'opacity-0 scale-0' : 'opacity-100 scale-100'
          }`}
          style={
            progressPct <= 0
              ? { marginLeft: '4px' }
              : progressPct >= 100
                ? { marginLeft: '-4px' }
                : undefined
          }
        />
      </div>
    </div>
  );
};
