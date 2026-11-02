import React from 'react';
import { ArrowDown, ArrowRight, Share2, Quote, FileText } from 'lucide-react';
import { FeedCard } from '../../types';
import { SmartScrollMediaViewer } from '../media/SmartScrollMediaViewer';
import { getProxiedImageUrl } from '../../utils/imageProxy';
import { stripCitations, sanitizeHeadlineHook } from '../../utils/textCleaner';

interface NarrativeHookCardProps {
  card: FeedCard;
  isSaved: boolean;
  isActive?: boolean;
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
  isActive = true,
  onSaveToggle,
  onOpenDeepDive,
  onScrollNextTopic,
  onSwipeNextFact,
  onOpenMenu,
}) => {
  const isTextDominant = card.mediaType === 'text_dominant';
  const backgroundWashUrl = card.mediaUrl ? (getProxiedImageUrl(card.mediaUrl) || null) : null;
  const displayHeadline = sanitizeHeadlineHook(card.headlineHook, card.title);
  const displayExtract = stripCitations(card.extractText);

  return (
    <article className="relative w-full h-[100dvh] max-h-[100dvh] bg-[#FBFBFB] flex flex-col justify-between p-5 md:p-8 select-none overflow-hidden border-b border-neutral-200">
      {/* TEXT-DOMINANT PACING CARD: Translucent atmospheric background image wash */}
      {isTextDominant && backgroundWashUrl && (
        <div
          className="absolute inset-0 pointer-events-none opacity-[0.14] overflow-hidden bg-cover bg-center filter blur-2xl scale-110 transition-opacity duration-1000"
          style={{ backgroundImage: `url(${backgroundWashUrl})` }}
        />
      )}

      {/* Main Body Grid */}
      <div className="relative flex-1 flex flex-col justify-start max-w-xl mx-auto w-full z-10 pt-2 pb-2 md:pt-4">
        {/* Category Focus Tag */}
        <div className="flex items-center gap-2 mb-2">
          <span className="text-[11px] tracking-[0.2em] font-mono uppercase text-neutral-400">
            {card.focusTag}
          </span>
          {isTextDominant && (
            <span className="inline-flex items-center gap-1 text-[9px] font-mono tracking-wider uppercase px-2 py-0.5 rounded-full bg-neutral-900/5 text-neutral-600 border border-neutral-200/60">
              <FileText className="w-2.5 h-2.5" />
              <span>Manuscript</span>
            </span>
          )}
        </div>

        {/* 1. TEXT-DOMINANT EDITORIAL PACING CARD (15% rhythm breaker) */}
        {isTextDominant ? (
          <div className="flex-1 flex flex-col justify-center my-auto py-4">
            <Quote className="w-10 h-10 text-neutral-300 mb-2 stroke-1" />
            <h1
              onClick={() => onOpenDeepDive(card)}
              className="text-3xl sm:text-4xl md:text-5xl font-serif font-bold tracking-tight text-neutral-950 leading-[1.12] mb-6 cursor-pointer hover:opacity-90 transition-opacity"
            >
              {displayHeadline}
            </h1>

            <div className="relative pl-4 border-l-2 border-neutral-900/30 my-2">
              <p className="text-base sm:text-lg md:text-xl font-serif italic text-neutral-800 leading-relaxed line-clamp-5">
                "{displayExtract}"
              </p>
            </div>

            <div className="mt-4 flex items-center justify-between text-[11px] font-mono text-neutral-500">
              <span>{card.mediaAttribution || 'Historical Public Record'}</span>
              <span>{card.articleWordCount ? `${card.articleWordCount.toLocaleString()} words recorded` : 'Archival Text'}</span>
            </div>
          </div>
        ) : (
          /* 2. VISUAL CARDS: Headline + Mixed Media (Video / YouTube CC / High-Res Image) + Snippet */
          <>
            <h1
              onClick={() => onOpenDeepDive(card)}
              className="text-3xl md:text-5xl font-medium tracking-tighter text-neutral-950 font-display leading-[1.08] mb-4 text-balance cursor-pointer hover:opacity-90 transition-opacity"
            >
              {displayHeadline}
            </h1>

            {/* Smart Mixed Media Viewer (Video, YouTube CC, or Image) */}
            <div className="mb-4">
              <SmartScrollMediaViewer
                card={card}
                isActive={isActive}
                onOpenDeepDive={onOpenDeepDive}
              />
            </div>

            {/* Context Narrative Snippet */}
            <p className="text-sm md:text-base leading-relaxed text-neutral-700 font-normal mb-3 line-clamp-3 md:line-clamp-4">
              {displayExtract}
            </p>
          </>
        )}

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
