import React, { useState, useEffect } from 'react';
import { ArrowDown, ArrowRight, Share2, Bookmark, Image as ImageIcon } from 'lucide-react';
import { FeedCard } from '../../types';
import { getProxiedImageUrl } from '../../utils/imageProxy';

interface NarrativeHookCardProps {
  card: FeedCard;
  isSaved: boolean;
  onSaveToggle: (cardId: string) => void;
  onOpenDeepDive: (card: FeedCard) => void;
  onScrollNextTopic: () => void;
  onSwipeNextFact?: () => void;
  onOpenWiki?: (card: FeedCard) => void;
  onOpenMenu: () => void;
  onOpenSearch?: () => void;
}

export const NarrativeHookCard: React.FC<NarrativeHookCardProps> = ({
  card,
  isSaved,
  onSaveToggle,
  onOpenDeepDive,
  onScrollNextTopic,
  onSwipeNextFact,
  onOpenMenu,
}) => {
  const [imageError, setImageError] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [currentSrc, setCurrentSrc] = useState(() => getProxiedImageUrl(card.mediaUrl));

  useEffect(() => {
    setImageError(false);
    setImageLoaded(false);
    setCurrentSrc(getProxiedImageUrl(card.mediaUrl));
  }, [card.id, card.mediaUrl]);

  const handleImageError = () => {
    // If proxied URL failed, attempt raw URL directly before failing
    if (card.mediaUrl && currentSrc !== card.mediaUrl) {
      setCurrentSrc(card.mediaUrl);
    } else {
      setImageError(true);
    }
  };

  return (
    <article className="relative w-full h-[100dvh] max-h-[100dvh] bg-[#FBFBFB] flex flex-col justify-between p-5 md:p-8 select-none overflow-hidden border-b border-neutral-200">
      {/* Top Bar (Minimalist Hamburger & Bookmark Save) */}
      <header className="flex items-center justify-between z-20 shrink-0 pt-1">
        <button
          onClick={onOpenMenu}
          className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-neutral-100 transition-colors text-neutral-900 cursor-pointer"
          aria-label="Open Directory & Topics"
        >
          <div className="w-5 flex flex-col gap-1.5">
            <span className="block h-[1.5px] w-full bg-neutral-900 rounded-full"></span>
            <span className="block h-[1.5px] w-3/4 bg-neutral-900 rounded-full"></span>
          </div>
        </button>

        <button
          onClick={() => onSaveToggle(card.id)}
          className={`w-9 h-9 flex items-center justify-center rounded-full border transition-colors cursor-pointer ${
            isSaved
              ? 'border-neutral-900 bg-neutral-900 text-white'
              : 'border-neutral-200 text-neutral-600 hover:border-neutral-900'
          }`}
          title="Save to bookmarks"
          aria-label="Save card"
        >
          <Bookmark className="w-4 h-4" />
        </button>
      </header>

      {/* Main Body Grid */}
      <div className="relative flex-1 flex flex-col justify-center my-auto max-w-xl mx-auto w-full z-10 py-2">
        {/* Category Focus Tag (Clean, unboxed) */}
        <div className="text-[11px] tracking-[0.2em] font-mono uppercase text-neutral-400 mb-2">
          {card.focusTag}
        </div>

        {/* Big Tight Headline (NASA Mars Card 1 style) */}
        <h1
          onClick={() => onOpenDeepDive(card)}
          className="text-3xl md:text-5xl font-medium tracking-tighter text-neutral-950 font-display leading-[1.08] mb-4 text-balance cursor-pointer hover:opacity-90 transition-opacity"
        >
          {card.headlineHook || card.title}
        </h1>

        {/* Framed Immersive Media Container */}
        {card.mediaUrl && (
          <div
            onClick={() => onOpenDeepDive(card)}
            className="relative w-full rounded-2xl overflow-hidden border border-neutral-200/80 bg-neutral-100 shadow-xs mb-4 aspect-[16/10] max-h-[36dvh] cursor-pointer"
          >
            {!imageLoaded && !imageError && (
              <div className="absolute inset-0 bg-neutral-200/60 animate-pulse flex items-center justify-center">
                <span className="text-[10px] font-mono uppercase tracking-widest text-neutral-400">Loading Archive...</span>
              </div>
            )}
            {!imageError ? (
              <img
                key={currentSrc}
                src={currentSrc}
                alt={card.title}
                loading="eager"
                decoding="async"
                onLoad={() => setImageLoaded(true)}
                onError={handleImageError}
                className={`w-full h-full object-cover transition-all duration-700 hover:scale-105 ${
                  imageLoaded ? 'opacity-100' : 'opacity-0'
                }`}
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center bg-stone-100 text-stone-400 p-6 text-center">
                <ImageIcon className="w-8 h-8 mb-2 stroke-1 text-stone-300" />
                <span className="text-xs font-mono uppercase tracking-wider">{card.title}</span>
              </div>
            )}
            {card.mediaAttribution && (
              <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/70 via-black/30 to-transparent p-3 pt-6 text-[10px] text-white/90 font-mono tracking-tight flex items-center justify-between">
                <span className="truncate max-w-[80%]">{card.mediaAttribution}</span>
                <span className="shrink-0 text-white/60">CC-BY</span>
              </div>
            )}
          </div>
        )}

        {/* Context Narrative Snippet */}
        <p className="text-sm md:text-base leading-relaxed text-neutral-700 font-normal mb-3 line-clamp-3 md:line-clamp-4">
          {card.extractText}
        </p>

        {/* Horizontal Fact Exploration Cue */}
        {onSwipeNextFact && (
          <div className="flex justify-end pt-2">
            <button
              onClick={onSwipeNextFact}
              className="inline-flex items-center gap-1.5 text-neutral-900 font-medium hover:underline underline-offset-4 cursor-pointer text-xs font-mono"
            >
              <span>Swipe for Facts</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Bottom Row (Vertical navigation hint to next topic & share) */}
      <footer className="flex items-center justify-between shrink-0 pt-2 border-t border-neutral-100 z-20">
        <button
          onClick={onScrollNextTopic}
          className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full border border-neutral-200 text-neutral-700 text-[11px] font-mono uppercase tracking-wider hover:border-neutral-900 transition-colors cursor-pointer"
          title="Scroll down to next topic"
        >
          <span>Next Topic</span>
          <ArrowDown className="w-3 h-3 animate-soft-bounce" />
        </button>

        <div className="flex items-center gap-3">
          <button
            onClick={() => {
              if (navigator.share) {
                navigator.share({ title: card.title, url: card.sourceUrl });
              } else {
                navigator.clipboard.writeText(card.sourceUrl);
              }
            }}
            className="text-xs font-mono text-neutral-400 hover:text-neutral-900 transition-colors flex items-center gap-1 cursor-pointer"
            title="Share source"
          >
            <Share2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Share</span>
          </button>
        </div>
      </footer>
    </article>
  );
};
