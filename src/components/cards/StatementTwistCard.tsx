import React, { useState, useEffect, useMemo } from 'react';
import { ExternalLink, Quote } from 'lucide-react';
import { FeedCard, TopicDirectoryItem } from '../../types';
import { SmartScrollMediaViewer } from '../media/SmartScrollMediaViewer';
import { ShareButton } from '../ShareButton';
import { FeedbackButtons } from '../FeedbackButtons';
import { getCategoryGradient } from '../../utils/categoryGradients';
import { stripCitations } from '../../utils/textCleaner';
import { ensureTerminalPunctuation } from '../../utils/sentenceChunk';
import { telemetryQueue } from '../../services/telemetryService';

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

  const topicTitle = topic?.displayName || card.title;
  const sourceLabel = topic?.sourceLabel || 'Wiki';
  const sourceUrl = card.sourceUrl || topic?.cards[0]?.sourceUrl;
  const categoryLabel = card.arcStage
    ? card.arcStage.toUpperCase()
    : card.focusTag || topic?.category || 'ARCHIVAL DETAIL';

  const handleWikiClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (topic) {
      telemetryQueue.recordWikiClick(effectiveCardId, topic.id);
    }
  };

  // Determine whether this slide is Mode A (Media) or Mode B (Text-Only)
  const hasMediaSource = Boolean(card.videoUrl || card.youtubeVideoId || card.mediaUrl);
  const isMediaMode = hasMediaSource && card.mediaType !== 'text_dominant' && !suppressMedia && !mediaFailed;

  const metadataRow = (
    <div className="flex items-center justify-between gap-2 mb-3 shrink-0 flex-wrap">
      <div className="inline-flex items-center gap-1.5 min-w-0 text-[10px] font-mono uppercase tracking-widest text-neutral-500">
        <Quote className="w-3.5 h-3.5 text-amber-600/80 shrink-0" />
        <span className="truncate">{categoryLabel}</span>
      </div>

      {topic && (
        <div className="flex items-center gap-1.5 shrink-0 ml-auto">
          <FeedbackButtons cardId={effectiveCardId} topicId={topic.id} />
          <ShareButton card={card} topic={topic} cardIndex={cardIndex} />
        </div>
      )}
    </div>
  );

  // MODE A: Full-Bleed Media + Overlapping Bottom Sheet
  if (isMediaMode) {
    return (
      <article className="relative w-full h-full bg-neutral-950 flex flex-col justify-end select-none overflow-hidden">
        {/* Background Media Layer (z-0): edge-to-edge, tucks 28px behind sheet corners */}
        <div className="flex-1 min-h-[42%] w-full relative z-0 -mb-7 overflow-hidden">
          <SmartScrollMediaViewer
            card={card}
            isActive={isActive}
            category={topic?.category}
            onMediaFailed={() => setMediaFailed(true)}
          />
        </div>

        {/* Bottom Overlay Content Sheet (z-10) */}
        <div className="relative z-10 shrink-0 w-full min-h-[34%] max-h-[58%] bg-[#FAFAFA] rounded-t-[28px] shadow-[0_-8px_24px_rgba(0,0,0,0.08)] flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-5 sm:px-6 pt-5 sm:pt-6 pb-3 flex flex-col">
            {/* Zone 1: Topic Title + source link (inline, right side) */}
            <div className="flex items-start justify-between gap-2 mb-2.5 shrink-0">
              <h1
                className="flex-1 min-w-0 font-display font-bold text-[#1A1A1A] leading-[1.2] text-xl sm:text-2xl tracking-tight line-clamp-2 text-balance"
                title={topicTitle}
              >
                {topicTitle}
              </h1>
              {topic && sourceUrl && (
                <a
                  href={sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={handleWikiClick}
                  className="inline-flex items-center gap-1 h-7 px-2.5 rounded-full border border-[#E2E2E2] hover:border-neutral-900 bg-white text-[10px] font-mono uppercase tracking-wider text-neutral-800 hover:text-neutral-950 transition-colors cursor-pointer shrink-0 active:scale-95"
                  title={`Read full article on ${sourceLabel}`}
                  aria-label={`Read full article on ${sourceLabel}`}
                >
                  <span>{sourceLabel}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>

            {/* Zone 2: Metadata Row */}
            {metadataRow}

            {/* Zone 3: Fact / Blurb Body */}
            <p className="text-[15px] sm:text-base leading-[1.55] text-[#333333] font-sans select-text break-words">
              {cleanText}
            </p>
          </div>
        </div>
      </article>
    );
  }

  // MODE B: Text-Only Slide over Category Gradient Backdrop
  return (
    <article className={`relative w-full h-full ${getCategoryGradient(topic?.category)} flex flex-col justify-end select-none overflow-hidden`}>
      <div className="mt-auto relative z-10 w-full min-h-[72%] max-h-[88%] bg-[#FAFAFA] rounded-t-[28px] shadow-[0_-8px_24px_rgba(0,0,0,0.08)] flex flex-col overflow-hidden">
        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-5 sm:px-6 pt-6 sm:pt-7 pb-4 flex flex-col">
          {/* Zone 1: Topic Title + source link (inline, right side) */}
          <div className="flex items-start justify-between gap-2 mb-3 shrink-0">
            <h1
              className="flex-1 min-w-0 font-display font-bold text-[#1A1A1A] leading-[1.2] text-2xl sm:text-3xl tracking-tight text-balance"
              title={topicTitle}
            >
              {topicTitle}
            </h1>
            {topic && sourceUrl && (
              <a
                href={sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={handleWikiClick}
                className="inline-flex items-center gap-1 h-7 px-2.5 rounded-full border border-[#E2E2E2] hover:border-neutral-900 bg-white text-[10px] font-mono uppercase tracking-wider text-neutral-800 hover:text-neutral-950 transition-colors cursor-pointer shrink-0 active:scale-95"
                title={`Read full article on ${sourceLabel}`}
                aria-label={`Read full article on ${sourceLabel}`}
              >
                <span>{sourceLabel}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>

          {/* Zone 2: Metadata Row */}
          {metadataRow}

          {/* Zone 3: Editorial Statement Body */}
          <div className="my-auto py-2">
            <p className="text-lg sm:text-xl md:text-2xl font-display font-light text-[#333333] leading-[1.45] tracking-tight select-text break-words">
              {cleanText}
            </p>
          </div>
        </div>
      </div>
    </article>
  );
};
