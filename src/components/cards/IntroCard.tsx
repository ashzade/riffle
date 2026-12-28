import React, { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, RotateCw } from 'lucide-react';
import { NEXT_TOPIC_SWIPE } from '../../utils/gestureConfig';
import { useLayoutMode } from '../../hooks/useLayoutMode';
import { MOTION_CONVENTION_CLASS, useReducedMotion } from '../../hooks/useReducedMotion';

interface DeckCardData {
  id: string;
  title: string;
  bgWide: string;
  bgMobile: string;
  hasBorder?: boolean;
}

/** Distinct seed topic titles cycled through the intro card fan. */
const DECK_CARDS: readonly DeckCardData[] = [
  {
    id: 'kola',
    title: 'The Kola Superdeep Borehole',
    bgWide: 'bg-[#8CCB9F]',
    bgMobile: 'bg-[#95CDA8]',
  },
  {
    id: 'antikythera',
    title: 'The Antikythera Mechanism',
    bgWide: 'bg-[#CFE8D5]',
    bgMobile: 'bg-[#CFE8D5]',
  },
  {
    id: 'voynich',
    title: 'The Voynich Manuscript',
    bgWide: 'bg-[#C6F04A]',
    bgMobile: 'bg-[#C6F04A]',
  },
  {
    id: 'roman',
    title: 'The Roman Empire Auction',
    bgWide: 'bg-white',
    bgMobile: 'bg-[#FDFCF9]',
    hasBorder: true,
  },
];

const WIDE_SLOTS = [
  'translate(16%, 36%) rotate(-17deg)',
  'translate(58%, 26%) rotate(-5deg)',
  'translate(102%, 23%) rotate(8deg)',
  'translate(145%, 31%) rotate(19deg)',
] as const;

const MOBILE_SLOTS = [
  'translate(8%, 13%) rotate(-16deg)',
  'translate(33%, 7%) rotate(-6deg)',
  'translate(58%, 5%) rotate(4deg)',
  'translate(83%, 9%) rotate(14deg)',
] as const;

const WIDE_LIFT_TRANSFORM = 'translate(190%, 2%) rotate(28deg) scale(1.04)';
const MOBILE_LIFT_TRANSFORM = 'translate(122%, -16%) rotate(24deg) scale(1.04)';

const FIRST_SHUFFLE_DELAY_MS = 1800;
const SHUFFLE_INTERVAL_MS = 2800;
const LIFT_PHASE_MS = 260;
const TUCK_PHASE_MS = 460;

/**
 * Animated 4-card fanned deck for the onboarding intro and help overlay.
 * Cycles the front card up and around behind the deck so every card takes
 * a turn in front. Respects prefers-reduced-motion via useReducedMotion and
 * the .riffle-motion stylesheet convention.
 */
