import React, { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { FeedCard } from '../../types';
import { SmartScrollMediaViewer } from '../media/SmartScrollMediaViewer';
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

  const cleanText = stripCitations(card.extractText);
  const textContainerRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLDivElement | null>(null);
  const textInnerRef = useRef<HTMLSpanElement | null>(null);

  const defaultTextStyle = useMemo<React.CSSProperties>(() => {
    const textLength = cleanText.length;

    if (textLength < 80) {
      return { fontSize: 'clamp(1.75rem, 4.5vw, 3.5rem)', lineHeight: 1.14 };
    }

    if (textLength < 160) {
      return { fontSize: 'clamp(1.5rem, 3.5vw, 2.5rem)', lineHeight: 1.18 };
    }

    if (textLength < 250) {
      return { fontSize: 'clamp(1.375rem, 2.6vw, 1.85rem)', lineHeight: 1.22 };
    }

    return { fontSize: 'clamp(1.375rem, 2.2vw, 1.5rem)', lineHeight: 1.26 };
  }, [cleanText]);

  const [fittedTextStyle, setFittedTextStyle] = useState<React.CSSProperties>(defaultTextStyle);
  const [fittedText, setFittedText] = useState(cleanText);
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

    const setMeasuredText = (value: string) => {
      if (textInnerRef.current) {
        textInnerRef.current.textContent = value;
      } else if (textNode) {
        textNode.textContent = value;
      }
    };

    const fitText = () => {
      const { clientHeight, clientWidth } = container;
      if (!clientHeight || !clientWidth) return;

      // Generous vertical clearance ensuring text never touches the bottom buttons or spatial indicator dots
      const verticalSafety = 24;
      const availableHeight = Math.max(clientHeight - verticalSafety, 56);

      // User requirement: minimum text size of 22px while maintaining viewport visibility
      const minSize = 22;
      const maxSize = isTextOnly
        ? Math.min(76, Math.max(minSize, clientHeight * 0.38))
        : Math.min(42, Math.max(minSize, clientHeight * 0.26));

      const lineHeightFor = (size: number) => {
        if (size >= 48) return 1.1;
        if (size >= 34) return 1.16;
        if (size >= 26) return 1.22;
        return 1.28;
      };

      // 1. Test if complete, untruncated text fits at minSize (22px)
      setMeasuredText(cleanText);
      textNode.style.fontSize = `${minSize}px`;
      textNode.style.lineHeight = `${lineHeightFor(minSize)}`;

      let targetText = cleanText;

      // 2. If complete text overflows at minSize (22px), CHUNK the text to fit!
      if (textNode.scrollHeight > availableHeight) {
        const sentences = splitSentences(cleanText);
        let lo = 1;
        let hi = sentences.length;
        let bestSentenceCount = 0;

        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const candidate = sentences.slice(0, mid).join(' ');
          setMeasuredText(candidate);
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
          if (!endsWithTerminalPunctuation(targetText)) {
            targetText += '…';
          }
        } else {
          // Even the first sentence alone is too long for the container at 22px:
          // chunk words within sentence 1 to fit at 22px
          const words = sentences[0].split(' ');
          let wLo = 1;
          let wHi = words.length;
          let wBest = 1;

          while (wLo <= wHi) {
            const mid = (wLo + wHi) >> 1;
            const candidate = `${words.slice(0, mid).join(' ')}…`;
            setMeasuredText(candidate);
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
      // Binary search between minSize (22px) and maxSize for the optimal legible size
      setMeasuredText(targetText);

      let low = minSize;
      let high = Math.max(minSize, maxSize);
      let bestSize = minSize;
      let bestLineHeight = lineHeightFor(minSize);

      for (let i = 0; i < 22 && high - low > 0.4; i++) {
        const mid = (low + high) / 2;
        const candidateLineHeight = lineHeightFor(mid);

        textNode.style.fontSize = `${mid}px`;
        textNode.style.lineHeight = `${candidateLineHeight}`;

        if (textNode.scrollHeight <= availableHeight) {
          bestSize = mid;
          bestLineHeight = candidateLineHeight;
          low = mid; // Fits: explore larger font
        } else {
          high = mid; // Overflows: explore smaller font
        }
      }

      const finalSize = Math.max(minSize, Math.floor(bestSize * 2) / 2);
      textNode.style.fontSize = `${finalSize}px`;
      textNode.style.lineHeight = `${bestLineHeight}`;
      setMeasuredText(targetText);

      setFittedTextStyle({
        fontSize: `${finalSize}px`,
        lineHeight: bestLineHeight,
      });
      setFittedText(targetText);
      setTextClipped(textNode.scrollHeight > availableHeight);
    };

    const scheduleFit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fitText);
    };

    scheduleFit();

    // Re-measure once web fonts have completely loaded
    if (document.fonts) {
      document.fonts.ready.then(scheduleFit).catch(() => {});
    }

    const resizeObserver = new ResizeObserver(scheduleFit);
    resizeObserver.observe(container);

    return () => {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
    };
  }, [cleanText, isTextOnly]);

  return (
    <article className="relative w-full h-full bg-transparent flex flex-col justify-between px-5 pt-3 pb-8 md:px-8 md:pt-4 md:pb-10 select-none overflow-hidden">
      {/* Main Content: Statement Typography — the immersive backdrop (and the
          header/footer) are rendered at the TopicRow section level, so this
          card stays transparent. The content spans the full section width
          (same px-5 md:px-8 as the article) so it lines up with the header
          and footer edges. */}
      <div className="relative flex-1 flex flex-col justify-start w-full z-10 pb-2 overflow-hidden">
        {/* Mixed Media Viewer (video with player controls, or high-res image) */}
        {showMedia && (
          <div className="shrink-0 mb-3 z-10 mx-auto w-full flex justify-center">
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
          className={`relative flex-1 min-h-0 flex flex-col ${textClipped ? 'justify-start overflow-y-auto no-scrollbar' : 'justify-center overflow-hidden'} py-1 w-full`}
        >
          <div
            ref={textRef}
            className="block font-light text-neutral-900 font-display tracking-tight break-words"
            style={fittedTextStyle}
          >
            <span ref={textInnerRef}>{fittedText}</span>
          </div>
        </div>

      </div>
    </article>
  );
};
