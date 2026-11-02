import React, { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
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
  const textContainerRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLDivElement | null>(null);

  const defaultTextStyle = useMemo<React.CSSProperties>(() => {
    const textLength = cleanText.length;

    if (textLength < 90) {
      return { fontSize: 'clamp(2rem, 4vw, 4rem)', lineHeight: 1.14 };
    }

    if (textLength < 170) {
      return { fontSize: 'clamp(1.75rem, 3.5vw, 3.25rem)', lineHeight: 1.18 };
    }

    if (textLength < 260) {
      return { fontSize: 'clamp(1.375rem, 3vw, 2.5rem)', lineHeight: 1.24 };
    }

    return { fontSize: 'clamp(1.125rem, 2.4vw, 2rem)', lineHeight: 1.3 };
  }, [cleanText]);

  const [fittedTextStyle, setFittedTextStyle] = useState<React.CSSProperties>(defaultTextStyle);

  useEffect(() => {
    setFittedTextStyle(defaultTextStyle);
  }, [defaultTextStyle]);

  useLayoutEffect(() => {
    const container = textContainerRef.current;
    const textNode = textRef.current;
    if (!container || !textNode || !cleanText) return;

    let frame = 0;

    const fitText = () => {
      const { clientHeight, clientWidth } = container;
      if (!clientHeight || !clientWidth) return;

      const verticalSafety = 16;
      const horizontalSafety = 8;
      const availableHeight = Math.max(clientHeight - verticalSafety, 1);
      const availableWidth = Math.max(clientWidth - horizontalSafety, 1);
      const minSize = 16;
      const maxSize = Math.min(availableHeight * 0.3, availableWidth * 0.12, 104);

      let low = minSize;
      let high = Math.max(minSize, maxSize);
      let bestSize = minSize;
      let bestLineHeight = 1.3;

      while (high - low > 0.5) {
        const mid = (low + high) / 2;
        const candidateLineHeight = mid >= 52 ? 1.1 : mid >= 36 ? 1.14 : mid >= 28 ? 1.2 : 1.26;

        textNode.style.fontSize = `${mid}px`;
        textNode.style.lineHeight = `${candidateLineHeight}`;

        const fitsHeight = textNode.scrollHeight <= availableHeight;
        const fitsWidth = textNode.scrollWidth <= availableWidth;

        if (fitsHeight && fitsWidth) {
          bestSize = mid;
          bestLineHeight = candidateLineHeight;
          low = mid;
        } else {
          high = mid;
        }
      }

      setFittedTextStyle({
        fontSize: `${Math.max(Math.floor(bestSize), minSize)}px`,
        lineHeight: bestLineHeight,
      });
    };

    const scheduleFit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fitText);
    };

    scheduleFit();

    const resizeObserver = new ResizeObserver(scheduleFit);
    resizeObserver.observe(container);

    return () => {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
    };
  }, [cleanText]);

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
        <div className="flex items-center justify-between gap-4 mb-4 z-20 shrink-0 min-w-0">
          <div
            className="min-w-0 flex-1 truncate text-[11px] tracking-[0.25em] font-mono uppercase text-neutral-400"
            title={card.topicDisplayName}
          >
            {card.topicDisplayName}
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
        <div
          ref={textContainerRef}
          className="flex-1 min-h-0 flex flex-col justify-center overflow-hidden max-h-[58dvh] my-auto px-1"
        >
          <div
            ref={textRef}
            onClick={() => onOpenDeepDive(card)}
            className="block font-light text-neutral-900 font-display tracking-tight cursor-pointer hover:opacity-95 transition-opacity break-words"
            style={fittedTextStyle}
          >
            <span>{cleanText}</span>
          </div>
        </div>

      </div>

      {/* Bottom Bar: Inline fact navigation & outlink */}
      <footer className="flex items-center justify-between gap-4 shrink-0 pt-4 border-t border-neutral-100 z-20">
        <div className="flex min-w-0 items-center gap-3 text-[11px] font-mono uppercase tracking-wider text-neutral-500 whitespace-nowrap overflow-x-auto no-scrollbar">
          {onPrevFact && factIndex > 1 && (
            <>
              <button
                onClick={onPrevFact}
                className="inline-flex items-center gap-1 hover:text-neutral-950 transition-colors cursor-pointer shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Previous Fact</span>
              </button>
              <span className="text-neutral-300 shrink-0" aria-hidden="true">·</span>
            </>
          )}

          <button
            onClick={onScrollNextTopic}
            className={`inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0 ${
              onNextFact
                ? 'hover:text-neutral-950 text-neutral-500'
                : 'text-neutral-950 font-medium hover:underline underline-offset-4'
            }`}
            title="Jump down to next topic"
          >
            <span>Next Topic</span>
            <ArrowDown className="w-3 h-3 animate-soft-bounce" />
          </button>

          {onNextFact && (
            <>
              <span className="text-neutral-300 shrink-0" aria-hidden="true">·</span>
              <button
                onClick={onNextFact}
                className="inline-flex items-center gap-1 text-neutral-950 font-medium hover:underline underline-offset-4 transition-colors cursor-pointer shrink-0"
              >
                <span>Next Fact</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>

        <div className="flex items-center text-xs font-mono text-neutral-400 shrink-0 ml-auto">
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
