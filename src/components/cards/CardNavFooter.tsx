import React from 'react';
import { ArrowDown, ArrowLeft, ArrowRight } from 'lucide-react';

interface CardNavFooterProps {
  /** Previous-fact handler. Omit to render the slot dimmed (no previous fact). */
  onPrevFact?: () => void;
  /** Next-fact handler. Omit to render the slot dimmed (no next fact). */
  onNextFact?: () => void;
  /** Next-topic handler. Always active. */
  onNextTopic: () => void;
}

/**
 * Fixed 3-slot navigation footer shared by every carousel card.
 *
 * The three actions live in equal-width grid cells (left / center / right), so
 * they sit at fixed screen positions on every card regardless of which are
 * active. This keeps "Next Fact" in the same tap location as the user swipes
 * horizontally, places "Previous Fact" to the left of "Next Fact", and centers
 * "Next Topic" (the vertical axis) between them. An absent action is rendered
 * dimmed rather than removed, so the remaining slots never reflow.
 */
export const CardNavFooter: React.FC<CardNavFooterProps> = ({
  onPrevFact,
  onNextFact,
  onNextTopic,
}) => {
  const canGoPrev = Boolean(onPrevFact);
  const canGoNext = Boolean(onNextFact);

  return (
    <footer className="shrink-0 pt-4 border-t border-neutral-100 z-20">
      <div className="grid grid-cols-3 items-center gap-2">
        {/* Left: Previous Fact (horizontal, back) */}
        <div className="flex justify-start min-w-0 overflow-hidden">
          <button
            onClick={onPrevFact}
            disabled={!canGoPrev}
            className={`inline-flex items-center gap-1 text-[11px] font-mono uppercase tracking-wide whitespace-nowrap transition-colors ${
              canGoPrev ? 'text-neutral-500 hover:text-neutral-950 cursor-pointer' : 'text-neutral-300 cursor-default'
            }`}
          >
            <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
            <span>Previous Fact</span>
          </button>
        </div>

        {/* Center: Next Topic (vertical, down) */}
        <div className="flex justify-center min-w-0 overflow-hidden">
          <button
            onClick={onNextTopic}
            className="inline-flex items-center gap-1 text-[11px] font-mono uppercase tracking-wide whitespace-nowrap text-neutral-500 hover:text-neutral-950 transition-colors cursor-pointer"
            title="Jump down to next topic"
          >
            <span>Next Topic</span>
            <ArrowDown className="w-3 h-3 shrink-0 animate-soft-bounce" />
          </button>
        </div>

        {/* Right: Next Fact (horizontal, forward) */}
        <div className="flex justify-end min-w-0 overflow-hidden">
          <button
            onClick={onNextFact}
            disabled={!canGoNext}
            className={`inline-flex items-center gap-1 text-[11px] font-mono uppercase tracking-wide whitespace-nowrap transition-colors ${
              canGoNext ? 'text-neutral-950 font-medium hover:underline underline-offset-4 cursor-pointer' : 'text-neutral-300 cursor-default'
            }`}
          >
            <span>Next Fact</span>
            <ArrowRight className="w-3.5 h-3.5 shrink-0" />
          </button>
        </div>
      </div>
    </footer>
  );
};
