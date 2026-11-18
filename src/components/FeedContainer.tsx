import React, { useRef, useEffect, useState, useCallback, useLayoutEffect } from 'react';
import { ArrowLeft, Bookmark } from 'lucide-react';
import { TopicDirectoryItem } from '../types';
import { TopicRow } from './TopicRow';
import { IntroCard } from './cards/IntroCard';
import { RetiredShareLandingCard } from './cards/RetiredShareLandingCard';
import { LoadingSlide } from './LoadingSlide';
import { telemetryQueue } from '../services/telemetryService';
import { ReplacementMedia } from '../services/mediaSuppression';
import { getFeedConfig } from '../config/feedConfig';
import { useLayoutMode } from '../hooks/useLayoutMode';

const INTRO_ROW_INDEX = -1;
const PREFETCH_TOPIC_THRESHOLD = 3;
const PREFETCH_CARD_THRESHOLD = 3;

interface FeedContainerProps {
  topics: TopicDirectoryItem[];
  savedCardIds: Set<string>;
  onSaveToggle: (cardId: string) => void;
  savedCount?: number;
  onOpenSaved?: () => void;
  canReturnToFeed?: boolean;
  onBackToFeed?: () => void;
  onLoadMoreTopics: (options?: { force?: boolean }) => void;
  onLoadMoreFactsForTopic?: (topicId: string) => void;
  onKeepReading?: (topicId: string) => Promise<string | null>;
  loadingChapterTopicIds?: Set<string>;
  onActiveTopicChange: (topic: TopicDirectoryItem) => void;
  isLoadingMoreTopics?: boolean;
  loadMoreFailed?: boolean;
  onRetryLoadMoreTopics?: () => void;
  completedFactTopicIds?: Set<string>;
  onActiveFactIndexChange?: (topicId: string, index: number, total: number, sourceUrl?: string) => void;
  initialFactIndexFor?: (topicId: string) => number;
  onRelatedTopicClick?: (title: string, fromTopicId: string) => void;
  initialTopicId?: string;
  shareLandingTopicId?: string | null;
  jumpToTopicRequest?: { topicId: string; nonce: number } | null;
  onMediaReplaced?: (topicId: string, cardId: string, media: ReplacementMedia) => void;
  showIntroRow?: boolean;
  retiredShareNotice?: {
    title?: string | null;
    todayTopicTitle?: string | null;
  } | null;
  onOnboardingComplete?: (method: 'button' | 'swipe') => void;
  onHelpOpened?: (trigger: 'swipe' | 'keyboard' | 'a11y') => void;
  onVerticalNavigation?: (method: 'swipe' | 'button') => void;
  readTodayCount?: number;
}

