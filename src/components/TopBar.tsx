import React from 'react';
import { ExternalLink } from 'lucide-react';
import { RiffleLogo } from './RiffleLogo';

interface TopBarProps {
  sourceLabel?: string;
  sourceUrl?: string;
  showSourceLink?: boolean;
  onSourceClick?: (e: React.MouseEvent) => void;
  /** Compact 64px header aligned with inset portrait tablet cards. */
  compact?: boolean;
}

export const TopBar: React.FC<TopBarProps> = ({
  sourceLabel = 'Wiki',
  sourceUrl,
  showSourceLink = false,
  onSourceClick,
}) => {
  return (
    <header className="w-full h-16 shrink-0 px-6 flex items-center justify-center select-none z-30">
      <div className="w-full max-w-[760px] flex items-center justify-between gap-6">
        {/* Left: Brand Lockup */}
        <div className="flex-1 min-w-0 flex items-center justify-start">
          <div className="inline-flex items-center shrink-0 gap-2.5">
            <RiffleLogo variant="app" size={30} />
            <span className="font-display font-semibold tracking-[-0.02em] leading-none text-[#10231A] whitespace-nowrap text-[22px]">
              Riffle
            </span>
          </div>
        </div>

        {/* Right: Source Link (Media Card only) or reserved slot aligned with the Saved button */}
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
          ) : (
            <div className="w-11 h-11 shrink-0" aria-hidden="true" />
          )}
        </div>
      </div>
    </header>
  );
};
