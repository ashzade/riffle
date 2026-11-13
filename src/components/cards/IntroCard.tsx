import React from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Pointer, RefreshCw, UserRound } from 'lucide-react';
import { NEXT_TOPIC_SWIPE, NEXT_TOPIC_SWIPE_LABEL } from '../../utils/gestureConfig';

interface IntroCardProps {
  /** Jump down to the first topic in the feed */
  onStartExploring: () => void;
}

/**
 * Onboarding / Intro Card: rendered as the first slide of the feed.
 * Explains what Riffle is and how the swipe gestures work.
 * Reuses the standard card chrome (white/95 rounded-3xl, mesh gradients,
 * mono labels, display type) so it reads as part of the same system.
 */
export const IntroCard: React.FC<IntroCardProps> = ({ onStartExploring }) => {
  return (
    <section className="relative w-full h-full max-h-full snap-start shrink-0 overflow-hidden bg-gradient-to-br from-amber-50 via-orange-100/70 to-stone-200 flex flex-col justify-end select-none pt-[max(1.5rem,env(safe-area-inset-top))]">
      {/* Bottom Sheet Container */}
      <div className="relative z-10 w-full flex-1 min-h-0 flex flex-col justify-end">
        <div className="w-full max-h-full bg-[#FAFAFA] rounded-t-[28px] shadow-[0_-8px_24px_rgba(0,0,0,0.08)] flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-5 sm:px-6 pt-6 sm:pt-8 pb-3">
            {/* Wordmark */}
            <h1 className="text-3xl sm:text-4xl font-display font-bold tracking-tight text-[#1A1A1A] text-center leading-[1.1] mb-3">
              Riffle
            </h1>

            {/* Tagline */}
            <p className="text-[15px] sm:text-base text-[#333333] leading-[1.55] text-center max-w-md mx-auto mb-5">
              (v.) To browse or flip quickly through pages and topics. Guilt-free schooling where your deep dives
              dynamically promote the best stories to the top of a living feed.
            </p>

            {/* How-to steps */}
            <ol className="space-y-2.5 mb-5">
              {/* 1 — Discover Topics */}
              <li className="flex items-start gap-3.5 p-3.5 rounded-2xl border border-[#E5E5E5] bg-white">
                <span className="relative shrink-0 mt-0.5 inline-flex items-center justify-center" aria-hidden="true">
                  <Pointer className="w-6 h-6 text-amber-500/90" />
                  {NEXT_TOPIC_SWIPE === 'up' ? (
                    <ArrowUp className="w-3.5 h-3.5 absolute -top-1.5 -left-1.5 text-amber-600" />
                  ) : (
                    <ArrowDown className="w-3.5 h-3.5 absolute -bottom-1.5 -left-1.5 text-amber-600" />
                  )}
                </span>
                <div className="min-w-0">
                  <h2 className="text-base font-display font-bold text-[#1A1A1A] mb-0.5">
                    1. Discover Topics
                  </h2>
                  <p className="text-sm text-[#333333] leading-[1.5]">
                    Swipe <strong className="text-[#1A1A1A] font-semibold">{NEXT_TOPIC_SWIPE_LABEL}</strong> for a
                    new topic. Find what hooks you and skip what doesn't.
                  </p>
                </div>
              </li>

              {/* 2 — Go Deeper */}
              <li className="flex items-start gap-3.5 p-3.5 rounded-2xl border border-[#E5E5E5] bg-white">
                <span className="relative shrink-0 mt-0.5 inline-flex items-center justify-center" aria-hidden="true">
                  <Pointer className="w-6 h-6 text-amber-500/90" />
                  <ArrowLeft className="w-3.5 h-3.5 absolute -top-1.5 -left-1.5 text-amber-600" />
                </span>
                <div className="min-w-0">
                  <h2 className="text-base font-display font-bold text-[#1A1A1A] mb-0.5">2. Go Deeper</h2>
                  <p className="text-sm text-[#333333] leading-[1.5]">
                    Swipe <strong className="text-[#1A1A1A] font-semibold">Left</strong> on any topic to explore
                    sub-topics and dive deeper.
                  </p>
                </div>
              </li>

              {/* 3 — You Shape Your Feed */}
              <li className="flex items-start gap-3.5 p-3.5 rounded-2xl border border-[#E5E5E5] bg-white">
                <span className="relative shrink-0 mt-0.5 inline-flex items-center justify-center" aria-hidden="true">
                  <RefreshCw className="w-7 h-7 text-amber-500/70" />
                  <UserRound className="w-3.5 h-3.5 text-amber-600" />
                </span>
                <div className="min-w-0">
                  <h2 className="text-base font-display font-bold text-[#1A1A1A] mb-0.5">
                    3. You Shape Your Feed
                  </h2>
                  <p className="text-sm text-[#333333] leading-[1.5]">
                    Your deep dives train Riffle to show you and others the most genuine, user-promoted content.
                  </p>
                </div>
              </li>
            </ol>

            {/* Principles */}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-3 rounded-2xl border border-[#E5E5E5] bg-white">
                <p className="text-[13px] text-[#333333] leading-[1.5]">
                  <strong className="text-[#1A1A1A] font-semibold">No AI Summarization:</strong> Read the original
                  material, always. Trust the content directly from the source.
                </p>
              </div>
              <div className="p-3 rounded-2xl border border-[#E5E5E5] bg-white">
                <p className="text-[13px] text-[#333333] leading-[1.5]">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-flex items-center justify-center w-4 h-4 rounded-full border border-neutral-400 text-[8px] font-mono text-neutral-600">
                      cc
                    </span>
                    <strong className="text-[#1A1A1A] font-semibold">Creative Commons Media:</strong>
                  </span>{' '}
                  All images and media are CC-licensed, with clear links back to their origin.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom bar — mirrors TopicCardFooter dock */}
      <footer className="shrink-0 w-full z-30 px-5 sm:px-6 pt-2.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] bg-[#FAFAFA]">
        <div className="flex items-center justify-between gap-2 w-full">
          <button
            type="button"
            onClick={onStartExploring}
            className="inline-flex items-center gap-1 h-9 px-3 rounded-full border border-[#E5E5E5] bg-white hover:bg-neutral-100 text-xs font-mono font-medium text-neutral-700 hover:text-neutral-950 transition-colors cursor-pointer shrink-0 active:scale-95"
            title="Jump down to the first topic in the feed"
          >
            <span>Topic</span>
            <ArrowDown className="w-3.5 h-3.5 shrink-0 text-neutral-500 animate-soft-bounce" />
          </button>

          <button
            type="button"
            onClick={onStartExploring}
            className="h-9 inline-flex items-center justify-center gap-1.5 px-4 rounded-full text-xs font-mono font-medium transition-all cursor-pointer active:scale-95 bg-[#141414] text-white hover:bg-neutral-800 shrink-0"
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
