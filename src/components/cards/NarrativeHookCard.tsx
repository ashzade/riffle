import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Quote, FileText, ExternalLink } from 'lucide-react';
import { FeedCard } from '../../types';
import { SmartScrollMediaViewer } from '../media/SmartScrollMediaViewer';
import { TopicCardFooter } from '../TopicCardFooter';
import { getProxiedImageUrl } from '../../utils/imageProxy';
import { stripCitations, sanitizeHeadlineHook } from '../../utils/textCleaner';

interface NarrativeHookCardProps {
  card: FeedCard;
  isSaved: boolean;
  isActive?: boolean;
  totalCards?: number;
  onSaveToggle: (cardId: string) => void;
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
  totalCards = 1,
  onSaveToggle,
  onScrollNextTopic,
  onSwipeNextFact,
  onOpenWiki,
  onOpenMenu,
}) => {
  const isTextDominant = card.mediaType === 'text_dominant';
  const backgroundWashUrl = card.mediaUrl ? (getProxiedImageUrl(card.mediaUrl) || null) : null;

  // Definitive media failure: hide the empty frame so the snippet text
  // reclaims the space instead of sitting under a blank window + caption.
  const [mediaFailed, setMediaFailed] = useState(false);
  useEffect(() => {
    setMediaFailed(false);
  }, [card.id]);
  const showMedia = !isTextDominant && !mediaFailed;
  const displayHeadline = sanitizeHeadlineHook(card.headlineHook, card.title);
  const displayExtract = stripCitations(card.extractText);

  const textDominantBodyContainerRef = useRef<HTMLDivElement | null>(null);
  const textDominantBodyRef = useRef<HTMLParagraphElement | null>(null);
  const visualBodyContainerRef = useRef<HTMLDivElement | null>(null);
  const visualBodyRef = useRef<HTMLParagraphElement | null>(null);

  const defaultTextDominantBodyStyle = useMemo<React.CSSProperties>(() => {
    const textLength = displayExtract.length;

    if (textLength < 120) {
      return { fontSize: 'clamp(1.5rem, 3vw, 2.25rem)', lineHeight: 1.32 };
    }

    if (textLength < 240) {
      return { fontSize: 'clamp(1.25rem, 2.5vw, 1.75rem)', lineHeight: 1.38 };
    }

    return { fontSize: 'clamp(1rem, 2vw, 1.375rem)', lineHeight: 1.45 };
  }, [displayExtract]);

  const defaultVisualBodyStyle = useMemo<React.CSSProperties>(() => {
    const textLength = displayExtract.length;

    if (textLength < 120) {
      return { fontSize: 'clamp(1.125rem, 2.2vw, 1.5rem)', lineHeight: 1.42 };
    }

    if (textLength < 240) {
      return { fontSize: 'clamp(1rem, 2vw, 1.25rem)', lineHeight: 1.46 };
    }

    return { fontSize: 'clamp(0.95rem, 1.7vw, 1.125rem)', lineHeight: 1.5 };
  }, [displayExtract]);

  const [textDominantBodyStyle, setTextDominantBodyStyle] = useState<React.CSSProperties>(defaultTextDominantBodyStyle);
  const [visualBodyStyle, setVisualBodyStyle] = useState<React.CSSProperties>(defaultVisualBodyStyle);
  // True when the extract still overflows its container at the minimum font
  // size — the body then top-aligns and fades out instead of clipping mid-text.
  const [bodyClipped, setBodyClipped] = useState(false);

  useEffect(() => {
    setTextDominantBodyStyle(defaultTextDominantBodyStyle);
  }, [defaultTextDominantBodyStyle]);

  useEffect(() => {
    setVisualBodyStyle(defaultVisualBodyStyle);
  }, [defaultVisualBodyStyle]);

  useLayoutEffect(() => {
    const container = isTextDominant ? textDominantBodyContainerRef.current : visualBodyContainerRef.current;
    const textNode = isTextDominant ? textDominantBodyRef.current : visualBodyRef.current;

    if (!container || !textNode || !displayExtract) return;

    let frame = 0;

    const fitBodyText = () => {
      const { clientHeight, clientWidth } = container;
      if (!clientHeight || !clientWidth) return;

      const minSize = 14;
      const maxSize = isTextDominant
        ? Math.min(clientHeight * 0.28, clientWidth * 0.06, 36)
        : Math.min(clientHeight * 0.24, clientWidth * 0.05, 24);

      let low = minSize;
      let high = Math.max(minSize, maxSize);
      let bestSize = minSize;
      let bestLineHeight = isTextDominant ? 1.45 : 1.5;

      while (high - low > 0.5) {
        const mid = (low + high) / 2;
        const candidateLineHeight = mid >= 26 ? 1.34 : mid >= 20 ? 1.4 : 1.48;

        textNode.style.fontSize = `${mid}px`;
        textNode.style.lineHeight = `${candidateLineHeight}`;

        if (textNode.scrollHeight <= clientHeight) {
          bestSize = mid;
          bestLineHeight = candidateLineHeight;
          low = mid;
        } else {
          high = mid;
        }
      }

      const nextStyle = {
        fontSize: `${Math.round(bestSize)}px`,
        lineHeight: bestLineHeight,
      };

      if (isTextDominant) {
        setTextDominantBodyStyle(nextStyle);
      } else {
        setVisualBodyStyle(nextStyle);
      }
      setBodyClipped(textNode.scrollHeight > clientHeight);
    };

    const scheduleFit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fitBodyText);
    };

    scheduleFit();

    const resizeObserver = new ResizeObserver(scheduleFit);
    resizeObserver.observe(container);

    return () => {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
    };
  }, [displayExtract, isTextDominant]);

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
      <div className="relative flex-1 min-h-0 flex flex-col justify-start max-w-xl mx-auto w-full z-10 pt-2 pb-2 md:pt-4 overflow-hidden">
        {/* Category Focus Tag & Top-Right Wikipedia Link */}
        <div className="flex items-center justify-between gap-4 mb-2 z-20 shrink-0 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[11px] tracking-[0.2em] font-mono uppercase text-neutral-400 truncate">
              {card.focusTag}
            </span>
            {isTextDominant && (
              <span className="inline-flex items-center gap-1 text-[9px] font-mono tracking-wider uppercase px-2 py-0.5 rounded-full bg-neutral-900/5 text-neutral-600 border border-neutral-200/60 shrink-0">
                <FileText className="w-2.5 h-2.5" />
                <span>Manuscript</span>
              </span>
            )}
          </div>
          {onOpenWiki && (
            <button
              onClick={() => onOpenWiki(card)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-neutral-200 hover:border-neutral-900 bg-white/90 hover:bg-white text-[11px] font-mono uppercase tracking-wider text-neutral-800 hover:text-neutral-950 transition-colors cursor-pointer shrink-0 shadow-xs active:scale-95"
              title="Read full article on Wikipedia"
              aria-label="Read full article on Wikipedia"
            >
              <span>Wikipedia</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* 1. TEXT-DOMINANT EDITORIAL PACING CARD (15% rhythm breaker) */}
        {isTextDominant ? (
          <div className="flex-1 flex flex-col justify-center my-auto py-4 min-h-0">
            <Quote className="w-10 h-10 text-neutral-300 mb-2 stroke-1 shrink-0" />
            <h1
              className="text-3xl sm:text-4xl md:text-5xl font-serif font-bold tracking-tight text-neutral-950 leading-[1.12] mb-6"
            >
              {displayHeadline}
            </h1>

            <div ref={textDominantBodyContainerRef} className={`relative flex flex-1 ${bodyClipped ? 'items-start' : 'items-center'} min-h-[12dvh] overflow-hidden pl-4 border-l-2 border-neutral-900/30 my-2`}>
              <p
                ref={textDominantBodyRef}
                className="font-serif italic text-neutral-800"
                style={textDominantBodyStyle}
              >
                "{displayExtract}"
              </p>
              {bodyClipped && (
                <div className="absolute bottom-0 inset-x-0 h-12 bg-gradient-to-t from-[#FBFBFB] via-[#FBFBFB]/70 to-transparent pointer-events-none" />
              )}
            </div>

            <div className="mt-4 flex items-center justify-between text-[11px] font-mono text-neutral-500">
              <span>{card.mediaAttribution || card.leadAttribution || 'Historical Public Record'}</span>
              <span>{card.articleWordCount ? `${card.articleWordCount.toLocaleString()} words recorded` : 'Archival Text'}</span>
            </div>
          </div>
        ) : (
          /* 2. VISUAL CARDS: Headline + Mixed Media (Video / YouTube CC / High-Res Image) + Snippet */
          <>
            <h1
              className="text-3xl md:text-5xl font-medium tracking-tighter text-neutral-950 font-display leading-[1.08] mb-4 text-balance"
            >
              {displayHeadline}
            </h1>

            {/* Smart Mixed Media Viewer (Video, YouTube CC, or Image) */}
            {showMedia && (
              <div className="mb-4 shrink-0">
                <SmartScrollMediaViewer
                  card={card}
                  isActive={isActive}
                  onMediaFailed={() => setMediaFailed(true)}
                />
              </div>
            )}

            {/* Context Narrative Snippet */}
            <div ref={visualBodyContainerRef} className="relative flex-1 min-h-[10dvh] overflow-hidden mb-3">
              <p
                ref={visualBodyRef}
                className="text-neutral-700 font-normal"
                style={visualBodyStyle}
              >
                {displayExtract}
              </p>
              {bodyClipped && (
                <div className="absolute bottom-0 inset-x-0 h-10 bg-gradient-to-t from-[#FBFBFB] via-[#FBFBFB]/70 to-transparent pointer-events-none" />
              )}
            </div>
          </>
        )}

      </div>

      {/* Unified Bottom Bar (Intra-topic fact navigation & next topic jump) */}
      <TopicCardFooter
        currentIndex={0}
        totalCards={totalCards}
        onNextFact={onSwipeNextFact}
        onScrollNextTopic={onScrollNextTopic}
      />
    </article>
  );
};
