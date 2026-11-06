import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Quote } from 'lucide-react';
import { FeedCard } from '../../types';
import { SmartScrollMediaViewer } from '../media/SmartScrollMediaViewer';
import { getProxiedImageUrl } from '../../utils/imageProxy';
import { stripCitations, sanitizeHeadlineHook } from '../../utils/textCleaner';
import { splitSentences, endsWithTerminalPunctuation } from '../../utils/sentenceChunk';

interface NarrativeHookCardProps {
  card: FeedCard;
  isActive?: boolean;
}

export const NarrativeHookCard: React.FC<NarrativeHookCardProps> = ({
  card,
  isActive = true,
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

    return { fontSize: 'clamp(1.25rem, 2vw, 1.375rem)', lineHeight: 1.45 };
  }, [displayExtract]);

  const defaultVisualBodyStyle = useMemo<React.CSSProperties>(() => {
    const textLength = displayExtract.length;

    if (textLength < 120) {
      return { fontSize: 'clamp(1.25rem, 2.2vw, 1.5rem)', lineHeight: 1.42 };
    }

    if (textLength < 240) {
      return { fontSize: 'clamp(1.25rem, 2vw, 1.25rem)', lineHeight: 1.46 };
    }

    return { fontSize: 'clamp(1.25rem, 1.7vw, 1.25rem)', lineHeight: 1.5 };
  }, [displayExtract]);

  const [textDominantBodyStyle, setTextDominantBodyStyle] = useState<React.CSSProperties>(defaultTextDominantBodyStyle);
  const [visualBodyStyle, setVisualBodyStyle] = useState<React.CSSProperties>(defaultVisualBodyStyle);
  // The extract chunk actually displayed. When the full extract cannot fit at
  // the 20px minimum size, this holds a word-truncated version (with ellipsis)
  // so the text always fits instead of fading out.
  const [fittedText, setFittedText] = useState(displayExtract);
  // True when the text still overflows its container as a last-resort fallback.
  const [bodyClipped, setBodyClipped] = useState(false);

  useEffect(() => {
    setFittedText(displayExtract);
    setBodyClipped(false);
  }, [displayExtract]);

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

    // Update the inner span (not the block's textContent) so React's own text
    // node stays in place and later re-renders reconcile correctly.
    const setMeasuredText = (value: string) => {
      const inner = textNode.querySelector('span');
      if (inner) {
        inner.textContent = value;
      } else {
        textNode.textContent = value;
      }
    };

    const wrap = (value: string) => (isTextDominant ? `"${value}"` : value);

    const fitBodyText = () => {
      const { clientHeight, clientWidth } = container;
      if (!clientHeight || !clientWidth) return;

      const minSize = 20;
      const maxSize = isTextDominant
        ? Math.min(clientHeight * 0.28, clientWidth * 0.06, 36)
        : Math.min(clientHeight * 0.24, clientWidth * 0.05, 24);

      const lineHeightFor = (size: number) => (size >= 26 ? 1.34 : size >= 20 ? 1.4 : 1.48);

      // Measure the full text at the minimum size first.
      setMeasuredText(wrap(displayExtract));
      textNode.style.fontSize = `${minSize}px`;
      textNode.style.lineHeight = `${lineHeightFor(minSize)}`;

      let bestSize = minSize;
      let bestLineHeight = lineHeightFor(minSize);
      let finalText = displayExtract;

      if (textNode.scrollHeight <= clientHeight) {
        // Fits at the minimum size: binary-search up to the largest comfortable size.
        let low = minSize;
        let high = Math.max(minSize, maxSize);

        while (high - low > 0.5) {
          const mid = (low + high) / 2;
          const candidateLineHeight = lineHeightFor(mid);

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
      } else {
        // Overflows even at 20px: shrink the text chunk itself. Prefer
        // sentence boundaries — binary-search the largest number of whole
        // sentences that fits at the minimum size.
        const sentences = splitSentences(displayExtract);
        let lo = 1;
        let hi = sentences.length;
        let best = 0;

        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          setMeasuredText(wrap(sentences.slice(0, mid).join(' ')));
          if (textNode.scrollHeight <= clientHeight) {
            best = mid;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }

        if (best >= 1) {
          finalText = sentences.slice(0, best).join(' ');
          // Only add an ellipsis when the cut didn't land on terminal punctuation.
          if (!endsWithTerminalPunctuation(finalText)) finalText += '…';
        } else {
          // Degenerate case: even the first sentence alone is too long for
          // the container — fall back to word-level truncation within it.
          const words = sentences[0].split(' ');
          let wLo = 1;
          let wHi = words.length;
          let wBest = 1;

          while (wLo <= wHi) {
            const mid = (wLo + wHi) >> 1;
            setMeasuredText(wrap(`${words.slice(0, mid).join(' ')}…`));
            if (textNode.scrollHeight <= clientHeight) {
              wBest = mid;
              wLo = mid + 1;
            } else {
              wHi = mid - 1;
            }
          }
          finalText = `${words.slice(0, wBest).join(' ')}…`;
        }
      }

      textNode.style.fontSize = `${Math.round(bestSize)}px`;
      textNode.style.lineHeight = `${bestLineHeight}`;
      setMeasuredText(wrap(finalText));

      const nextStyle = {
        fontSize: `${Math.round(bestSize)}px`,
        lineHeight: bestLineHeight,
      };

      if (isTextDominant) {
        setTextDominantBodyStyle(nextStyle);
      } else {
        setVisualBodyStyle(nextStyle);
      }
      setFittedText(finalText);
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
    <article className="relative w-full h-full bg-[#FBFBFB] flex flex-col justify-between px-5 pt-3 pb-5 md:px-8 md:pt-4 md:pb-8 select-none overflow-hidden">
      {/* TEXT-DOMINANT PACING CARD: Translucent atmospheric background image wash */}
      {isTextDominant && backgroundWashUrl && (
        <div
          className="absolute inset-0 pointer-events-none opacity-[0.14] overflow-hidden bg-cover bg-center filter blur-2xl scale-110 transition-opacity duration-1000"
          style={{ backgroundImage: `url(${backgroundWashUrl})` }}
        />
      )}

      {/* Main Body — header (topic title / wiki) and footer (buttons) are fixed
          in TopicRow, so this card only renders the scrollable content. */}
      <div className="relative flex-1 min-h-0 flex flex-col justify-start max-w-xl mx-auto w-full z-10 pb-2 overflow-hidden">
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
                <span>"{fittedText}"</span>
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
                <span>{fittedText}</span>
              </p>
              {bodyClipped && (
                <div className="absolute bottom-0 inset-x-0 h-10 bg-gradient-to-t from-[#FBFBFB] via-[#FBFBFB]/70 to-transparent pointer-events-none" />
              )}
            </div>
          </>
        )}

      </div>
    </article>
  );
};
