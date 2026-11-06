import React, { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { ExternalLink } from 'lucide-react';
import { FeedCard } from '../../types';
import { SmartScrollMediaViewer } from '../media/SmartScrollMediaViewer';
import { TopicCardFooter } from '../TopicCardFooter';
import { getProxiedImageUrl } from '../../utils/imageProxy';
import { stripCitations } from '../../utils/textCleaner';

interface StatementTwistCardProps {
  card: FeedCard;
  isSaved: boolean;
  isActive?: boolean;
  factIndex?: number;
  totalCards?: number;
  /** True when this card's media duplicates the topic card or an earlier fact
      card — the card then renders text-only. */
  suppressMedia?: boolean;
  onBackToOverview?: () => void;
  onSaveToggle: (cardId: string) => void;
  onScrollNextTopic: () => void;
  onPrevFact?: () => void;
  onNextFact?: () => void;
  onOpenWiki: (card: FeedCard) => void;
  onOpenMenu: () => void;
}

export const StatementTwistCard: React.FC<StatementTwistCardProps> = ({
  card,
  isSaved,
  isActive = true,
  factIndex = 1,
  totalCards = 1,
  suppressMedia = false,
  onBackToOverview,
  onSaveToggle,
  onScrollNextTopic,
  onPrevFact,
  onNextFact,
  onOpenWiki,
  onOpenMenu,
}) => {
  const bgImageUrl = (card.mediaUrl || '').trim();

  // Mixed-media payload: the card's own resolved media only. It never falls
  // back to the topic card's media (that would repeat content). Text-dominant
  // pacing cards, cards without media, and cards whose media duplicates an
  // earlier card render as text-only.
  const hasOwnMedia = Boolean(card.videoUrl || card.youtubeVideoId || card.mediaUrl);
  const isTextOnly = card.mediaType === 'text_dominant' || suppressMedia || !hasOwnMedia;

  // Definitive media failure (dead upstream file, PDF-in-<img>, etc.): the
  // viewer's frame + caption would otherwise float over a blank window, so the
  // card degrades to text-only and the fit-text reclaims the space.
  const [mediaFailed, setMediaFailed] = useState(false);
  useEffect(() => {
    setMediaFailed(false);
  }, [card.id]);
  const showMedia = !isTextOnly && !mediaFailed;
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
  // True when the text still overflows at the minimum font size — the block
  // then top-aligns and fades out instead of being clipped mid-sentence.
  const [textClipped, setTextClipped] = useState(false);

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
      const minSize = 16;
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
      setTextClipped(textNode.scrollHeight > availableHeight);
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
            onClick={() => onOpenWiki(card)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-neutral-200 hover:border-neutral-900 bg-white/90 hover:bg-white text-[11px] font-mono uppercase tracking-wider text-neutral-800 hover:text-neutral-950 transition-colors cursor-pointer shrink-0 shadow-xs active:scale-95"
            title="Read full article on Wikipedia"
            aria-label="Read full article on Wikipedia"
          >
            <span>Wikipedia</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Mixed Media Viewer (video with player controls, or high-res image) —
            omitted for text-only fact cards and for cards whose media source
            proved dead. Images render full-width at natural aspect ratio (the
            viewer self-caps height at 52dvh); videos keep the 16:9 window with
            a width cap so their height stays <= 42dvh on wide desktops —
            otherwise a full-width 16:9 frame would starve the fit-text below. */}
        {showMedia && (
          <div
            className="shrink-0 mb-4 z-10 mx-auto w-full"
            style={card.mediaType === 'image' ? undefined : { maxWidth: 'min(100%, calc(42dvh * 16 / 9))' }}
          >
            <SmartScrollMediaViewer
              card={card}
              isActive={isActive}
              onMediaFailed={() => setMediaFailed(true)}
            />
          </div>
        )}

        {/* Dynamic Statement Type (Scaled to comfortably fill the viewport) */}
        <div
          ref={textContainerRef}
          className={`relative flex-1 min-h-0 flex flex-col ${textClipped ? 'justify-start' : 'justify-center'} overflow-hidden my-auto px-2 md:px-4 w-full`}
        >
          <div
            ref={textRef}
            className="block font-light text-neutral-900 font-display tracking-tight break-words"
            style={fittedTextStyle}
          >
            <span>{cleanText}</span>
          </div>
          {textClipped && (
            <div className="absolute bottom-0 inset-x-0 h-14 bg-gradient-to-t from-[#FBFBFB] via-[#FBFBFB]/70 to-transparent pointer-events-none" />
          )}
        </div>

      </div>

      {/* Unified Bottom Bar (Intra-topic fact navigation & next topic jump) */}
      <TopicCardFooter
        currentIndex={factIndex}
        totalCards={totalCards}
        onPrevFact={onPrevFact}
        onNextFact={onNextFact}
        onScrollNextTopic={onScrollNextTopic}
      />
    </article>
  );
};
