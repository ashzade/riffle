import React, { useState, useEffect } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ExternalLink } from 'lucide-react';
import { FeedCard } from '../../types';
import { getProxiedImageUrl } from '../../utils/imageProxy';
import { stripCitations } from '../../utils/textCleaner';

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
  const bgImageUrl = (card.mediaUrl || topicMediaUrl || '').trim();
  const [currentBgSrc, setCurrentBgSrc] = useState<string | null>(() => {
    const proxied = getProxiedImageUrl(bgImageUrl);
    return proxied || null;
  });

  useEffect(() => {
    const proxied = getProxiedImageUrl(bgImageUrl);
    setCurrentBgSrc(proxied || null);
  }, [card.id, bgImageUrl]);

  const cleanText = stripCitations(card.extractText);

  // Render statement text with uniform clean typography (no bolding)
  const renderStatementText = () => {
    return <span>{cleanText}</span>;
  };

  // Dynamic responsive text size calculation to prevent viewport clipping
  const textLength = cleanText.length;
  const textSizeClass =
    textLength < 90
      ? 'text-2xl sm:text-3xl md:text-4xl lg:text-[36px] leading-[1.24]'
      : textLength < 170
      ? 'text-xl sm:text-2xl md:text-3xl lg:text-[30px] leading-[1.28]'
      : textLength < 260
      ? 'text-lg sm:text-xl md:text-2xl lg:text-[24px] leading-[1.32]'
      : 'text-base sm:text-lg md:text-xl lg:text-[20px] leading-[1.38]';

  return (
    <article className="relative w-full h-[100dvh] max-h-[100dvh] bg-[#FBFBFB] flex flex-col justify-between p-5 md:p-8 select-none overflow-hidden border-b border-neutral-200">
      {/* Background Archival Imagery with Reduced Transparency (Halved Transparency) & Subtle Legibility Overlay */}
      {currentBgSrc && (
        <div className="absolute inset-0 overflow-hidden pointer-events-none z-0">
          <img
            key={currentBgSrc}
            src={currentBgSrc}
            alt=""
            aria-hidden="true"
            className="w-full h-full object-cover object-center opacity-40 sm:opacity-45 scale-100 transition-transform duration-1000 ease-out"
            onError={() => {
              if (bgImageUrl && currentBgSrc !== bgImageUrl) {
                setCurrentBgSrc(bgImageUrl);
              } else {
                setCurrentBgSrc(null);
              }
            }}
          />
          {/* Balanced Warm Paper Color Wash Overlay ensuring clear image visibility and sharp text legibility */}
          <div className="absolute inset-0 bg-gradient-to-b from-[#FBFBFB]/75 via-[#FBFBFB]/55 to-[#FBFBFB]/80" />
        </div>
      )}

      {/* Main Content: Header with inlined Overview button & Statement Typography */}
      <div className="relative flex-1 flex flex-col justify-start max-w-2xl mx-auto w-full z-10 pt-2 pb-4 md:pt-4 overflow-hidden">
        {/* Category Focus Tag and Inlined Overview Button */}
        <div className="flex items-center justify-between gap-4 mb-4 z-20 shrink-0">
          <div className="text-[11px] tracking-[0.25em] font-mono uppercase text-neutral-400">
            {card.focusTag}
          </div>
          <button
            onClick={onBackToOverview}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-neutral-200 hover:border-neutral-900 bg-white/90 hover:bg-white text-[11px] font-mono uppercase tracking-wider text-neutral-800 transition-colors cursor-pointer shrink-0 shadow-xs"
            title="Return to Topic Overview"
            aria-label="Return to Topic Overview"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Overview</span>
          </button>
        </div>

        {/* Dynamic Statement Type (Scaled to fit viewport perfectly without overflow) */}
        <div className="flex-1 flex flex-col justify-center overflow-y-auto no-scrollbar max-h-[58dvh] my-auto">
          <div
            onClick={() => onOpenDeepDive(card)}
            className={`${textSizeClass} font-light text-neutral-900 font-display tracking-tight cursor-pointer hover:opacity-95 transition-opacity py-2`}
          >
            {renderStatementText()}
          </div>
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
        </div>
      </footer>
    </article>
  );
};