export const FeedContainer: React.FC<FeedContainerProps> = ({
  topics,
  savedCardIds,
  onSaveToggle,
  savedCount = 0,
  onOpenSaved,
  canReturnToFeed = false,
  onBackToFeed,
  onLoadMoreTopics,
  onLoadMoreFactsForTopic,
  onKeepReading,
  loadingChapterTopicIds,
  onActiveTopicChange,
  isLoadingMoreTopics = false,
  loadMoreFailed = false,
  onRetryLoadMoreTopics,
  completedFactTopicIds,
  onActiveFactIndexChange,
  initialFactIndexFor,
  onRelatedTopicClick,
  initialTopicId,
  shareLandingTopicId,
  jumpToTopicRequest,
  onMediaReplaced,
  showIntroRow = true,
  retiredShareNotice = null,
  onOnboardingComplete,
  onHelpOpened,
  onVerticalNavigation,
  readTodayCount = 0,
}) => {
  const { isWide } = useLayoutMode();
  const hasRetiredLanding = Boolean(retiredShareNotice);
  const showOnboardingIntro = showIntroRow && !hasRetiredLanding;
  const rowOffset = (showOnboardingIntro ? 1 : 0) + (hasRetiredLanding ? 1 : 0);
  const verticalContainerRef = useRef<HTMLDivElement>(null);
  const [activeTopicIndex, setActiveTopicIndex] = useState<number>(() =>
    hasRetiredLanding ? INTRO_ROW_INDEX : initialTopicId ? 0 : showOnboardingIntro ? INTRO_ROW_INDEX : 0
  );
  const activeTopicIndexRef = useRef<number>(
    hasRetiredLanding ? INTRO_ROW_INDEX : initialTopicId ? 0 : showOnboardingIntro ? INTRO_ROW_INDEX : 0
  );
  const activeFactIndexRef = useRef<number>(0);
  const pendingAutoAdvanceRef = useRef(false);
  const prevTopicsLengthRef = useRef(topics.length);
  const [isWaitingForNextTopic, setIsWaitingForNextTopic] = useState(false);
  const isWaitingForNextTopicRef = useRef(false);
  const [loaderTransition, setLoaderTransition] = useState<{
    targetIndex: number;
    animating: boolean;
  } | null>(null);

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
  const scrollingToLoaderRef = useRef(false);
  const scrollingToLoaderAtRef = useRef<number>(0);
  const snapRestoreRafRef = useRef<number | null>(null);
  const handledJumpNonceRef = useRef<number>(0);

  const onActiveTopicChangeRef = useRef(onActiveTopicChange);
  const onLoadMoreTopicsRef = useRef(onLoadMoreTopics);
  const onOnboardingCompleteRef = useRef(onOnboardingComplete);
  const onHelpOpenedRef = useRef(onHelpOpened);
  const onVerticalNavigationRef = useRef(onVerticalNavigation);
  const topicsLengthRef = useRef(topics.length);
  const horizontalNavMapRef = useRef<Map<string, { next: () => void; prev: () => void }>>(new Map());

  const registerHorizontalNav = useCallback(
    (topicId: string, nav: { next: () => void; prev: () => void } | null) => {
      if (nav) {
        horizontalNavMapRef.current.set(topicId, nav);
      } else {
        horizontalNavMapRef.current.delete(topicId);
      }
    },
    []
  );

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
    if (!loaderTransition) return;
    if (!loaderTransition.animating) {
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          setLoaderTransition((prev) => (prev ? { ...prev, animating: true } : null));
        });
      });
      return () => {
        cancelAnimationFrame(raf1);
        cancelAnimationFrame(raf2);
      };
    }
    const doneTimer = setTimeout(() => {
      setLoaderTransition(null);
    }, 360);
    return () => clearTimeout(doneTimer);
  }, [loaderTransition]);

  useEffect(() => {
    return () => {
      if (snapRestoreRafRef.current !== null) {
        cancelAnimationFrame(snapRestoreRafRef.current);
        snapRestoreRafRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    helpOverlayOpenRef.current = helpOverlayOpen;
  }, [helpOverlayOpen]);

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

  // Deep-link landing: jump straight to initialTopicId before paint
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

  // Notify initial active topic on mount when landing directly on topics[0]
  useEffect(() => {
    if (!showOnboardingIntro && !hasRetiredLanding && !initialTopicId && topics[0]) {
      onActiveTopicChangeRef.current(topics[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Programmatic jump to a specific topic (Saved drawer, Related topic trail, Back to feed)
  useEffect(() => {
    if (!jumpToTopicRequest || jumpToTopicRequest.nonce === handledJumpNonceRef.current) return;
    const idx = topics.findIndex((t) => t.id === jumpToTopicRequest.topicId);
    if (idx === -1) return;
    handledJumpNonceRef.current = jumpToTopicRequest.nonce;

    const container = verticalContainerRef.current;
    buttonTriggeredVerticalAtRef.current = Date.now();
    scrollingToLoaderRef.current = false;
    pendingAutoAdvanceRef.current = false;
    isWaitingForNextTopicRef.current = false;
    setIsWaitingForNextTopic(false);
    setActiveTopicIndex(idx);
    activeTopicIndexRef.current = idx;
    onActiveTopicChangeRef.current(topics[idx]);

    const row = container?.children[idx + rowOffset] as HTMLElement | undefined;
    if (row) {
      row.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [jumpToTopicRequest, topics, rowOffset]);

  // Scroll vertically to specific topic index smoothly (offset by rowOffset)
  const scrollToTopic = useCallback((index: number) => {
    const container = verticalContainerRef.current;
    if (!container) return;

    if (snapRestoreRafRef.current !== null) {
      cancelAnimationFrame(snapRestoreRafRef.current);
      snapRestoreRafRef.current = null;
    }
    container.style.scrollSnapType = '';

    buttonTriggeredVerticalAtRef.current = Date.now();
    const currentTopic =
      activeTopicIndexRef.current >= 0 ? topics[activeTopicIndexRef.current] : undefined;
    const currentCardId =
      currentTopic?.cardId ?? currentTopic?.cards[0]?.id ?? currentTopic?.id;
    telemetryQueue.recordGestureUsed('button', currentCardId, currentTopic?.id);
    onVerticalNavigationRef.current?.('button');

    if (index < 0) {
      scrollingToLoaderRef.current = false;
      pendingAutoAdvanceRef.current = false;
      isWaitingForNextTopicRef.current = false;
      setIsWaitingForNextTopic(false);
      if (rowOffset > 0) {
        const landingRow = container.children[0] as HTMLElement;
        if (landingRow) {
          landingRow.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
      return;
    }

    if (index >= topics.length) {
      scrollingToLoaderRef.current = true;
      scrollingToLoaderAtRef.current = Date.now();
      pendingAutoAdvanceRef.current = true;
      isWaitingForNextTopicRef.current = true;
      setIsWaitingForNextTopic(true);
      onLoadMoreTopics({ force: true });

      const loaderCard = container.children[topics.length + rowOffset] as HTMLElement;
      if (loaderCard) {
        loaderCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }

    scrollingToLoaderRef.current = false;
    pendingAutoAdvanceRef.current = false;
    isWaitingForNextTopicRef.current = false;
    setIsWaitingForNextTopic(false);
    const bounded = Math.max(0, Math.min(index, topics.length - 1));
    const targetRow = container.children[bounded + rowOffset] as HTMLElement;
    if (targetRow) {
      targetRow.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [topics, onLoadMoreTopics, rowOffset]);

  // Automatically advance from the loading slide to the newly fetched topic
  useLayoutEffect(() => {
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

    scrollingToLoaderRef.current = false;
    pendingAutoAdvanceRef.current = false;
    isWaitingForNextTopicRef.current = false;
    setIsWaitingForNextTopic(false);

    if (activeTopicIndexRef.current >= prevLen - 1 || isOnLoaderSlide) {
      const targetTopicIndex = prevLen;
      if (container && height > 0) {
        if (snapRestoreRafRef.current !== null) {
          cancelAnimationFrame(snapRestoreRafRef.current);
          snapRestoreRafRef.current = null;
        }
        container.style.scrollSnapType = 'none';
        void container.offsetHeight;
        const targetRow = container.children[targetTopicIndex + rowOffset] as HTMLElement | undefined;
        const targetTop = targetRow
          ? container.scrollTop + (targetRow.getBoundingClientRect().top - container.getBoundingClientRect().top)
          : (targetTopicIndex + rowOffset) * height;
        container.scrollTo({ top: targetTop, behavior: 'auto' });
        snapRestoreRafRef.current = requestAnimationFrame(() => {
          snapRestoreRafRef.current = null;
          if (Math.abs(container.scrollTop - targetTop) > 1) {
            container.scrollTo({ top: targetTop, behavior: 'auto' });
          }
          container.style.scrollSnapType = '';
        });
      }

      buttonTriggeredVerticalAtRef.current = Date.now();
      setActiveTopicIndex(targetTopicIndex);
      activeTopicIndexRef.current = targetTopicIndex;
      if (topics[targetTopicIndex]) {
        onActiveTopicChangeRef.current(topics[targetTopicIndex]);
      }

      const reducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (!reducedMotion) {
        setLoaderTransition({ targetIndex: targetTopicIndex, animating: false });
      }
    }
  }, [topics, rowOffset]);

  useEffect(() => {
    if (
      activeTopicIndex >= 0 &&
      topics.length > 0 &&
      activeTopicIndex >= topics.length - PREFETCH_TOPIC_THRESHOLD
    ) {
      onLoadMoreTopicsRef.current();
    }
  }, [activeTopicIndex, topics.length]);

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

        if (childIndex >= currentLength + rowOffset) {
          scrollingToLoaderRef.current = false;
          pendingAutoAdvanceRef.current = true;
          isWaitingForNextTopicRef.current = true;
          setIsWaitingForNextTopic(true);
          onLoadMoreTopicsRef.current({ force: true });
          return;
        }

        if (childIndex < currentLength + rowOffset) {
          if (
            !scrollingToLoaderRef.current ||
            Date.now() - scrollingToLoaderAtRef.current >= 900
          ) {
            scrollingToLoaderRef.current = false;
            pendingAutoAdvanceRef.current = false;
            isWaitingForNextTopicRef.current = false;
            setIsWaitingForNextTopic(false);
          }
        }

        if (rowOffset > 0 && childIndex === 0) {
          if (activeTopicIndexRef.current !== INTRO_ROW_INDEX) {
            const wasButton = Date.now() - buttonTriggeredVerticalAtRef.current < 900;
            if (!wasButton) {
              telemetryQueue.recordGestureUsed('down');
            }
            activeTopicIndexRef.current = INTRO_ROW_INDEX;
            setActiveTopicIndex(INTRO_ROW_INDEX);
          }
          return;
        }

        const topicIndex = childIndex - rowOffset;

        if (topicIndex !== activeTopicIndexRef.current && topicIndex >= 0 && topicIndex < currentLength) {
          const prevTopicIndex = activeTopicIndexRef.current;
          const wasButton = Date.now() - buttonTriggeredVerticalAtRef.current < 900;
          activeTopicIndexRef.current = topicIndex;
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

          if (topicIndex >= currentLength - PREFETCH_TOPIC_THRESHOLD) {
            onLoadMoreTopicsRef.current();
          }
        }
      }, 50);
    };

    const handleTouchStart = (e: TouchEvent) => {
      scrollingToLoaderRef.current = false;
      const t = e.touches[0];
      if (!t) return;
      verticalTouchStartRef.current = { x: t.clientX, y: t.clientY };
    };

    const handleWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) {
        scrollingToLoaderRef.current = false;
      }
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
      if (dy > 45 && ((rowOffset > 0 && idx === INTRO_ROW_INDEX) || (rowOffset === 0 && idx === 0))) {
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
    container.addEventListener('wheel', handleWheel, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
      container.removeEventListener('touchstart', handleTouchStart);
      container.removeEventListener('touchend', handleTouchEnd);
      container.removeEventListener('wheel', handleWheel);
      clearTimeout(timeoutId);
    };
  }, [topics, rowOffset, initialFactIndexFor]);

  const handleStartExploring = useCallback(() => {
    if (!onboardingCompletedRef.current) {
      onboardingCompletedRef.current = true;
      telemetryQueue.recordOnboardingCompleted('button');
      telemetryQueue.recordIntroDismissed('button');
      onOnboardingCompleteRef.current?.('button');
    }
    scrollToTopic(0);
  }, [scrollToTopic]);

  const handleExploreTodaysTopic = useCallback(() => {
    const todayIdx = topics.findIndex((t) => t.isTodaysTopic || t.isTodayFeature);
    scrollToTopic(todayIdx >= 0 ? todayIdx : 0);
  }, [topics, scrollToTopic]);

  // Keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const targetTag = (e.target as HTMLElement | null)?.tagName?.toLowerCase() || '';
      if (['input', 'textarea', 'select'].includes(targetTag)) {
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

      const container = verticalContainerRef.current;
      const height = container ? (container.clientHeight || window.innerHeight) : 0;
      const childIndex = container && height > 0 ? Math.round(container.scrollTop / height) : 0;
      const isOnLoader = childIndex >= topicsLengthRef.current + rowOffset;

      if (e.key === 'ArrowRight') {
        if (!isOnLoader && activeTopicIndexRef.current >= 0) {
          const activeT = topics[activeTopicIndexRef.current];
          const nav = activeT ? horizontalNavMapRef.current.get(activeT.id) : undefined;
          if (nav) {
            e.preventDefault();
            nav.next();
          }
        }
        return;
      }

      if (e.key === 'ArrowLeft') {
        if (!isOnLoader && activeTopicIndexRef.current >= 0) {
          const activeT = topics[activeTopicIndexRef.current];
          const nav = activeT ? horizontalNavMapRef.current.get(activeT.id) : undefined;
          if (nav) {
            e.preventDefault();
            nav.prev();
          }
        }
        return;
      }

      if (e.key === 'ArrowDown' || e.key === 'j' || e.key === 'J') {
        e.preventDefault();
        if (isOnLoader) return;
        if (activeTopicIndexRef.current === INTRO_ROW_INDEX) {
          if (hasRetiredLanding) {
            handleExploreTodaysTopic();
          } else {
            handleStartExploring();
          }
        } else {
          scrollToTopic(activeTopicIndexRef.current + 1);
        }
      } else if (e.key === 'ArrowUp' || e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        if (isOnLoader) {
          pendingAutoAdvanceRef.current = false;
          isWaitingForNextTopicRef.current = false;
          setIsWaitingForNextTopic(false);
          if (topicsLengthRef.current > 0) {
            scrollToTopic(topicsLengthRef.current - 1);
          } else if (rowOffset > 0) {
            scrollToTopic(-1);
          }
        } else {
          scrollToTopic(activeTopicIndexRef.current - 1);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [scrollToTopic, handleStartExploring, handleExploreTodaysTopic, hasRetiredLanding, openHelp, closeHelp, topics, rowOffset]);

  const activeTopic = topics[activeTopicIndex];

  useEffect(() => {
    if (!activeTopic) return;
    if (lastViewedTopicIdRef.current === activeTopic.id) return;
    lastViewedTopicIdRef.current = activeTopic.id;
    const cardId = activeTopic.cardId ?? activeTopic.cards[0]?.id ?? activeTopic.id;
    telemetryQueue.recordTopicView(cardId, activeTopic.id, {
      pool: activeTopic.feedPool,
      isResurfaced: activeTopic.isResurfaced,
      ref: activeTopic.id === shareLandingTopicId ? 'share' : undefined,
    });
  }, [activeTopic, shareLandingTopicId]);

  return (
    <div className="relative w-full h-[100dvh] flex flex-col">
      {/* Compact floating utility controls for mobile / tablet-portrait (desktop uses TopBar) */}
      {!isWide && activeTopicIndex >= 0 && (onOpenSaved || (canReturnToFeed && onBackToFeed)) && (
        <div className="absolute top-[max(0.75rem,env(safe-area-inset-top))] right-14 z-30 flex items-center gap-2 pointer-events-auto">
          {canReturnToFeed && onBackToFeed && (
            <button
              type="button"
              onClick={onBackToFeed}
              className="inline-flex items-center gap-1 min-h-[44px] px-3 rounded-full bg-[#F7F5EE]/92 backdrop-blur-md border border-[#1F7A4D]/35 text-[11px] font-mono font-medium uppercase tracking-[0.08em] text-[#10231A] shadow-sm cursor-pointer active:scale-95"
              title="Back to previous feed topic"
            >
              <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
              <span>Feed</span>
            </button>
          )}
          {onOpenSaved && (
            <button
              type="button"
              onClick={onOpenSaved}
              className="inline-flex items-center gap-1 min-h-[44px] min-w-[44px] px-3 rounded-full bg-[#F7F5EE]/92 backdrop-blur-md border border-[#10231A]/15 text-[11px] font-mono font-medium uppercase tracking-[0.08em] text-[#10231A] shadow-sm cursor-pointer active:scale-95"
              title="View saved topics on this device"
              aria-label={`Saved topics (${savedCount})`}
            >
              <Bookmark className={`w-3.5 h-3.5 shrink-0 ${savedCount > 0 ? 'text-[#1F7A4D] fill-[#1F7A4D]' : ''}`} />
              {savedCount > 0 && <span className="tabular-nums">{savedCount}</span>}
            </button>
          )}
        </div>
      )}

      <div
        ref={verticalContainerRef}
        className="flex-1 min-h-0 overflow-y-scroll snap-y snap-mandatory no-scrollbar select-none bg-[#F7F5EE]"
        style={{ WebkitOverflowScrolling: 'touch', overflowAnchor: 'none' }}
      >
        {/* Retired Shared Link Landing Card — Row 0 when ?t=<id> is retired or unknown */}
        {retiredShareNotice && (
          <RetiredShareLandingCard
            archivedTitle={retiredShareNotice.title}
            todayTopicTitle={retiredShareNotice.todayTopicTitle}
            onExploreTodaysTopic={handleExploreTodaysTopic}
          />
        )}

        {/* Onboarding Intro Card — mounted as Row 0 only for first-time visitors */}
        {showOnboardingIntro && <IntroCard onStartExploring={handleStartExploring} />}

        {topics.map((topic, idx) => {
          const isLastTopic = idx === topics.length - 1;
          const isTransitionTarget = loaderTransition?.targetIndex === idx;
          const transitionStyle: React.CSSProperties | undefined = isTransitionTarget
            ? {
                transform: loaderTransition.animating
                  ? 'translate3d(0, 0, 0)'
                  : 'translate3d(0, 100%, 0)',
                transition: loaderTransition.animating
                  ? 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1)'
                  : 'none',
                willChange: 'transform',
              }
            : undefined;
          const canonicalId = topic.cardId ?? topic.cards[0]?.id ?? topic.id;

          return (
            <TopicRow
              key={topic.id}
              topic={topic}
              topicIndex={idx}
              isActiveTopic={idx === activeTopicIndex}
              isSaved={savedCardIds.has(canonicalId) || savedCardIds.has(topic.id)}
              onSaveToggle={onSaveToggle}
              savedCount={savedCount}
              onOpenSaved={onOpenSaved}
              canReturnToFeed={canReturnToFeed}
              onBackToFeed={onBackToFeed}
              onScrollNextTopic={() => scrollToTopic(idx + 1)}
              onLoadMoreFacts={onLoadMoreFactsForTopic}
              onKeepReading={onKeepReading}
              isLoadingChapters={loadingChapterTopicIds?.has(topic.id) ?? false}
              isLoadingNextTopic={isLastTopic && (isLoadingMoreTopics || isWaitingForNextTopic)}
              isShareLanding={topic.id === shareLandingTopicId}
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
              transitionStyle={transitionStyle}
              onRegisterHorizontalNav={registerHorizontalNav}
            />
          );
        })}

        {/* Terminal Loading Slide */}
        <LoadingSlide
          readTodayCount={readTodayCount}
          isLoadingMoreTopics={isLoadingMoreTopics}
          isWaitingForNextTopic={isWaitingForNextTopic}
          loadMoreFailed={loadMoreFailed}
          canRevisitLastTopic={topics.length > 0}
          onRevisitLastTopic={() => {
            pendingAutoAdvanceRef.current = false;
            isWaitingForNextTopicRef.current = false;
            setIsWaitingForNextTopic(false);
            if (topics.length > 0) {
              scrollToTopic(topics.length - 1);
            } else if (showIntroRow) {
              scrollToTopic(-1);
            }
          }}
          onRetryLoadMoreTopics={() => {
            pendingAutoAdvanceRef.current = true;
            isWaitingForNextTopicRef.current = true;
            setIsWaitingForNextTopic(true);
            if (onRetryLoadMoreTopicsRef.current) {
              onRetryLoadMoreTopicsRef.current();
            } else {
              onLoadMoreTopicsRef.current({ force: true });
            }
          }}
        />
      </div>

      {/* Outgoing LoadingSlide overlay during upward auto-advance transition */}
      {loaderTransition && (
        <div
          aria-hidden="true"
          className="absolute inset-0 z-40 pointer-events-none"
          style={{
            transform: loaderTransition.animating
              ? 'translate3d(0, -100%, 0)'
              : 'translate3d(0, 0, 0)',
            transition: loaderTransition.animating
              ? 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1)'
              : 'none',
            willChange: 'transform',
          }}
        >
          <LoadingSlide
            readTodayCount={readTodayCount}
            isLoadingMoreTopics={true}
            isWaitingForNextTopic={true}
            canRevisitLastTopic={false}
            completing={true}
            onRevisitLastTopic={() => {}}
            onRetryLoadMoreTopics={() => {}}
          />
        </div>
      )}

      {/* Full-height on-demand Help overlay */}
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
