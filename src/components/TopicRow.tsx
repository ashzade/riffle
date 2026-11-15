import React, { useRef, useState, useEffect, useCallback, useMemo, useSyncExternalStore } from 'react';
import { TopicDirectoryItem, FeedCard } from '../types';
import { NarrativeHookCard } from './cards/NarrativeHookCard';
import { StatementTwistCard } from './cards/StatementTwistCard';
import { SummaryCard } from './cards/SummaryCard';
import { TopicCardFooter } from './TopicCardFooter';
import { TipLine } from './TipLine';
import { telemetryQueue } from '../services/telemetryService';
import { sendMetricEvent } from '../services/feedService';
import { buildTopicDeck, DECK_CAP } from '../utils/topicDeck';
import { subscribeToSuppressionChanges, getSuppressionVersion, ReplacementMedia } from '../services/mediaSuppression';
import { getFeatureFlags } from '../services/featureFlags';
import {
  TipId,
  getActiveTip,
  dismissTip,
  noteNextTap,
  noteSwipe,
  noteCompletion,
  noteHelpGestureUsed,
} from '../services/tipService';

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
   * Related-topics graph (docs/riffle-improvements.md §3): forwarded to
   * the summary card's related chips.
   */
  onRelatedTopicClick?: (title: string) => void;
  /**
   * Replacement media for a reported card (docs/media-reporting.md): the
   * server cascade resolved a new asset; App merges it into topics state.
   */
  onMediaReplaced?: (topicId: string, cardId: string, media: ReplacementMedia) => void;
  /**
   * Help gesture (docs/feed-improvements.md §3, W1.5): open the help overlay
   * (swipe/drag right on the first card). The feed state is untouched —
   * closing returns to the exact topic + slide.
   */
  onOpenHelp?: (source: 'swipe' | 'drag') => void;
  /**
   * Contextual tips (W1.6): tip trigger context for the active row.
   */
  tipsEnabled?: boolean;
  isFirstTopicOfSession?: boolean;
  repeatVisitCount?: number;
}

/**
 * Reserved-slot loading slide (docs/riffle-ux-ui-fixes.md #1):
 * placeholder carousel slide shown while the deck is still below its final
 * size. Keeps the displayed total (counter, dots, bar) stable at the deck
 * cap while facts stream in.
 */
