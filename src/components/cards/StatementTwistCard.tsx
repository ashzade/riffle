import React, { useState, useEffect, useMemo } from 'react';
import { Quote } from 'lucide-react';
import { FeedCard, TopicDirectoryItem } from '../../types';
import { SmartScrollMediaViewer } from '../media/SmartScrollMediaViewer';
import { ShareButton } from '../ShareButton';
import { FeedbackButtons } from '../FeedbackButtons';
import { getCategoryGradient } from '../../utils/categoryGradients';
import { stripCitations } from '../../utils/textCleaner';
import { ensureTerminalPunctuation } from '../../utils/sentenceChunk';

interface StatementTwistCardProps {
  card: FeedCard;
  topic?: TopicDirectoryItem;
  isActive?: boolean;
  suppressMedia?: boolean;
  cardIndex?: number;
  canonicalCardId?: string;
}

export const StatementTwistCard: React.FC<StatementTwistCardProps> = ({
  card,
  topic,
  isActive = true,
  suppressMedia = false,
  cardIndex,
  canonicalCardId,
}) => {
  const [mediaFailed, setMediaFailed] = useState(false);
  useEffect(() => {
    setMediaFailed(false);
  }, [card.id]);

  const effectiveCardId = canonicalCardId ?? topic?.cardId ?? card.id;

  const cleanText = useMemo(() => {
    return ensureTerminalPunctuation(stripCitations(card.extractText));
  }, [card.extractText]);

  // Requirement 1: Explicitly determine whether this slide is Mode A (Media) or Mode B (Text-Only)
  const hasMediaSource = Boolean(card.videoUrl || card.youtubeVideoId || card.mediaUrl);
  const isMediaMode = hasMediaSource && card.mediaType !== 'text_dominant' && !suppressMedia && !mediaFailed;

  // Dynamic typography sizing matching text-only card aesthetics - enlarged display font.
  // (docs/smartscroll-ux-ui-fixes.md #19) Mobile steps one notch smaller in media
  // mode so the text fits the reduced space below the media; sm: and up unchanged.
  const statementTypographyClass = useMemo(() => {
    const len = cleanText.length;
    if (len < 130) {
      return 'text-xl sm:text-3xl md:text-4xl font-display font-light text-neutral-900 leading-[1.3] tracking-tight';
    }
    if (len < 220) {
      return 'text-lg sm:text-2xl md:text-3xl font-display font-light text-neutral-900 leading-[1.36] tracking-tight';
    }
    if (len < 360) {
      return 'text-base sm:text-xl md:text-2xl font-display font-light text-neutral-900 leading-[1.4] tracking-tight';
    }
    return 'text-[15px] sm:text-lg md:text-xl font-display font-light text-neutral-900 leading-relaxed tracking-tight';
  }, [cleanText.length]);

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
            <div className="w-full bg-white/95 backdrop-blur-md rounded-3xl border border-neutral-200/90 shadow-sm px-6 py-4 sm:px-9 sm:py-8 flex flex-col max-h-full overflow-y-auto no-scrollbar">
              {/* Metadata tag strictly inside main text card header + always-visible Feedback & Share */}
              <div className="flex items-center gap-1.5 mb-3 sm:mb-4 text-[10px] font-mono uppercase tracking-widest text-neutral-400 shrink-0">
                <Quote className="w-3.5 h-3.5 text-amber-600/80 shrink-0" />
                <span className="min-w-0 truncate">{card.arcStage ? card.arcStage.toUpperCase() : card.focusTag || 'ARCHIVAL DETAIL'}</span>
                {topic && (
                  <div className="ml-auto flex items-center gap-1.5 shrink-0">
                    <FeedbackButtons cardId={effectiveCardId} topicId={topic.id} />
                    <ShareButton card={card} topic={topic} cardIndex={cardIndex} />
                  </div>
                )}
              </div>

              <p className={`select-text break-words ${statementTypographyClass}`}>
                {cleanText}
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
        <div className="bg-white/95 backdrop-blur-md rounded-3xl border border-neutral-200/90 shadow-sm px-7 py-8 sm:px-10 sm:py-12 flex flex-col min-h-[300px] sm:min-h-[360px] max-h-[68vh] overflow-y-auto no-scrollbar relative">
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
          {/* Single Source of Truth for Metadata strictly in text card header + always-visible Feedback & Share */}
          <div className="flex items-center gap-2 mb-4 text-[11px] font-mono uppercase tracking-widest text-neutral-400 shrink-0 relative z-10">
            <Quote className="w-4 h-4 text-amber-600/80 shrink-0" />
            <span className="min-w-0 truncate">{card.arcStage ? card.arcStage.toUpperCase() : card.focusTag || 'SCIENTIFIC PHENOMENON'}</span>
            {topic && (
              <div className="ml-auto flex items-center gap-1.5 shrink-0">
                <FeedbackButtons cardId={effectiveCardId} topicId={topic.id} />
                <ShareButton card={card} topic={topic} cardIndex={cardIndex} />
              </div>
            )}
          </div>

          {/* Expanded styled typography with larger font sizing */}
          <p className="text-xl sm:text-2xl md:text-3xl font-display font-light text-neutral-900 leading-[1.38] tracking-tight select-text relative z-10 break-words">
            {cleanText}
          </p>
          </div>
        </div>
      </div>
    </article>
  );
};
