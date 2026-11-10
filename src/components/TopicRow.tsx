import React, { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import { TopicDirectoryItem, FeedCard } from '../types';
import { NarrativeHookCard } from './cards/NarrativeHookCard';
import { StatementTwistCard } from './cards/StatementTwistCard';
import { SummaryCard } from './cards/SummaryCard';
import { TopicCardFooter } from './TopicCardFooter';
import { telemetryQueue } from '../services/telemetryService';
import { sendMetricEvent } from '../services/feedService';
import { modularizeTopicCards } from '../utils/sentenceChunk';

interface TopicRowProps {
  topic: TopicDirectoryItem;
  topicIndex: number;
  isActiveTopic: boolean;
  onScrollNextTopic: () => void;
  onLoadMoreFacts?: (topicId: string) => void;
  isLoadingMoreFacts?: boolean;
  isLoadingNextTopic?: boolean;
  /** Next topic in the feed — teaser on the summary card (v2 §4.2) */
  nextTopic?: TopicDirectoryItem;
  /** Resume at a saved slide index (v2 §4.2 state persistence) */
  initialFactIndex?: number;
  /** Reports horizontal progress for the persistent header + state manager */
  onActiveFactIndexChange?: (topicId: string, index: number, total: number, sourceUrl?: string) => void;
}

export const TopicRow: React.FC<TopicRowProps> = ({
  topic,
  isActiveTopic,
  onScrollNextTopic,
  onLoadMoreFacts,
  isLoadingMoreFacts = false,
  isLoadingNextTopic = false,
  nextTopic,
  initialFactIndex,
  onActiveFactIndexChange,
}) => {
  const horizontalContainerRef = useRef<HTMLDivElement>(null);
  const [activeFactIndex, setActiveFactIndex] = useState(0);
  const cardStartTimestampRef = useRef<number>(Date.now());
  const activeFactIndexRef = useRef(0);
  const hasSwipedRef = useRef(false);
  const didInitialResumeRef = useRef(false);
  // Keep the latest reporting callback in a ref so effect deps never churn on
  // callback identity (FeedContainer passes an inline arrow each render).
  const onActiveFactIndexChangeRef = useRef(onActiveFactIndexChange);
  useEffect(() => {
    onActiveFactIndexChangeRef.current = onActiveFactIndexChange;
  }, [onActiveFactIndexChange]);

  // Set 2 § 1.1 & § 1.2: Enforce Micro-Content Modularization (160–220 chars).
  // Deck is capped at 20 cards (hook + facts + summary) — overflow facts are
  // dropped from the tail so the deck stays scannable.
  const factCards = useMemo(() => modularizeTopicCards(topic.cards).slice(0, 19), [topic.cards]);

  // Key Takeaway / Summary Card (v2 §2.1): injected as the final card (N+1)
  // of every topic deck. Seed topics may lack takeaways; SummaryCard renders
  // a fallback in that case, so the recap is never omitted.
  const summaryCard = useMemo<FeedCard | null>(() => {
    const base = factCards[factCards.length - 1];
    return {
      ...(base ?? {
        id: `${topic.id}::summary`,
        topicId: topic.id,
        topicSlug: topic.slug,
        topicDisplayName: topic.displayName,
        cardType: 'statement' as const,
        title: topic.displayName,
        focusTag: 'KEY TAKEAWAYS',
        extractText: '',
        sourceUrl: '',
        citationsCount: 0,
        historicalRevisions: 0,
        globalDailyReaders: 0,
        wikipediaClicks: 0,
        citationClicks: 0,
        dwellTimeSeconds: 0,
        attentionVelocity: 0,
        articleWordCount: 0,
        internalLinksDegree: 0,
      }),
      id: `${topic.id}::summary`,
      cardType: 'summary' as const,
      title: `${topic.displayName} — Key Takeaways`,
      focusTag: 'KEY TAKEAWAYS',
      extractText: '',
      boldEmphasisPhrase: undefined,
      // The summary card renders its own category gradient — strip media
      mediaUrl: undefined,
      mediaType: 'text_dominant' as const,
      mediaTier: undefined,
      mediaSource: undefined,
      videoUrl: undefined,
      videoThumbnailUrl: undefined,
      youtubeVideoId: undefined,
      mediaAttribution: undefined,
      mediaCaption: undefined,
    };
  }, [topic, factCards]);

  // Full deck: hook + facts + summary (N+1)
  const cards = useMemo(
    () => (summaryCard ? [...factCards, summaryCard] : factCards),
    [factCards, summaryCard]
  );

  // Identity of a card's media payload, used to keep fact cards from repeating
  // media already shown by the topic card or an earlier fact card.
  const getMediaKey = (c: FeedCard) =>
    c.videoUrl || (c.youtubeVideoId ? `yt:${c.youtubeVideoId}` : '') || c.mediaUrl || '';

  useEffect(() => {
    activeFactIndexRef.current = activeFactIndex;
  }, [activeFactIndex]);

  // Resume at the saved slide index (v2 §4.2): instant jump, no smooth animation
  useEffect(() => {
    if (didInitialResumeRef.current) return;
    didInitialResumeRef.current = true;
    if (!initialFactIndex || initialFactIndex <= 0) return;
    const container = horizontalContainerRef.current;
    if (!container) return;
    const bounded = Math.max(0, Math.min(initialFactIndex, cards.length - 1));
    if (bounded > 0) {
      container.scrollTo({ left: bounded * container.clientWidth, behavior: 'auto' });
      setActiveFactIndex(bounded);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Track vertical card impression in the recommendation metrics store
  useEffect(() => {
    if (isActiveTopic && cards[0]) {
      sendMetricEvent(cards[0].id, 'impression');
    }
  }, [isActiveTopic, cards]);

  // Report horizontal progress to the persistent header + state manager (v2 §4.2)
  useEffect(() => {
    const current = cards[activeFactIndex];
    onActiveFactIndexChangeRef.current?.(topic.id, activeFactIndex, cards.length, current?.sourceUrl);
  }, [activeFactIndex, cards, topic.id]);

  // Re-report when this row becomes the active topic (header accuracy)
  useEffect(() => {
    if (!isActiveTopic) return;
    const current = cards[activeFactIndexRef.current];
    onActiveFactIndexChangeRef.current?.(topic.id, activeFactIndexRef.current, cards.length, current?.sourceUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActiveTopic]);

  // Handle Dwell Time when switching horizontal facts
  const recordDwell = useCallback(() => {
    const elapsedSeconds = (Date.now() - cardStartTimestampRef.current) / 1000;
    const currentCard = cards[activeFactIndexRef.current];
    if (currentCard && elapsedSeconds > 0.5) {
      telemetryQueue.recordDwellTime(currentCard.id, elapsedSeconds);
    }
    cardStartTimestampRef.current = Date.now();
  }, [cards]);

  // Smooth horizontal scroll to card
  const scrollToCard = useCallback(
    (index: number) => {
      if (!horizontalContainerRef.current) return;
      const bounded = Math.max(0, Math.min(index, cards.length - 1));
      const targetElement = horizontalContainerRef.current.children[bounded] as HTMLElement;
      if (targetElement) {
        targetElement.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'start' });
      }
    },
    [cards.length]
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

        if (newIndex !== activeFactIndexRef.current && newIndex >= 0 && newIndex < cards.length) {
          recordDwell();
          setActiveFactIndex(newIndex);
          const activeCard = cards[newIndex];
          if (activeCard) {
            telemetryQueue.recordImpression(activeCard.id);
          }

          // If user swiped into fact cards (index > 0), record swipe event in recommendation engine
          if (newIndex > 0 && !hasSwipedRef.current && cards[0]) {
            hasSwipedRef.current = true;
            sendMetricEvent(cards[0].id, 'swipe');
          }

          // If within 2 cards of the right edge, proactively request more facts
          if (newIndex >= Math.max(0, cards.length - 2) && onLoadMoreFacts) {
            onLoadMoreFacts(topic.id);
          }
        }
      }, 50);
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
      clearTimeout(timeoutId);
    };
  }, [cards, onLoadMoreFacts, recordDwell, topic.id]);

  // Proactively fetch additional facts when topic becomes active if it has fewer than 5 facts
  useEffect(() => {
    if (isActiveTopic && onLoadMoreFacts && factCards.length < 5) {
      onLoadMoreFacts(topic.id);
    }
  }, [isActiveTopic, onLoadMoreFacts, topic.id, factCards.length]);

  const activeCard = cards[activeFactIndex] ?? cards[0];

  const handleFooterNextFact = () => {
    if (!hasSwipedRef.current && cards[0]) {
      hasSwipedRef.current = true;
      sendMetricEvent(cards[0].id, 'swipe');
    }
    const nextIdx = activeFactIndex + 1;
    scrollToCard(nextIdx);
    if (nextIdx >= cards.length - 2 && onLoadMoreFacts) {
      onLoadMoreFacts(topic.id);
    }
  };

  return (
    <section className="relative w-full h-full max-h-full snap-start shrink-0 overflow-hidden bg-[#FBFBFB] flex flex-col justify-between">
      {/* Horizontal Snap Scroll Carousel */}
      <div
        ref={horizontalContainerRef}
        className="flex-1 min-h-0 w-full flex overflow-x-scroll snap-x snap-mandatory scroll-smooth no-scrollbar select-none"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        {cards.map((card, idx) => {
          const isNarrativeHook = idx === 0 && card.cardType === 'narrative';
          const isSummary = card.cardType === 'summary';

          const prevCard = idx > 0 ? cards[idx - 1] : null;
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
                  isActive={isActiveTopic && activeFactIndex === 0}
                />
              ) : isSummary ? (
                <SummaryCard
                  card={card}
                  topic={topic}
                  isActive={isActiveTopic && activeFactIndex === idx}
                  onScrollNextTopic={onScrollNextTopic}
                  nextTopic={nextTopic}
                />
              ) : (
                <StatementTwistCard
                  card={card}
                  topic={topic}
                  isActive={isActiveTopic && activeFactIndex === idx}
                  suppressMedia={suppressMedia}
                />
              )}
            </div>
          );
        })}

        {/* Loading slide displayed when extra facts are being fetched for this topic */}
        {isLoadingMoreFacts && (
          <div
            className="w-full min-w-full h-full snap-center shrink-0 flex flex-col items-center justify-center p-6 md:p-12 bg-[#FBFBFB] select-none text-center relative overflow-hidden"
            role="status"
            aria-live="polite"
          >
            <div className="relative z-10 flex flex-col items-center max-w-xs">
              <div className="relative w-12 h-12 mb-4 flex items-center justify-center">
                <div className="absolute inset-0 rounded-full border-2 border-dashed border-neutral-300 animate-[spin_4s_linear_infinite]" />
                <div className="w-2.5 h-2.5 rounded-full bg-neutral-900 animate-pulse" />
              </div>
              <span className="text-[10px] font-mono uppercase tracking-[0.25em] text-neutral-400 mb-1">
                Deepening Chronicle
              </span>
              <p className="text-sm font-serif text-neutral-800 font-medium">
                Unfolding deeper archival evidence…
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Set 1 § 3: Unified Bottom Bar with Zero-Shift Navigation (Option 2) */}
      <div className="shrink-0 w-full z-30">
        <TopicCardFooter
          currentIndex={activeFactIndex}
          totalCards={cards.length}
          onPrevFact={() => scrollToCard(activeFactIndex - 1)}
          onNextFact={activeFactIndex < cards.length - 1 ? handleFooterNextFact : undefined}
          onScrollNextTopic={onScrollNextTopic}
          onSelectCardIndex={(idx) => scrollToCard(idx)}
          isLoadingNextTopic={isLoadingNextTopic}
        />
      </div>
    </section>
  );
};
