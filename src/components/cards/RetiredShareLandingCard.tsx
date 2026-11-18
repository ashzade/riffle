import React from 'react';
import { Archive, ArrowDown, Sparkles } from 'lucide-react';

interface RetiredShareLandingCardProps {
  archivedTitle?: string | null;
  todayTopicTitle?: string | null;
  onExploreTodaysTopic: () => void;
}

export const RetiredShareLandingCard: React.FC<RetiredShareLandingCardProps> = ({
  archivedTitle,
  todayTopicTitle,
  onExploreTodaysTopic,
}) => {
  return (
    <section
      className="relative w-full h-full max-h-full snap-start shrink-0 overflow-hidden bg-[#F7F5EE] flex flex-col items-center justify-center p-6 sm:p-10 select-none"
      style={{
        backgroundImage:
          'radial-gradient(ellipse 85% 45% at 50% 0%, rgba(207, 232, 213, 0.7) 0%, rgba(247, 245, 238, 0) 75%)',
      }}
    >
      <div className="w-full max-w-lg rounded-[28px] bg-white border border-[#10231A]/12 shadow-[0_12px_40px_rgba(16,35,26,0.08)] p-8 sm:p-10 text-left">
        <div className="inline-flex items-center gap-2 text-[11px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
          <Archive className="w-4 h-4 text-[#1F7A4D] shrink-0" />
          <span>Archival Record Notice</span>
        </div>

        <h1 className="mt-3 font-display font-semibold text-2xl sm:text-3xl text-[#10231A] leading-tight text-balance">
          This story has been archived from the live feed
        </h1>

        <p className="mt-3 text-base font-sans text-[#5B6B61] leading-relaxed">
          {archivedTitle
            ? `“${archivedTitle}” is no longer active in the live feed.`
            : 'This shared topic is no longer active in the live feed.'}{' '}
          Everything else in the archive remains open to read below.
        </p>

        {todayTopicTitle && (
          <p className="mt-3 text-sm font-mono text-[#1F7A4D] leading-snug">
            Up first: {todayTopicTitle}
          </p>
        )}

        <div className="mt-6">
          <button
            type="button"
            onClick={onExploreTodaysTopic}
            className="min-h-[48px] px-6 rounded-full bg-[#1F7A4D] hover:bg-[#18623D] text-[#F7F5EE] text-xs font-mono font-semibold uppercase tracking-[0.12em] inline-flex items-center gap-2 transition-colors cursor-pointer active:scale-95 focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
          >
            <Sparkles className="w-4 h-4 shrink-0" />
            <span>Explore Today&apos;s topic</span>
            <ArrowDown className="w-4 h-4 shrink-0" />
          </button>
        </div>
      </div>
    </section>
  );
};