const ShufflingDeck: React.FC<{ variant: 'wide' | 'mobile' }> = ({ variant }) => {
  const reducedMotion = useReducedMotion();
  const [order, setOrder] = useState<number[]>([0, 1, 2, 3]);
  const [liftingIdx, setLiftingIdx] = useState<number | null>(null);
  const [tuckingIdx, setTuckingIdx] = useState<number | null>(null);
  const orderRef = useRef<number[]>([0, 1, 2, 3]);
  orderRef.current = order;

  useEffect(() => {
    if (reducedMotion) {
      setLiftingIdx(null);
      setTuckingIdx(null);
      return;
    }

    let intervalId: number | undefined;
    let liftTimerId: number | undefined;
    let tuckTimerId: number | undefined;

    const triggerShuffle = () => {
      const current = orderRef.current;
      const frontCard = current[current.length - 1];
      setLiftingIdx(frontCard);

      liftTimerId = window.setTimeout(() => {
        const nextOrder = [frontCard, ...current.slice(0, current.length - 1)];
        setOrder(nextOrder);
        setLiftingIdx(null);
        setTuckingIdx(frontCard);

        tuckTimerId = window.setTimeout(() => {
          setTuckingIdx(null);
        }, TUCK_PHASE_MS);
      }, LIFT_PHASE_MS);
    };

    const startTimerId = window.setTimeout(() => {
      triggerShuffle();
      intervalId = window.setInterval(triggerShuffle, SHUFFLE_INTERVAL_MS);
    }, FIRST_SHUFFLE_DELAY_MS);

    return () => {
      window.clearTimeout(startTimerId);
      if (intervalId !== undefined) window.clearInterval(intervalId);
      if (liftTimerId !== undefined) window.clearTimeout(liftTimerId);
      if (tuckTimerId !== undefined) window.clearTimeout(tuckTimerId);
    };
  }, [reducedMotion]);

  const isWide = variant === 'wide';
  const slots = isWide ? WIDE_SLOTS : MOBILE_SLOTS;
  const liftTransform = isWide ? WIDE_LIFT_TRANSFORM : MOBILE_LIFT_TRANSFORM;

  return (
    <div
      className={
        isWide
          ? 'relative shrink-0 w-[360px] h-[250px]'
          : 'relative w-[244px] sm:w-[288px] h-[156px] sm:h-[192px] mb-3 sm:mb-5 shrink-0'
      }
      aria-hidden="true"
      data-shuffling-deck={variant}
    >
      {DECK_CARDS.map((card, cardIdx) => {
        const slot = order.indexOf(cardIdx);
        const isLifting = liftingIdx === cardIdx;
        const isTucking = tuckingIdx === cardIdx;
        const isFront = slot === DECK_CARDS.length - 1 && !isLifting && !isTucking;

        const zIndex = isLifting ? 45 : isTucking ? 5 : (slot + 1) * 10;
        const transform = isLifting ? liftTransform : slots[slot];
        const transition = reducedMotion
          ? 'none'
          : isLifting
            ? `transform ${LIFT_PHASE_MS}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${LIFT_PHASE_MS}ms ease`
            : isTucking
              ? `transform ${TUCK_PHASE_MS}ms cubic-bezier(0.22, 1, 0.36, 1), opacity 300ms ease`
              : 'transform 420ms cubic-bezier(0.22, 1, 0.36, 1), opacity 300ms ease';

        const cardBoxClass = isWide
          ? `w-[37%] h-[62%] rounded-[24px] p-4 shadow-[0_6px_20px_rgba(16,35,26,0.14)] ${card.bgWide} ${card.hasBorder ? 'border border-[#10231A]/8' : ''}`
          : `w-[46%] h-[82%] rounded-[18px] p-3 sm:p-3.5 origin-bottom shadow-[0_10px_24px_rgba(16,35,26,0.1)] ${card.bgMobile} ${card.hasBorder ? 'border border-[#10231A]/8' : ''}`;

        const titleClass = isWide
          ? 'block font-display font-semibold text-[clamp(14px,1.4vw,19px)] leading-[1.12] tracking-[-0.02em] text-[#10231A]'
          : 'block font-display font-semibold text-[13px] sm:text-[15px] leading-[1.14] tracking-[-0.015em] text-[#10231A]';

        return (
          <div
            key={card.id}
            data-deck-card={card.id}
            data-deck-slot={slot}
            data-deck-front={isFront ? 'true' : undefined}
            className={`absolute left-0 top-0 text-left flex flex-col justify-between overflow-hidden will-change-transform ${MOTION_CONVENTION_CLASS} ${cardBoxClass}`}
            style={{
              transform,
              zIndex,
              transition,
              opacity: isLifting ? 0.96 : 1,
            }}
          >
            <span className={titleClass}>{card.title}</span>
            <span
              className="block w-6 h-[2px] rounded-full bg-[#10231A]/18"
              data-card-rule="true"
            />
          </div>
        );
      })}
    </div>
  );
};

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
 * the on-demand Help overlay. Showcases the shuffling card deck motif, Riffle
 * dictionary lockup, core mechanics, and primary CTA.
 */
