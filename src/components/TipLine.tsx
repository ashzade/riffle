import React from 'react';
import { X } from 'lucide-react';
import { TipId, TIP_COPY } from '../services/tipService';

interface TipLineProps {
  tipId: TipId;
  onDismiss: (tipId: TipId) => void;
}

/**
 * Unboxed dismissible contextual tip (docs/feed-improvements.md §3, W1.6).
 * A single plain-language line above the card footer — no card, no border,
 * no icon chrome. Dismissal is permanent for that tip.
 */
export const TipLine: React.FC<TipLineProps> = ({ tipId, onDismiss }) => {
  return (
    <div className="shrink-0 w-full flex items-center gap-2 px-4 sm:px-6 py-1.5 bg-[#F7F5EE]">
      <p className="flex-1 min-w-0 text-[12px] font-sans font-normal text-[#5B6B61] leading-snug">
        {TIP_COPY[tipId]}
      </p>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onDismiss(tipId);
        }}
        className="w-6 h-6 rounded-full flex items-center justify-center text-[#5B6B61]/60 hover:text-[#10231A] transition-colors cursor-pointer shrink-0"
        aria-label="Dismiss tip"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
