import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Quote } from 'lucide-react';
import { FeedCard } from '../../types';
import { SmartScrollMediaViewer } from '../media/SmartScrollMediaViewer';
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
      return { fontSize: 'clamp(1.375rem, 2.5vw, 1.75rem)', lineHeight: 1.38 };
    }

    return { fontSize: 'clamp(1.375rem, 2vw, 1.45rem)', lineHeight: 1.42 };
  }, [displayExtract]);

  const defaultVisualBodyStyle = useMemo<React.CSSProperties>(() => {
    const textLength = displayExtract.length;

    if (textLength < 120) {
      return { fontSize: 'clamp(1.375rem, 2.2vw, 1.5rem)', lineHeight: 1.38 };
    }

    if (textLength < 240) {
      return { fontSize: 'clamp(1.375rem, 2vw, 1.375rem)', lineHeight: 1.42 };
    }

    return { fontSize: 'clamp(1.375rem, 1.7vw, 1.375rem)', lineHeight: 1.44 };
  }, [displayExtract]);

  const [textDominantBodyStyle, setTextDominantBodyStyle] = useState<React.CSSProperties>(defaultTextDominantBodyStyle);
  const [visualBodyStyle, setVisualBodyStyle] = useState<React.CSSProperties>(defaultVisualBodyStyle);
  // The extract chunk actually displayed. When the full extract cannot fit at
  // the 22px minimum size, this holds a sentence/word chunked version (with ellipsis)
  // so the text always maintains at least 22px and fits without overflowing.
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

      const verticalSafety = 20;
      const availableHeight = Math.max(clientHeight - verticalSafety, 56);

      // User requirement: minimum text size of 22px while maintaining viewport visibility
      const minSize = 22;
      const maxSize = isTextDominant
        ? Math.min(clientHeight * 0.32, clientWidth * 0.065, 36)
        : Math.min(clientHeight * 0.26, clientWidth * 0.055, 28);

      const lineHeightFor = (size: number) => (size >= 28 ? 1.32 : size >= 22 ? 1.36 : 1.4);

      // 1. Test if full untruncated text fits at minSize (22px)
      setMeasuredText(wrap(displayExtract));
      textNode.style.fontSize = `${minSize}px`;
      textNode.style.lineHeight = `${lineHeightFor(minSize)}`;

      let targetText = displayExtract;

      // 2. If complete text overflows at minSize (22px), CHUNK the text to fit!
      if (textNode.scrollHeight > availableHeight) {
        const sentences = splitSentences(displayExtract);
        let lo = 1;
        let hi = sentences.length;
        let bestSentenceCount = 0;

        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const candidate = sentences.slice(0, mid).join(' ');
          setMeasuredText(wrap(candidate));
          textNode.style.fontSize = `${minSize}px`;
          textNode.style.lineHeight = `${lineHeightFor(minSize)}`;

          if (textNode.scrollHeight <= availableHeight) {
            bestSentenceCount = mid;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }

        if (bestSentenceCount >= 1) {
          targetText = sentences.slice(0, bestSentenceCount).join(' ');
          if (!endsWithTerminalPunctuation(targetText)) targetText += '…';
        } else {
          // Word chunking within sentence 1 to fit at 22px
          const words = sentences[0].split(' ');
          let wLo = 1;
          let wHi = words.length;
          let wBest = 1;

          while (wLo <= wHi) {
            const mid = (wLo + wHi) >> 1;
            const candidate = `${words.slice(0, mid).join(' ')}…`;
            setMeasuredText(wrap(candidate));
            textNode.style.fontSize = `${minSize}px`;
            textNode.style.lineHeight = `${lineHeightFor(minSize)}`;

            if (textNode.scrollHeight <= availableHeight) {
              wBest = mid;
              wLo = mid + 1;
            } else {
              wHi = mid - 1;
            }
          }
          targetText = `${words.slice(0, wBest).join(' ')}…`;
        }
      }

      // 3. Now that targetText fits at minSize (22px), RESIZE TO FIT:
      // Binary search between minSize (22px) and maxSize for optimal size
      setMeasuredText(wrap(targetText));

      let low = minSize;
      let high = Math.max(minSize, maxSize);
      let bestSize = minSize;
      let bestLineHeight = lineHeightFor(minSize);

      for (let i = 0; i < 20 && high - low > 0.4; i++) {
        const mid = (low + high) / 2;
        const candidateLineHeight = lineHeightFor(mid);

        textNode.style.fontSize = `${mid}px`;
        textNode.style.lineHeight = `${candidateLineHeight}`;

        if (textNode.scrollHeight <= availableHeight) {
          bestSize = mid;
          bestLineHeight = candidateLineHeight;
          low = mid;
        } else {
          high = mid;
        }
      }

      const finalSize = Math.max(minSize, Math.floor(bestSize * 2) / 2);
      textNode.style.fontSize = `${finalSize}px`;
      textNode.style.lineHeight = `${bestLineHeight}`;
      setMeasuredText(wrap(targetText));

      const nextStyle = {
        fontSize: `${finalSize}px`,
        lineHeight: bestLineHeight,
      };

      if (isTextDominant) {
        setTextDominantBodyStyle(nextStyle);
      } else {
        setVisualBodyStyle(nextStyle);
      }
      setFittedText(targetText);
      setBodyClipped(textNode.scrollHeight > availableHeight);
    };

    const scheduleFit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fitBodyText);
    };

    scheduleFit();

    if (document.fonts) {
      document.fonts.ready.then(scheduleFit).catch(() => {});
    }

    const resizeObserver = new ResizeObserver(scheduleFit);
    resizeObserver.observe(container);

    return () => {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
    };
  }, [displayExtract, isTextDominant]);

  return (
    <article className="relative w-full h-full bg-transparent flex flex-col justify-between px-5 pt-3 pb-8 md:px-8 md:pt-4 md:pb-10 select-none overflow-hidden">
      {/* Main Body — the immersive backdrop (and the header/footer) are rendered
          at the TopicRow section level, so this card stays transparent. The
          content spans the full section width (same px-5 md:px-8 as the
          article) so it lines up with the header and footer edges. */}
      <div className="relative flex-1 min-h-0 flex flex-col justify-start w-full z-10 pb-2 overflow-hidden">
        {/* 1. TEXT-DOMINANT EDITORIAL PACING CARD (15% rhythm breaker) */}
        {isTextDominant ? (
          <div className="flex-1 flex flex-col justify-center my-auto py-4 min-h-0">
            <Quote className="w-10 h-10 text-neutral-300 mb-2 stroke-1 shrink-0" />
            <h1
              className="text-2xl sm:text-3xl md:text-5xl font-serif font-bold tracking-tight text-neutral-950 leading-[1.12] mb-4 sm:mb-6"
            >
              {displayHeadline}
            </h1>

            <div ref={textDominantBodyContainerRef} className={`relative flex flex-1 ${bodyClipped ? 'items-start' : 'items-center'} min-h-[10dvh] overflow-hidden pl-4 border-l-2 border-neutral-900/30 my-2`}>
              <p
                ref={textDominantBodyRef}
                className="font-serif italic text-neutral-800"
                style={textDominantBodyStyle}
              >
                <span>"{fittedText}"</span>
              </p>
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
              className="text-2xl sm:text-3xl md:text-4xl font-medium tracking-tighter text-neutral-950 font-display leading-[1.1] mb-2 sm:mb-3 text-balance shrink-0"
            >
              {displayHeadline}
            </h1>

            {/* Smart Mixed Media Viewer (Video, YouTube CC, or Image) */}
            {showMedia && (
              <div className="mb-3 shrink-0 flex justify-center w-full">
                <SmartScrollMediaViewer
                  card={card}
                  isActive={isActive}
                  onMediaFailed={() => setMediaFailed(true)}
                />
              </div>
            )}

            {/* Context Narrative Snippet */}
            <div ref={visualBodyContainerRef} className="relative flex-1 min-h-0 overflow-hidden mb-2">
              <p
                ref={visualBodyRef}
                className="text-neutral-700 font-normal"
                style={visualBodyStyle}
              >
                <span>{fittedText}</span>
              </p>
            </div>
          </>
        )}

      </div>
    </article>
  );
};
