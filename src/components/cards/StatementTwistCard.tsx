import React, { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ExternalLink } from 'lucide-react';
import { FeedCard } from '../../types';
import { SmartScrollMediaViewer } from '../media/SmartScrollMediaViewer';
import { getProxiedImageUrl } from '../../utils/imageProxy';
import { stripCitations } from '../../utils/textCleaner';

interface StatementTwistCardProps {
  card: FeedCard;
  isSaved: boolean;
  isActive?: boolean;
  factIndex?: number;
  /** True when this card's media duplicates the topic card or an earlier fact
      card — the card then renders text-only. */
  suppressMedia?: boolean;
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
  isActive = true,
  factIndex = 1,
  suppressMedia = false,
  onBackToOverview,
  onSaveToggle,
  onScrollNextTopic,
  onPrevFact,
  onNextFact,
  onOpenWiki,
  onOpenMenu,
  onOpenDeepDive,
}) => {
  const bgImageUrl = (card.mediaUrl || '').trim();

  // Mixed-media payload: the card's own resolved media only. It never falls
  // back to the topic card's media (that would repeat content). Text-dominant
  // pacing cards, cards without media, and cards whose media duplicates an
  // earlier card render as text-only.
  const hasOwnMedia = Boolean(card.videoUrl || card.youtubeVideoId || card.mediaUrl);
  const isTextOnly = card.mediaType === 'text_dominant' || suppressMedia || !hasOwnMedia;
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
      return { fontSize: 'clamp(2.5rem, 5.5vw, 4.75rem)', lineHeight: 1.1 };
    }

    if (textLength < 170) {
      return { fontSize: 'clamp(2rem, 4.2vw, 3.75rem)', lineHeight: 1.14 };
    }

    if (textLength < 260) {
      return { fontSize: 'clamp(1.625rem, 3.4vw, 2.75rem)', lineHeight: 1.2 };
    }

    return { fontSize: 'clamp(1.25rem, 2.6vw, 2.25rem)', lineHeight: 1.26 };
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
      const { clientHeight } = container;
      if (!clientHeight) return;

      const verticalSafety = 20;
      const availableHeight = Math.max(clientHeight - verticalSafety, 100);
      const minSize = 22;
      const maxSize = 86;

      let low = minSize;
      let high = maxSize;
      let bestSize = minSize;
      let bestLineHeight = 1.24;

      while (high - low > 0.5) {
        const mid = (low + high) / 2;
        const candidateLineHeight = mid >= 52 ? 1.08 : mid >= 38 ? 1.14 : mid >= 28 ? 1.2 : 1.25;

        textNode.style.fontSize = `${mid}px`;
        textNode.style.lineHeight = `${candidateLineHeight}`;

        // Natural text wrapping; fit within vertical viewport container space
        const fitsHeight = textNode.scrollHeight <= availableHeight;

        if (fitsHeight) {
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
      {/* Background Archival Imagery with Reduced Transparency (Halved Transparency) & Subtle Legibility Overlay —
          always kept (even for dedupe-suppressed media) so the card never loses its backdrop */}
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
      <div className="relative flex-1 flex flex-col justify-start max-w-4xl mx-auto w-full z-10 pt-2 pb-4 md:pt-4 overflow-hidden">
        {/* Category Focus Tag and Inlined Overview Button */}
        <div className="flex items-center justify-between gap-4 mb-3 z-20 shrink-0 min-w-0">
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

        {/* Mixed Media Viewer (video with player controls, or high-res image) —
            omitted for text-only fact cards. Height-capped 16:9 window
            (docs/mixed-media.md §3.5): on short phone viewports a full-width
            viewer would push the fit-text binary search to its 22px floor; the
            cap keeps the text legible while the media stays a rich companion. */}
        {!isTextOnly && (
          <div className="shrink-0 mb-4 z-10 mx-auto" style={{ maxWidth: 'min(100%, calc(42dvh * 16 / 9))' }}>
            <SmartScrollMediaViewer
              card={card}
              isActive={isActive}
              onOpenDeepDive={onOpenDeepDive}
            />
          </div>
        )}

        {/* Dynamic Statement Type (Scaled to comfortably fill the viewport) */}
        <div
          ref={textContainerRef}
          className="flex-1 min-h-0 flex flex-col justify-center overflow-hidden my-auto px-2 md:px-4 w-full"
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

          {onNextFact && (
            <>
              <button
                onClick={onNextFact}
                className="inline-flex items-center gap-1 text-neutral-950 font-medium hover:underline underline-offset-4 transition-colors cursor-pointer shrink-0"
              >
                <span>Next Fact</span>
                <ArrowRight className="w-3.5 h-3.5" />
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
