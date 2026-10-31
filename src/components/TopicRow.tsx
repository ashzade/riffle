import React, { useRef, useState, useEffect, useCallback } from 'react';
import { TopicDirectoryItem, FeedCard } from '../types';
import { NarrativeHookCard } from './cards/NarrativeHookCard';
import { StatementTwistCard } from './cards/StatementTwistCard';
import { telemetryQueue } from '../services/telemetryService';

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

  const cards = topic.cards;
  const factCards = cards.filter((c) => c.cardType === 'statement');
  const totalFacts = factCards.length;

  useEffect(() => {
    activeFactIndexRef.current = activeFactIndex;
  }, [activeFactIndex]);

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

          // If within 1 card of the right edge, request more facts
          if (newIndex >= cards.length - 1 && onLoadMoreFacts) {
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

  const handleOpenWiki = (card: FeedCard) => {
    telemetryQueue.recordWikiClick(card.id);
    window.open(card.sourceUrl, '_blank', 'noopener,noreferrer');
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

          return (
            <div
              key={card.id}
              className="w-full min-w-full h-[100dvh] max-h-[100dvh] snap-center shrink-0 flex flex-col"
            >
              {isNarrativeHook ? (
                <NarrativeHookCard
                  card={card}
                  isSaved={isSaved}
                  onSaveToggle={onSaveToggle}
                  onOpenDeepDive={onOpenDeepDive}
                  onScrollNextTopic={onScrollNextTopic}
                  onSwipeNextFact={() => scrollToCard(1)}
                  factCount={totalFacts}
                  onOpenWiki={handleOpenWiki}
                  onOpenMenu={onOpenMenu}
                  onOpenSearch={onOpenSearch}
                />
              ) : (
                <StatementTwistCard
                  card={card}
                  isSaved={isSaved}
                  factIndex={idx}
                  totalFacts={totalFacts}
                  onSaveToggle={onSaveToggle}
                  onScrollNextTopic={onScrollNextTopic}
                  onPrevFact={() => scrollToCard(idx - 1)}
                  onNextFact={() => scrollToCard(idx + 1)}
                  onOpenWiki={handleOpenWiki}
                  onOpenMenu={onOpenMenu}
                  onOpenDeepDive={onOpenDeepDive}
                />
              )}
            </div>
          );
        })}
      </div>

      {/* Horizontal Spatial Page Indicator (Dots / Progress at bottom center) */}
      {cards.length > 1 && (
        <div
          className="absolute bottom-3 left-1/2 -translate-x-1/2 z-30 pointer-events-none flex items-center gap-1.5 px-3 py-1 bg-white/80 backdrop-blur-xs rounded-full border border-neutral-200/60 shadow-2xs"
          aria-hidden="true"
        >
          {cards.map((_, i) => (
            <span
              key={i}
              className={`block rounded-full transition-all duration-300 ${
                i === activeFactIndex
                  ? 'w-4 h-1.5 bg-neutral-900'
                  : 'w-1.5 h-1.5 bg-neutral-300'
              }`}
            />
          ))}
        </div>
      )}
    </section>
  );
};
