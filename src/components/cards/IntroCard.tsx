import React from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Pointer, RefreshCw, UserRound } from 'lucide-react';
import { NEXT_TOPIC_SWIPE, NEXT_TOPIC_SWIPE_LABEL } from '../../utils/gestureConfig';

interface IntroCardProps {
  /** Jump down to the first topic in the feed */
  onStartExploring: () => void;
}

/**
 * Onboarding / Intro Card: rendered as the first slide of the feed.
 * Explains what SmartScroll is and how the swipe gestures work.
 * Reuses the standard card chrome (white/95 rounded-3xl, mesh gradients,
 * mono labels, display type) so it reads as part of the same system.
 */
export const IntroCard: React.FC<IntroCardProps> = ({ onStartExploring }) => {
  return (
    <section className="relative w-full h-full max-h-full snap-start shrink-0 overflow-hidden bg-[#FBFBFB] flex flex-col justify-between select-none">
      {/* Warm cream backdrop — matches the archival/history palette */}
      <div className="absolute inset-0 bg-gradient-to-br from-amber-50 via-orange-100/70 to-stone-200 pointer-events-none" aria-hidden="true" />

      <div className="flex-1 min-h-0 w-full flex flex-col justify-center items-center px-4 sm:px-6 py-4 overflow-y-auto no-scrollbar">
        <div className="w-full my-auto">
          <div className="bg-white/95 backdrop-blur-md rounded-3xl border border-neutral-200/90 shadow-sm px-6 py-7 sm:px-9 sm:py-9 flex flex-col max-h-full overflow-y-auto no-scrollbar relative">
            {/* Subtle ambient mesh gradients — clipped to the card box */}
            <div className="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden="true">
              <div className="absolute -top-16 -right-16 w-60 h-60 bg-amber-500/5 rounded-full blur-3xl" />
              <div className="absolute -bottom-16 -left-16 w-60 h-60 bg-indigo-500/5 rounded-full blur-3xl" />
            </div>

            <div className="my-auto relative z-10">
              {/* Wordmark */}
              <h1 className="text-3xl sm:text-4xl md:text-5xl font-display font-bold tracking-tight text-neutral-950 text-center leading-[1.1] mb-3">
                SmartScroll
              </h1>

              {/* Tagline */}
              <p className="text-base sm:text-lg text-neutral-800 leading-relaxed text-center max-w-md mx-auto mb-6">
                Guilt-free scrolling through interesting, odd topics—where your deep dives dynamically promote the best
                stories to the top of a living feed.
              </p>

              {/* How-to steps */}
              <ol className="space-y-3 mb-6">
                {/* 1 — Discover Topics (docs/smartscroll-ux-ui-fixes.md #5: swipe
                    direction is a single config constant — up = next topic) */}
                <li className="flex items-start gap-3.5 p-3.5 sm:p-4 rounded-2xl border border-neutral-200 bg-white/70">
                  <span className="relative shrink-0 mt-0.5 inline-flex items-center justify-center" aria-hidden="true">
                    <Pointer className="w-7 h-7 text-amber-500/90" />
                    {NEXT_TOPIC_SWIPE === 'up' ? (
                      <ArrowUp className="w-4 h-4 absolute -top-2 -left-1.5 text-amber-600" />
                    ) : (
                      <ArrowDown className="w-4 h-4 absolute -bottom-2 -left-1.5 text-amber-600" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-base sm:text-lg font-display font-bold text-neutral-950 mb-1">
                      1. Discover Topics
                    </h2>
                    <p className="text-sm sm:text-[15px] text-neutral-600 leading-relaxed">
                      Swipe <strong className="text-neutral-900 font-semibold">{NEXT_TOPIC_SWIPE_LABEL}</strong> for a
                      new topic. Find what hooks you and skip what doesn't.
                    </p>
                  </div>
                </li>

                {/* 2 — Go Deeper */}
                <li className="flex items-start gap-3.5 p-3.5 sm:p-4 rounded-2xl border border-neutral-200 bg-white/70">
                  <span className="relative shrink-0 mt-0.5 inline-flex items-center justify-center" aria-hidden="true">
                    <Pointer className="w-7 h-7 text-amber-500/90" />
                    <ArrowLeft className="w-4 h-4 absolute -top-1.5 -left-2 text-amber-600" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-base sm:text-lg font-display font-bold text-neutral-950 mb-1">2. Go Deeper</h2>
                    <p className="text-sm sm:text-[15px] text-neutral-600 leading-relaxed">
                      Swipe <strong className="text-neutral-900 font-semibold">Left</strong> on any topic to explore
                      deeper facts and dive further.
                    </p>
                  </div>
                </li>

                {/* 3 — You Shape Your Feed */}
                <li className="flex items-start gap-3.5 p-3.5 sm:p-4 rounded-2xl border border-neutral-200 bg-white/70">
                  <span className="relative shrink-0 mt-0.5 inline-flex items-center justify-center" aria-hidden="true">
                    <RefreshCw className="w-8 h-8 text-amber-500/70" />
                    <UserRound className="w-4 h-4 text-amber-600" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-base sm:text-lg font-display font-bold text-neutral-950 mb-1">
                      3. You Shape Your Feed
                    </h2>
                    <p className="text-sm sm:text-[15px] text-neutral-600 leading-relaxed">
                      Your deep dives train SmartScroll to show you and others the most genuine, user-promoted content.
                    </p>
                  </div>
                </li>
              </ol>

              {/* Principles */}
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3 sm:p-3.5 rounded-2xl border border-neutral-200 bg-white/70">
                  <p className="text-[13px] sm:text-sm text-neutral-600 leading-relaxed">
                    <strong className="text-neutral-900 font-semibold">No AI Summarization:</strong> Read the original
                    material, always. Trust the content directly from the source.
                  </p>
                </div>
                <div className="p-3 sm:p-3.5 rounded-2xl border border-neutral-200 bg-white/70">
                  <p className="text-[13px] sm:text-sm text-neutral-600 leading-relaxed">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="inline-flex items-center justify-center w-4 h-4 rounded-full border border-neutral-400 text-[8px] font-mono text-neutral-600">
                        cc
                      </span>
                      <strong className="text-neutral-900 font-semibold">Creative Commons Media:</strong>
                    </span>{' '}
                    All images and media are CC-licensed, with clear links back to their origin.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom bar — mirrors the TopicCardFooter dock (Topic ↓ + primary action) */}
      <footer className="shrink-0 w-full z-30 px-4 sm:px-6 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white/95 backdrop-blur-md border-t border-neutral-200/90 shadow-2xs">
        <div className="grid grid-cols-[5rem_1fr_auto] items-center gap-2 max-w-xl mx-auto w-full">
          <div className="w-20 shrink-0" aria-hidden="true" />
          <div className="flex-1 min-w-0 flex items-center justify-center">
            <button
              onClick={onStartExploring}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-mono font-medium text-neutral-700 hover:text-neutral-950 hover:bg-neutral-100 transition-colors cursor-pointer shrink-0 border border-transparent hover:border-neutral-200"
              title="Jump down to the first topic in the feed"
            >
              <span>Topic</span>
              <ArrowDown className="w-3.5 h-3.5 shrink-0 text-neutral-500 animate-soft-bounce" />
            </button>
          </div>
          <div className="flex justify-end shrink-0">
            <button
              onClick={onStartExploring}
              className="h-9 inline-flex items-center justify-center gap-1.5 px-4 rounded-xl text-xs font-mono font-medium transition-all cursor-pointer active:scale-95 shadow-2xs bg-neutral-950 text-white hover:bg-neutral-800"
              title="Start exploring the feed"
            >
              <span>Start Exploring</span>
              <ArrowRight className="w-3.5 h-3.5 shrink-0" />
            </button>
          </div>
        </div>
      </footer>
    </section>
  );
};
