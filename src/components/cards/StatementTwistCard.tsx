import React, { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { FeedCard } from '../../types';
import { SmartScrollMediaViewer } from '../media/SmartScrollMediaViewer';
import { getProxiedImageUrl } from '../../utils/imageProxy';
import { stripCitations } from '../../utils/textCleaner';
import { splitSentences, endsWithTerminalPunctuation } from '../../utils/sentenceChunk';

interface StatementTwistCardProps {
  card: FeedCard;
  isActive?: boolean;
  /** True when this card's media duplicates the topic card or an earlier fact
      card — the card then renders text-only. */
  suppressMedia?: boolean;
}

export const StatementTwistCard: React.FC<StatementTwistCardProps> = ({
  card,
  isActive = true,
  suppressMedia = false,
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
  const textInnerRef = useRef<HTMLSpanElement | null>(null);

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
  // The statement chunk actually displayed. When the full text cannot fit at
  // the 20px minimum size, this holds a word-truncated version (with ellipsis)
  // so the text always fits instead of fading out.
  const [fittedText, setFittedText] = useState(cleanText);
  // True when the text still overflows its container as a last-resort fallback.
  const [textClipped, setTextClipped] = useState(false);

  useEffect(() => {
    setFittedText(cleanText);
    setTextClipped(false);
  }, [cleanText]);

  useEffect(() => {
    setFittedTextStyle(defaultTextStyle);
  }, [defaultTextStyle]);

  useLayoutEffect(() => {
    const container = textContainerRef.current;
    const textNode = textRef.current;
    if (!container || !textNode || !cleanText) return;

    let frame = 0;

    // Update the inner span (not the block's textContent) so React's own text
    // node stays in place and later re-renders reconcile correctly.
    const setMeasuredText = (value: string) => {
      if (textInnerRef.current) {
        textInnerRef.current.textContent = value;
      } else if (textNode) {
        textNode.textContent = value;
      }
    };

    const fitText = () => {
      const { clientHeight } = container;
      if (!clientHeight) return;

      const verticalSafety = 20;
      const availableHeight = Math.max(clientHeight - verticalSafety, 100);
      const minSize = 20;
      const maxSize = 86;

      const lineHeightFor = (size: number) => (size >= 52 ? 1.08 : size >= 38 ? 1.14 : size >= 28 ? 1.2 : 1.25);

      // Measure the full text at the minimum size first.
      setMeasuredText(cleanText);
      textNode.style.fontSize = `${minSize}px`;
      textNode.style.lineHeight = `${lineHeightFor(minSize)}`;

      let bestSize = minSize;
      let bestLineHeight = lineHeightFor(minSize);
      let finalText = cleanText;

      if (textNode.scrollHeight <= availableHeight) {
        // Fits at the minimum size: binary-search up to the largest comfortable size.
        let low = minSize;
        let high = maxSize;

        while (high - low > 0.5) {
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
      } else {
        // Overflows even at 20px: shrink the text chunk itself. Prefer
        // sentence boundaries — binary-search the largest number of whole
        // sentences that fits at the minimum size.
        const sentences = splitSentences(cleanText);
        let lo = 1;
        let hi = sentences.length;
        let best = 0;

        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          setMeasuredText(sentences.slice(0, mid).join(' '));
          if (textNode.scrollHeight <= availableHeight) {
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
            setMeasuredText(`${words.slice(0, mid).join(' ')}…`);
            if (textNode.scrollHeight <= availableHeight) {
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
      setMeasuredText(finalText);

      setFittedTextStyle({
        fontSize: `${Math.max(Math.round(bestSize), minSize)}px`,
        lineHeight: bestLineHeight,
      });
      setFittedText(finalText);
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
    <article className="relative w-full h-full bg-[#FBFBFB] flex flex-col justify-between px-5 pt-3 pb-5 md:px-8 md:pt-4 md:pb-8 select-none overflow-hidden">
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

      {/* Main Content: Statement Typography — header (topic title / wiki) and
          footer (buttons) are fixed in TopicRow, so this card only renders the
          scrollable content. */}
      <div className="relative flex-1 flex flex-col justify-start max-w-4xl mx-auto w-full z-10 pb-4 overflow-hidden">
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
            <span ref={textInnerRef}>{fittedText}</span>
          </div>
          {textClipped && (
            <div className="absolute bottom-0 inset-x-0 h-14 bg-gradient-to-t from-[#FBFBFB] via-[#FBFBFB]/70 to-transparent pointer-events-none" />
          )}
        </div>

      </div>
    </article>
  );
};
