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
  const start = Math.max(0, Math.min(currentIndex - half, totalCards - windowSize));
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
    <footer className="w-full shrink-0 z-30 select-none px-3.5 sm:px-6 pt-2.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] bg-white border-t border-[#10231A]/8">
      <div className="flex items-center justify-between gap-1.5 sm:gap-2 w-full">
        {/* Left: Prev arrow (slide > 0) + Skip ↓ pill */}
        <div className="flex items-center justify-start gap-1.5 shrink-0">
          {hasPrev && (
            <button
              type="button"
              onClick={onPrevFact}
              // V1 audit (UX §4): transparent 44×44 hit target (after: box
              // pads the 36px circle by 4px per side).
              className="relative riffle-hit-44 w-9 h-9 inline-flex items-center justify-center rounded-full border border-[#10231A]/15 bg-white hover:bg-[#CFE8D5]/55 hover:border-[#1F7A4D]/40 text-[#5B6B61] hover:text-[#10231A] transition-colors cursor-pointer shrink-0 active:scale-95"
              title="Go to previous slide"
              aria-label="Go to previous slide"
            >
              <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
            </button>
          )}
          <button
            type="button"
            onClick={onScrollNextTopic}
            className="relative riffle-hit-44-wide inline-flex items-center gap-1 h-9 px-2.5 sm:px-3 rounded-full border border-[#10231A]/15 bg-white hover:bg-[#CFE8D5]/55 hover:border-[#1F7A4D]/40 text-xs font-mono font-medium uppercase tracking-[0.08em] text-[#5B6B61] hover:text-[#10231A] transition-colors cursor-pointer shrink-0 active:scale-95"
            title="Skip to the next topic"
          >
            <span>Skip</span>
            <ArrowDown className="w-3.5 h-3.5 shrink-0 text-[#18623D]" />
          </button>
        </div>

        {/* Center: progress dot bar indicator */}
        <div className="flex flex-1 min-w-0 items-center justify-center">
          <div className="group/dots flex items-center shrink-0" role="tablist" aria-label="Topic slides">
          {totalCards <= 5 ? (
            <div className="flex items-center gap-0 sm:gap-1.5 shrink-0">
              {Array.from({ length: totalCards }).map((_, i) => (
// story: e06s02 — the button is the target, the span is the paint.
// The dot used to be sized by the classes on the button itself, which made the pressable area
// 4.2x4.2px (measured, 390x844, one of six dots in a row and none of them clearable by 2.5.8's
// spacing exemption at 4-6px gaps). The hit box is now 24x24 — WCAG 2.5.8's floor, which is the
// floor that applies to a pagination dot; the 44px house rule is about pills and icon buttons —
// while the visible paint keeps the geometry the design asks for. Scale and opacity moved to the
// paint too, so a shrunk-looking neighbour no longer shrinks the area a finger can hit.
                <button
                  key={i}
                  type="button"
                  onClick={() => onSelectCardIndex?.(i)}
                  aria-label={`Slide ${i + 1} of ${totalCards}`}
                  className="relative inline-flex w-6 h-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-transparent"
                >
                  <span
                    aria-hidden="true"
                    className={`block rounded-full transition-all duration-200 ${
                      i === currentIndex
                        ? 'w-4 h-1.5 bg-[#1F7A4D]'
                        : 'w-1.5 h-1.5 bg-[#CFE8D5] group-hover/dots:bg-[#5B6B61]'
                    }`}
                  />
                </button>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-0 sm:gap-1 shrink-0">
              {getInstagramDotIndices(currentIndex, totalCards).map(({ index, scaleClass, opacityClass }) => (
                // story: e06s02 — same split as above: 24x24 target, scaled paint.
                <button
                  key={index}
                  type="button"
                  onClick={() => onSelectCardIndex?.(index)}
                  aria-label={`Slide ${index + 1} of ${totalCards}`}
                  className="relative inline-flex w-6 h-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-transparent"
                >
                  <span
                    aria-hidden="true"
                    className={`block rounded-full transition-all duration-200 ${scaleClass} ${opacityClass} ${
                      index === currentIndex
                        ? 'w-4 h-1.5 bg-[#1F7A4D]'
                        : 'w-1.5 h-1.5 bg-[#CFE8D5]'
                    }`}
                  />
                </button>
              ))}
            </div>
          )}
          </div>
        </div>

        {/* Right: Primary CTA pill button (Next → / Done ✓) in Riffle Green */}
        <div className="flex items-center justify-end shrink-0">
          <button
            type="button"
            onClick={hasNext ? onNextFact : onScrollNextTopic}
            className="relative riffle-hit-44-wide h-9 px-3.5 sm:px-4 inline-flex items-center justify-center gap-1.5 rounded-full text-xs font-mono font-medium tracking-[0.06em] transition-all cursor-pointer active:scale-95 bg-[#18623D] text-[#F7F5EE] hover:bg-[#134C2F] shadow-xs shrink-0"
            title={hasNext ? 'Advance to next slide' : 'Finished topic — jump to next topic'}
          >
            {isLoadingNextTopic && !hasNext ? (
              <div className="w-3.5 h-3.5 rounded-full border-2 border-[#F7F5EE] border-t-transparent animate-spin riffle-motion shrink-0" />
            ) : hasNext ? (
              <>
                <span>Next</span>
                <ArrowRight className="w-3.5 h-3.5 shrink-0" />
              </>
            ) : (
              <>
                <span>Done</span>
                <Check className="w-3.5 h-3.5 shrink-0 text-[#C6F04A]" />
              </>
            )}
          </button>
        </div>
      </div>
    </footer>
  );
};
