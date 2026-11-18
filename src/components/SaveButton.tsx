import React from 'react';
import { Bookmark } from 'lucide-react';

interface SaveButtonProps {
  isSaved: boolean;
  onToggle: () => void;
  size?: 'compact' | 'wide';
  className?: string;
}

/**
 * Device-local Save toggle (`Bookmark`). Persists locally on the device and
 * syncs to `/api/bookmarks` without requiring an account.
 */
export const SaveButton: React.FC<SaveButtonProps> = ({
  isSaved,
  onToggle,
  size = 'compact',
  className = '',
}) => {
  const isWide = size === 'wide';
  const base = isWide
    ? 'inline-flex items-center justify-center gap-2 min-h-[44px] px-[18px] rounded-full border text-[12px] font-mono font-medium uppercase tracking-[0.1em] transition-colors cursor-pointer active:scale-95 shrink-0 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2'
    : 'inline-flex items-center justify-center gap-1 min-h-[44px] min-w-[44px] px-2.5 rounded-full border text-[10px] font-mono font-medium uppercase tracking-[0.14em] transition-colors cursor-pointer active:scale-95 shrink-0';

  const stateClasses = isSaved
    ? 'border-[#1F7A4D] bg-[#CFE8D5]/75 text-[#1F7A4D]'
    : isWide
      ? 'border-[#C9CFC8] bg-transparent hover:border-[#1F7A4D] text-[#10231A] hover:text-[#1F7A4D]'
      : 'border-[#10231A]/15 bg-[#F7F5EE] hover:border-[#1F7A4D] text-[#10231A] hover:text-[#1F7A4D]';

  const iconClass = isWide ? 'w-[15px] h-[15px]' : 'w-3.5 h-3.5';

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className={`${base} ${stateClasses} ${className}`}
      aria-pressed={isSaved}
      aria-label={isSaved ? 'Remove from saved topics' : 'Save topic on this device'}
      title={isSaved ? 'Saved on this device (tap to remove)' : 'Save topic on this device'}
    >
      <Bookmark className={`${iconClass} ${isSaved ? 'fill-[#1F7A4D]' : ''}`} />
      <span>{isSaved ? 'Saved' : 'Save'}</span>
    </button>
  );
};
