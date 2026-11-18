import React, { useRef, useState, useEffect, useCallback, useMemo, useSyncExternalStore } from 'react';
import { TopicDirectoryItem, FeedCard } from '../types';
import { NarrativeHookCard } from './cards/NarrativeHookCard';
import { StatementTwistCard } from './cards/StatementTwistCard';
import { SummaryCard } from './cards/SummaryCard';
import { TopicCardFooter } from './TopicCardFooter';
import { telemetryQueue } from '../services/telemetryService';
import { sendMetricEvent } from '../services/feedService';
import { buildTopicDeck, DECK_CAP } from '../utils/topicDeck';
import { subscribeToSuppressionChanges, getSuppressionVersion, ReplacementMedia } from '../services/mediaSuppression';
import { getFeedConfig } from '../config/feedConfig';
import { useLayoutMode } from '../hooks/useLayoutMode';
import { TopBar } from './TopBar';
import { WideCardFooter } from './WideCardFooterControls';

interface TopicRowProps {
  topic: TopicDirectoryItem;
  topicIndex: number;
  isActiveTopic: boolean;
  onScrollNextTopic: () => void;
  onLoadMoreFacts?: (topicId: string) => void;
  isLoadingNextTopic?: boolean;
  /** Next topic in the feed — teaser on the summary card (v2 §4.2) */
  nextTopic?: TopicDirectoryItem;
  /** Resume at a saved slide index (v2 §4.2 state persistence) */
  initialFactIndex?: number;
  /** True once a facts fetch returned nothing new — the deck will not grow further */
  factsExhausted?: boolean;
  /** Reports horizontal progress for the persistent header + state manager */
  onActiveFactIndexChange?: (topicId: string, index: number, total: number, sourceUrl?: string) => void;
  /**
   * Related-topics graph (docs/riffle-improvements.md §3) + V1 rabbit hole
   * (docs/v2/phase_5 task 1): forwarded to the summary card's related list.
   * `id` present = server-resolved related topic (fetch by id).
   */
  onRelatedTopicClick?: (title: string, id?: string) => void;
  /** V1 device-only Save toggle (docs/v2/phase_5 task 2): saved topic ids. */
  savedTopicIds?: ReadonlySet<string>;
  onToggleSave?: (topicId: string) => void;
  /**
   * Replacement media for a reported card (docs/media-reporting.md): the
   * server cascade resolved a new asset; App merges it into topics state.
   */
  onMediaReplaced?: (topicId: string, cardId: string, media: ReplacementMedia) => void;
  /** Open the on-demand Help overlay (swipe-right on Slide 0 or a11y control) */
  onOpenHelp?: (trigger: 'swipe' | 'keyboard' | 'a11y') => void;
  /**
   * V1 "Keep reading" (docs/v2/phase_4 task 4): the article continues past
   * the current deck (server chapters remain). False/absent = the deck
   * already covers the full article.
   */
  hasMoreChapters?: boolean;
  /** A chapter batch is being fetched right now (inline button loading state). */
  keepReadingLoading?: boolean;
  /** Fetch the next chapter batch and append it ahead of the summary card. */
  onKeepReading?: () => void;
  /**
   * After a chapter batch was appended: advance the carousel to the first
   * new slide. `nonce` re-triggers the effect for repeat loads.
   */
  keepReadingAdvance?: { topicId: string; cardId: string; nonce: number };
  /** V1 (docs/v2/phase_4 task 4): the deck now covers the full article. */
  fullArticleCovered?: boolean;
  /** Optional compositor transform/transition style when sliding in from loader */
  transitionStyle?: React.CSSProperties;
  /** Register horizontal next/prev keyboard navigation handlers for the active topic */
  onRegisterHorizontalNav?: (
    topicId: string,
    nav: { next: () => void; prev: () => void } | null
  ) => void;
}

interface PlaceholderSlideProps {
  isWide: boolean;
  cardIndex: number;
  totalCards: number;
  onPrevFact: () => void;
  onNextFact?: () => void;
  onScrollNextTopic: () => void;
  isLoadingNextTopic: boolean;
}

/**
 * Reserved-slot loading slide (docs/riffle-ux-ui-fixes.md #1):
 * placeholder carousel slide shown while the deck is still below its final
 * size. Keeps the displayed total (counter, dots, bar) stable at the deck
 * cap while facts stream in.
 */
