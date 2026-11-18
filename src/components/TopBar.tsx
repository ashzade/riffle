import React from 'react';
import { ArrowLeft, Bookmark, ExternalLink } from 'lucide-react';
import { RiffleLogo } from './RiffleLogo';

interface TopBarProps {
  variant?: 'feed' | 'loading';
  topicTitle?: string;
  currentIndex?: number;
  totalSlides?: number;
  sourceLabel?: string;
  sourceUrl?: string;
  showSourceLink?: boolean;
  onSourceClick?: (e: React.MouseEvent) => void;
  savedCount?: number;
  onOpenSaved?: () => void;
  canReturnToFeed?: boolean;
  onBackToFeed?: () => void;
}

const SEGMENT_COUNT = 8;

export const TopBar: React.FC<TopBarProps> = ({
  variant = 'feed',
  topicTitle,
  currentIndex = 0,
  totalSlides = 1,
  sourceLabel = 'Wiki',
  sourceUrl,
  showSourceLink = false,
  onSourceClick,
  savedCount = 0,
  onOpenSaved,
  canReturnToFeed = false,
  onBackToFeed,
}) => {
  const activeSegment =
    totalSlides <= 1
      ? 0
      : Math.min(SEGMENT_COUNT - 1, Math.round((currentIndex / (totalSlides - 1)) * (SEGMENT_COUNT - 1)));

  return (
    <header className="w-full h-[72px] shrink-0 px-8 xl:px-12 max-w-[1440px] mx-auto flex items-center justify-between gap-6 select-none z-30">
      {/* Left: Brand Lockup + Optional Back-to-feed Trail Trigger */}
      <div className="flex-1 min-w-0 flex items-center justify-start gap-3">
        <div className="inline-flex items-center gap-3 shrink-0">
          <RiffleLogo variant="app" size={36} />
          <span className="font-display font-semibold text-[26px] tracking-[-0.02em] leading-none text-[#10231A] whitespace-nowrap">
            Riffle
          </span>
        </div>

        {canReturnToFeed && onBackToFeed && (
          <button
            type="button"
            onClick={onBackToFeed}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-full border border-[#1F7A4D]/40 bg-[#CFE8D5]/55 hover:bg-[#CFE8D5] text-[12px] font-mono font-medium uppercase tracking-[0.08em] text-[#10231A] transition-colors cursor-pointer shrink-0 whitespace-nowrap"
            title="Back to previous feed topic"
          >
            <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
            <span>Back to feed</span>
          </button>
        )}
      </div>

      {/* Center: Topic Title · X of Y + 8-Segment Progress Indicator */}
      <div className="flex-1 max-w-[360px] flex flex-col items-center gap-1.5 min-w-0">
        {variant === 'feed' && topicTitle ? (
          <div className="w-full flex items-center justify-center gap-1.5 text-[11px] font-mono font-medium text-[#5B6B61] truncate">
            <span className="truncate text-[#10231A]">{topicTitle}</span>
            <span aria-hidden="true">·</span>
            <span className="shrink-0 tabular-nums">
              {currentIndex + 1} of {Math.max(1, totalSlides)}
            </span>
          </div>
        ) : null}

        <div
          className="w-full max-w-[320px] grid grid-cols-8 gap-1"
          aria-hidden="true"
        >
          {Array.from({ length: SEGMENT_COUNT }).map((_, i) => {
            const segClass =
              variant === 'loading'
                ? 'bg-[#DDE4D8]'
                : i === activeSegment
                  ? 'bg-[#1F7A4D]'
                  : 'bg-[#CFE8D5]';
            return (
              <span
                key={i}
                className={`block h-1 rounded-[2px] transition-colors duration-200 ${segClass}`}
              />
            );
          })}
        </div>
      </div>

      {/* Right: Saved Topics Drawer Trigger + Source Link */}
      <div className="flex-1 min-w-0 flex items-center justify-end gap-2.5">
        {onOpenSaved && (
          <button
            type="button"
            onClick={onOpenSaved}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-full border border-[#C9CFC8] hover:border-[#1F7A4D] bg-transparent text-[12px] font-mono font-medium uppercase tracking-[0.08em] text-[#10231A] hover:text-[#1F7A4D] transition-colors cursor-pointer shrink-0 whitespace-nowrap active:scale-95 focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
            title="View saved topics on this device"
            aria-label={`Saved topics (${savedCount})`}
          >
            <Bookmark className={`w-4 h-4 shrink-0 ${savedCount > 0 ? 'text-[#1F7A4D] fill-[#1F7A4D]' : ''}`} />
            <span>Saved{savedCount > 0 ? ` (${savedCount})` : ''}</span>
          </button>
        )}

        {showSourceLink && sourceUrl ? (
          <a
            href={sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={onSourceClick}
            className="inline-flex items-center gap-2 min-h-[44px] px-[18px] rounded-full border border-[#C9CFC8] hover:border-[#1F7A4D] bg-transparent text-[12px] font-mono font-medium uppercase tracking-[0.1em] text-[#10231A] hover:text-[#1F7A4D] transition-colors cursor-pointer shrink-0 whitespace-nowrap active:scale-95 focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
            title={`Read full article on ${sourceLabel}`}
            aria-label={`Read full article on ${sourceLabel}`}
          >
            <span>{sourceLabel}</span>
            <ExternalLink className="w-[15px] h-[15px] shrink-0" />
          </a>
        ) : null}
      </div>
    </header>
  );
};
