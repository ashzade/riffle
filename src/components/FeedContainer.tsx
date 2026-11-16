import React, { useRef, useEffect, useState, useCallback, useLayoutEffect } from 'react';
import { TopicDirectoryItem } from '../types';
import { TopicRow } from './TopicRow';
import { IntroCard } from './cards/IntroCard';
import { RiffleLogo } from './RiffleLogo';
import { telemetryQueue } from '../services/telemetryService';
import { ReplacementMedia } from '../services/mediaSuppression';
import { getFeedConfig } from '../config/feedConfig';
import { ContextualTip, ContextualTipId } from '../services/contextualTips';

// Row layout inside the vertical snap container when showIntroRow is true:
//   children[0]                 → IntroCard (onboarding)
//   children[i + rowOffset]     → topic i (rowOffset = showIntroRow ? 1 : 0)
//   children[topics.length + rowOffset] → terminal loading slide
// activeTopicIndex === -1 means the intro card is the active row.
const INTRO_ROW_INDEX = -1;
// Start prefetching the next batch when the user is within this many topics
// OR within PREFETCH_CARD_THRESHOLD horizontal cards of the end of the fetched
// topics so new topics resolve before reaching the terminal loading slide.
const PREFETCH_TOPIC_THRESHOLD = 3;
const PREFETCH_CARD_THRESHOLD = 3;

interface FeedContainerProps {
  topics: TopicDirectoryItem[];
  savedCardIds: Set<string>;
  onSaveToggle: (cardId: string) => void;
  onLoadMoreTopics: (options?: { force?: boolean }) => void;
  onLoadMoreFactsForTopic?: (topicId: string) => void;
  onActiveTopicChange: (topic: TopicDirectoryItem) => void;
  isLoadingMoreTopics?: boolean;
  loadMoreFailed?: boolean;
  onRetryLoadMoreTopics?: () => void;
  /** Topic IDs whose facts fetch returned nothing new (deck will not grow) */
  completedFactTopicIds?: Set<string>;
  /** Reports horizontal deck progress (v2 §4.2 state persistence) */
  onActiveFactIndexChange?: (topicId: string, index: number, total: number, sourceUrl?: string) => void;
  /** Saved slide index for a topic (resume support, v2 §4.2) */
  initialFactIndexFor?: (topicId: string) => number;
  /**
   * Related-topics graph (docs/riffle-improvements.md §3): resolves a
   * related title (from the summary card's related chips) into a live topic.
   */
  onRelatedTopicClick?: (title: string) => void;
  /**
   * Deep-link target (docs/riffle-improvements.md §4): the id of the topic
   * to land on immediately (skipping the intro row) when a shared `/?t=` link
   * is opened.
   */
  initialTopicId?: string;
  /**
   * Replacement media for a reported card (docs/media-reporting.md): the
   * server cascade resolved a new asset; App merges it into topics state.
   */
  onMediaReplaced?: (topicId: string, cardId: string, media: ReplacementMedia) => void;
  /** Section 2: Whether the full-screen IntroCard mounts as Row 0 */
  showIntroRow?: boolean;
  /** Called once onboarding is dismissed via CTA button or vertical swipe */
  onOnboardingComplete?: (method: 'button' | 'swipe') => void;
  /** Called whenever the on-demand Help overlay is opened */
  onHelpOpened?: (trigger: 'swipe' | 'keyboard' | 'a11y') => void;
  /** Called when vertical topic navigation occurs (swipe vs button) */
  onVerticalNavigation?: (method: 'swipe' | 'button') => void;
  /** Optional contextual tip rendered inline on active Slide 0 */
  contextualTip?: ContextualTip | null;
  onDismissTip?: (tipId: ContextualTipId) => void;
}