const PlaceholderSlide: React.FC<PlaceholderSlideProps> = ({
  isWide,
  cardIndex,
  totalCards,
  onPrevFact,
  onNextFact,
  onScrollNextTopic,
  isLoadingNextTopic,
}) => {
  if (isWide) {
    return (
      <div
        className="w-full min-w-full h-full snap-center shrink-0 flex flex-col justify-center overflow-hidden select-none"
        role="status"
        aria-live="polite"
      >
        <div className="w-full max-w-[1360px] mx-auto px-8 xl:px-12 pb-6 xl:pb-10 flex flex-col min-h-0">
          <div className="bg-[#F5F4EF] rounded-[32px] shadow-[0_12px_40px_rgba(16,35,26,0.10)] p-9 xl:p-12 flex flex-col min-h-[360px]">
            <div className="flex-1 flex flex-col items-center justify-center text-center py-6">
              <div className="relative w-12 h-12 mb-4 flex items-center justify-center">
                <div className="absolute inset-0 rounded-full border-2 border-dashed border-[#CFE8D5] animate-[spin_4s_linear_infinite]" />
                <div className="w-2.5 h-2.5 rounded-full bg-[#1F7A4D] animate-pulse" />
              </div>
              <span className="text-[12px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61] mb-2">
                Deepening Chronicle
              </span>
              <p className="text-2xl font-display font-medium text-[#10231A] leading-[1.15]">
                Unfolding deeper archival evidence…
              </p>
              <p className="mt-2.5 text-base font-sans font-normal text-[#5B6B61] leading-[1.55] max-w-md">
                Fetching deeper sources for this topic — your progress is saved.
              </p>
            </div>

            <WideCardFooter
              currentIndex={cardIndex}
              totalCards={totalCards}
              onPrevFact={onPrevFact}
              onNextFact={onNextFact}
              onScrollNextTopic={onScrollNextTopic}
              isLoadingNextTopic={isLoadingNextTopic}
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="w-full min-w-full h-full snap-center shrink-0 flex flex-col items-center justify-center p-6 md:p-12 bg-[#F7F5EE] select-none text-center relative overflow-hidden"
      role="status"
      aria-live="polite"
    >
      <div className="relative z-10 flex flex-col items-center max-w-xs">
        <div className="relative w-12 h-12 mb-4 flex items-center justify-center">
          <div className="absolute inset-0 rounded-full border-2 border-dashed border-[#CFE8D5] animate-[spin_4s_linear_infinite]" />
          <div className="w-2.5 h-2.5 rounded-full bg-[#1F7A4D] animate-pulse" />
        </div>
        <span className="text-[11px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61] mb-1.5">
          Deepening Chronicle
        </span>
        <p className="text-base font-display font-medium text-[#10231A] leading-[1.15]">
          Unfolding deeper archival evidence…
        </p>
        <p className="mt-2 text-sm font-sans font-normal text-[#5B6B61] leading-[1.5]">
          Fetching deeper sources for this topic — your progress is saved.
        </p>
      </div>
    </div>
  );
};

export const TopicRow: React.FC<TopicRowProps> = ({
  topic,
  isActiveTopic,
  onScrollNextTopic,
  onLoadMoreFacts,
  isLoadingNextTopic = false,
  nextTopic,
  initialFactIndex,
  factsExhausted = false,
  onActiveFactIndexChange,
  onRelatedTopicClick,
  onMediaReplaced,
  onOpenHelp,
  savedTopicIds,
  onToggleSave,
  hasMoreChapters,
  keepReadingLoading,
  onKeepReading,
  keepReadingAdvance,
  fullArticleCovered,
  transitionStyle,
  onRegisterHorizontalNav,
}) => {
  const { isWide } = useLayoutMode();
  const horizontalContainerRef = useRef<HTMLDivElement>(null);
  const [activeFactIndex, setActiveFactIndex] = useState(0);
  const [failedMediaCardIds, setFailedMediaCardIds] = useState<Set<string>>(() => new Set());
  const cardStartTimestampRef = useRef<number>(Date.now());
  const activeFactIndexRef = useRef(0);
  const activeCardIdRef = useRef<string | null>(null);
  const hasSwipedRef = useRef(false);
  // Go Deeper depth tracking (docs/riffle-improvements.md §3): the
  // horizontal fact track IS the deep dive — no new UI, telemetry only.
  const maxDeepDiveIndexRef = useRef(0);
  const reportedDeepDiveCompleteRef = useRef(false);
  const reportedTopicCompleteRef = useRef(false);
  const lastReportedCardViewRef = useRef<string | null>(null);
  // V1 funnel (docs/v2/phase_3 task 4): hook slide held >= 3s, fired once per topic.
  const hook3sFiredRef = useRef(false);
  const buttonTriggeredScrollAtRef = useRef<number>(0);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const pointerStartRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const didInitialResumeRef = useRef(false);
  const onOpenHelpRef = useRef(onOpenHelp);
  useEffect(() => {
    onOpenHelpRef.current = onOpenHelp;
  }, [onOpenHelp]);
  // Keep the latest reporting callback in a ref so effect deps never churn on
  // callback identity (FeedContainer passes an inline arrow each render).
  const onActiveFactIndexChangeRef = useRef(onActiveFactIndexChange);
  useEffect(() => {
    onActiveFactIndexChangeRef.current = onActiveFactIndexChange;
  }, [onActiveFactIndexChange]);

  // Set 2 § 1.1 & § 1.2: Enforce Micro-Content Modularization (160–220 chars).
  // Single source of truth for the deck (docs/riffle-ux-ui-fixes.md #1):
  // hook + facts (capped) + Key Takeaways summary card.
  //
  // suppressionVersion (docs/media-reporting.md §5.1): rebuild the deck when
  // the user reports media so the reported card re-renders text-dominant
  // immediately (buildTopicDeck strips suppressed media; card counts are
  // unchanged, so the position-preservation effect below keeps the user
  // centered on the same slide).
  const suppressionVersion = useSyncExternalStore(subscribeToSuppressionChanges, getSuppressionVersion);
  const realCards = useMemo(() => buildTopicDeck(topic), [topic, suppressionVersion]);

  // Reserved slots (docs/riffle-ux-ui-fixes.md #1): while the deck is
  // below its final size and the topic's facts are not exhausted, placeholder
  // slides are reserved so the displayed total equals the final deck size from
  // card 1. Streamed-in facts fill the slots in place; the total never changes
  // mid-engagement. The summary card always stays the final slide.
  const placeholderCount =
    realCards.length < DECK_CAP && !factsExhausted ? DECK_CAP - realCards.length : 0;
  const slides = useMemo<Array<FeedCard | null>>(() => {
    if (placeholderCount === 0) return realCards;
    const summary = realCards[realCards.length - 1];
    return [
      ...realCards.slice(0, -1),
      ...Array<FeedCard | null>(placeholderCount).fill(null),
      summary,
    ];
  }, [realCards, placeholderCount]);
  const totalSlides = slides.length;

  // Identity of a card's media payload, used to keep fact cards from repeating
  // media already shown by the topic card or an earlier fact card.
  const getMediaKey = (c: FeedCard) =>
    c.videoUrl || (c.youtubeVideoId ? `yt:${c.youtubeVideoId}` : '') || c.mediaUrl || '';

  useEffect(() => {
    activeFactIndexRef.current = activeFactIndex;
  }, [activeFactIndex]);

  // Track which card the user is currently viewing (by id) so a deck rebuild
  // can re-center on it (see the position-preservation effect below).
  useEffect(() => {
    const current = slides[activeFactIndexRef.current];
    activeCardIdRef.current = current?.id ?? null;
  }, [slides, activeFactIndex]);

  // Preserve the user's position when the deck is rebuilt (docs/riffle-ux-ui-fixes.md #1):
  // streamed-in facts are appended before the summary, which shifts the summary's
  // index. If the card the user is viewing moved, re-center on it by id.
  useEffect(() => {
    const id = activeCardIdRef.current;
    if (!id) return;
    const newIdx = slides.findIndex((s) => s?.id === id);
    if (newIdx !== -1 && newIdx !== activeFactIndexRef.current) {
      const container = horizontalContainerRef.current;
      if (container) {
        const target = container.children[newIdx] as HTMLElement;
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'start' });
        }
      }
      setActiveFactIndex(newIdx);
    }
  }, [slides]);

  // V1 "Keep reading" (docs/v2/phase_4 task 4): after a chapter batch is
  // appended, smoothly advance the horizontal carousel to the first new
  // slide (the vertical scroll position is untouched — only the horizontal
  // container scrolls, so the topic stays in view).
  const advanceNonceRef = useRef<number>(0);
  useEffect(() => {
    if (!keepReadingAdvance || keepReadingAdvance.topicId !== topic.id) return;
    if (keepReadingAdvance.nonce === advanceNonceRef.current) return;
    advanceNonceRef.current = keepReadingAdvance.nonce;
    const idx = slides.findIndex((s) => s?.id === keepReadingAdvance.cardId);
    if (idx < 0) return;
    setActiveFactIndex(idx);
    const container = horizontalContainerRef.current;
    const target = container?.children[idx] as HTMLElement | undefined;
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'start' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keepReadingAdvance?.nonce, topic.id]);

  // Resume at the saved slide index (v2 §4.2): instant jump, no smooth animation
  useEffect(() => {
    if (didInitialResumeRef.current) return;
    didInitialResumeRef.current = true;
    if (!initialFactIndex || initialFactIndex <= 0) return;
    const container = horizontalContainerRef.current;
    if (!container) return;
    const bounded = Math.max(0, Math.min(initialFactIndex, slides.length - 1));
    if (bounded > 0) {
      container.scrollTo({ left: bounded * container.clientWidth, behavior: 'auto' });
      setActiveFactIndex(bounded);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Meaningful vertical card impression (Section 4 Layer B #1):
  // only count an impression once the hook card stays visible for >= 1s.
  useEffect(() => {
    const hookCardId = slides[0]?.id;
    if (!isActiveTopic || !hookCardId) return;
    const minMs = getFeedConfig().meaningfulImpressionMinMs;
    let fired = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const schedule = () => {
      if (fired || timerId) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      timerId = setTimeout(() => {
        fired = true;
        sendMetricEvent(hookCardId, 'impression', minMs);
      }, minMs);
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (timerId) {
          clearTimeout(timerId);
          timerId = null;
        }
      } else {
        schedule();
      }
    };

    schedule();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }
    return () => {
      if (timerId) clearTimeout(timerId);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, [isActiveTopic, slides]);

  // Report horizontal progress to the persistent header + state manager (v2 §4.2).
  // The reported total includes reserved slots so the header bar matches the
  // footer counter (docs/riffle-ux-ui-fixes.md #1).
  useEffect(() => {
    const current = slides[activeFactIndex];
    onActiveFactIndexChangeRef.current?.(topic.id, activeFactIndex, totalSlides, current?.sourceUrl);
  }, [activeFactIndex, slides, totalSlides, topic.id]);

  // Re-report when this row becomes the active topic (header accuracy)
  useEffect(() => {
    if (!isActiveTopic) return;
    const current = slides[activeFactIndexRef.current];
    onActiveFactIndexChangeRef.current?.(topic.id, activeFactIndexRef.current, totalSlides, current?.sourceUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActiveTopic]);

  const canonicalCardId = slides[0]?.id ?? topic.cardId ?? topic.id;

  // Record CARD_VIEW and TOPIC_COMPLETE (§5 analytics) when viewing an active slide
  useEffect(() => {
    if (!isActiveTopic) return;
    const current = slides[activeFactIndex];
    if (!current) return;

    const viewKey = `${topic.id}:${activeFactIndex}:${current.id}`;
    if (lastReportedCardViewRef.current !== viewKey) {
      lastReportedCardViewRef.current = viewKey;
      telemetryQueue.recordCardView(current.id, topic.id, activeFactIndex);
    }

    if (current.cardType === 'summary' && !reportedTopicCompleteRef.current) {
      reportedTopicCompleteRef.current = true;
      telemetryQueue.recordTopicComplete(canonicalCardId, topic.id, {
        pool: topic.feedPool,
        isResurfaced: topic.isResurfaced,
      });
    }
  }, [isActiveTopic, activeFactIndex, slides, topic.id, topic.feedPool, topic.isResurfaced, canonicalCardId]);

  // V1 funnel (docs/v2/phase_3 task 4): the hook slide (index 0) held for
  // >= 3s while this row is the active topic — the first funnel conversion
  // after impression. Cancelled if the user advances before 3s.
  useEffect(() => {
    if (!isActiveTopic || activeFactIndex !== 0 || hook3sFiredRef.current) return;
    const t = setTimeout(() => {
      hook3sFiredRef.current = true;
      telemetryQueue.recordHookViewed3s(slides[0]?.id ?? canonicalCardId, topic.id);
    }, 3000);
    return () => clearTimeout(t);
  }, [isActiveTopic, activeFactIndex, slides, topic.id, canonicalCardId]);

  // Go Deeper depth tracking (docs/riffle-improvements.md §3): the first
  // swipe into the fact track opens the deep dive; reaching the takeaways card
  // completes it. `index` is the slide index (0 = hook, so it equals the
  // number of fact slides traversed).
  const reportDeepDiveProgress = useCallback((index: number) => {
    if (index <= 0) return;
    maxDeepDiveIndexRef.current = Math.max(maxDeepDiveIndexRef.current, index);
    if (!hasSwipedRef.current) {
      hasSwipedRef.current = true;
      telemetryQueue.recordGoDeeperOpen(slides[0]?.id ?? '', topic.id, {
        pool: topic.feedPool,
        isResurfaced: topic.isResurfaced,
      });
      // V1 funnel (docs/v2/phase_3 task 4): first advance past the hook slide.
      telemetryQueue.recordDeckOpened(slides[0]?.id ?? '', topic.id, {
        pool: topic.feedPool,
        isResurfaced: topic.isResurfaced,
      });
    }
    if (slides[index]?.cardType === 'summary' && !reportedDeepDiveCompleteRef.current) {
      reportedDeepDiveCompleteRef.current = true;
      telemetryQueue.recordGoDeeperComplete(slides[0]?.id ?? '', topic.id, maxDeepDiveIndexRef.current);
    }
  }, [slides, topic.id, topic.feedPool, topic.isResurfaced]);

  // Handle Dwell Time when switching horizontal facts
  const recordDwell = useCallback(() => {
    const elapsedSeconds = (Date.now() - cardStartTimestampRef.current) / 1000;
    const currentCard = slides[activeFactIndexRef.current];
    if (currentCard && elapsedSeconds > 0.5) {
      telemetryQueue.recordDwellTime(currentCard.id, elapsedSeconds);
    }
    cardStartTimestampRef.current = Date.now();
  }, [slides]);

  // Smooth horizontal scroll to slide
  const scrollToCard = useCallback(
    (index: number) => {
      if (!horizontalContainerRef.current) return;
      const bounded = Math.max(0, Math.min(index, slides.length - 1));
      const targetElement = horizontalContainerRef.current.children[bounded] as HTMLElement;
      if (targetElement) {
        targetElement.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'start' });
      }
    },
    [slides.length]
  );

  // Track active horizontal card via scroll events
  useEffect(() => {
    const container = horizontalContainerRef.current;
    if (!container) return;

    let timeoutId: any = null;

    const handleScroll = () => {
      clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        const scrollLeft = container.scrollLeft;
        const width = container.clientWidth || window.innerWidth;
        const newIndex = Math.round(scrollLeft / width);

        if (newIndex !== activeFactIndexRef.current && newIndex >= 0 && newIndex < slides.length) {
          const prevIndex = activeFactIndexRef.current;
          const wasButtonTriggered = Date.now() - buttonTriggeredScrollAtRef.current < 900;
          recordDwell();
          setActiveFactIndex(newIndex);
          const activeCard = slides[newIndex];
          if (activeCard) {
            telemetryQueue.recordImpression(activeCard.id);
          }

          if (!wasButtonTriggered && newIndex > prevIndex) {
            telemetryQueue.recordGestureUsed('left', activeCard?.id ?? canonicalCardId, topic.id);
          }

          // If user swiped into fact cards (index > 0), record swipe event in recommendation engine
          if (newIndex > 0 && !hasSwipedRef.current && slides[0]) {
            hasSwipedRef.current = true;
            sendMetricEvent(slides[0].id, 'swipe');
          }
          reportDeepDiveProgress(newIndex);

          // If within 2 slides of the right edge, proactively request more facts
          if (!factsExhausted && newIndex >= Math.max(0, slides.length - 2) && onLoadMoreFacts) {
            onLoadMoreFacts(topic.id);
          }
        }
      }, 50);
    };

    const handleTouchStart = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      touchStartRef.current = { x: t.clientX, y: t.clientY };
    };

    const handleTouchEnd = (e: TouchEvent) => {
      const start = touchStartRef.current;
      touchStartRef.current = null;
      const t = e.changedTouches[0];
      if (!start || !t) return;
      const cfg = getFeedConfig();
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (Math.abs(dx) <= cfg.helpSwipeMinDx || Math.abs(dx) <= Math.abs(dy) * cfg.helpSwipeDominanceRatio) {
        return;
      }

      const idx = activeFactIndexRef.current;
      const currentCardId = slides[idx]?.id ?? canonicalCardId;
      if (dx < -cfg.helpSwipeMinDx && idx >= slides.length - 1) {
        telemetryQueue.recordGestureError('left', currentCardId, topic.id);
      } else if (dx > cfg.helpSwipeMinDx && idx <= 0) {
        if (cfg.flags.introCadenceAndHelpGesture && onOpenHelpRef.current) {
          telemetryQueue.recordGestureUsed('right_help', currentCardId, topic.id);
          onOpenHelpRef.current('swipe');
        } else {
          telemetryQueue.recordGestureError('right', currentCardId, topic.id);
        }
      }
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || e.button !== 0) return;
      if ((e.target as HTMLElement | null)?.closest('button, a, input, textarea')) return;
      pointerStartRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    };

    const handlePointerUp = (e: PointerEvent) => {
      const start = pointerStartRef.current;
      pointerStartRef.current = null;
      if (!start || e.pointerId !== start.pointerId || e.pointerType === 'touch') return;
      const cfg = getFeedConfig();
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (dx <= cfg.helpSwipeMinDx || Math.abs(dx) <= Math.abs(dy) * cfg.helpSwipeDominanceRatio) {
        return;
      }
      if (activeFactIndexRef.current <= 0 && cfg.flags.introCadenceAndHelpGesture && onOpenHelpRef.current) {
        const currentCardId = slides[0]?.id ?? canonicalCardId;
        telemetryQueue.recordGestureUsed('right_help', currentCardId, topic.id);
        onOpenHelpRef.current('swipe');
      }
    };

    const handlePointerCancel = () => {
      pointerStartRef.current = null;
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    container.addEventListener('touchstart', handleTouchStart, { passive: true });
    container.addEventListener('touchend', handleTouchEnd, { passive: true });
    container.addEventListener('pointerdown', handlePointerDown, { passive: true });
    container.addEventListener('pointerup', handlePointerUp, { passive: true });
    container.addEventListener('pointercancel', handlePointerCancel, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
      container.removeEventListener('touchstart', handleTouchStart);
      container.removeEventListener('touchend', handleTouchEnd);
      container.removeEventListener('pointerdown', handlePointerDown);
      container.removeEventListener('pointerup', handlePointerUp);
      container.removeEventListener('pointercancel', handlePointerCancel);
      clearTimeout(timeoutId);
    };
  }, [slides, factsExhausted, onLoadMoreFacts, recordDwell, reportDeepDiveProgress, topic.id, canonicalCardId]);

  // Proactively fetch additional facts when the topic becomes active while its
  // deck is still below the final size (reserved slots are being shown).
  useEffect(() => {
    if (isActiveTopic && onLoadMoreFacts && !factsExhausted && realCards.length < DECK_CAP) {
      onLoadMoreFacts(topic.id);
    }
  }, [isActiveTopic, onLoadMoreFacts, factsExhausted, topic.id, realCards.length]);

  const handleFooterPrevFact = useCallback(() => {
    const idx = activeFactIndexRef.current;
    if (idx <= 0) return;
    buttonTriggeredScrollAtRef.current = Date.now();
    telemetryQueue.recordGestureUsed('button', slides[idx]?.id ?? canonicalCardId, topic.id);
    scrollToCard(idx - 1);
  }, [slides, canonicalCardId, topic.id, scrollToCard]);

  const handleFooterSelectCardIndex = useCallback(
    (idx: number) => {
      const current = activeFactIndexRef.current;
      buttonTriggeredScrollAtRef.current = Date.now();
      telemetryQueue.recordGestureUsed('button', slides[current]?.id ?? canonicalCardId, topic.id);
      scrollToCard(idx);
    },
    [slides, canonicalCardId, topic.id, scrollToCard]
  );

  const handleFooterNextFact = useCallback(() => {
    const idx = activeFactIndexRef.current;
    if (idx >= slides.length - 1) return;
    buttonTriggeredScrollAtRef.current = Date.now();
    telemetryQueue.recordGestureUsed('button', slides[idx]?.id ?? canonicalCardId, topic.id);
    if (!hasSwipedRef.current && slides[0]) {
      hasSwipedRef.current = true;
      sendMetricEvent(slides[0].id, 'swipe');
    }
    const nextIdx = idx + 1;
    scrollToCard(nextIdx);
    reportDeepDiveProgress(nextIdx);
    if (!factsExhausted && nextIdx >= totalSlides - 2 && onLoadMoreFacts) {
      onLoadMoreFacts(topic.id);
    }
  }, [slides, canonicalCardId, topic.id, scrollToCard, reportDeepDiveProgress, factsExhausted, totalSlides, onLoadMoreFacts]);

  useEffect(() => {
    if (!onRegisterHorizontalNav) return;
    onRegisterHorizontalNav(topic.id, {
      next: handleFooterNextFact,
      prev: handleFooterPrevFact,
    });
    return () => {
      onRegisterHorizontalNav(topic.id, null);
    };
  }, [onRegisterHorizontalNav, topic.id, handleFooterNextFact, handleFooterPrevFact]);

  const markCardMediaFailed = useCallback((cardId: string) => {
    setFailedMediaCardIds((prev) => {
      if (prev.has(cardId)) return prev;
      const next = new Set(prev);
      next.add(cardId);
      return next;
    });
  }, []);

  // One-tap report (docs/media-reporting.md §4.2): the viewer has already
  // suppressed the asset + fired the server report; this just moves the user
  // off the reported card to the next slide (no gesture telemetry — this is
  // a report action, not navigation intent).
  const handleMediaReportAdvance = useCallback(
    (idx: number) => {
      recordDwell();
      const nextIdx = idx + 1;
      if (nextIdx >= slides.length) return; // reported card is last — stay
      buttonTriggeredScrollAtRef.current = Date.now();
      scrollToCard(nextIdx);
      reportDeepDiveProgress(nextIdx);
      if (!factsExhausted && nextIdx >= totalSlides - 2 && onLoadMoreFacts) {
        onLoadMoreFacts(topic.id);
      }
    },
    [slides.length, totalSlides, factsExhausted, onLoadMoreFacts, recordDwell, scrollToCard, reportDeepDiveProgress, topic.id]
  );

  const activeSlideCard = slides[activeFactIndex];
  const activeSlidePrev = activeFactIndex > 0 ? slides[activeFactIndex - 1] : null;
  const activeSlidePrevMediaKey = activeSlidePrev ? getMediaKey(activeSlidePrev) : null;
  const activeSlideSuppressMedia =
    Boolean(activeSlideCard) &&
    Boolean(activeSlidePrevMediaKey) &&
    getMediaKey(activeSlideCard!) === activeSlidePrevMediaKey &&
    (activeSlidePrev?.cardType === 'narrative' || activeSlidePrev?.cardType === 'statement');
  const activeSlideIsMediaMode = Boolean(
    activeSlideCard &&
      activeSlideCard.cardType !== 'summary' &&
      (activeSlideCard.videoUrl || activeSlideCard.youtubeVideoId || activeSlideCard.mediaUrl) &&
      activeSlideCard.mediaType !== 'text_dominant' &&
      !(activeFactIndex > 0 && activeSlideSuppressMedia) &&
      !failedMediaCardIds.has(activeSlideCard.id)
  );
  const activeSourceUrl = activeSlideCard?.sourceUrl || topic.cards[0]?.sourceUrl;
  const innerWrapperStyle: React.CSSProperties | undefined =
    isWide && !activeSlideIsMediaMode
      ? {
          ...transitionStyle,
          background: 'linear-gradient(155deg, #F3EEDF 0%, #F7F6F1 45%, #D8E6DA 100%)',
        }
      : transitionStyle;

  return (
    <section className="relative w-full h-full max-h-full snap-start shrink-0 overflow-hidden bg-[#F7F5EE]">
      <div
        className={`w-full h-full flex flex-col justify-between ${
          isWide && !activeSlideIsMediaMode ? '' : 'bg-[#F7F5EE]'
        }`}
        style={innerWrapperStyle}
      >
      {/* Visually hidden, focusable accessibility help control (Section 7) */}
      {isActiveTopic && onOpenHelp && (
        <button
          type="button"
          onClick={() => onOpenHelp('a11y')}
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:px-3 focus:py-2 focus:rounded-lg focus:bg-[#F7F5EE] focus:text-[#10231A] focus:border focus:border-[#1F7A4D] focus:text-xs focus:font-mono focus:shadow-md cursor-pointer whitespace-nowrap"
        >
          How Riffle works
        </button>
      )}

      {/* Wide-screen persistent TopBar */}
      {isWide && (
        <TopBar
          variant="feed"
          currentIndex={activeFactIndex}
          totalSlides={totalSlides}
        />
      )}

      {/* Horizontal Snap Scroll Carousel */}
      <div
        ref={horizontalContainerRef}
        className="flex-1 min-h-0 w-full flex overflow-x-scroll snap-x snap-mandatory scroll-smooth no-scrollbar select-none"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        {slides.map((card, idx) => {
          // Reserved slot: facts for this position are still streaming in
          if (!card) {
            return (
              <PlaceholderSlide
                key={`placeholder-${idx}`}
                isWide={isWide}
                cardIndex={idx}
                totalCards={totalSlides}
                onPrevFact={handleFooterPrevFact}
                onNextFact={idx < totalSlides - 1 ? handleFooterNextFact : undefined}
                onScrollNextTopic={onScrollNextTopic}
                isLoadingNextTopic={isLoadingNextTopic}
              />
            );
          }

          const isNarrativeHook = idx === 0 && card.cardType === 'narrative';
          const isSummary = card.cardType === 'summary';

          const prevCard = idx > 0 ? slides[idx - 1] : null;
          const prevMediaKey = prevCard ? getMediaKey(prevCard) : null;
          const suppressMedia =
            Boolean(prevMediaKey) &&
            getMediaKey(card) === prevMediaKey &&
            (prevCard?.cardType === 'narrative' || prevCard?.cardType === 'statement');

          return (
            <div
              key={card.id}
              className="w-full min-w-full h-full snap-center shrink-0 flex flex-col"
            >
              {isNarrativeHook ? (
                <NarrativeHookCard
                  card={card}
                  topic={topic}
                  isActive={isActiveTopic && activeFactIndex === idx}
                  cardIndex={idx}
                  totalCards={totalSlides}
                  canonicalCardId={canonicalCardId}
                  onMediaReported={() => handleMediaReportAdvance(idx)}
                  onMediaReplaced={(media) => onMediaReplaced?.(topic.id, card.id, media)}
                  onMediaFailed={() => markCardMediaFailed(card.id)}
                  onPrevFact={handleFooterPrevFact}
                  onNextFact={idx < totalSlides - 1 ? handleFooterNextFact : undefined}
                  onScrollNextTopic={onScrollNextTopic}
                  isLoadingNextTopic={isLoadingNextTopic}
                  saved={Boolean(savedTopicIds?.has(canonicalCardId ?? topic.id))}
                  onToggleSave={onToggleSave}
                />
              ) : isSummary ? (
                <SummaryCard
                  card={card}
                  topic={topic}
                  isActive={isActiveTopic && activeFactIndex === idx}
                  onScrollNextTopic={onScrollNextTopic}
                  nextTopic={nextTopic}
                  onRelatedTopicClick={onRelatedTopicClick}
                  canonicalCardId={canonicalCardId}
                  cardIndex={idx}
                  totalCards={totalSlides}
                  hasMoreChapters={hasMoreChapters}
                  keepReadingLoading={keepReadingLoading}
                  onKeepReading={onKeepReading}
                  fullArticleCovered={fullArticleCovered}
                  onPrevFact={handleFooterPrevFact}
                  isLoadingNextTopic={isLoadingNextTopic}
                  saved={Boolean(savedTopicIds?.has(canonicalCardId ?? topic.id))}
                  onToggleSave={onToggleSave}
                />
              ) : (
                <StatementTwistCard
                  card={card}
                  topic={topic}
                  isActive={isActiveTopic && activeFactIndex === idx}
                  suppressMedia={suppressMedia}
                  cardIndex={idx}
                  totalCards={totalSlides}
                  canonicalCardId={canonicalCardId}
                  // V1 (docs/v2/phase_4 task 4): unobtrusive trigger on the
                  // LAST fact slide (the summary card carries the primary CTA).
                  showKeepReading={
                    hasMoreChapters && Boolean(onKeepReading) && idx === totalSlides - 2
                  }
                  keepReadingLoading={keepReadingLoading}
                  onKeepReading={onKeepReading}
                  onMediaReported={() => handleMediaReportAdvance(idx)}
                  onMediaReplaced={(media) => onMediaReplaced?.(topic.id, card.id, media)}
                  onMediaFailed={() => markCardMediaFailed(card.id)}
                  onPrevFact={handleFooterPrevFact}
                  onNextFact={idx < totalSlides - 1 ? handleFooterNextFact : undefined}
                  onScrollNextTopic={onScrollNextTopic}
                  isLoadingNextTopic={isLoadingNextTopic}
                  saved={Boolean(savedTopicIds?.has(canonicalCardId ?? topic.id))}
                  onToggleSave={onToggleSave}
                />
              )}
            </div>
          );
        })}
      </div>

      {/* Set 1 § 3: Unified Bottom Bar with Zero-Shift Navigation (Mobile & Tablet Portrait only) */}
      {!isWide && (
        <div className="shrink-0 w-full z-30">
          <TopicCardFooter
            currentIndex={activeFactIndex}
            totalCards={totalSlides}
            onPrevFact={handleFooterPrevFact}
            onNextFact={activeFactIndex < totalSlides - 1 ? handleFooterNextFact : undefined}
            onScrollNextTopic={onScrollNextTopic}
            onSelectCardIndex={handleFooterSelectCardIndex}
            isLoadingNextTopic={isLoadingNextTopic}
          />
        </div>
      )}
      </div>
    </section>
  );
};
