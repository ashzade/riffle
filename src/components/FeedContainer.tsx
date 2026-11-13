import React, { useRef, useEffect, useState, useCallback, useLayoutEffect } from 'react';
import { TopicDirectoryItem, FeedCard } from '../types';
import { TopicRow } from './TopicRow';
import { TopicHeader } from './TopicHeader';
import { IntroCard } from './cards/IntroCard';
import { buildTopicDeck, getDeckDisplayTotal } from '../utils/topicDeck';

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
  const activeTopicIndexRef = useRef(0);
  const pendingAutoAdvanceRef = useRef(false);
  const prevTopicsLengthRef = useRef(topics.length);
  const [isWaitingForNextTopic, setIsWaitingForNextTopic] = useState(false);
  // Persistent header state (v2 §4.1): active deck position + source URL
  const [activeFactIndex, setActiveFactIndex] = useState(0);
  const [activeSourceUrl, setActiveSourceUrl] = useState<string | undefined>(undefined);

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
  }, [topics.length, onLoadMoreTopics]);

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
            setActiveTopicIndex(INTRO_ROW_INDEX);
          }
          return;
        }

        const topicIndex = childIndex - 1;

        if (topicIndex !== activeTopicIndexRef.current && topicIndex >= 0 && topicIndex < currentLength) {
          setActiveTopicIndex(topicIndex);
          const activeTopic = topics[topicIndex];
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

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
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
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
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
      <IntroCard onStartExploring={() => scrollToTopic(0)} />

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
