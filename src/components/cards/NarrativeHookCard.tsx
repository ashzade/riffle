import React, { useState, useEffect, useMemo } from 'react';
import { Sparkles } from 'lucide-react';
import { FeedCard, TopicDirectoryItem } from '../../types';
import { SmartScrollMediaViewer } from '../media/SmartScrollMediaViewer';
import { ShareButton } from '../ShareButton';
import { getCategoryGradient } from '../../utils/categoryGradients';
import { stripCitations, sanitizeHeadlineHook } from '../../utils/textCleaner';
import { getFontBracket, ensureTerminalPunctuation } from '../../utils/sentenceChunk';

interface NarrativeHookCardProps {
  card: FeedCard;
  topic?: TopicDirectoryItem;
  isActive?: boolean;
}

export const NarrativeHookCard: React.FC<NarrativeHookCardProps> = ({
  card,
  topic,
  isActive = true,
}) => {
  const [mediaFailed, setMediaFailed] = useState(false);
  useEffect(() => {
    setMediaFailed(false);
  }, [card.id]);

  const displayExtract = useMemo(() => {
    return ensureTerminalPunctuation(stripCitations(card.extractText));
  }, [card.extractText]);

  const displayHeadline = sanitizeHeadlineHook(card.headlineHook, card.title);

  // Requirement 1: Explicitly determine whether this slide is Mode A (Media) or Mode B (Text-Only)
  const hasMediaSource = Boolean(card.videoUrl || card.youtubeVideoId || card.mediaUrl);
  const isMediaMode = hasMediaSource && card.mediaType !== 'text_dominant' && !mediaFailed;

  const fontBracket = useMemo(() => getFontBracket(displayExtract.length), [displayExtract.length]);

  // MODE A: Media Slide (Has Image/Video)
  if (isMediaMode) {
    return (
      <article className="relative w-full h-full bg-transparent flex flex-col justify-between px-4 sm:px-6 py-1.5 select-none overflow-hidden">
        <div className="flex-1 flex flex-col justify-start gap-2.5 sm:gap-3 w-full z-10 overflow-hidden">
          {/* Top container: Displays the image/video asset */}
          <div className="shrink-0 w-full">
            <SmartScrollMediaViewer
              card={card}
              isActive={isActive}
              category={topic?.category}
              onMediaFailed={() => setMediaFailed(true)}
            />
          </div>

          {/* Bottom container: Displays the text card */}
          <div className="bg-white/95 backdrop-blur-md rounded-2xl border border-neutral-200/90 shadow-xs px-6 py-4 flex flex-col flex-1 min-h-[90px] max-h-[30dvh] overflow-y-auto no-scrollbar">
            {/* my-auto centers content when it fits, but pins it to the top when it
                overflows (justify-center would clip the top out of scroll reach) */}
            <div className="my-auto">
            {/* Requirement 3: Single metadata tag strictly inside main text card header */}
            <div className="flex items-center gap-1.5 mb-2 text-[10px] font-mono uppercase tracking-widest text-neutral-400 shrink-0">
              <Sparkles className="w-3.5 h-3.5 text-amber-500/80" />
              <span>{card.focusTag || 'PRIMARY OVERVIEW'}</span>
              {topic && (
                <div className="ml-auto">
                  <ShareButton card={card} topic={topic} />
                </div>
              )}
            </div>

            {/* Topic title: H1 styling, larger than the card text for visual hierarchy */}
            {topic && (
              <h1
                className="truncate font-display font-bold text-neutral-900 leading-[1.2] mb-1.5 shrink-0"
                style={{ fontSize: { short: '1.75rem', medium: '1.5rem', long: '1.25rem' }[fontBracket.category] }}
                title={topic.displayName}
              >
                {topic.displayName}
              </h1>
            )}

            <p
              className="text-neutral-900 font-sans tracking-normal select-text leading-relaxed break-words"
              style={{
                fontSize: fontBracket.fontSize,
                lineHeight: fontBracket.lineHeight,
              }}
            >
              {displayExtract}
            </p>
            </div>
          </div>
        </div>
      </article>
    );
  }

  // MODE B: Text-Only Slide (No Image/Video)
  // Hide/Unmount the top media container completely!
  // Expand primary text card to take center stage with styled typography and subtle background mesh gradient.
  return (
    <article className={`relative w-full h-full ${getCategoryGradient(topic?.category)} flex flex-col justify-center px-4 sm:px-6 py-4 select-none overflow-hidden`}>
      <div className="w-full my-auto z-10">
        <div className="bg-white/95 backdrop-blur-md rounded-3xl border border-neutral-200/90 shadow-sm px-7 py-8 sm:px-10 sm:py-12 flex flex-col min-h-[320px] sm:min-h-[380px] max-h-[70vh] overflow-y-auto no-scrollbar relative">
          {/* Subtle ambient mesh gradients — clipped to the card box so the
              negative offsets never add phantom scroll space to the
              overflow-y-auto container (that let text be dragged outside the card) */}
          <div className="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden="true">
            <div className="absolute -top-16 -right-16 w-60 h-60 bg-amber-500/5 rounded-full blur-3xl" />
            <div className="absolute -bottom-16 -left-16 w-60 h-60 bg-indigo-500/5 rounded-full blur-3xl" />
          </div>

          {/* my-auto centers content when it fits, but pins it to the top when it
              overflows (justify-center would clip the top out of scroll reach) */}
          <div className="my-auto relative z-10">
          {/* Requirement 3: Single metadata tag strictly inside main text card header */}
          <div className="flex items-center gap-2 mb-3 text-[11px] font-mono uppercase tracking-widest text-neutral-400 shrink-0 relative z-10">
            <Sparkles className="w-4 h-4 text-amber-500/80" />
            <span>{card.focusTag || 'PRIMARY OVERVIEW'}</span>
            {topic && (
              <div className="ml-auto">
                <ShareButton card={card} topic={topic} />
              </div>
            )}
          </div>

          <h1 className="text-2xl sm:text-3xl md:text-4xl font-display font-bold tracking-tight text-neutral-950 leading-[1.2] mb-4 break-words relative z-10">
            {displayHeadline}
          </h1>

          <p className="text-lg sm:text-xl md:text-2xl font-display italic text-neutral-900 leading-[1.42] select-text break-words relative z-10">
            "{displayExtract}"
          </p>
          </div>
        </div>
      </div>
    </article>
  );
};
