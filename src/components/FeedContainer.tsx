import React, { useRef, useEffect, useState, useCallback, useLayoutEffect } from 'react';
import { TopicDirectoryItem, FeedCard } from '../types';
import { TopicRow } from './TopicRow';
import { TopicHeader } from './TopicHeader';
import { IntroCard } from './cards/IntroCard';
import { buildTopicDeck, getDeckDisplayTotal } from '../utils/topicDeck';
import { telemetryQueue } from '../services/telemetryService';

// Row layout inside the vertical snap container:
//   children[0]            → IntroCard (onboarding)
//   children[i + 1]        → topic i
//   children[topics.length + 1] → terminal loading slide
// activeTopicIndex === -1 means the intro card is the active row.
const INTRO_ROW_INDEX = -1;

interface FeedContainerProps {
  topics: TopicDirectoryItem[];
  savedCardIds: Set<string>;
  onSaveToggle: (cardId: string) => void;
  onLoadMoreTopics: () => void;
  onLoadMoreFactsForTopic?: (topicId: string) => void;
  onActiveTopicChange: (topic: TopicDirectoryItem) => void;
  isLoadingMoreTopics?: boolean;
  /** Topic IDs whose facts fetch returned nothing new (deck will not grow) */
  completedFactTopicIds?: Set<string>;
  /** Reports horizontal deck progress (v2 §4.2 state persistence) */
  onActiveFactIndexChange?: (topicId: string, index: number, total: number, sourceUrl?: string) => void;
  /** Saved slide index for a topic (resume support, v2 §4.2) */
  initialFactIndexFor?: (topicId: string) => number;
  /**
   * Related-topics graph (docs/smartscroll-improvements.md §3): resolves a
   * related title (from the summary card's related chips) into a live topic.
   */
  onRelatedTopicClick?: (title: string) => void;
  /**
   * Deep-link target (docs/smartscroll-improvements.md §4): the id of the topic
   * to land on immediately (skipping the intro row) when a shared `/?t=` link
   * is opened.
   */
  initialTopicId?: string;
}