const PlaceholderSlide: React.FC = () => (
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
  tipsEnabled = false,
  isFirstTopicOfSession = false,
  repeatVisitCount = 0,
}) => {
  const horizontalContainerRef = useRef<HTMLDivElement>(null);
  const [activeFactIndex, setActiveFactIndex] = useState(0);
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
  const buttonTriggeredScrollAtRef = useRef<number>(0);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null);
  const didInitialResumeRef = useRef(false);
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

  // Track vertical card impression in the recommendation metrics store
  useEffect(() => {
    if (isActiveTopic && slides[0]) {
      sendMetricEvent(slides[0].id, 'impression');
    }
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

  // Help gesture (W1.5): open the overlay without moving the user.
  const openHelp = useCallback(
    (source: 'swipe' | 'drag') => {
      if (!getFeatureFlags().helpGesture) return;
      if (source === 'swipe') {
        telemetryQueue.recordHelpGestureUsed(slides[0]?.id ?? canonicalCardId, topic.id);
        noteHelpGestureUsed();
      }
      onOpenHelp?.(source);
    },
    [onOpenHelp, slides, canonicalCardId, topic.id]
  );

  // Contextual tip (W1.6): one unboxed line above the footer, resolved once
  // per session (getActiveTip enforces the caps; idempotent via the session
  // shown-list, so a StrictMode double-run cannot double-count).
  const [tipId, setTipId] = useState<TipId | null>(null);
  useEffect(() => {
    if (!isActiveTopic || !tipsEnabled || tipId) return;
    const tip = getActiveTip({
      isFirstTopicOfSession,
      activeFactIndex,
      repeatVisitCount,
    });
    if (tip) {
      setTipId(tip);
      telemetryQueue.recordTipShown(tip, { topicId: topic.id });
    }
  }, [isActiveTopic, tipsEnabled, tipId, activeFactIndex, isFirstTopicOfSession, repeatVisitCount, topic.id]);
  const handleTipDismiss = useCallback((id: TipId) => {
    dismissTip(id);
    telemetryQueue.recordTipDismissed(id);
    setTipId(null);
  }, []);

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
      telemetryQueue.recordTopicComplete(canonicalCardId, topic.id);
      if (isActiveTopic) noteCompletion();
    }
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
      telemetryQueue.recordGoDeeperOpen(slides[0]?.id ?? '', topic.id);
    }
    if (slides[index]?.cardType === 'summary' && !reportedDeepDiveCompleteRef.current) {
      reportedDeepDiveCompleteRef.current = true;
      telemetryQueue.recordGoDeeperComplete(slides[0]?.id ?? '', topic.id, maxDeepDiveIndexRef.current);
    }
  }, [slides, topic.id]);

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
            if (isActiveTopic) noteSwipe();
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
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (Math.abs(dx) <= 45 || Math.abs(dx) <= Math.abs(dy) * 1.4) return;

      const idx = activeFactIndexRef.current;
      const currentCardId = slides[idx]?.id ?? canonicalCardId;
      if (dx < -45 && idx >= slides.length - 1) {
        telemetryQueue.recordGestureError('left', currentCardId, topic.id);
      } else if (dx > 45 && idx <= 0) {
        // Help gesture (W1.5): right on the first card opens help instead of
        // erroring. Flag off = today's behavior (GESTURE_ERROR).
        if (getFeatureFlags().helpGesture && idx === 0) {
          openHelp('swipe');
        } else {
          telemetryQueue.recordGestureError('right', currentCardId, topic.id);
        }
      }
    };

    // Pointer (mouse) drag — desktop equivalent of the help gesture (W1.5):
    // a rightward drag ending on the first card opens help. Plain mouse drags
    // do not scroll the snap container natively, so this cannot conflict with
    // trackpad scrolling.
    const handlePointerDown = (e: MouseEvent) => {
      pointerStartRef.current = { x: e.clientX, y: e.clientY };
    };
    const handlePointerUp = (e: MouseEvent) => {
      const start = pointerStartRef.current;
      pointerStartRef.current = null;
      if (!start) return;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (Math.abs(dx) <= 45 || Math.abs(dx) <= Math.abs(dy) * 1.4) return;
      const idx = activeFactIndexRef.current;
      if (dx > 45 && idx === 0) {
        openHelp('drag');
      }
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    container.addEventListener('touchstart', handleTouchStart, { passive: true });
    container.addEventListener('touchend', handleTouchEnd, { passive: true });
    container.addEventListener('mousedown', handlePointerDown);
    container.addEventListener('mouseup', handlePointerUp);
    return () => {
      container.removeEventListener('scroll', handleScroll);
      container.removeEventListener('touchstart', handleTouchStart);
      container.removeEventListener('touchend', handleTouchEnd);
      container.removeEventListener('mousedown', handlePointerDown);
      container.removeEventListener('mouseup', handlePointerUp);
      clearTimeout(timeoutId);
    };
  }, [slides, factsExhausted, onLoadMoreFacts, recordDwell, reportDeepDiveProgress, topic.id, canonicalCardId, openHelp, isActiveTopic]);

  // Proactively fetch additional facts when the topic becomes active while its
  // deck is still below the final size (reserved slots are being shown).
  useEffect(() => {
    if (isActiveTopic && onLoadMoreFacts && !factsExhausted && realCards.length < DECK_CAP) {
      onLoadMoreFacts(topic.id);
    }
  }, [isActiveTopic, onLoadMoreFacts, factsExhausted, topic.id, realCards.length]);

  const handleFooterPrevFact = () => {
    buttonTriggeredScrollAtRef.current = Date.now();
    telemetryQueue.recordGestureUsed('button', slides[activeFactIndex]?.id ?? canonicalCardId, topic.id);
    scrollToCard(activeFactIndex - 1);
  };

  const handleFooterSelectCardIndex = (idx: number) => {
    buttonTriggeredScrollAtRef.current = Date.now();
    telemetryQueue.recordGestureUsed('button', slides[activeFactIndex]?.id ?? canonicalCardId, topic.id);
    scrollToCard(idx);
  };

  const handleFooterNextFact = () => {
    buttonTriggeredScrollAtRef.current = Date.now();
    telemetryQueue.recordGestureUsed('button', slides[activeFactIndex]?.id ?? canonicalCardId, topic.id);
    noteNextTap();
    if (!hasSwipedRef.current && slides[0]) {
      hasSwipedRef.current = true;
      sendMetricEvent(slides[0].id, 'swipe');
    }
    const nextIdx = activeFactIndex + 1;
    scrollToCard(nextIdx);
    reportDeepDiveProgress(nextIdx);
    if (!factsExhausted && nextIdx >= totalSlides - 2 && onLoadMoreFacts) {
      onLoadMoreFacts(topic.id);
    }
  };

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

  return (
    <section className="relative w-full h-full max-h-full snap-start shrink-0 overflow-hidden bg-[#F7F5EE] flex flex-col justify-between">
      {/* Horizontal Snap Scroll Carousel */}
      <div
        ref={horizontalContainerRef}
        className="flex-1 min-h-0 w-full flex overflow-x-scroll snap-x snap-mandatory scroll-smooth no-scrollbar select-none"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        {slides.map((card, idx) => {
          // Reserved slot: facts for this position are still streaming in
          if (!card) {
            return <PlaceholderSlide key={`placeholder-${idx}`} />;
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
                  canonicalCardId={canonicalCardId}
                  onMediaReported={() => handleMediaReportAdvance(idx)}
                  onMediaReplaced={(media) => onMediaReplaced?.(topic.id, card.id, media)}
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
                />
              ) : (
                <StatementTwistCard
                  card={card}
                  topic={topic}
                  isActive={isActiveTopic && activeFactIndex === idx}
                  suppressMedia={suppressMedia}
                  cardIndex={idx}
                  canonicalCardId={canonicalCardId}
                  onMediaReported={() => handleMediaReportAdvance(idx)}
                  onMediaReplaced={(media) => onMediaReplaced?.(topic.id, card.id, media)}
                />
              )}
            </div>
          );
        })}
      </div>

      {/* Set 1 § 3: Unified Bottom Bar with Zero-Shift Navigation (Option 2) */}
      <div className="shrink-0 w-full z-30">
        {tipId && isActiveTopic && <TipLine tipId={tipId} onDismiss={handleTipDismiss} />}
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
    </section>
  );
};
