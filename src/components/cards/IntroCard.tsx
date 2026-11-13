import React from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Pointer, RefreshCw, UserRound } from 'lucide-react';
import { NEXT_TOPIC_SWIPE, NEXT_TOPIC_SWIPE_LABEL } from '../../utils/gestureConfig';
import { RiffleLogo } from '../RiffleLogo';

interface IntroCardProps {
  /** Jump down to the first topic in the feed */
  onStartExploring: () => void;
}

/**
 * Onboarding / Intro Card: rendered as the first slide of the feed.
 * Features the Riffle brand lockup, tagline, and gesture/principle overview.
 */
export const IntroCard: React.FC<IntroCardProps> = ({ onStartExploring }) => {
  return (
    <section className="relative w-full h-full max-h-full snap-start shrink-0 overflow-hidden bg-gradient-to-br from-[#CFE8D5] via-[#E5F0E6] to-[#F7F5EE] flex flex-col justify-end select-none pt-[max(1rem,env(safe-area-inset-top))]">
      {/* Bottom Sheet Container */}
      <div className="relative z-10 w-full flex-1 min-h-0 flex flex-col justify-end">
        <div className="w-full max-h-full bg-[#F7F5EE] rounded-t-[28px] shadow-[0_-8px_24px_rgba(16,35,26,0.08)] flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-5 sm:px-6 pt-5 sm:pt-6 pb-4">
            {/* Brand Lockup Banner */}
            <div className="rounded-2xl bg-[#1F7A4D] px-5 py-4 mb-4 flex items-center gap-4 text-[#F7F5EE]">
              <RiffleLogo variant="app" size={52} className="shadow-sm" />
              <div className="min-w-0">
                <h1 className="text-3xl sm:text-4xl font-display font-semibold tracking-tight text-[#F7F5EE] leading-[1.05]">
                  Riffle
                </h1>
                <p className="mt-1 text-sm font-sans font-normal text-[#CFE8D5] leading-[1.4]">
                  Flip through the odd and wonderful.
                </p>
              </div>
            </div>

            {/* Definition / Mission */}
            <p className="text-[15px] font-sans font-normal text-[#10231A] leading-[1.6] mb-4">
              To browse or flip quickly through pages and topics — guilt-free learning where your deep dives promote the sharpest stories to the top of a living feed.
            </p>

            {/* How-to steps */}
            <ol className="space-y-2.5 mb-4">
              {/* 1 — Discover Topics */}
              <li className="flex items-start gap-3.5 p-3.5 rounded-2xl border border-[#10231A]/10 bg-white/65">
                <span className="relative shrink-0 mt-0.5 inline-flex items-center justify-center w-8 h-8 rounded-xl bg-[#CFE8D5]/70" aria-hidden="true">
                  <Pointer className="w-4.5 h-4.5 text-[#1F7A4D]" />
                  {NEXT_TOPIC_SWIPE === 'up' ? (
                    <ArrowUp className="w-3 h-3 absolute -top-1 -right-1 text-[#10231A]" />
                  ) : (
                    <ArrowDown className="w-3 h-3 absolute -bottom-1 -right-1 text-[#10231A]" />
                  )}
                </span>
                <div className="min-w-0">
                  <h2 className="text-base font-display font-medium text-[#10231A] leading-[1.15] mb-1">
                    1. Discover Topics
                  </h2>
                  <p className="text-sm font-sans font-normal text-[#5B6B61] leading-[1.5]">
                    Swipe <strong className="text-[#10231A] font-medium">{NEXT_TOPIC_SWIPE_LABEL}</strong> for a
                    new topic. Find what hooks you and skip what doesn't.
                  </p>
                </div>
              </li>

              {/* 2 — Go Deeper */}
              <li className="flex items-start gap-3.5 p-3.5 rounded-2xl border border-[#10231A]/10 bg-white/65">
                <span className="relative shrink-0 mt-0.5 inline-flex items-center justify-center w-8 h-8 rounded-xl bg-[#CFE8D5]/70" aria-hidden="true">
                  <Pointer className="w-4.5 h-4.5 text-[#1F7A4D]" />
                  <ArrowLeft className="w-3 h-3 absolute -top-1 -left-1 text-[#10231A]" />
                </span>
                <div className="min-w-0">
                  <h2 className="text-base font-display font-medium text-[#10231A] leading-[1.15] mb-1">
                    2. Go Deeper
                  </h2>
                  <p className="text-sm font-sans font-normal text-[#5B6B61] leading-[1.5]">
                    Swipe <strong className="text-[#10231A] font-medium">Left</strong> on any topic to explore
                    sub-topics and dive deeper.
                  </p>
                </div>
              </li>

              {/* 3 — You Shape Your Feed */}
              <li className="flex items-start gap-3.5 p-3.5 rounded-2xl border border-[#10231A]/10 bg-white/65">
                <span className="relative shrink-0 mt-0.5 inline-flex items-center justify-center w-8 h-8 rounded-xl bg-[#CFE8D5]/70" aria-hidden="true">
                  <RefreshCw className="w-5 h-5 text-[#1F7A4D]/65" />
                  <UserRound className="w-3 h-3 absolute text-[#10231A]" />
                </span>
                <div className="min-w-0">
                  <h2 className="text-base font-display font-medium text-[#10231A] leading-[1.15] mb-1">
                    3. You Shape Your Feed
                  </h2>
                  <p className="text-sm font-sans font-normal text-[#5B6B61] leading-[1.5]">
                    Your deep dives train Riffle to show you and others the most genuine, user-promoted content.
                  </p>
                </div>
              </li>
            </ol>

            {/* Principles */}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-3 rounded-2xl bg-[#CFE8D5]/45 border border-[#1F7A4D]/12">
                <p className="text-[13px] font-sans font-normal text-[#10231A] leading-[1.5]">
                  <strong className="font-medium">No AI Summarization:</strong> Read the original
                  material directly from the source.
                </p>
              </div>
              <div className="p-3 rounded-2xl bg-[#CFE8D5]/45 border border-[#1F7A4D]/12">
                <p className="text-[13px] font-sans font-normal text-[#10231A] leading-[1.5]">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-flex items-center justify-center w-4 h-4 rounded-full border border-[#1F7A4D]/40 text-[8px] font-mono font-medium text-[#1F7A4D]">
                      cc
                    </span>
                    <strong className="font-medium">CC Media:</strong>
                  </span>{' '}
                  All media is openly licensed with clear origin links.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom bar — mirrors TopicCardFooter dock */}
      <footer className="shrink-0 w-full z-30 px-5 sm:px-6 pt-2.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] bg-[#F7F5EE] border-t border-[#10231A]/8">
        <div className="flex items-center justify-between gap-2 w-full">
          <button
            type="button"
            onClick={onStartExploring}
            className="inline-flex items-center gap-1 h-9 px-3 rounded-full border border-[#10231A]/15 bg-[#F7F5EE] hover:bg-[#CFE8D5]/55 hover:border-[#1F7A4D]/40 text-xs font-mono font-medium uppercase tracking-[0.08em] text-[#5B6B61] hover:text-[#10231A] transition-colors cursor-pointer shrink-0 active:scale-95"
            title="Jump down to the first topic in the feed"
          >
            <span>Topic</span>
            <ArrowDown className="w-3.5 h-3.5 shrink-0 text-[#1F7A4D] animate-soft-bounce" />
          </button>

          <button
            type="button"
            onClick={onStartExploring}
            className="h-9 inline-flex items-center justify-center gap-1.5 px-4 rounded-full text-xs font-mono font-medium tracking-[0.06em] transition-all cursor-pointer active:scale-95 bg-[#1F7A4D] text-[#F7F5EE] hover:bg-[#18623D] shadow-xs shrink-0"
            title="Start exploring the feed"
          >
            <span>Start Exploring</span>
            <ArrowRight className="w-3.5 h-3.5 shrink-0" />
          </button>
        </div>
      </footer>
    </section>
  );
};