export const FeedContainer: React.FC<FeedContainerProps> = ({
  topics,
  savedCardIds: _savedCardIds,
  onSaveToggle: _onSaveToggle,
  onLoadMoreTopics,
  onLoadMoreFactsForTopic,
  onActiveTopicChange,
  isLoadingMoreTopics = false,
  loadMoreFailed = false,
  onRetryLoadMoreTopics,
  completedFactTopicIds,
  onActiveFactIndexChange,
  initialFactIndexFor,
  onRelatedTopicClick,
  initialTopicId,
  onMediaReplaced,
  showIntroRow = true,
  onOnboardingComplete,
  onHelpOpened,
  onVerticalNavigation,
  contextualTip,
  onDismissTip,
}) => {
  const rowOffset = showIntroRow ? 1 : 0;
  const verticalContainerRef = useRef<HTMLDivElement>(null);
  const [activeTopicIndex, setActiveTopicIndex] = useState<number>(() =>
    initialTopicId ? 0 : showIntroRow ? INTRO_ROW_INDEX : 0
  );
  const activeTopicIndexRef = useRef<number>(
    initialTopicId ? 0 : showIntroRow ? INTRO_ROW_INDEX : 0
  );
  const activeFactIndexRef = useRef<number>(0);
  const pendingAutoAdvanceRef = useRef(false);
  const prevTopicsLengthRef = useRef(topics.length);
  const [isWaitingForNextTopic, setIsWaitingForNextTopic] = useState(false);
  const isWaitingForNextTopicRef = useRef(false);
  const autoAdvanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [helpOverlayOpen, setHelpOverlayOpen] = useState(false);
  const [helpOverlayEntered, setHelpOverlayEntered] = useState(false);
  const helpOverlayOpenRef = useRef(false);
  const helpTouchStartRef = useRef<{ x: number; y: number } | null>(null);
  const helpPointerStartRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);

  const onboardingCompletedRef = useRef(Boolean(initialTopicId) || !showIntroRow);
  const introShownLoggedRef = useRef(false);
  const lastViewedTopicIdRef = useRef<string | null>(null);
  const buttonTriggeredVerticalAtRef = useRef<number>(0);
  const verticalTouchStartRef = useRef<{ x: number; y: number } | null>(null);

  const onActiveTopicChangeRef = useRef(onActiveTopicChange);
  const onLoadMoreTopicsRef = useRef(onLoadMoreTopics);
  const onOnboardingCompleteRef = useRef(onOnboardingComplete);
  const onHelpOpenedRef = useRef(onHelpOpened);
  const onVerticalNavigationRef = useRef(onVerticalNavigation);
  const topicsLengthRef = useRef(topics.length);

  useEffect(() => {
    onActiveTopicChangeRef.current = onActiveTopicChange;
  }, [onActiveTopicChange]);

  useEffect(() => {
    onLoadMoreTopicsRef.current = onLoadMoreTopics;
  }, [onLoadMoreTopics]);

  useEffect(() => {
    onOnboardingCompleteRef.current = onOnboardingComplete;
  }, [onOnboardingComplete]);

  useEffect(() => {
    onHelpOpenedRef.current = onHelpOpened;
  }, [onHelpOpened]);

  useEffect(() => {
    onVerticalNavigationRef.current = onVerticalNavigation;
  }, [onVerticalNavigation]);

  useEffect(() => {
    topicsLengthRef.current = topics.length;
  }, [topics.length]);

  useEffect(() => {
    activeTopicIndexRef.current = activeTopicIndex;
  }, [activeTopicIndex]);

  const onRetryLoadMoreTopicsRef = useRef(onRetryLoadMoreTopics);
  useEffect(() => {
    onRetryLoadMoreTopicsRef.current = onRetryLoadMoreTopics;
  }, [onRetryLoadMoreTopics]);

  useEffect(() => {
    isWaitingForNextTopicRef.current = isWaitingForNextTopic;
  }, [isWaitingForNextTopic]);

  useEffect(() => {
    return () => {
      if (autoAdvanceTimerRef.current) {
        clearTimeout(autoAdvanceTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    helpOverlayOpenRef.current = helpOverlayOpen;
  }, [helpOverlayOpen]);

  // Log INTRO_SHOWN once when onboarding Row 0 mounts on startup
  useEffect(() => {
    if (showIntroRow && !initialTopicId && !introShownLoggedRef.current) {
      introShownLoggedRef.current = true;
      telemetryQueue.recordIntroShown();
    }
  }, [showIntroRow, initialTopicId]);

  const openHelp = useCallback((trigger: 'swipe' | 'keyboard' | 'a11y') => {
    if (helpOverlayOpenRef.current) return;
    setHelpOverlayOpen(true);
    setHelpOverlayEntered(false);
    requestAnimationFrame(() => {
      setHelpOverlayEntered(true);
    });
    telemetryQueue.recordHelpOpened(trigger);
    onHelpOpenedRef.current?.(trigger);
  }, []);

  const closeHelp = useCallback(() => {
    if (!helpOverlayOpenRef.current) return;
    setHelpOverlayEntered(false);
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) {
      setHelpOverlayOpen(false);
    } else {
      setTimeout(() => {
        setHelpOverlayOpen(false);
      }, 180);
    }
  }, []);

  // Deep-link landing (docs/riffle-improvements.md §4): when opened from a
  // shared `/?t=<cardId>` link, land directly on that topic (skipping the intro
  // row). Runs in a layout effect so the jump happens before paint (no intro
  // flash). One-shot on mount.
  useLayoutEffect(() => {
    if (!initialTopicId) return;
    const idx = topics.findIndex((t) => t.id === initialTopicId);
    if (idx === -1) return;
    setActiveTopicIndex(idx);
    activeTopicIndexRef.current = idx;
    const row = verticalContainerRef.current?.children[idx + rowOffset] as HTMLElement | undefined;
    if (row) row.scrollIntoView({ behavior: 'auto', block: 'start' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Notify initial active topic on mount when intro row is skipped (repeat visit < 14d)
  useEffect(() => {
    if (!showIntroRow && !initialTopicId && topics[0]) {
      onActiveTopicChangeRef.current(topics[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Scroll vertically to specific topic index smoothly (offset by rowOffset)
  const scrollToTopic = useCallback((index: number) => {
    if (!verticalContainerRef.current) return;

    buttonTriggeredVerticalAtRef.current = Date.now();
    const currentTopic =
      activeTopicIndexRef.current >= 0 ? topics[activeTopicIndexRef.current] : undefined;
    const currentCardId =
      currentTopic?.cardId ?? currentTopic?.cards[0]?.id ?? currentTopic?.id;
    telemetryQueue.recordGestureUsed('button', currentCardId, currentTopic?.id);
    onVerticalNavigationRef.current?.('button');

    // Negative index → scroll back up to intro card if present, otherwise clamp at Topic 0
    if (index < 0) {
      if (showIntroRow) {
        const introRow = verticalContainerRef.current.children[0] as HTMLElement;
        if (introRow) {
          introRow.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
      return;
    }

    // When requesting beyond prefetched topics (clicking "Next Topic" on the last topic)
    if (index >= topics.length) {
      pendingAutoAdvanceRef.current = true;
      isWaitingForNextTopicRef.current = true;
      setIsWaitingForNextTopic(true);
      onLoadMoreTopics({ force: true });

      // Immediately scroll down to the terminal loading animation slide
      const loaderCard = verticalContainerRef.current.children[topics.length + rowOffset] as HTMLElement;
      if (loaderCard) {
        loaderCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }

    const bounded = Math.max(0, Math.min(index, topics.length - 1));
    const targetRow = verticalContainerRef.current.children[bounded + rowOffset] as HTMLElement;
    if (targetRow) {
      targetRow.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [topics, onLoadMoreTopics, showIntroRow, rowOffset]);

  // Automatically scroll to newly fetched topic when user was waiting at the loader.
  // Uses refs for waiting state and callback + autoAdvanceTimerRef so clearing
  // isWaitingForNextTopic never cancels the pending scroll timer in cleanup.
  useEffect(() => {
    const prevLen = prevTopicsLengthRef.current;
    prevTopicsLengthRef.current = topics.length;
    if (topics.length <= prevLen) return;

    const container = verticalContainerRef.current;
    const height = container ? (container.clientHeight || window.innerHeight) : 0;
    const currentChild = container && height > 0 ? Math.round(container.scrollTop / height) : -1;
    const isOnLoaderSlide = currentChild >= prevLen + rowOffset;
    const wasWaiting =
      pendingAutoAdvanceRef.current || isWaitingForNextTopicRef.current || isOnLoaderSlide;

    if (!wasWaiting) return;

    pendingAutoAdvanceRef.current = false;
    isWaitingForNextTopicRef.current = false;
    setIsWaitingForNextTopic(false);

    if (activeTopicIndexRef.current >= prevLen - 1 || isOnLoaderSlide) {
      const targetTopicIndex = prevLen;
      if (autoAdvanceTimerRef.current) {
        clearTimeout(autoAdvanceTimerRef.current);
      }
      autoAdvanceTimerRef.current = setTimeout(() => {
        autoAdvanceTimerRef.current = null;
        if (!verticalContainerRef.current) return;
        const targetRow = verticalContainerRef.current.children[targetTopicIndex + rowOffset] as HTMLElement | undefined;
        if (targetRow) {
          targetRow.scrollIntoView({ behavior: 'smooth', block: 'start' });
          setActiveTopicIndex(targetTopicIndex);
          activeTopicIndexRef.current = targetTopicIndex;
          if (topics[targetTopicIndex]) {
            onActiveTopicChangeRef.current(topics[targetTopicIndex]);
          }
        }
      }, 50);
    }
  }, [topics, rowOffset]);

  // Trigger prefetch whenever the user advances within PREFETCH_TOPIC_THRESHOLD
  // topics of the bottom (covers scroll, keyboard, button nav, and auto-advance from loader).
  useEffect(() => {
    if (
      activeTopicIndex >= 0 &&
      topics.length > 0 &&
      activeTopicIndex >= topics.length - PREFETCH_TOPIC_THRESHOLD
    ) {
      onLoadMoreTopicsRef.current();
    }
  }, [activeTopicIndex, topics.length]);

  // Track active topic via vertical scroll events
  useEffect(() => {
    const container = verticalContainerRef.current;
    if (!container) return;

    let timeoutId: any = null;

    const handleScroll = () => {
      clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        const scrollTop = container.scrollTop;
        const height = container.clientHeight || window.innerHeight;
        const childIndex = Math.round(scrollTop / height);
        const currentLength = topicsLengthRef.current;

        // User scrolled directly onto the terminal loading slide
        if (childIndex >= currentLength + rowOffset) {
          pendingAutoAdvanceRef.current = true;
          isWaitingForNextTopicRef.current = true;
          setIsWaitingForNextTopic(true);
          onLoadMoreTopicsRef.current({ force: true });
          return;
        }

        // If user scrolls back up into regular rows, cancel any pending auto-advance
        if (childIndex < currentLength + rowOffset) {
          pendingAutoAdvanceRef.current = false;
          isWaitingForNextTopicRef.current = false;
          setIsWaitingForNextTopic(false);
        }

        // childIndex 0 is the intro card only when showIntroRow is true
        if (showIntroRow && childIndex === 0) {
          if (activeTopicIndexRef.current !== INTRO_ROW_INDEX) {
            const wasButton = Date.now() - buttonTriggeredVerticalAtRef.current < 900;
            if (!wasButton) {
              telemetryQueue.recordGestureUsed('down');
            }
            setActiveTopicIndex(INTRO_ROW_INDEX);
          }
          return;
        }

        const topicIndex = childIndex - rowOffset;

        if (topicIndex !== activeTopicIndexRef.current && topicIndex >= 0 && topicIndex < currentLength) {
          const prevTopicIndex = activeTopicIndexRef.current;
          const wasButton = Date.now() - buttonTriggeredVerticalAtRef.current < 900;
          setActiveTopicIndex(topicIndex);
          const activeTopic = topics[topicIndex];
          const activeCardId =
            activeTopic?.cardId ?? activeTopic?.cards[0]?.id ?? activeTopic?.id;
          activeFactIndexRef.current = initialFactIndexFor?.(activeTopic.id) ?? 0;

          if (!onboardingCompletedRef.current && !wasButton) {
            onboardingCompletedRef.current = true;
            telemetryQueue.recordOnboardingCompleted('swipe');
            telemetryQueue.recordIntroDismissed('swipe');
            onOnboardingCompleteRef.current?.('swipe');
          }

          if (!wasButton) {
            telemetryQueue.recordGestureUsed(
              topicIndex > prevTopicIndex ? 'up' : 'down',
              activeCardId,
              activeTopic?.id
            );
            onVerticalNavigationRef.current?.('swipe');
          }

          if (activeTopic) {
            onActiveTopicChangeRef.current(activeTopic);
          }

          // Prefetch check: When within PREFETCH_TOPIC_THRESHOLD topics of bottom, load more topics
          if (topicIndex >= currentLength - PREFETCH_TOPIC_THRESHOLD) {
            onLoadMoreTopicsRef.current();
          }
        }
      }, 50);
    };

    const handleTouchStart = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      verticalTouchStartRef.current = { x: t.clientX, y: t.clientY };
    };

    const handleTouchEnd = (e: TouchEvent) => {
      const start = verticalTouchStartRef.current;
      verticalTouchStartRef.current = null;
      const t = e.changedTouches[0];
      if (!start || !t) return;
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (Math.abs(dy) <= 45 || Math.abs(dy) <= Math.abs(dx) * 1.4) return;

      const idx = activeTopicIndexRef.current;
      if (dy > 45 && ((showIntroRow && idx === INTRO_ROW_INDEX) || (!showIntroRow && idx === 0))) {
        telemetryQueue.recordGestureError('down');
      } else if (
        dy < -45 &&
        container.scrollTop + container.clientHeight >= container.scrollHeight - 6
      ) {
        telemetryQueue.recordGestureError('up');
      }
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    container.addEventListener('touchstart', handleTouchStart, { passive: true });
    container.addEventListener('touchend', handleTouchEnd, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
      container.removeEventListener('touchstart', handleTouchStart);
      container.removeEventListener('touchend', handleTouchEnd);
      clearTimeout(timeoutId);
    };
  }, [topics, showIntroRow, rowOffset, initialFactIndexFor]);

  // Keyboard navigation for vertical movement and accessible Help shortcuts (Section 7)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const targetTag = (e.target as HTMLElement | null)?.tagName?.toLowerCase() || '';
      if (['input', 'textarea'].includes(targetTag)) {
        return;
      }

      if (helpOverlayOpenRef.current) {
        if (e.key === 'Escape' || e.key === 'ArrowLeft') {
          e.preventDefault();
          closeHelp();
        }
        return;
      }

      const cfg = getFeedConfig();
      if (e.key === '?' || e.key === 'h' || e.key === 'H') {
        if (cfg.flags.introCadenceAndHelpGesture) {
          e.preventDefault();
          openHelp('keyboard');
          return;
        }
      }

      if (
        e.key === 'ArrowRight' &&
        activeTopicIndexRef.current >= 0 &&
        activeFactIndexRef.current === 0 &&
        cfg.flags.introCadenceAndHelpGesture
      ) {
        e.preventDefault();
        openHelp('keyboard');
        return;
      }

      if (e.key === 'ArrowDown' || e.key === 'j' || e.key === 'J') {
        e.preventDefault();
        scrollToTopic(activeTopicIndexRef.current + 1);
      } else if (e.key === 'ArrowUp' || e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        scrollToTopic(activeTopicIndexRef.current - 1);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [scrollToTopic, openHelp, closeHelp]);

  const activeTopic = topics[activeTopicIndex];

  // Record TOPIC_VIEW (§5 analytics) whenever a topic becomes active
  useEffect(() => {
    if (!activeTopic) return;
    if (lastViewedTopicIdRef.current === activeTopic.id) return;
    lastViewedTopicIdRef.current = activeTopic.id;
    const cardId = activeTopic.cardId ?? activeTopic.cards[0]?.id ?? activeTopic.id;
    telemetryQueue.recordTopicView(cardId, activeTopic.id, {
      pool: activeTopic.feedPool,
      isResurfaced: activeTopic.isResurfaced,
    });
  }, [activeTopic]);

  const handleStartExploring = () => {
    if (!onboardingCompletedRef.current) {
      onboardingCompletedRef.current = true;
      telemetryQueue.recordOnboardingCompleted('button');
      telemetryQueue.recordIntroDismissed('button');
      onOnboardingCompleteRef.current?.('button');
    }
    scrollToTopic(0);
  };

  return (
    <div className="relative w-full h-[100dvh] flex flex-col">
      {/*
        Vertical topic feed (docs/riffle-ux-ui-fixes.md #5): rows stack in
        feed order (intro on top when shown, next topic below), so the
        platform-native gesture mapping is swipe UP = next topic, swipe DOWN =
        previous — matching TikTok / Reels / Shorts. The mapping is configured
        in src/utils/gestureConfig.ts; all instructional copy derives from it.
        (Keyboard keeps standard list semantics: ↓/j = next, ↑/k = previous.)
      */}
      <div
        ref={verticalContainerRef}
        className="flex-1 min-h-0 overflow-y-scroll snap-y snap-mandatory scroll-smooth no-scrollbar select-none bg-[#F7F5EE]"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        {/* Onboarding Intro Card — mounted as Row 0 only when shouldShowIntro is true */}
        {showIntroRow && <IntroCard onStartExploring={handleStartExploring} />}

        {topics.map((topic, idx) => {
          const isLastTopic = idx === topics.length - 1;

          return (
            <TopicRow
              key={topic.id}
              topic={topic}
              topicIndex={idx}
              isActiveTopic={idx === activeTopicIndex}
              onScrollNextTopic={() => scrollToTopic(idx + 1)}
              onLoadMoreFacts={onLoadMoreFactsForTopic}
              isLoadingNextTopic={isLastTopic && (isLoadingMoreTopics || isWaitingForNextTopic)}
              nextTopic={topics[idx + 1]}
              initialFactIndex={initialFactIndexFor?.(topic.id)}
              factsExhausted={completedFactTopicIds?.has(topic.id) ?? false}
              onRelatedTopicClick={onRelatedTopicClick}
              onActiveFactIndexChange={(topicId, index, total, sourceUrl) => {
                if (topics[activeTopicIndexRef.current]?.id === topicId) {
                  activeFactIndexRef.current = index;
                  const currentIdx = activeTopicIndexRef.current;
                  const remainingInCurrent = Math.max(0, total - 1 - index);
                  const remainingInLaterTopics = topics
                    .slice(currentIdx + 1)
                    .reduce((sum, t) => sum + Math.max(1, (t.cards?.length || 0) + 1), 0);
                  const totalCardsRemaining = remainingInCurrent + remainingInLaterTopics;

                  if (
                    totalCardsRemaining <= PREFETCH_CARD_THRESHOLD ||
                    currentIdx >= topics.length - PREFETCH_TOPIC_THRESHOLD
                  ) {
                    onLoadMoreTopicsRef.current();
                  }
                }
                onActiveFactIndexChange?.(topicId, index, total, sourceUrl);
              }}
              onMediaReplaced={onMediaReplaced}
              onOpenHelp={openHelp}
              contextualTip={idx === activeTopicIndex ? contextualTip : null}
              onDismissTip={onDismissTip}
            />
          );
        })}

        {/* Terminal Loading Slide */}
        <div
          className="w-full h-full snap-start bg-[#F7F5EE] flex flex-col items-center justify-center p-6 md:p-12 text-center select-none relative overflow-hidden"
          role="status"
          aria-live="polite"
        >
          {/* Subtle Mint ambient backdrop */}
          <div className="absolute inset-0 bg-radial from-[#CFE8D5]/45 via-transparent to-transparent pointer-events-none" />

          <div className="relative z-10 flex flex-col items-center max-w-sm">
            {/* Orbital Rings with Riffle in-app icon */}
            <div className="relative w-18 h-18 mb-6 flex items-center justify-center">
              <div
                className={`absolute inset-0 rounded-full border-2 border-dashed border-[#CFE8D5] ${
                  loadMoreFailed && !isLoadingMoreTopics ? '' : 'animate-[spin_8s_linear_infinite]'
                }`}
              />
              <div
                className={`absolute inset-1.5 rounded-full border border-[#1F7A4D]/35 ${
                  loadMoreFailed && !isLoadingMoreTopics ? '' : 'animate-[spin_4s_linear_infinite_reverse]'
                }`}
              />
              <RiffleLogo variant="in-app" size={38} className="shadow-sm" />
            </div>

            <span className="text-[12px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61] mb-2">
              Archival Stream
            </span>
            {loadMoreFailed && !isLoadingMoreTopics ? (
              <>
                <h3 className="text-2xl font-display font-medium text-[#10231A] leading-[1.15] tracking-tight mb-2 text-balance">
                  Archive Temporarily Quiet
                </h3>
                <p className="text-sm text-[#5B6B61] font-sans font-normal leading-[1.6] max-w-xs">
                  No new topics arrived right now. Check your connection or try loading another batch.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    pendingAutoAdvanceRef.current = true;
                    isWaitingForNextTopicRef.current = true;
                    setIsWaitingForNextTopic(true);
                    if (onRetryLoadMoreTopicsRef.current) {
                      onRetryLoadMoreTopicsRef.current();
                    } else {
                      onLoadMoreTopicsRef.current({ force: true });
                    }
                  }}
                  className="mt-6 inline-flex items-center justify-center px-5 py-2.5 rounded-full bg-[#1F7A4D] hover:bg-[#18623D] text-xs font-mono font-medium uppercase tracking-[0.14em] text-[#F7F5EE] transition-colors cursor-pointer active:scale-95 shadow-xs"
                >
                  Try Again
                </button>
              </>
            ) : (
              <>
                <h3 className="text-2xl font-display font-medium text-[#10231A] leading-[1.15] tracking-tight mb-2 text-balance">
                  Unearthing New Narratives
                </h3>
                <p className="text-sm text-[#5B6B61] font-sans font-normal leading-[1.6] max-w-xs">
                  Synthesizing the next verified historical arcs, scientific anomalies, and archival discoveries…
                </p>

                {/* Riffle Green + Mint linear progress track */}
                <div className="w-36 h-1.5 bg-[#CFE8D5] rounded-full mt-6 overflow-hidden">
                  <div className="w-full h-full bg-[#1F7A4D] rounded-full animate-pulse" />
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Full-height on-demand Help overlay (Section 7): slides in from the left */}
      {helpOverlayOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="How Riffle works"
          className="absolute inset-0 z-50 overflow-hidden bg-[#F7F5EE] motion-reduce:transition-none transition-[transform,opacity] duration-[180ms] ease-[cubic-bezier(0.16,1,0.3,1)]"
          style={{
            transform: helpOverlayEntered ? 'translateX(0)' : 'translateX(-100%)',
            opacity: helpOverlayEntered ? 1 : 0.6,
          }}
          onTouchStart={(e) => {
            const t = e.touches[0];
            if (t) helpTouchStartRef.current = { x: t.clientX, y: t.clientY };
          }}
          onTouchEnd={(e) => {
            const start = helpTouchStartRef.current;
            helpTouchStartRef.current = null;
            const t = e.changedTouches[0];
            if (!start || !t) return;
            const cfg = getFeedConfig();
            const dx = t.clientX - start.x;
            const dy = t.clientY - start.y;
            if (dx < -cfg.helpSwipeMinDx && Math.abs(dx) > Math.abs(dy) * cfg.helpSwipeDominanceRatio) {
              closeHelp();
            }
          }}
          onPointerDown={(e) => {
            if (e.pointerType === 'touch' || e.button !== 0) return;
            if ((e.target as HTMLElement | null)?.closest('button, a')) return;
            helpPointerStartRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
          }}
          onPointerUp={(e) => {
            const start = helpPointerStartRef.current;
            helpPointerStartRef.current = null;
            if (!start || e.pointerId !== start.pointerId || e.pointerType === 'touch') return;
            const cfg = getFeedConfig();
            const dx = e.clientX - start.x;
            const dy = e.clientY - start.y;
            if (dx < -cfg.helpSwipeMinDx && Math.abs(dx) > Math.abs(dy) * cfg.helpSwipeDominanceRatio) {
              closeHelp();
            }
          }}
        >
          <IntroCard
            mode="help"
            onStartExploring={closeHelp}
            onCloseHelp={closeHelp}
          />
        </div>
      )}
    </div>
  );
};

