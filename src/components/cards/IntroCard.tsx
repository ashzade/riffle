import React from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, RotateCw } from 'lucide-react';
import { NEXT_TOPIC_SWIPE } from '../../utils/gestureConfig';

interface IntroCardProps {
  /** Jump down to the first topic in the feed */
  onStartExploring: () => void;
  /** Onboarding (Row 0) or on-demand Help overlay */
  mode?: 'onboarding' | 'help';
  /** Dismiss callback used when mode === 'help' */
  onCloseHelp?: () => void;
}

/**
 * Onboarding / Intro Card: rendered as the first slide of the feed or inside
 * the on-demand Help overlay. Showcases the fanned card deck motif, Riffle
 * dictionary lockup, core mechanics, and primary CTA.
 */
export const IntroCard: React.FC<IntroCardProps> = ({
  onStartExploring,
  mode = 'onboarding',
  onCloseHelp,
}) => {
  const swipeDirectionWord = NEXT_TOPIC_SWIPE === 'up' ? 'up' : 'down';
  const isHelpMode = mode === 'help';

  return (
    <section
      className="relative w-full h-full max-h-full snap-start shrink-0 overflow-hidden bg-[#F7F5EE] flex flex-col select-none"
      style={{
        backgroundImage:
          'radial-gradient(ellipse 95% 42% at 50% 0%, rgba(207, 232, 213, 0.78) 0%, rgba(207, 232, 213, 0.25) 55%, rgba(247, 245, 238, 0) 100%)',
      }}
    >
      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col justify-between px-6 sm:px-8 pt-[max(1.75rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] max-w-xl mx-auto w-full">
        {/* Top Hero: Fanned Deck + Wordmark + Definition */}
        <div className="flex flex-col items-center text-center pt-1 sm:pt-3">
          {/* Fanned 4-Card Deck Illustration */}
          <div
            className="relative w-[240px] sm:w-[264px] h-[176px] sm:h-[192px] mb-4 sm:mb-5 shrink-0"
            aria-hidden="true"
          >
            {/* Card 1: Back-most sage green */}
            <div
              className="absolute left-[18px] top-[18px] w-[112px] sm:w-[122px] h-[142px] sm:h-[154px] rounded-[18px] bg-[#95CDA8] shadow-[0_8px_20px_rgba(16,35,26,0.08)] p-3.5 text-left origin-bottom"
              style={{ transform: 'rotate(-16deg)' }}
            >
              <span className="block font-mono font-medium text-[9.5px] leading-[1.3] tracking-[0.12em] uppercase text-[#10231A]/85">
                Ancient
                <br />
                Engine
              </span>
            </div>

            {/* Card 2: Mint */}
            <div
              className="absolute left-[46px] top-[11px] w-[112px] sm:w-[122px] h-[142px] sm:h-[154px] rounded-[18px] bg-[#CFE8D5] shadow-[0_8px_20px_rgba(16,35,26,0.09)] p-3.5 text-left origin-bottom"
              style={{ transform: 'rotate(-6.5deg)' }}
            >
              <span className="block font-mono font-medium text-[9.5px] leading-[1.3] tracking-[0.12em] uppercase text-[#10231A]/85">
                History
                <br />
                Enigma
              </span>
            </div>

            {/* Card 3: Lime */}
            <div
              className="absolute left-[74px] top-[8px] w-[112px] sm:w-[122px] h-[142px] sm:h-[154px] rounded-[18px] bg-[#C6F04A] shadow-[0_10px_22px_rgba(16,35,26,0.1)] p-3.5 text-left origin-bottom"
              style={{ transform: 'rotate(4deg)' }}
            >
              <span className="block font-mono font-medium text-[9.5px] leading-[1.3] tracking-[0.12em] uppercase text-[#10231A]">
                Odd Ec
              </span>
            </div>

            {/* Card 4: Front-most Paper / White card */}
            <div
              className="absolute left-[104px] top-[14px] w-[116px] sm:w-[126px] h-[146px] sm:h-[158px] rounded-[18px] bg-[#FDFCF9] border border-[#10231A]/6 shadow-[0_12px_28px_rgba(16,35,26,0.12)] p-3.5 sm:p-4 text-left origin-bottom flex flex-col"
              style={{ transform: 'rotate(14deg)' }}
            >
              <span className="block font-mono font-medium text-[9.5px] leading-[1.3] tracking-[0.14em] uppercase text-[#5B6B61] mb-2">
                Your Next
                <br />
                Find
              </span>
              <span className="block font-display font-semibold text-[16px] sm:text-[17px] leading-[1.12] tracking-tight text-[#10231A]">
                The Roman
                <br />
                Empire
                <br />
                Auction
              </span>
            </div>
          </div>

          {/* Wordmark */}
          <h1 className="text-[44px] sm:text-[50px] font-display font-bold tracking-tight text-[#10231A] leading-none">
            Riffle
          </h1>

          {/* Pronunciation */}
          <p className="mt-2 font-mono text-[13px] font-normal tracking-[0.04em] text-[#5B6B61]">
            verb &middot; /&apos;r&#618;f.&#601;l/
          </p>

          {/* Tagline / Definition */}
          <p className="mt-3.5 text-[17px] sm:text-[18px] font-sans font-normal text-[#10231A] leading-[1.55] max-w-[360px]">
            To flip quickly through pages and topics. Guilt-free scrolling through odd and wonderful things.
          </p>
        </div>

        {/* Middle: Core Mechanics in a Card */}
        <div className="my-4 sm:my-5 rounded-[20px] sm:rounded-[24px] bg-white/75 border border-[#10231A]/12 shadow-[0_8px_24px_rgba(16,35,26,0.06)] px-5 sm:px-6 py-4 sm:py-5">
          <ul className="space-y-3.5 sm:space-y-4">
            {/* 1 — Swipe up */}
            <li className="flex items-center gap-4">
              <span
                className="w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-[#1F7A4D] text-[#F7F5EE] flex items-center justify-center shrink-0 shadow-xs"
                aria-hidden="true"
              >
                {NEXT_TOPIC_SWIPE === 'up' ? (
                  <ArrowUp className="w-5 h-5 stroke-[2.2]" />
                ) : (
                  <ArrowDown className="w-5 h-5 stroke-[2.2]" />
                )}
              </span>
              <p className="text-[14.5px] sm:text-[15.5px] font-sans font-normal text-[#10231A] leading-[1.45]">
                <span className="text-[#1F7A4D] font-medium">Swipe {swipeDirectionWord}</span> for a new topic. Skip what doesn&apos;t hook you.
              </p>
            </li>

            {/* 2 — Swipe left */}
            <li className="flex items-center gap-4">
              <span
                className="w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-[#1F7A4D] text-[#F7F5EE] flex items-center justify-center shrink-0 shadow-xs"
                aria-hidden="true"
              >
                <ArrowLeft className="w-5 h-5 stroke-[2.2]" />
              </span>
              <p className="text-[14.5px] sm:text-[15.5px] font-sans font-normal text-[#10231A] leading-[1.45]">
                <span className="text-[#1F7A4D] font-medium">Swipe left</span> to go deeper into anything you like.
              </p>
            </li>

            {/* 3 — Your feed learns */}
            <li className="flex items-center gap-4">
              <span
                className="w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-[#F2B138] text-[#10231A] flex items-center justify-center shrink-0 shadow-xs"
                aria-hidden="true"
              >
                <RotateCw className="w-5 h-5 stroke-[2.2]" />
              </span>
              <p className="text-[14.5px] sm:text-[15.5px] font-sans font-normal text-[#10231A] leading-[1.45]">
                <span className="text-[#1F7A4D] font-medium">Your feed learns.</span> The topics people love rise to the top.
              </p>
            </li>

            {/* 4 — Swipe right on Slide 0 for help */}
            <li className="flex items-center gap-4">
              <span
                className="w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-[#CFE8D5] text-[#10231A] flex items-center justify-center shrink-0 shadow-xs"
                aria-hidden="true"
              >
                <ArrowRight className="w-5 h-5 stroke-[2.2]" />
              </span>
              <p className="text-[14.5px] sm:text-[15.5px] font-sans font-normal text-[#10231A] leading-[1.45]">
                <span className="text-[#1F7A4D] font-medium">Swipe right on a topic&apos;s first card for help</span> anytime.
              </p>
            </li>
          </ul>
        </div>

        {/* Bottom: Principle Chips + Full-Width Primary CTA */}
        <div className="flex flex-col items-center gap-3.5 pt-2">
          <div className="flex flex-wrap items-center justify-center gap-2">
            <span className="px-3.5 py-1.5 rounded-full bg-[#CFE8D5] text-[#10231A] text-[10.5px] sm:text-[11px] font-mono font-medium uppercase tracking-[0.12em] whitespace-nowrap">
              No AI Summaries
            </span>
            <span className="px-3.5 py-1.5 rounded-full bg-[#CFE8D5] text-[#10231A] text-[10.5px] sm:text-[11px] font-mono font-medium uppercase tracking-[0.12em] whitespace-nowrap">
              Creative Commons Media
            </span>
          </div>

          <button
            type="button"
            onClick={isHelpMode ? (onCloseHelp ?? onStartExploring) : onStartExploring}
            className="w-full h-14 rounded-full bg-[#1F7A4D] hover:bg-[#18623D] text-[#F7F5EE] font-mono font-medium text-[15px] tracking-[0.03em] inline-flex items-center justify-center gap-2.5 shadow-sm active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
            title={isHelpMode ? 'Back to topic' : 'Start exploring the feed'}
          >
            {isHelpMode ? (
              <>
                <ArrowLeft className="w-4 h-4 shrink-0" />
                <span>Back to topic</span>
              </>
            ) : (
              <>
                <span>Start exploring</span>
                <ArrowRight className="w-4 h-4 shrink-0" />
              </>
            )}
          </button>
        </div>
      </div>
    </section>
  );
};
