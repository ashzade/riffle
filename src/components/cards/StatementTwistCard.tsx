import React, { useState, useEffect } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, Bookmark, ExternalLink } from 'lucide-react';
import { FeedCard } from '../../types';
import { getProxiedImageUrl } from '../../utils/imageProxy';

interface StatementTwistCardProps {
  card: FeedCard;
  isSaved: boolean;
  factIndex?: number;
  topicMediaUrl?: string;
  onBackToOverview: () => void;
  onSaveToggle: (cardId: string) => void;
  onScrollNextTopic: () => void;
  onPrevFact?: () => void;
  onNextFact?: () => void;
  onOpenWiki: (card: FeedCard) => void;
  onOpenMenu: () => void;
  onOpenDeepDive: (card: FeedCard) => void;
}

export const StatementTwistCard: React.FC<StatementTwistCardProps> = ({
  card,
  isSaved,
  factIndex = 1,
  topicMediaUrl,
  onBackToOverview,
  onSaveToggle,
  onScrollNextTopic,
  onPrevFact,
  onNextFact,
  onOpenWiki,
  onOpenMenu,
  onOpenDeepDive,
}) => {
  const bgImageUrl = card.mediaUrl || topicMediaUrl;
  const [currentBgSrc, setCurrentBgSrc] = useState(() => getProxiedImageUrl(bgImageUrl));

  useEffect(() => {
    setCurrentBgSrc(getProxiedImageUrl(bgImageUrl));
  }, [card.id, bgImageUrl]);

  // Split text around boldEmphasisPhrase if present, otherwise format naturally
  const renderStatementText = () => {
    if (!card.boldEmphasisPhrase) {
      return <span>{card.extractText}</span>;
    }

    const idx = card.extractText.indexOf(card.boldEmphasisPhrase);
    if (idx === -1) {
      return (
        <span>
          {card.extractText}{' '}
          <strong className="font-bold text-neutral-950 font-display">
            {card.boldEmphasisPhrase}
          </strong>
        </span>
      );
    }

    const before = card.extractText.substring(0, idx);
    const bold = card.boldEmphasisPhrase;
    const after = card.extractText.substring(idx + bold.length);

    return (
      <span>
        {before}
        <strong className="font-bold text-neutral-950 font-display">
          {bold}
        </strong>
        {after}
      </span>
    );
  };

  return (
    <article className="relative w-full h-[100dvh] max-h-[100dvh] bg-[#FBFBFB] flex flex-col justify-between p-6 md:p-12 select-none overflow-hidden border-b border-neutral-200">
      {/* Background Archival Imagery with Low Transparency & Color Overlay for Text Legibility */}
      {bgImageUrl && (
        <div className="absolute inset-0 overflow-hidden pointer-events-none z-0">
          <img
            key={currentBgSrc}
            src={currentBgSrc}
            alt=""
            aria-hidden="true"
            className="w-full h-full object-cover object-center opacity-15 sm:opacity-20 scale-105 filter blur-[0.5px] transition-transform duration-1000 ease-out"
            onError={() => {
              if (bgImageUrl && currentBgSrc !== bgImageUrl) {
                setCurrentBgSrc(bgImageUrl);
              }
            }}
          />
          {/* Subtle Warm Paper Color Overlay ensuring 100% typography contrast & readability */}
          <div className="absolute inset-0 bg-gradient-to-b from-[#FBFBFB]/92 via-[#FBFBFB]/82 to-[#FBFBFB]/95 backdrop-blur-[1px]" />
        </div>
      )}
      {/* Top Bar (Direct Back-to-Overview and Bookmark Save) */}
      <header className="flex items-center justify-between z-20 shrink-0">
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

        <div className="flex items-center gap-2">
          {/* Direct method to go straight back to the topic overview */}
          <button
            onClick={onBackToOverview}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-neutral-200 hover:border-neutral-900 bg-white hover:bg-neutral-50 text-[11px] font-mono uppercase tracking-wider text-neutral-800 transition-colors cursor-pointer"
            title="Return to Topic Overview"
            aria-label="Return to Topic Overview"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Overview</span>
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
        </div>
      </header>

      {/* Middle/Lower Half: Massive Statement Typography (Card 4 Style) */}
      <div className="relative max-w-2xl mx-auto w-full my-auto z-10 py-6">
        {/* Subtle Category Kicker (Clean, without fact count) */}
        <div className="text-[11px] tracking-[0.25em] font-mono uppercase text-neutral-400 mb-4">
          {card.focusTag}
        </div>

        {/* Huge Statement Type (Light, Airy, High Impact) */}
        <div
          onClick={() => onOpenDeepDive(card)}
          className="text-2xl sm:text-3xl md:text-4xl lg:text-[42px] font-light text-neutral-900 font-display leading-[1.28] tracking-tight cursor-pointer hover:opacity-95 transition-opacity mb-8"
        >
          {renderStatementText()}
        </div>

        {/* Horizontal Navigation Links */}
        <div className="flex items-center gap-3.5 text-xs font-mono text-neutral-500 flex-wrap">
          <button
            onClick={onBackToOverview}
            className="inline-flex items-center gap-1.5 text-neutral-900 font-medium hover:underline underline-offset-4 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Topic Overview</span>
          </button>

          {onPrevFact && factIndex > 1 && (
            <>
              <span className="text-neutral-300" aria-hidden="true">·</span>
              <button
                onClick={onPrevFact}
                className="inline-flex items-center gap-1 hover:text-neutral-950 transition-colors cursor-pointer"
              >
                <span>Previous Fact</span>
              </button>
            </>
          )}

          {onNextFact && (
            <>
              <span className="text-neutral-300" aria-hidden="true">·</span>
              <button
                onClick={onNextFact}
                className="inline-flex items-center gap-1.5 text-neutral-950 font-medium hover:underline underline-offset-4 transition-colors cursor-pointer"
              >
                <span>Next Fact</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Bottom Bar: Vertical topic skip & telemetry */}
      <footer className="flex items-center justify-between shrink-0 pt-4 border-t border-neutral-100 z-20">
        <button
          onClick={onScrollNextTopic}
          className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full border border-neutral-200 text-neutral-700 text-[11px] font-mono uppercase tracking-wider hover:border-neutral-900 transition-colors cursor-pointer"
          title="Jump down to next topic"
        >
          <span>Next Topic</span>
          <ArrowDown className="w-3 h-3 animate-soft-bounce" />
        </button>

        <div className="flex items-center gap-4 text-xs font-mono text-neutral-400">
          <button
            onClick={() => onOpenWiki(card)}
            className="hover:text-neutral-900 inline-flex items-center gap-1 cursor-pointer transition-colors"
          >
            <span>Wikipedia</span>
            <ExternalLink className="w-3 h-3" />
          </button>
          <span aria-hidden="true">·</span>
          <button
            onClick={() => onSaveToggle(card.id)}
            className={`cursor-pointer transition-colors ${
              isSaved ? 'text-neutral-900 font-medium' : 'text-neutral-400 hover:text-neutral-900'
            }`}
          >
            {isSaved ? 'Saved' : 'Save'}
          </button>
        </div>
      </footer>
    </article>
  );
};