export const FeedContainer: React.FC<FeedContainerProps> = ({
  topics,
  savedCardIds,
  onSaveToggle,
  onLoadMoreTopics,
  onLoadMoreFactsForTopic,
  onActiveTopicChange,
  isLoadingMoreTopics = false,
  completedFactTopicIds,
  onActiveFactIndexChange,
  initialFactIndexFor,
  onRelatedTopicClick,
  initialTopicId,
}) => {
  const verticalContainerRef = useRef<HTMLDivElement>(null);
  const [activeTopicIndex, setActiveTopicIndex] = useState(INTRO_ROW_INDEX);
  const activeTopicIndexRef = useRef(INTRO_ROW_INDEX);
  const pendingAutoAdvanceRef = useRef(false);
  const prevTopicsLengthRef = useRef(topics.length);
  const [isWaitingForNextTopic, setIsWaitingForNextTopic] = useState(false);
  // Persistent header state (v2 §4.1): active deck position + source URL
  const [activeFactIndex, setActiveFactIndex] = useState(0);
  const [activeSourceUrl, setActiveSourceUrl] = useState<string | undefined>(undefined);

  const onboardingCompletedRef = useRef(Boolean(initialTopicId));
  const lastViewedTopicIdRef = useRef<string | null>(null);
  const buttonTriggeredVerticalAtRef = useRef<number>(0);
  const verticalTouchStartRef = useRef<{ x: number; y: number } | null>(null);

  const onActiveTopicChangeRef = useRef(onActiveTopicChange);
  const onLoadMoreTopicsRef = useRef(onLoadMoreTopics);
  const topicsLengthRef = useRef(topics.length);

  useEffect(() => {
    onActiveTopicChangeRef.current = onActiveTopicChange;
  }, [onActiveTopicChange]);

  useEffect(() => {
    onLoadMoreTopicsRef.current = onLoadMoreTopics;
  }, [onLoadMoreTopics]);

  useEffect(() => {
    topicsLengthRef.current = topics.length;
  }, [topics.length]);

  useEffect(() => {
    activeTopicIndexRef.current = activeTopicIndex;
  }, [activeTopicIndex]);

  // Deep-link landing (docs/smartscroll-improvements.md §4): when opened from a
  // shared `/?t=<cardId>` link, land directly on that topic (skipping the intro
  // row). Runs in a layout effect so the jump happens before paint (no intro
  // flash). One-shot on mount.
  useLayoutEffect(() => {
    if (!initialTopicId) return;
    const idx = topics.findIndex((t) => t.id === initialTopicId);
    if (idx === -1) return;
    setActiveTopicIndex(idx);
    activeTopicIndexRef.current = idx;
    const row = verticalContainerRef.current?.children[idx + 1] as HTMLElement | undefined;
    if (row) row.scrollIntoView({ behavior: 'auto', block: 'start' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Scroll vertically to specific topic index smoothly (offset by the intro row)
  const scrollToTopic = useCallback((index: number) => {
    if (!verticalContainerRef.current) return;

    buttonTriggeredVerticalAtRef.current = Date.now();
    const currentTopic =
      activeTopicIndexRef.current >= 0 ? topics[activeTopicIndexRef.current] : undefined;
    const currentCardId =
      currentTopic?.cardId ?? currentTopic?.cards[0]?.id ?? currentTopic?.id;
    telemetryQueue.recordGestureUsed('button', currentCardId, currentTopic?.id);

    // Negative index → scroll back up to the intro card
    if (index < 0) {
      const introRow = verticalContainerRef.current.children[0] as HTMLElement;
      if (introRow) {
        introRow.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }

    // When requesting beyond prefetched topics (clicking "Next Topic" on the last topic)
    if (index >= topics.length) {
      pendingAutoAdvanceRef.current = true;
      setIsWaitingForNextTopic(true);
      onLoadMoreTopics();

      // Immediately scroll down to the terminal loading animation slide (children[topics.length + 1])
      const loaderCard = verticalContainerRef.current.children[topics.length + 1] as HTMLElement;
      if (loaderCard) {
        loaderCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }

    const bounded = Math.max(0, Math.min(index, topics.length - 1));
    const targetRow = verticalContainerRef.current.children[bounded + 1] as HTMLElement;
    if (targetRow) {
      targetRow.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [topics, onLoadMoreTopics]);

  // Automatically scroll to newly fetched topic only if user was waiting at the loader
  useEffect(() => {
    const prevLen = prevTopicsLengthRef.current;
    prevTopicsLengthRef.current = topics.length;

    if (topics.length > prevLen && (pendingAutoAdvanceRef.current || isWaitingForNextTopic)) {
      pendingAutoAdvanceRef.current = false;
      setIsWaitingForNextTopic(false);

      // Only advance if user was positioned at or past the end of the previous list
      if (activeTopicIndexRef.current >= prevLen - 1) {
        const targetTopicIndex = prevLen;
        const timer = setTimeout(() => {
          if (!verticalContainerRef.current) return;
          const targetRow = verticalContainerRef.current.children[targetTopicIndex + 1] as HTMLElement;
          if (targetRow) {
            targetRow.scrollIntoView({ behavior: 'smooth', block: 'start' });
            setActiveTopicIndex(targetTopicIndex);
            if (topics[targetTopicIndex]) {
              onActiveTopicChange(topics[targetTopicIndex]);
            }
          }
        }, 50);

        return () => clearTimeout(timer);
      }
    }
  }, [topics, isWaitingForNextTopic, onActiveTopicChange]);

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

        // User scrolled directly onto the terminal loading slide (children[topics.length + 1])
        if (childIndex >= currentLength + 1) {
          pendingAutoAdvanceRef.current = true;
          setIsWaitingForNextTopic(true);
          onLoadMoreTopicsRef.current();
          return;
        }

        // If user scrolls back up into regular rows, cancel any pending auto-advance
        if (childIndex < currentLength + 1) {
          pendingAutoAdvanceRef.current = false;
          setIsWaitingForNextTopic(false);
        }

        // childIndex 0 is the intro card (activeTopicIndex === -1)
        if (childIndex === 0) {
          if (activeTopicIndexRef.current !== INTRO_ROW_INDEX) {
            const wasButton = Date.now() - buttonTriggeredVerticalAtRef.current < 900;
            if (!wasButton) {
              telemetryQueue.recordGestureUsed('down');
            }
            setActiveTopicIndex(INTRO_ROW_INDEX);
          }
          return;
        }

        const topicIndex = childIndex - 1;

        if (topicIndex !== activeTopicIndexRef.current && topicIndex >= 0 && topicIndex < currentLength) {
          const prevTopicIndex = activeTopicIndexRef.current;
          const wasButton = Date.now() - buttonTriggeredVerticalAtRef.current < 900;
          setActiveTopicIndex(topicIndex);
          const activeTopic = topics[topicIndex];
          const activeCardId =
            activeTopic?.cardId ?? activeTopic?.cards[0]?.id ?? activeTopic?.id;

          if (!onboardingCompletedRef.current && !wasButton) {
            onboardingCompletedRef.current = true;
            telemetryQueue.recordOnboardingCompleted('swipe');
          }

          if (!wasButton) {
            telemetryQueue.recordGestureUsed(
              topicIndex > prevTopicIndex ? 'up' : 'down',
              activeCardId,
              activeTopic?.id
            );
          }

          if (activeTopic) {
            onActiveTopicChangeRef.current(activeTopic);
          }

          // Prefetch check: When within 2 topics of bottom, load more topics
          if (topicIndex >= currentLength - 2) {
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
      if (dy > 45 && idx === INTRO_ROW_INDEX) {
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
  }, [topics]);

  // Keyboard navigation for vertical and horizontal movement
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (['input', 'textarea'].includes((e.target as HTMLElement).tagName.toLowerCase())) {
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
  }, [scrollToTopic]);

  // Keep the persistent header in sync when the active topic changes.
  // Deck total comes from the shared deck builder + display-total rule
  // (docs/smartscroll-ux-ui-fixes.md #1) so the header progress bar always
  // matches the footer counter and dots, including reserved slots.
  const activeTopic = topics[activeTopicIndex];
  const activeFactTotal = activeTopic
    ? getDeckDisplayTotal(buildTopicDeck(activeTopic).length, completedFactTopicIds?.has(activeTopic.id) ?? false)
    : 0;

  // Record TOPIC_VIEW (§5 analytics) whenever a topic becomes active
  useEffect(() => {
    if (!activeTopic) return;
    if (lastViewedTopicIdRef.current === activeTopic.id) return;
    lastViewedTopicIdRef.current = activeTopic.id;
    const cardId = activeTopic.cardId ?? activeTopic.cards[0]?.id ?? activeTopic.id;
    telemetryQueue.recordTopicView(cardId, activeTopic.id);
  }, [activeTopic]);

  // (docs/smartscroll-ux-ui-fixes.md #7) The header must show the correct
  // 1/N..N/N bar on the FIRST render of a topic — never a stale index from
  // the previous topic, and never 0%. Reset the index during render (React's
  // derived-state pattern) instead of in an effect: an effect lands one
  // render late, letting the stale value flash in the bar.
  const activeTopicId = activeTopic?.id ?? null;
  const [lastHeaderTopicId, setLastHeaderTopicId] = useState<string | null>(null);
  if (activeTopicId !== lastHeaderTopicId) {
    setLastHeaderTopicId(activeTopicId);
    const nextIndex = activeTopicId ? (initialFactIndexFor?.(activeTopicId) ?? 0) : 0;
    if (nextIndex !== activeFactIndex) setActiveFactIndex(nextIndex);
    if (activeTopic) setActiveSourceUrl(activeTopic.cards[0]?.sourceUrl);
  }

  const handleHeaderWiki = () => {
    const url = activeSourceUrl || activeTopic?.cards[0]?.sourceUrl;
    if (activeTopic) {
      const cardId = activeTopic.cardId ?? activeTopic.cards[0]?.id ?? activeTopic.id;
      telemetryQueue.recordWikiClick(cardId, activeTopic.id);
    }
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleStartExploring = () => {
    if (!onboardingCompletedRef.current) {
      onboardingCompletedRef.current = true;
      telemetryQueue.recordOnboardingCompleted('button');
    }
    scrollToTopic(0);
  };

  return (
    <div className="w-full h-[100dvh] flex flex-col">
      {/* Persistent Top Header (v2 §4.1): category pill + title + bookmark + progress */}
      {activeTopic && (
        <TopicHeader
          topic={activeTopic}
          factIndex={activeFactIndex}
          factTotal={activeFactTotal}
          onWikiClick={handleHeaderWiki}
        />
      )}

      {/*
        Vertical topic feed (docs/smartscroll-ux-ui-fixes.md #5): rows stack in
        feed order (intro on top, next topic below), so the platform-native
        gesture mapping is swipe UP = next topic, swipe DOWN = previous —
        matching TikTok / Reels / Shorts. The mapping is configured in
        src/utils/gestureConfig.ts; all instructional copy derives from it.
        (Keyboard keeps standard list semantics: ↓/j = next, ↑/k = previous.)
      */}
      <div
        ref={verticalContainerRef}
        className="flex-1 min-h-0 overflow-y-scroll snap-y snap-mandatory scroll-smooth no-scrollbar select-none bg-[#FBFBFB]"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
      {/* Onboarding Intro Card — always the first row of the feed */}
      <IntroCard onStartExploring={handleStartExploring} />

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
              if (topicId === activeTopic?.id) {
                setActiveFactIndex(index);
                if (sourceUrl) setActiveSourceUrl(sourceUrl);
              }
              onActiveFactIndexChange?.(topicId, index, total, sourceUrl);
            }}
          />
        );
      })}

      {/* Terminal Loading Slide: Always available at children[topics.length] so clicking
          "Next Topic" at the bottom or scrolling down immediately displays the celestial
          loading animation, and automatically scrolls to the new topic when fetched. */}
      <div
        className="w-full h-full snap-start bg-[#FBFBFB] flex flex-col items-center justify-center p-6 md:p-12 text-center select-none relative overflow-hidden"
        role="status"
        aria-live="polite"
      >
        {/* Subtle ambient gradient backdrop */}
        <div className="absolute inset-0 bg-radial from-neutral-200/50 via-transparent to-transparent pointer-events-none" />

        <div className="relative z-10 flex flex-col items-center max-w-sm">
          {/* Spinning Historical Orrery / Celestial Rings Loader */}
          <div className="relative w-16 h-16 mb-6 flex items-center justify-center">
            <div className="absolute inset-0 rounded-full border-2 border-dashed border-neutral-300 animate-[spin_8s_linear_infinite]" />
            <div className="absolute inset-2 rounded-full border border-neutral-400/50 animate-[spin_4s_linear_infinite_reverse]" />
            <div className="w-3 h-3 rounded-full bg-neutral-900 animate-pulse" />
          </div>

          <span className="text-[11px] font-mono uppercase tracking-[0.3em] text-neutral-400 mb-2">
            Archival Stream
          </span>
          <h3 className="text-xl font-serif text-neutral-900 font-medium tracking-tight mb-2">
            Unearthing New Narratives
          </h3>
          <p className="text-xs text-neutral-500 font-sans leading-relaxed max-w-xs">
            Synthesizing the next verified historical arcs, scientific anomalies, and archival discoveries…
          </p>

          {/* Pulsing linear track */}
          <div className="w-36 h-1 bg-neutral-200 rounded-full mt-6 overflow-hidden">
            <div className="w-full h-full bg-neutral-800 rounded-full animate-pulse" />
          </div>
        </div>
      </div>
      </div>
    </div>
  );
};
