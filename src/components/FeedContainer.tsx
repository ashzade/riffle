import React, { useRef, useEffect, useState, useCallback } from 'react';
import { TopicDirectoryItem, FeedCard } from '../types';
import { TopicRow } from './TopicRow';

interface FeedContainerProps {
  topics: TopicDirectoryItem[];
  savedCardIds: Set<string>;
  onSaveToggle: (cardId: string) => void;
  onOpenDeepDive: (card: FeedCard) => void;
  onOpenMenu: () => void;
  onOpenSearch: () => void;
  onLoadMoreTopics: () => void;
  onLoadMoreFactsForTopic?: (topicId: string) => void;
  onActiveTopicChange: (topic: TopicDirectoryItem) => void;
}

export const FeedContainer: React.FC<FeedContainerProps> = ({
  topics,
  savedCardIds,
  onSaveToggle,
  onOpenDeepDive,
  onOpenMenu,
  onOpenSearch,
  onLoadMoreTopics,
  onLoadMoreFactsForTopic,
  onActiveTopicChange,
}) => {
  const verticalContainerRef = useRef<HTMLDivElement>(null);
  const [activeTopicIndex, setActiveTopicIndex] = useState(0);
  const activeTopicIndexRef = useRef(0);

  useEffect(() => {
    activeTopicIndexRef.current = activeTopicIndex;
  }, [activeTopicIndex]);

  // Scroll vertically to specific topic index smoothly
  const scrollToTopic = useCallback((index: number) => {
    if (!verticalContainerRef.current) return;
    const bounded = Math.max(0, Math.min(index, topics.length - 1));
    const targetRow = verticalContainerRef.current.children[bounded] as HTMLElement;
    if (targetRow) {
      targetRow.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [topics.length]);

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

  return (
    <div
      ref={verticalContainerRef}
      className="w-full h-[100dvh] overflow-y-scroll snap-y snap-mandatory scroll-smooth no-scrollbar select-none bg-[#FBFBFB]"
      style={{ WebkitOverflowScrolling: 'touch' }}
    >
      {topics.map((topic, idx) => {
        // DOM recycling: keep +/- 2 topic rows fully active
        const isNearViewport = Math.abs(idx - activeTopicIndex) <= 2;

        if (!isNearViewport) {
          return (
            <div
              key={topic.id}
              className="w-full h-[100dvh] snap-start bg-[#FBFBFB] flex items-center justify-center text-xs font-mono text-neutral-300"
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
            savedCardIds={savedCardIds}
            onSaveToggle={onSaveToggle}
            onOpenDeepDive={onOpenDeepDive}
            onScrollNextTopic={() => scrollToTopic(idx + 1)}
            onOpenMenu={onOpenMenu}
            onOpenSearch={onOpenSearch}
            onLoadMoreFacts={onLoadMoreFactsForTopic}
          />
        );
      })}
    </div>
  );
};
