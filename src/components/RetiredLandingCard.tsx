import React from 'react';
import { Archive, ArrowRight } from 'lucide-react';

interface RetiredLandingCardProps {
  /** Topic title from the shared URL (may be null if it cannot be recovered). */
  topicTitle?: string | null;
  /** Scroll to Today's topic (top of the feed) and focus it. */
  onExplore: () => void;
}

/**
 * Retired shared-link landing card (docs/v2/phase_4 task 2).
 *
 * A shared URL whose topic was removed from the live feed (or whose id is
 * unknown) lands here instead of showing a 404 or silently resurfacing the
 * archived topic in the feed. The title is known from the share URL/payload,
 * so the card says the topic is "no longer in your feed" and routes back to
 * the top (Today's topic). The archived card itself is NEVER auto-injected
 * into the feed from this flow.
 */
export const RetiredLandingCard: React.FC<RetiredLandingCardProps> = ({
  topicTitle,
  onExplore,
}) => {
  return (
    <article
      aria-label="Retired topic notice"
      className="w-full h-full mx-auto px-6 pb-8 flex items-center justify-center select-none overflow-hidden bg-[#F7F5EE]"
    >
      <div className="w-full max-w-xl bg-white rounded-[28px] shadow-[0_8px_30px_rgba(16,35,26,0.10)] p-8 sm:p-10 flex flex-col items-center text-center gap-5">
        <div className="w-12 h-12 rounded-full bg-[#CFE8D5] flex items-center justify-center shrink-0">
          <Archive className="w-5 h-5 text-[#1F7A4D]" aria-hidden />
        </div>

        <div className="flex flex-col gap-2 min-w-0">
          <p className="text-[11px] font-mono font-medium uppercase tracking-[0.16em] text-[#5B6B61]">
            No longer in your feed
          </p>
          <h2 className="font-display font-semibold text-[#10231A] leading-[1.1] text-2xl tracking-tight text-balance min-w-0">
            {topicTitle ? (
              <>{topicTitle}</>
            ) : (
              <span className="text-[#5B6B61]">This topic</span>
            )}
          </h2>
          <p className="text-[14px] font-sans font-normal text-[#5B6B61] leading-[1.6] max-w-[42ch]">
            It has been retired from the active feed. Your feed continues with
            what's fresh today.
          </p>
        </div>

        <button
          type="button"
          onClick={onExplore}
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[#18623D] hover:bg-[#134C2F] text-xs font-mono font-medium uppercase tracking-[0.14em] text-[#F7F5EE] transition-colors cursor-pointer active:scale-95 shadow-xs"
        >
          <span>Explore Today's topic</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </article>
  );
};
