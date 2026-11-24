import React from 'react';
import { ExternalLink } from 'lucide-react';
import { RiffleLogo } from './RiffleLogo';

interface TopBarProps {
  variant?: 'feed' | 'loading';
  currentIndex?: number;
  totalSlides?: number;
  sourceLabel?: string;
  sourceUrl?: string;
  showSourceLink?: boolean;
  onSourceClick?: (e: React.MouseEvent) => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  variant = 'feed',
  currentIndex = 0,
  totalSlides = 1,
  sourceLabel = 'Wiki',
  sourceUrl,
  showSourceLink = false,
  onSourceClick,
}) => {
  const progressPct =
    variant === 'loading'
      ? 12
      : Math.min(100, Math.max(6, ((currentIndex + 1) / Math.max(1, totalSlides)) * 100));

  return (
    <header className="w-full h-[72px] shrink-0 px-8 xl:px-12 max-w-[1440px] mx-auto flex items-center justify-between gap-8 select-none z-30">
      {/* Left: Brand Lockup */}
      <div className="flex-1 min-w-0 flex items-center justify-start">
        <div className="inline-flex items-center gap-3 shrink-0">
          <RiffleLogo variant="app" size={36} />
          <span className="font-display font-semibold text-[26px] tracking-[-0.02em] leading-none text-[#10231A] whitespace-nowrap">
            Riffle
          </span>
        </div>
      </div>

      {/* Center: deck progress rail — filled proportionally to the real card position */}
      <div className="flex-1 max-w-[320px]" aria-hidden="true">
        <div className="relative w-full h-1 rounded-full bg-[#DDE4D8] overflow-hidden">
          <div
            className="absolute inset-y-0 left-0 rounded-full bg-[#18623D] transition-[width] duration-300 ease-out"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      {/* Right: Source Link (Media Card only) */}
      <div className="flex-1 min-w-0 flex items-center justify-end">
        {showSourceLink && sourceUrl ? (
          <a
            href={sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={onSourceClick}
            className="inline-flex items-center gap-2 min-h-[44px] px-[18px] rounded-full border border-[#C9CFC8] hover:border-[#18623D] bg-transparent text-[12px] font-mono font-medium uppercase tracking-[0.1em] text-[#10231A] hover:text-[#18623D] transition-colors cursor-pointer shrink-0 whitespace-nowrap active:scale-95 focus-visible:outline-2 focus-visible:outline-[#18623D] focus-visible:outline-offset-2"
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
