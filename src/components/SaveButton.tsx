import React from 'react';
import { Bookmark } from 'lucide-react';

interface SaveButtonProps {
  /** The deck's hook card id (bookmark key). Absent → renders nothing. */
  topicId?: string;
  saved: boolean;
  onToggle?: (topicId: string) => void;
  /** Match the neighbouring FeedbackButtons / ShareButton size. */
  size?: 'compact' | 'wide';
  className?: string;
}

/**
 * V1 device-only Save toggle (docs/v2/phase_5 task 2).
 *
 * Purely presentational + optimistic: `saved` comes from the App's local
 * bookmark map (localStorage is the source of truth, updated synchronously
 * by bookmarkService before the UI re-renders — the ≤ 100ms guarantee).
 * Filled Riffle Green (#1F7A4D) when saved. Sized to exactly match the
 * adjacent "…" menu button (same `size`) and sits just left of it.
 */
export const SaveButton: React.FC<SaveButtonProps> = ({
  topicId,
  saved,
  onToggle,
  size = 'compact',
  className = '',
}) => {
  if (!topicId) return null;
  const isWide = size === 'wide';
  // Mirror CardMoreMenu's box + icon sizes exactly so the bookmark is always
  // the same size as the "…" button in the same layout. The `after:` box keeps
  // the transparent 44×44 mobile hit target in sync (V1 audit, UX §4).
  const base = `${isWide ? 'w-11 h-11' : 'w-7 h-7'} relative after:content-[''] after:absolute after:-inset-2 rounded-full border flex items-center justify-center transition-colors active:scale-90 cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2`;
  const iconClass = isWide ? 'w-4 h-4' : 'w-3.5 h-3.5';
  return (
    <button
      type="button"
      onClick={() => onToggle?.(topicId)}
      aria-pressed={saved}
      aria-label={saved ? 'Remove from saved topics' : 'Save this topic on this device'}
      title={saved ? 'Saved on this device' : 'Save on this device'}
      className={`${base} ${
        saved
          ? 'border-[#1F7A4D] bg-[#1F7A4D] text-white'
          : 'border-[#10231A]/15 bg-[#F7F5EE] text-[#5B6B61] hover:text-[#10231A] hover:border-[#1F7A4D]'
      } ${className}`}
    >
      <Bookmark className={`${iconClass} ${saved ? 'fill-current' : ''}`.trim()} />
    </button>
  );
};
