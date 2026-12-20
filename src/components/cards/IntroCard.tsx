import React from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, RotateCw } from 'lucide-react';
import { NEXT_TOPIC_SWIPE } from '../../utils/gestureConfig';
import { useLayoutMode } from '../../hooks/useLayoutMode';

/**
 * story: e01s03 — the fan's label ribs.
 *
 * The fanned cards used to carry real text at 9.5px ("Ancient / Engine", "History / Enigma",
 * "Odd Ec"). Each back card shows only a ~28px sliver of its own face — the offsets step 28px
 * against 112px cards — so that text was 57% covered by the next opaque card, and at its own size
 * it was below the legibility floor everywhere. The fan is decoration (`aria-hidden` on the
 * container), so the honest fix is decoration: three rules that keep the typographic rhythm of the
 * corner mark without pretending to be copy a reader is meant to read.
 */
const FanRibs: React.FC<{ tone: 'dark' | 'light' }> = ({ tone }) => (
  <span
    className={`block w-[34%] space-y-[3px] ${tone === 'light' ? 'opacity-50' : 'opacity-70'}`}
    data-fan-ribs="true"
  >
    <span className={`block h-[2px] rounded-full ${tone === 'light' ? 'bg-white/70' : 'bg-[#10231A]/60'}`} />
    <span className={`block h-[2px] w-[70%] rounded-full ${tone === 'light' ? 'bg-white/60' : 'bg-[#10231A]/45'}`} />
    <span className={`block h-[2px] w-[40%] rounded-full ${tone === 'light' ? 'bg-white/50' : 'bg-[#10231A]/30'}`} />
  </span>
);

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
  const { isWide, isStackedWide, isCoarsePointer } = useLayoutMode();

  if (isWide) {
    const fanCards = (
      <div
        className={`relative shrink-0 ${
          isStackedWide
            ? 'w-[360px] h-[250px]'
            : 'flex-1 w-full max-w-[560px] aspect-[560/520] max-h-[520px]'
        }`}
        aria-hidden="true"
      >
        {/* Card 1: Sage */}
        <div
          className="absolute left-[7.14%] top-[28.85%] w-[35.71%] h-[52.31%] rounded-[24px] bg-[#8CCB9F] shadow-[0_6px_20px_rgba(16,35,26,0.15)] p-[3.4%] text-left overflow-hidden"
          style={{ transform: 'rotate(-18deg)' }}
        >
          <FanRibs tone="dark" />
        </div>

        {/* Card 2: Mint */}
        <div
          className="absolute left-[23.21%] top-[19.23%] w-[35.71%] h-[52.31%] rounded-[24px] bg-[#CFE8D5] shadow-[0_6px_20px_rgba(16,35,26,0.15)] p-[3.4%] text-left overflow-hidden"
          style={{ transform: 'rotate(-5deg)' }}
        >
          <FanRibs tone="dark" />
        </div>

        {/* Card 3: Lime */}
        <div
          className="absolute left-[40.18%] top-[17.31%] w-[35.71%] h-[52.31%] rounded-[24px] bg-[#C6F04A] shadow-[0_6px_20px_rgba(16,35,26,0.15)] p-[3.4%] text-left overflow-hidden"
          style={{ transform: 'rotate(8deg)' }}
        >
          <FanRibs tone="dark" />
        </div>

        {/* Card 4: White */}
        <div
          className="absolute left-[56.25%] top-[23.08%] w-[35.71%] h-[52.31%] rounded-[24px] bg-white shadow-[0_6px_20px_rgba(16,35,26,0.15)] p-[3.4%] text-left flex flex-col overflow-hidden"
          style={{ transform: 'rotate(21deg)' }}
        >
          <span className="block font-mono font-medium text-[11px] leading-[1.35] tracking-[0.12em] uppercase text-[#5B6B61] mb-2">
            Your next find
          </span>
          <span className="block font-display font-semibold text-[clamp(15px,1.8vw,26px)] leading-[1.08] tracking-[-0.02em] text-[#10231A]">
            The Roman Empire Auction
          </span>
        </div>
      </div>
    );

    return (
      <section
        className="relative w-full h-full max-h-full snap-start shrink-0 overflow-hidden bg-[#F7F5EE] flex flex-col select-none"
        style={{
          backgroundImage: 'radial-gradient(ellipse at 70% 40%, #CFE8D5 0%, #F7F5EE 60%)',
        }}
      >
        <div
          className={`flex-1 min-h-0 overflow-y-auto no-scrollbar max-w-[1440px] mx-auto w-full flex ${
            isStackedWide
              ? 'flex-col items-center justify-center gap-6 px-8 py-6'
              : 'flex-row items-center justify-center gap-12 xl:gap-16 px-12 xl:px-24'
          }`}
        >
          {isStackedWide && fanCards}

          {/* Left Column: Wordmark, Definition, Gestures, CTA */}
          <div className={`w-full max-w-[560px] flex flex-col ${isStackedWide ? 'gap-3.5' : 'flex-1 gap-5'}`}>
            <h1
              className={`font-display font-semibold tracking-[-0.03em] leading-none text-[#10231A] ${
                isStackedWide ? 'text-[64px]' : 'text-[88px] xl:text-[120px]'
              }`}
            >
              Riffle
            </h1>

            <p className="font-mono text-[14px] font-medium tracking-[0.08em] text-[#5B6B61]">
              verb &middot; /&apos;r&#618;f.&#601;l/
            </p>

            <div className="flex flex-col gap-2">
              <p
                className={`font-sans font-normal text-[#10231A] leading-[1.5] ${
                  isStackedWide ? 'text-[18px]' : 'text-[20px] xl:text-[22px]'
                }`}
              >
                To turn over pages or cards quickly and casually.
              </p>
              <p
                className={`font-sans font-normal text-[#10231A] leading-[1.5] ${
                  isStackedWide ? 'text-[15px]' : 'text-[16px] xl:text-[17px]'
                }`}
              >
                Bite-sized history and science, one flip at a time.
              </p>
            </div>

            <div
              className={`rounded-[20px] sm:rounded-[24px] bg-white/75 border border-[#10231A]/12 shadow-[0_8px_24px_rgba(16,35,26,0.06)] px-5 sm:px-6 ${
                isStackedWide ? 'py-4 mt-1' : 'py-5 mt-2'
              }`}
            >
              <ul className={`flex flex-col ${isStackedWide ? 'gap-3' : 'gap-4'}`}>
                <li className="flex items-center gap-4">
                  <span
                    className="w-11 h-11 rounded-full bg-[#1F7A4D] text-white flex items-center justify-center shrink-0"
                    aria-hidden="true"
                  >
                    <ArrowUp className="w-[22px] h-[22px] stroke-[2.2]" />
                  </span>
                  <p className="text-[17px] xl:text-[18px] font-sans font-normal text-[#10231A] leading-[1.4]">
                    {isCoarsePointer ? (
                      <>
                        <span className="text-[#18623D] font-medium">Swipe {swipeDirectionWord}</span> for a new topic. Skip what doesn&apos;t hook you.
                      </>
                    ) : (
                      <>
                        <span className="text-[#18623D] font-medium">Scroll or press ↓</span> for a new topic. Skip what doesn&apos;t hook you.
                      </>
                    )}
                  </p>
                </li>

                <li className="flex items-center gap-4">
                  <span
                    className="w-11 h-11 rounded-full bg-[#1F7A4D] text-white flex items-center justify-center shrink-0"
                    aria-hidden="true"
                  >
                    <ArrowLeft className="w-[22px] h-[22px] stroke-[2.2]" />
                  </span>
                  <p className="text-[17px] xl:text-[18px] font-sans font-normal text-[#10231A] leading-[1.4]">
                    {isCoarsePointer ? (
                      <>
                        <span className="text-[#18623D] font-medium">Swipe left</span> to go deeper into anything you like.
                      </>
                    ) : (
                      <>
                        <span className="text-[#18623D] font-medium">Press →</span> to go deeper into anything you like.
                      </>
                    )}
                  </p>
                </li>

                <li className="flex items-center gap-4">
                  <span
                    className="w-11 h-11 rounded-full bg-[#F2B138] text-[#10231A] flex items-center justify-center shrink-0"
                    aria-hidden="true"
                  >
                    <RotateCw className="w-[22px] h-[22px] stroke-[2.2]" />
                  </span>
                  <p className="text-[17px] xl:text-[18px] font-sans font-normal text-[#10231A] leading-[1.4]">
                    <span className="text-[#18623D] font-medium">Your feed learns.</span> The more you flip, the better it gets.
                  </p>
                </li>
              </ul>
            </div>

            <div className="flex items-center gap-4 flex-wrap mt-2 xl:mt-3">
              <button
                type="button"
                onClick={isHelpMode ? (onCloseHelp ?? onStartExploring) : onStartExploring}
                className="min-h-[56px] px-9 rounded-full bg-[#18623D] hover:bg-[#134C2F] text-white font-mono font-medium text-[15px] uppercase tracking-[0.06em] inline-flex items-center justify-center gap-2.5 shadow-sm active:scale-[0.98] transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
                title={isHelpMode ? 'Back to topic' : 'Start scrolling the feed'}
              >
                {isHelpMode ? (
                  <>
                    <ArrowLeft className="w-4 h-4 shrink-0" />
                    <span>Back to topic</span>
                  </>
                ) : (
                  <>
                    <span>Start scrolling</span>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </>
                )}
              </button>

              <span className="font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-[#5B6B61]">
                Human-written, no AI summaries &middot; Free, open media
              </span>
            </div>
          </div>

          {!isStackedWide && fanCards}
        </div>
      </section>
    );
  }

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
              <FanRibs tone="dark" />
            </div>

            {/* Card 2: Mint */}
            <div
              className="absolute left-[46px] top-[11px] w-[112px] sm:w-[122px] h-[142px] sm:h-[154px] rounded-[18px] bg-[#CFE8D5] shadow-[0_8px_20px_rgba(16,35,26,0.09)] p-3.5 text-left origin-bottom"
              style={{ transform: 'rotate(-6.5deg)' }}
            >
              <FanRibs tone="dark" />
            </div>

            {/* Card 3: Lime */}
            <div
              className="absolute left-[74px] top-[8px] w-[112px] sm:w-[122px] h-[142px] sm:h-[154px] rounded-[18px] bg-[#C6F04A] shadow-[0_10px_22px_rgba(16,35,26,0.1)] p-3.5 text-left origin-bottom"
              style={{ transform: 'rotate(4deg)' }}
            >
              <FanRibs tone="dark" />
            </div>

            {/* Card 4: Front-most Paper / White card */}
            <div
              className="absolute left-[104px] top-[14px] w-[116px] sm:w-[126px] h-[146px] sm:h-[158px] rounded-[18px] bg-[#FDFCF9] border border-[#10231A]/6 shadow-[0_12px_28px_rgba(16,35,26,0.12)] p-3.5 sm:p-4 text-left origin-bottom flex flex-col"
              style={{ transform: 'rotate(14deg)' }}
            >
              <span className="block font-mono font-medium text-[11px] leading-[1.3] tracking-[0.14em] uppercase text-[#5B6B61] mb-2">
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

          {/* Definition / Tagline */}
          <p className="mt-3.5 text-[17px] sm:text-[18px] font-sans font-normal text-[#10231A] leading-[1.55] w-full min-w-[min(400px,100%)] max-w-[460px]">
            To turn over pages or cards quickly and casually.
          </p>
          <p className="mt-2 text-[14px] sm:text-[15px] font-sans font-normal text-[#10231A] leading-[1.55] w-full min-w-[min(400px,100%)] max-w-[460px]">
            Bite-sized history and science, one flip at a time.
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
                <span className="text-[#18623D] font-medium">Swipe {swipeDirectionWord}</span> for a new topic. Skip what doesn&apos;t hook you.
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
                <span className="text-[#18623D] font-medium">Swipe left</span> to go deeper into anything you like.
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
                <span className="text-[#18623D] font-medium">Your feed learns.</span> The more you flip, the better it gets.
              </p>
            </li>
          </ul>
        </div>

        {/* Bottom: Principle Chips + Full-Width Primary CTA */}
        <div className="flex flex-col items-center gap-3.5 pt-2">
          <div className="flex flex-wrap items-center justify-center gap-2">
            <span className="px-3.5 py-1.5 rounded-full bg-[#CFE8D5] text-[#10231A] text-[12px] font-mono font-medium uppercase tracking-[0.12em] whitespace-nowrap">
              Human-written, no AI summaries
            </span>
            <span className="px-3.5 py-1.5 rounded-full bg-[#CFE8D5] text-[#10231A] text-[12px] font-mono font-medium uppercase tracking-[0.12em] whitespace-nowrap">
              Free, open media
            </span>
          </div>

          <button
            type="button"
            onClick={isHelpMode ? (onCloseHelp ?? onStartExploring) : onStartExploring}
            className="w-full h-14 rounded-full bg-[#18623D] hover:bg-[#134C2F] text-[#F7F5EE] font-mono font-medium text-[15px] tracking-[0.03em] inline-flex items-center justify-center gap-2.5 shadow-sm active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
            title={isHelpMode ? 'Back to topic' : 'Start scrolling the feed'}
          >
            {isHelpMode ? (
              <>
                <ArrowLeft className="w-4 h-4 shrink-0" />
                <span>Back to topic</span>
              </>
            ) : (
              <>
                <span>Start scrolling</span>
                <ArrowDown className="w-4 h-4 shrink-0" />
              </>
            )}
          </button>
        </div>
      </div>
    </section>
  );
};
