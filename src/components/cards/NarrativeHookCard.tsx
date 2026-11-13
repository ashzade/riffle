import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Quote } from 'lucide-react';
import { FeedCard, TopicDirectoryItem } from '../../types';
import { SmartScrollMediaViewer } from '../media/SmartScrollMediaViewer';
import { ShareButton } from '../ShareButton';
import { FeedbackButtons } from '../FeedbackButtons';
import { getCategoryGradient } from '../../utils/categoryGradients';
import { stripCitations, sanitizeHeadlineHook } from '../../utils/textCleaner';
import { ensureTerminalPunctuation } from '../../utils/sentenceChunk';
import { telemetryQueue } from '../../services/telemetryService';

interface NarrativeHookCardProps {
  card: FeedCard;
  topic?: TopicDirectoryItem;
  isActive?: boolean;
  cardIndex?: number;
  canonicalCardId?: string;
}

function describeReasonDetail(reason: string): string {
  if (reason === 'Wildcard') return 'Selected outside your usual topics to keep discovery fresh.';
  if (reason === 'New topic') return 'Recently added topic receiving initial reader evaluation.';
  if (reason === 'Popular with readers') return 'Top-ranked globally from reader deep dives and saves.';
  return 'Matched deterministically from your recent topic activity.';
}

export const NarrativeHookCard: React.FC<NarrativeHookCardProps> = ({
  card,
  topic,
  isActive = true,
  cardIndex,
  canonicalCardId,
}) => {
  const [mediaFailed, setMediaFailed] = useState(false);
  const [reasonExpanded, setReasonExpanded] = useState(false);
  const shownReasonForRef = useRef<string | null>(null);

  useEffect(() => {
    setMediaFailed(false);
    setReasonExpanded(false);
  }, [card.id]);

  const effectiveCardId = canonicalCardId ?? topic?.cardId ?? card.id;
  const feedReason = topic?.feedReason ?? null;

  useEffect(() => {
    if (!isActive || !feedReason || !topic) return;
    const key = `${topic.id}:${feedReason}`;
    if (shownReasonForRef.current === key) return;
    shownReasonForRef.current = key;
    telemetryQueue.recordFeedReasonShown(effectiveCardId, topic.id, feedReason, 'hook');
  }, [isActive, feedReason, topic, effectiveCardId]);

  const handleReasonClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!feedReason || !topic) return;
    telemetryQueue.recordFeedReasonClicked(effectiveCardId, topic.id, feedReason, 'hook');
    setReasonExpanded((prev) => !prev);
  };

  const displayExtract = useMemo(() => {
    return ensureTerminalPunctuation(stripCitations(card.extractText));
  }, [card.extractText]);

  const displayHeadline = sanitizeHeadlineHook(card.headlineHook, card.title);

  // Requirement 1: Explicitly determine whether this slide is Mode A (Media) or Mode B (Text-Only)
  const hasMediaSource = Boolean(card.videoUrl || card.youtubeVideoId || card.mediaUrl);
  const isMediaMode = hasMediaSource && card.mediaType !== 'text_dominant' && !mediaFailed;

  // Dynamic typography sizing based on extract length - enlarged display hierarchy.
  // (docs/smartscroll-ux-ui-fixes.md #19) Mobile steps one notch smaller in
  // media mode so the text fits the reduced space below the media; sm: and up
  // keep the larger hierarchy.
  const textSizeClass = useMemo(() => {
    const len = displayExtract.length;
    if (len < 180) return 'text-base sm:text-xl md:text-2xl leading-relaxed';
    if (len < 360) return 'text-[15px] sm:text-lg md:text-xl leading-relaxed';
    if (len < 580) return 'text-sm sm:text-base md:text-lg leading-relaxed';
    return 'text-[13px] sm:text-[15px] md:text-base leading-relaxed';
  }, [displayExtract.length]);

  const reasonBlock = feedReason ? (
    <div className="mb-2 shrink-0 relative z-10">
      <button
        type="button"
        onClick={handleReasonClick}
        className="text-left text-[11px] font-sans text-amber-800/90 hover:text-amber-950 transition-colors cursor-pointer"
      >
        <span>{feedReason}</span>
      </button>
      {reasonExpanded && (
        <p className="mt-0.5 text-[11px] text-neutral-500 leading-snug">
          {describeReasonDetail(feedReason)}
        </p>
      )}
    </div>
  ) : null;

  // MODE A: Media Slide (Has Image/Video)
  if (isMediaMode) {
    return (
      <article className="relative w-full h-full bg-transparent flex flex-col justify-between px-4 sm:px-6 py-2 select-none overflow-hidden">
        <div className="flex-1 flex flex-col w-full z-10 min-h-0 overflow-hidden">
          {/* Top container: the media claims ALL remaining vertical space
              (docs/smartscroll-ux-ui-fixes.md #19 + user direction) — no dead
              space between the media and the text card. */}
          <div className="flex-1 min-h-0 w-full">
            <SmartScrollMediaViewer
              card={card}
              isActive={isActive}
              category={topic?.category}
              onMediaFailed={() => setMediaFailed(true)}
            />
          </div>

          {/* Bottom container: the text card keeps its natural size; the 45% cap
              + internal scroll is only a guard for pathologically long text. */}
          <div className="shrink-0 w-full flex flex-col justify-end items-center py-2 sm:py-3 max-h-[45%] overflow-y-auto no-scrollbar">
            <div className="w-full bg-white/95 backdrop-blur-md rounded-3xl border border-neutral-200/90 shadow-sm px-6 py-4 sm:px-9 sm:py-7 flex flex-col max-h-full overflow-y-auto no-scrollbar">
              {/* Header row: metadata + always-visible Feedback & Share */}
              <div className="flex items-center gap-1.5 mb-2 sm:mb-2.5 text-[10px] font-mono uppercase tracking-widest text-neutral-400 shrink-0">
                <Quote className="w-3.5 h-3.5 text-amber-600/80 shrink-0" />
                <span className="min-w-0 truncate">{card.focusTag || 'PRIMARY OVERVIEW'}</span>
                {topic && (
                  <div className="ml-auto flex items-center gap-1.5 shrink-0">
                    <FeedbackButtons cardId={effectiveCardId} topicId={topic.id} />
                    <ShareButton card={card} topic={topic} cardIndex={cardIndex} />
                  </div>
                )}
              </div>

              {reasonBlock}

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
          {/* Header row: metadata + always-visible Feedback & Share */}
          <div className="flex items-center gap-2 mb-3 text-[11px] font-mono uppercase tracking-widest text-neutral-400 shrink-0 relative z-10">
            <Quote className="w-4 h-4 text-amber-600/80 shrink-0" />
            <span className="min-w-0 truncate">{card.focusTag || 'PRIMARY OVERVIEW'}</span>
            {topic && (
              <div className="ml-auto flex items-center gap-1.5 shrink-0">
                <FeedbackButtons cardId={effectiveCardId} topicId={topic.id} />
                <ShareButton card={card} topic={topic} cardIndex={cardIndex} />
              </div>
            )}
          </div>

          {reasonBlock}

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
