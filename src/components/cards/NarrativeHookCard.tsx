import React, { useState, useEffect, useMemo } from 'react';
import { ArrowRight, Quote } from 'lucide-react';
import { FeedCard, TopicDirectoryItem } from '../../types';
import { SmartScrollMediaViewer } from '../media/SmartScrollMediaViewer';
import { ShareButton } from '../ShareButton';
import { getCategoryGradient } from '../../utils/categoryGradients';
import { stripCitations, sanitizeHeadlineHook } from '../../utils/textCleaner';
import { ensureTerminalPunctuation, splitSentences } from '../../utils/sentenceChunk';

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

  // (docs/smartscroll-ux-ui-fixes.md #11) The hook must read in ~3 lines, not
  // as a wall of text: show the first 1–2 sentences and tuck the rest behind
  // an obvious "Read the full hook →" action.
  const [hookExpanded, setHookExpanded] = useState(false);
  useEffect(() => {
    setHookExpanded(false);
  }, [card.id]);

  const hookPreview = useMemo(() => {
    const sentences = splitSentences(displayExtract);
    if (sentences.length <= 1) return displayExtract;
    const two = `${sentences[0]} ${sentences[1]}`.trim();
    // Two sentences that would still be a block → preview just the first.
    return two.length > 220 ? sentences[0] : two;
  }, [displayExtract]);

  const hookIsLong = displayExtract.trim().length > hookPreview.trim().length;
  const visibleExtract = hookIsLong && !hookExpanded ? hookPreview : displayExtract;

  // Requirement 1: Explicitly determine whether this slide is Mode A (Media) or Mode B (Text-Only)
  const hasMediaSource = Boolean(card.videoUrl || card.youtubeVideoId || card.mediaUrl);
  const isMediaMode = hasMediaSource && card.mediaType !== 'text_dominant' && !mediaFailed;

  // Dynamic typography sizing based on extract length - enlarged display hierarchy
  const textSizeClass = useMemo(() => {
    const len = displayExtract.length;
    if (len < 180) return 'text-lg sm:text-xl md:text-2xl leading-relaxed';
    if (len < 360) return 'text-base sm:text-lg md:text-xl leading-relaxed';
    if (len < 580) return 'text-[15px] sm:text-base md:text-lg leading-relaxed';
    return 'text-[14px] sm:text-[15px] md:text-base leading-relaxed';
  }, [displayExtract.length]);

  // MODE A: Media Slide (Has Image/Video)
  if (isMediaMode) {
    return (
      <article className="relative w-full h-full bg-transparent flex flex-col justify-between px-4 sm:px-6 py-2 select-none overflow-hidden">
        <div className="flex-1 flex flex-col justify-between w-full z-10 min-h-0 overflow-hidden">
          {/* Top container: Displays the image/video asset */}
          <div className="shrink-0 w-full">
            <SmartScrollMediaViewer
              card={card}
              isActive={isActive}
              category={topic?.category}
              onMediaFailed={() => setMediaFailed(true)}
            />
          </div>

          {/* Bottom container: Vertically centered between the media and the footer bar */}
          <div className="flex-1 min-h-0 w-full flex flex-col justify-center items-center py-2 sm:py-3">
            <div className="w-full bg-white/95 backdrop-blur-md rounded-3xl border border-neutral-200/90 shadow-sm px-7 py-6 sm:px-9 sm:py-7 flex flex-col max-h-full overflow-y-auto no-scrollbar">
              {/* Requirement 3: Single metadata tag strictly inside main text card header */}
              <div className="flex items-center gap-1.5 mb-2 sm:mb-2.5 text-[10px] font-mono uppercase tracking-widest text-neutral-400 shrink-0">
                <Quote className="w-3.5 h-3.5 text-amber-600/80" />
                <span>{card.focusTag || 'PRIMARY OVERVIEW'}</span>
                {topic && (
                  <div className="ml-auto">
                    <ShareButton card={card} topic={topic} />
                  </div>
                )}
              </div>

              {/* Topic title: Clean header styling with prominent display */}
              {topic && (
                <h1
                  className="font-display font-bold text-neutral-950 leading-tight mb-2 sm:mb-2.5 shrink-0 text-xl sm:text-2xl md:text-3xl line-clamp-2"
                  title={topic.displayName}
                >
                  {topic.displayName}
                </h1>
              )}

              <p className={`text-neutral-800 font-sans tracking-normal select-text break-words ${textSizeClass}`}>
                {visibleExtract}
              </p>
              {hookIsLong && !hookExpanded && (
                <button
                  onClick={() => setHookExpanded(true)}
                  className="mt-3 inline-flex items-center gap-1 self-start text-xs font-mono uppercase tracking-widest text-neutral-900 border-b border-neutral-300 hover:border-neutral-900 pb-0.5 transition-colors cursor-pointer shrink-0"
                >
                  Read the full hook <ArrowRight className="w-3 h-3" />
                </button>
              )}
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
            <Quote className="w-4 h-4 text-amber-600/80" />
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
            "{visibleExtract}"
          </p>
          {hookIsLong && !hookExpanded && (
            <button
              onClick={() => setHookExpanded(true)}
              className="mt-4 inline-flex items-center gap-1 text-xs font-mono uppercase tracking-widest text-neutral-900 border-b border-neutral-300 hover:border-neutral-900 pb-0.5 transition-colors cursor-pointer relative z-10"
            >
              Read the full hook <ArrowRight className="w-3 h-3" />
            </button>
          )}
          </div>
        </div>
      </div>
    </article>
  );
};
