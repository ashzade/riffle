import React, { useRef, useEffect, useState, useCallback } from 'react';
import { TopicDirectoryItem, FeedCard } from '../types';
import { TopicRow } from './TopicRow';
import { TopicHeader } from './TopicHeader';

interface FeedContainerProps {
  topics: TopicDirectoryItem[];
  savedCardIds: Set<string>;
  onSaveToggle: (cardId: string) => void;
  onLoadMoreTopics: () => void;
  onLoadMoreFactsForTopic?: (topicId: string) => void;
  onActiveTopicChange: (topic: TopicDirectoryItem) => void;
  isLoadingMoreTopics?: boolean;
  loadingFactTopicIds?: Set<string>;
  /** Reports horizontal deck progress (v2 §4.2 state persistence) */
  onActiveFactIndexChange?: (topicId: string, index: number, total: number, sourceUrl?: string) => void;
  /** Saved slide index for a topic (resume support, v2 §4.2) */
  initialFactIndexFor?: (topicId: string) => number;
  /** Topic to scroll to on load for resume support */
  resumeTopicId?: string | null;
}

export const FeedContainer: React.FC<FeedContainerProps> = ({
  topics,
  savedCardIds,
  onSaveToggle,
  onLoadMoreTopics,
  onLoadMoreFactsForTopic,
  onActiveTopicChange,
  isLoadingMoreTopics = false,
  loadingFactTopicIds,
  onActiveFactIndexChange,
  initialFactIndexFor,
  resumeTopicId,
}) => {
  const verticalContainerRef = useRef<HTMLDivElement>(null);
  const [activeTopicIndex, setActiveTopicIndex] = useState(0);
  const activeTopicIndexRef = useRef(0);
  const pendingAutoAdvanceRef = useRef(false);
  const prevTopicsLengthRef = useRef(topics.length);
  const [isWaitingForNextTopic, setIsWaitingForNextTopic] = useState(false);
  // Persistent header state (v2 §4.1): active deck position + source URL
  const [activeFactIndex, setActiveFactIndex] = useState(0);
  const [activeFactTotal, setActiveFactTotal] = useState(0);
  const [activeSourceUrl, setActiveSourceUrl] = useState<string | undefined>(undefined);

  useEffect(() => {
    activeTopicIndexRef.current = activeTopicIndex;
  }, [activeTopicIndex]);

  // Scroll vertically to specific topic index smoothly
  const scrollToTopic = useCallback((index: number) => {
    if (!verticalContainerRef.current) return;

    // When requesting beyond prefetched topics (clicking "Next Topic" on the last topic)
    if (index >= topics.length) {
      pendingAutoAdvanceRef.current = true;
      setIsWaitingForNextTopic(true);
      onLoadMoreTopics();

      // Immediately scroll down to the terminal loading animation slide (children[topics.length])
      const loaderCard = verticalContainerRef.current.children[topics.length] as HTMLElement;
      if (loaderCard) {
        loaderCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }

    const bounded = Math.max(0, Math.min(index, topics.length - 1));
    const targetRow = verticalContainerRef.current.children[bounded] as HTMLElement;
    if (targetRow) {
      targetRow.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [topics.length, onLoadMoreTopics]);

  // Automatically scroll to newly fetched topic once added to the feed
  useEffect(() => {
    const prevLen = prevTopicsLengthRef.current;
    prevTopicsLengthRef.current = topics.length;

    if (topics.length > prevLen && (pendingAutoAdvanceRef.current || isWaitingForNextTopic)) {
      pendingAutoAdvanceRef.current = false;
      setIsWaitingForNextTopic(false);

      // Scroll to the first newly arrived topic (index = prevLen)
      const targetIndex = prevLen;
      const timer = setTimeout(() => {
        if (!verticalContainerRef.current) return;
        const targetRow = verticalContainerRef.current.children[targetIndex] as HTMLElement;
        if (targetRow) {
          targetRow.scrollIntoView({ behavior: 'smooth', block: 'start' });
          setActiveTopicIndex(targetIndex);
          if (topics[targetIndex]) {
            onActiveTopicChange(topics[targetIndex]);
          }
        }
      }, 70);

      return () => clearTimeout(timer);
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
        const newIndex = Math.round(scrollTop / height);

        // User scrolled directly onto the terminal loading slide
        if (newIndex >= topics.length) {
          pendingAutoAdvanceRef.current = true;
          setIsWaitingForNextTopic(true);
          onLoadMoreTopics();
          return;
        }

        if (newIndex !== activeTopicIndexRef.current && newIndex >= 0 && newIndex < topics.length) {
          setActiveTopicIndex(newIndex);
          const activeTopic = topics[newIndex];
          if (activeTopic) {
            onActiveTopicChange(activeTopic);
          }

          // Prefetch check: When within 2 topics of bottom, load more topics
          if (newIndex >= topics.length - 2) {
            onLoadMoreTopics();
          }
        }
      }, 50);
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
      clearTimeout(timeoutId);
    };
  }, [onActiveTopicChange, onLoadMoreTopics, topics]);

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

  // Resume support (v2 §4.2): scroll to the saved topic on load.
  // One-shot: the effect re-runs whenever topics.length changes (every
  // load-more), which used to yank the user back to the resume topic
  // mid-session. Only scroll the first time the resume topic is present.
  const resumeAppliedRef = useRef(false);
  useEffect(() => {
    if (!resumeTopicId || resumeAppliedRef.current) return;
    const idx = topics.findIndex((t) => t.id === resumeTopicId);
    if (idx > 0) {
      resumeAppliedRef.current = true;
      scrollToTopic(idx);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeTopicId, topics.length]);

  // Keep the persistent header in sync when the active topic changes
  const activeTopic = topics[activeTopicIndex];
  useEffect(() => {
    setActiveFactIndex(initialFactIndexFor?.(activeTopic?.id ?? '') ?? 0);
    // Fallback until the active TopicRow reports its modularized deck length
    setActiveFactTotal(0);
    setActiveSourceUrl(activeTopic?.cards[0]?.sourceUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTopicIndex]);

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
          factTotal={activeFactTotal || activeTopic.cards.length}
          onWikiClick={handleHeaderWiki}
        />
      )}

      <div
        ref={verticalContainerRef}
        className="flex-1 min-h-0 overflow-y-scroll snap-y snap-mandatory scroll-smooth no-scrollbar select-none bg-[#FBFBFB]"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
      {topics.map((topic, idx) => {
        // DOM recycling: keep +/- 2 topic rows fully active
        const isNearViewport = Math.abs(idx - activeTopicIndex) <= 2;
        const isLastTopic = idx === topics.length - 1;

        if (!isNearViewport) {
          return (
            <div
              key={topic.id}
              className="w-full h-full snap-start bg-[#FBFBFB] flex items-center justify-center text-xs font-mono text-neutral-300"
            >
              Topic #{idx + 1}: {topic.displayName}
            </div>
          );
        }

        return (
          <TopicRow
            key={topic.id}
            topic={topic}
            topicIndex={idx}
            isActiveTopic={idx === activeTopicIndex}
            onScrollNextTopic={() => scrollToTopic(idx + 1)}
            onLoadMoreFacts={onLoadMoreFactsForTopic}
            isLoadingMoreFacts={Boolean(loadingFactTopicIds?.has(topic.id))}
            isLoadingNextTopic={isLastTopic && (isLoadingMoreTopics || isWaitingForNextTopic)}
            nextTopic={topics[idx + 1]}
            initialFactIndex={initialFactIndexFor?.(topic.id)}
            onActiveFactIndexChange={(topicId, index, total, sourceUrl) => {
              if (topicId === activeTopic?.id) {
                setActiveFactIndex(index);
                setActiveFactTotal(total);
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