export const IntroCard: React.FC<IntroCardProps> = ({
  onStartExploring,
  mode = 'onboarding',
  onCloseHelp,
}) => {
  const swipeDirectionWord = NEXT_TOPIC_SWIPE === 'up' ? 'up' : 'down';
  const isHelpMode = mode === 'help';
  const { isWide, isTabletPortrait, isCoarsePointer } = useLayoutMode();

  if (isWide || isTabletPortrait) {
    return (
      <section
        className="relative w-full h-full max-h-full snap-start shrink-0 overflow-hidden bg-[#F7F5EE] flex flex-col select-none"
        style={{
          backgroundImage: 'radial-gradient(ellipse at 70% 40%, #CFE8D5 0%, #F7F5EE 60%)',
        }}
      >
        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar max-w-[760px] mx-auto w-full flex flex-col items-center justify-center gap-6 px-6 py-8">
          <ShufflingDeck variant="wide" />

          {/* Wordmark, Definition, Gestures, CTA */}
          <div className="w-full flex flex-col gap-3.5">
            <h1 className="font-display font-semibold tracking-[-0.03em] leading-none text-[#10231A] text-[64px]">
              Riffle
            </h1>

            <p className="font-mono text-[14px] font-medium tracking-[0.08em] text-[#5B6B61]">
              verb &middot; /&apos;r&#618;f.&#601;l/
            </p>

            <p className="font-sans font-normal text-[#10231A] leading-[1.5] text-[18px]">
              To turn over pages or cards quickly and casually.
            </p>

            <div className="rounded-[20px] sm:rounded-[24px] bg-white/75 border border-[#10231A]/12 shadow-[0_8px_24px_rgba(16,35,26,0.06)] px-5 sm:px-6 py-4 mt-1">
              <ul className="flex flex-col gap-3">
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
      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col justify-between px-6 sm:px-8 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] max-w-xl mx-auto w-full">
        {/* Top Hero: Fanned Deck + Wordmark + Definition */}
        <div className="flex flex-col items-center text-center">
          {/* Shuffling 4-Card Deck Illustration */}
          <ShufflingDeck variant="mobile" />

          {/* Wordmark */}
          <h1 className="text-[40px] sm:text-[50px] font-display font-bold tracking-tight text-[#10231A] leading-none">
            Riffle
          </h1>

          {/* Pronunciation */}
          <p className="mt-1.5 font-mono text-[13px] font-normal tracking-[0.04em] text-[#5B6B61]">
            verb &middot; /&apos;r&#618;f.&#601;l/
          </p>

          {/* Definition / Tagline */}
          <p className="mt-2.5 text-[17px] sm:text-[18px] font-sans font-normal text-[#10231A] leading-[1.45] w-full min-w-[min(400px,100%)] max-w-[460px]">
            To turn over pages or cards quickly and casually.
          </p>
        </div>

        {/* Middle: Core Mechanics in a Card */}
        <div className="my-3 sm:my-5 rounded-[20px] sm:rounded-[24px] bg-white/75 border border-[#10231A]/12 shadow-[0_8px_24px_rgba(16,35,26,0.06)] px-5 sm:px-6 py-3.5 sm:py-5">
          <ul className="space-y-3 sm:space-y-4">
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

        {/* Bottom: principle chips first, then full-width primary CTA below them */}
        <div className="flex flex-col items-center gap-2.5">
          <div className="flex flex-wrap items-center justify-center gap-2">
            <span className="px-3.5 py-1 rounded-full bg-[#CFE8D5] text-[#10231A] text-[12px] font-mono font-medium uppercase tracking-[0.12em] whitespace-nowrap">
              Human-written, no AI summaries
            </span>
            <span className="px-3.5 py-1 rounded-full bg-[#CFE8D5] text-[#10231A] text-[12px] font-mono font-medium uppercase tracking-[0.12em] whitespace-nowrap">
              Free, open media
            </span>
          </div>
          <button
            type="button"
            onClick={isHelpMode ? (onCloseHelp ?? onStartExploring) : onStartExploring}
            className="w-full h-12 rounded-full bg-[#18623D] hover:bg-[#134C2F] text-[#F7F5EE] font-mono font-medium text-[15px] tracking-[0.03em] inline-flex items-center justify-center gap-2.5 shadow-sm active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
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
