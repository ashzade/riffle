import React, { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import { ExternalLink } from 'lucide-react';
import { TopicDirectoryItem, FeedCard } from '../types';
import { NarrativeHookCard } from './cards/NarrativeHookCard';
import { StatementTwistCard } from './cards/StatementTwistCard';
import { TopicCardFooter } from './TopicCardFooter';
import { getProxiedImageUrl } from '../utils/imageProxy';
import { telemetryQueue } from '../services/telemetryService';
import { sendMetricEvent } from '../services/feedService';

interface TopicRowProps {
  topic: TopicDirectoryItem;
  topicIndex: number;
  isActiveTopic: boolean;
  onScrollNextTopic: () => void;
  onLoadMoreFacts?: (topicId: string) => void;
  isLoadingMoreFacts?: boolean;
  isLoadingNextTopic?: boolean;
}

export const TopicRow: React.FC<TopicRowProps> = ({
  topic,
  isActiveTopic,
  onScrollNextTopic,
  onLoadMoreFacts,
  isLoadingMoreFacts = false,
  isLoadingNextTopic = false,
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

  // The fixed header/footer live outside the horizontal scroller, so they must
  // track the active card via state rather than being part of each card.
  const activeCard = cards[activeFactIndex] ?? cards[0];

  // Section-level background imagery: lifted out of the cards so the same
  // backdrop also covers the fixed header and footer for a seamless, immersive
  // frame. It follows the active card and crossfades when swiping.
  const activeBg = useMemo((): { url: string; raw: string } | null => {
    if (!activeCard) return null;
    // Resolve the backdrop with the SAME precedence as the media viewer
    // (videoThumbnailUrl || mediaUrl) so it always matches the image the card
    // actually displays — a video card's backdrop is its thumbnail, not a
    // separate related image. `raw` is kept so a failed proxy request can
    // retry with the direct URL (mirrors the viewer's own fallback).
    const resolve = (raw?: string) => {
      if (!raw) return null;
      const url = getProxiedImageUrl(raw);
      return url ? { url, raw } : null;
    };
    const own = resolve(activeCard.videoThumbnailUrl || activeCard.mediaUrl);
    // Narrative hooks only get the blurred wash for text-dominant pacing cards
    // (mirrors the old per-card behavior) — a visual narrative shows its media
    // in the card itself, so the section stays backdrop-less for it.
    if (own && !(activeCard.cardType === 'narrative' && activeCard.mediaType !== 'text_dominant')) {
      return own;
    }
    // Fallback: this card has no image of its own (text-only fact, dead media,
    // …) — borrow the most recent earlier card's image so the section never
    // goes blank. Scanning backwards keeps the backdrop stable while swiping
    // through consecutive text-only cards.
    for (let i = activeFactIndex - 1; i >= 0; i--) {
      const borrowed = resolve(cards[i]?.videoThumbnailUrl || cards[i]?.mediaUrl);
      if (borrowed) return borrowed;
    }
    return null;
  }, [activeCard, activeFactIndex, cards]);

  const activeBgKind: 'wash' | 'image' = activeCard?.cardType === 'narrative' ? 'wash' : 'image';

  const [bgLayers, setBgLayers] = useState<{ url: string; raw?: string; kind: 'wash' | 'image' }[]>([]);
  useEffect(() => {
    if (!activeBg) {
      setBgLayers([]);
      return;
    }
    setBgLayers((prev) => {
      const top = { url: activeBg.url, raw: activeBg.raw, kind: activeBgKind };
      // Layers paint in DOM order (all absolute, no z-index), so the NEW
      // layer must come LAST to render on top and crossfade over the
      // previous one, which stays visible underneath until the fade
      // completes. The under-layer is the current TOP (last element) — the
      // image actually on screen — and anything older is dropped.
      const under = prev.length > 0 ? prev[prev.length - 1] : null;
      if (!under || under.url === activeBg.url) return [top];
      return [under, top];
    });
  }, [activeBg, activeBgKind]);

  const handleHeaderWiki = () => {
    if (!activeCard) return;
    telemetryQueue.recordWikiClick(activeCard.id);
    window.open(activeCard.sourceUrl, '_blank', 'noopener,noreferrer');
  };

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
    <section className="relative w-full h-[100dvh] max-h-[100dvh] snap-start shrink-0 overflow-hidden bg-[#FBFBFB] flex flex-col">
      {/* Immersive backdrop: spans the whole section (header + carousel +
          footer) so the active card's imagery bleeds into the chrome around it. */}
      {bgLayers.length > 0 && (
        <div className="absolute inset-0 z-0 pointer-events-none overflow-hidden" aria-hidden="true">
          {bgLayers.map((layer, i) => (
            <div
              key={layer.url}
              className={`absolute inset-0 ${i === bgLayers.length - 1 ? 'bg-fade-in' : ''}`}
            >
              {layer.kind === 'wash' ? (
                <div
                  className="absolute inset-0 bg-cover bg-center filter blur-2xl scale-110 opacity-[0.14]"
                  style={{ backgroundImage: `url(${layer.url})` }}
                />
              ) : (
                <>
                  <img
                    src={layer.url}
                    alt=""
                    aria-hidden="true"
                    className="w-full h-full object-cover object-center opacity-25 sm:opacity-30"
                    onError={() =>
                      setBgLayers((prev) =>
                        prev
                          // Proxy failed: retry with the direct URL (same
                          // fallback the media viewer uses) instead of
                          // dropping the layer and exposing stale imagery.
                          .map((l) =>
                            l.url === layer.url && l.raw && l.url !== l.raw
                              ? { ...l, url: l.raw }
                              : l
                          )
                          // Direct URL also failed (or there was no fallback):
                          // drop the layer so the under-layer shows.
                          .filter((l) => !(l.url === layer.url && (!l.raw || l.url === l.raw)))
                      )
                    }
                  />
                  {/* Warm paper wash keeps text legible over the imagery —
                      strongest through the middle, where the statement text
                      sits, so dark type never competes with bright imagery. */}
                  <div className="absolute inset-0 bg-gradient-to-b from-[#FBFBFB]/85 via-[#FBFBFB]/70 to-[#FBFBFB]/88" />
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Fixed Header: topic title + Wikipedia link — stays put while the
          content area scrolls horizontally. The wiki link follows the active card. */}
      <header className="shrink-0 flex items-center justify-between gap-4 px-5 md:px-8 pt-5 md:pt-6 pb-1 z-20 select-none">
        <div
          className="min-w-0 flex-1 truncate text-[11px] tracking-[0.25em] font-mono uppercase text-neutral-400"
          title={topic.displayName}
        >
          {topic.displayName}
        </div>
        <button
          onClick={handleHeaderWiki}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-neutral-200 hover:border-neutral-900 bg-white/90 hover:bg-white text-[11px] font-mono uppercase tracking-wider text-neutral-800 hover:text-neutral-950 transition-colors cursor-pointer shrink-0 shadow-xs active:scale-95"
          title="Read full article on Wikipedia"
          aria-label="Read full article on Wikipedia"
        >
          <span>Wikipedia</span>
          <ExternalLink className="w-3.5 h-3.5" />
        </button>
      </header>

      {/* Horizontal Snap Scroll Carousel — the ONLY area that moves on swipe */}
      <div
        ref={horizontalContainerRef}
        className="flex-1 min-h-0 w-full flex overflow-x-scroll snap-x snap-mandatory scroll-smooth no-scrollbar select-none"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        {cards.map((card, idx) => {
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
              className="w-full min-w-full h-full snap-center shrink-0 flex flex-col"
            >
              {isNarrativeHook ? (
                <NarrativeHookCard
                  card={card}
                  isActive={isActiveTopic && activeFactIndex === 0}
                />
              ) : (
                <StatementTwistCard
                  card={card}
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

      {/* Fixed Footer: fact navigation + next topic — stays put while the
          content scrolls; button states derive from the active fact index. */}
      <div className="shrink-0 px-5 md:px-8 z-20">
        <TopicCardFooter
          currentIndex={activeFactIndex}
          totalCards={cards.length}
          onPrevFact={() => scrollToCard(activeFactIndex - 1)}
          onNextFact={activeFactIndex < cards.length - 1 ? handleFooterNextFact : undefined}
          onScrollNextTopic={onScrollNextTopic}
          isLoadingNextTopic={isLoadingNextTopic}
        />
      </div>

      {/* Horizontal Spatial Page Indicator (Interactive Dots at bottom center) */}
      {cards.length > 1 && (
        <div
          className="absolute bottom-[calc(32px_+_2*max(0.75rem,env(safe-area-inset-bottom)))] left-1/2 -translate-x-1/2 z-30 flex items-center gap-1.5 px-3 py-1 bg-white/80 backdrop-blur-xs rounded-full border border-neutral-200/60 shadow-2xs"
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
