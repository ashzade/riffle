import React, { useRef, useState, useEffect, useCallback } from 'react';
import { TopicDirectoryItem, FeedCard } from '../types';
import { NarrativeHookCard } from './cards/NarrativeHookCard';
import { StatementTwistCard } from './cards/StatementTwistCard';
import { telemetryQueue } from '../services/telemetryService';
import { sendMetricEvent } from '../services/feedService';

interface TopicRowProps {
  topic: TopicDirectoryItem;
  topicIndex: number;
  isActiveTopic: boolean;
  savedCardIds: Set<string>;
  onSaveToggle: (cardId: string) => void;
  onOpenDeepDive: (card: FeedCard) => void;
  onScrollNextTopic: () => void;
  onOpenMenu: () => void;
  onOpenSearch: () => void;
  onLoadMoreFacts?: (topicId: string) => void;
}

export const TopicRow: React.FC<TopicRowProps> = ({
  topic,
  isActiveTopic,
  savedCardIds,
  onSaveToggle,
  onOpenDeepDive,
  onScrollNextTopic,
  onOpenMenu,
  onOpenSearch,
  onLoadMoreFacts,
}) => {
  const horizontalContainerRef = useRef<HTMLDivElement>(null);
  const [activeFactIndex, setActiveFactIndex] = useState(0);
  const cardStartTimestampRef = useRef<number>(Date.now());
  const activeFactIndexRef = useRef(0);
  const hasSwipedRef = useRef(false);

  const cards = topic.cards;
  const factCards = cards.filter((c) => c.cardType === 'statement');
  const totalFacts = factCards.length;

  // Identity of a card's media payload, used to keep fact cards from repeating
  // media already shown by the topic card or an earlier fact card.
  const getMediaKey = (c: FeedCard) =>
    c.videoUrl || (c.youtubeVideoId ? `yt:${c.youtubeVideoId}` : '') || c.mediaUrl || '';

  useEffect(() => {
    activeFactIndexRef.current = activeFactIndex;
  }, [activeFactIndex]);

  // Track vertical card impression in the recommendation metrics store
  useEffect(() => {
    if (isActiveTopic && cards[0]) {
      sendMetricEvent(cards[0].id, 'impression');
    }
  }, [isActiveTopic, cards]);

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
  const scrollToCard = useCallback((index: number) => {
    if (!horizontalContainerRef.current) return;
    const bounded = Math.max(0, Math.min(index, cards.length - 1));
    const targetElement = horizontalContainerRef.current.children[bounded] as HTMLElement;
    if (targetElement) {
      targetElement.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'start' });
    }
  }, [cards.length]);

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
    if (isActiveTopic && onLoadMoreFacts && cards.length < 5) {
      onLoadMoreFacts(topic.id);
    }
  }, [isActiveTopic, onLoadMoreFacts, topic.id, cards.length]);

  const handleOpenWiki = (card: FeedCard) => {
    telemetryQueue.recordWikiClick(card.id);
    window.open(card.sourceUrl, '_blank', 'noopener,noreferrer');
  };

  const handleSwipeToNextFact = () => {
    if (!hasSwipedRef.current && cards[0]) {
      hasSwipedRef.current = true;
      sendMetricEvent(cards[0].id, 'swipe');
    }
    const targetIdx = 1;
    scrollToCard(targetIdx);
    if (cards.length <= 3 && onLoadMoreFacts) {
      onLoadMoreFacts(topic.id);
    }
  };

  return (
    <section className="relative w-full h-[100dvh] max-h-[100dvh] snap-start shrink-0 overflow-hidden bg-[#FBFBFB]">
      {/* Horizontal Snap Scroll Carousel */}
      <div
        ref={horizontalContainerRef}
        className="w-full h-full flex overflow-x-scroll snap-x snap-mandatory scroll-smooth no-scrollbar select-none"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        {cards.map((card, idx) => {
          const isSaved = savedCardIds.has(card.id);
          const isNarrativeHook = idx === 0;

          // Mixed-media dedupe (docs/mixed-media.md §3.4): each fact card now
          // carries its OWN distinct media, so only the immediately preceding
          // card is compared. (The old check compared against ALL earlier cards,
          // which flagged every fact card as a duplicate of card 0 and forced
          // the row into text-only mode.)
          const prevCard = idx > 0 ? cards[idx - 1] : null;
          const prevMediaKey = prevCard ? getMediaKey(prevCard) : null;
          const suppressMedia =
            Boolean(prevMediaKey) &&
            getMediaKey(card) === prevMediaKey &&
            (prevCard?.cardType === 'narrative' || prevCard?.cardType === 'statement');

          return (
            <div
              key={card.id}
              className="w-full min-w-full h-[100dvh] max-h-[100dvh] snap-center shrink-0 flex flex-col"
            >
              {isNarrativeHook ? (
                <NarrativeHookCard
                  card={card}
                  isSaved={isSaved}
                  isActive={isActiveTopic && activeFactIndex === 0}
                  onSaveToggle={onSaveToggle}
                  onOpenDeepDive={onOpenDeepDive}
                  onScrollNextTopic={onScrollNextTopic}
                  onSwipeNextFact={handleSwipeToNextFact}
                  onOpenWiki={handleOpenWiki}
                  onOpenMenu={onOpenMenu}
                  onOpenSearch={onOpenSearch}
                />
              ) : (
                <StatementTwistCard
                  card={card}
                  isSaved={isSaved}
                  isActive={isActiveTopic && activeFactIndex === idx}
                  suppressMedia={suppressMedia}
                  factIndex={idx}
                  onBackToOverview={() => scrollToCard(0)}
                  onSaveToggle={onSaveToggle}
                  onScrollNextTopic={onScrollNextTopic}
                  onPrevFact={() => scrollToCard(idx - 1)}
                  onNextFact={idx < cards.length - 1 ? () => {
                    const nextIdx = idx + 1;
                    scrollToCard(nextIdx);
                    if (nextIdx >= cards.length - 2 && onLoadMoreFacts) {
                      onLoadMoreFacts(topic.id);
                    }
                  } : undefined}
                  onOpenWiki={handleOpenWiki}
                  onOpenMenu={onOpenMenu}
                  onOpenDeepDive={onOpenDeepDive}
                />
              )}
            </div>
          );
        })}
      </div>

      {/* Horizontal Spatial Page Indicator (Interactive Dots at bottom center) */}
      {cards.length > 1 && (
        <div
          className="absolute bottom-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-1.5 px-3 py-1 bg-white/80 backdrop-blur-xs rounded-full border border-neutral-200/60 shadow-2xs"
          role="tablist"
          aria-label="Topic cards navigation"
        >
          {cards.map((_, i) => (
            <button
              key={i}
              onClick={() => scrollToCard(i)}
              aria-label={i === 0 ? "Return to Topic Overview" : "Go to Fact"}
              className={`block rounded-full transition-all duration-300 cursor-pointer ${
                i === activeFactIndex
                  ? 'w-4 h-1.5 bg-neutral-900'
                  : 'w-1.5 h-1.5 bg-neutral-300 hover:bg-neutral-500'
              }`}
            />
          ))}
        </div>
      )}
    </section>
  );
};
