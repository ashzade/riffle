import React, { useState, useEffect, useMemo } from 'react';
import { ExternalLink, Quote } from 'lucide-react';
import { FeedCard, TopicDirectoryItem } from '../../types';
import { RiffleMediaViewer } from '../media/RiffleMediaViewer';
import { ShareButton } from '../ShareButton';
import { FeedbackButtons } from '../FeedbackButtons';
import { getCategoryGradient } from '../../utils/categoryGradients';
import { stripCitations } from '../../utils/textCleaner';
import { ensureTerminalPunctuation } from '../../utils/sentenceChunk';
import { telemetryQueue } from '../../services/telemetryService';
import { ReplacementMedia } from '../../services/mediaSuppression';

interface StatementTwistCardProps {
  card: FeedCard;
  topic?: TopicDirectoryItem;
  isActive?: boolean;
  suppressMedia?: boolean;
  cardIndex?: number;
  canonicalCardId?: string;
  /** User tapped REPORT in the info sheet (docs/media-reporting.md) */
  onMediaReported?: () => void;
  /** Server cascade resolved a replacement asset for a reported card */
  onMediaReplaced?: (media: ReplacementMedia) => void;
}

export const StatementTwistCard: React.FC<StatementTwistCardProps> = ({
  card,
  topic,
  isActive = true,
  suppressMedia = false,
  cardIndex,
  canonicalCardId,
  onMediaReported,
  onMediaReplaced,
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
  // Content-derived label only (fallback FACT) — never slot-forced from positional arcStage.
  const categoryLabel = (card.focusTag || 'FACT').toUpperCase();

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
      <div className="inline-flex items-center gap-1.5 min-w-0 text-[11px] sm:text-[12px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
        <Quote className="w-3.5 h-3.5 text-[#F2B138] shrink-0" />
        <span className="truncate">{categoryLabel}</span>
      </div>

      {topic && (
        <div className="flex items-center gap-1.5 shrink-0 ml-auto">
          <FeedbackButtons
            cardId={effectiveCardId}
            topicId={topic.id}
            feedPool={topic.feedPool}
            isResurfaced={topic.isResurfaced}
            features={{
              score: card.score,
              focusTag: categoryLabel,
              labelSource: card.labelSource,
              sourceLabel,
              qualityVersion: topic.qualityVersion,
              cardType: card.cardType,
            }}
          />
          <ShareButton card={card} topic={topic} cardIndex={cardIndex} />
        </div>
      )}
    </div>
  );

  // MODE A: Full-Bleed Media + Overlapping Bottom Sheet
  if (isMediaMode) {
    return (
      <article className="relative w-full h-full bg-[#10231A] flex flex-col justify-end select-none overflow-hidden">
        {/* Background Media Layer (z-0): edge-to-edge, tucks 28px behind sheet corners */}
        <div className="flex-1 min-h-[42%] w-full relative z-0 -mb-7 overflow-hidden">
          <RiffleMediaViewer
            card={card}
            isActive={isActive}
            category={topic?.category}
            topicId={topic?.id}
            sourceUrl={sourceUrl}
            onMediaFailed={() => setMediaFailed(true)}
            onMediaReported={onMediaReported}
            onMediaReplaced={onMediaReplaced}
          />
        </div>

        {/* Bottom Overlay Content Sheet (z-10) */}
        <div className="relative z-10 shrink-0 w-full min-h-[34%] max-h-[58%] bg-[#F7F5EE] rounded-t-[28px] shadow-[0_-8px_24px_rgba(16,35,26,0.12)] flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-5 sm:px-6 pt-5 sm:pt-6 pb-3 flex flex-col">
            {/* Zone 1: Topic Title + source link (inline, right side) */}
            <div className="flex items-start justify-between gap-2 mb-2.5 shrink-0">
              <h1
                className="flex-1 min-w-0 font-display font-semibold text-[#10231A] leading-[1.1] text-xl sm:text-2xl tracking-tight line-clamp-2 text-balance"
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
                  className="inline-flex items-center gap-1 h-7 px-2.5 rounded-full border border-[#10231A]/15 hover:border-[#1F7A4D] bg-[#F7F5EE] text-[10px] font-mono font-medium uppercase tracking-[0.14em] text-[#10231A] hover:text-[#1F7A4D] transition-colors cursor-pointer shrink-0 active:scale-95"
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

            {/* Zone 3: Fact / Blurb Body (DM Sans Regular, never light) */}
            <p className="text-[16px] sm:text-[17px] leading-[1.6] text-[#10231A] font-sans font-normal select-text break-words">
              {cleanText}
            </p>
          </div>
        </div>
      </article>
    );
  }

  // MODE B: Framed Content-Hugging Card over Category Gradient Backdrop
  return (
    <article className={`relative w-full h-full ${getCategoryGradient(topic?.category)} flex flex-col items-center justify-center p-4 sm:p-8 select-none overflow-hidden`}>
      <div className="relative z-10 w-full max-w-xl max-h-full bg-[#F7F5EE] rounded-[24px] sm:rounded-[28px] shadow-[0_12px_32px_rgba(16,35,26,0.08)] flex flex-col overflow-hidden">
        <div className="min-h-0 overflow-y-auto no-scrollbar px-5 sm:px-8 py-6 sm:py-8 flex flex-col">
          {/* Zone 1: Topic Title + source link (inline, right side) */}
          <div className="flex items-start justify-between gap-3 mb-2.5 shrink-0">
            <h1
              className="flex-1 min-w-0 font-display font-semibold text-[#10231A] leading-[1.12] text-xl sm:text-2xl tracking-tight text-balance"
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
                className="inline-flex items-center gap-1 h-7 px-2.5 rounded-full border border-[#10231A]/15 hover:border-[#1F7A4D] bg-[#F7F5EE] text-[10px] font-mono font-medium uppercase tracking-[0.14em] text-[#10231A] hover:text-[#1F7A4D] transition-colors cursor-pointer shrink-0 active:scale-95"
                title={`Read full article on ${sourceLabel}`}
                aria-label={`Read full article on ${sourceLabel}`}
              >
                <span>{sourceLabel}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>

          {/* Zone 2: Metadata Row */}
          <div className="flex items-center justify-between gap-2 shrink-0 flex-wrap">
            <div className="inline-flex items-center gap-1.5 min-w-0 text-[11px] sm:text-[12px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
              <Quote className="w-3.5 h-3.5 text-[#1F7A4D] shrink-0" />
              <span className="truncate">{categoryLabel}</span>
            </div>

            {topic && (
              <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                <FeedbackButtons
                  cardId={effectiveCardId}
                  topicId={topic.id}
                  feedPool={topic.feedPool}
                  isResurfaced={topic.isResurfaced}
                  features={{
                    score: card.score,
                    focusTag: categoryLabel,
                    labelSource: card.labelSource,
                    sourceLabel,
                    qualityVersion: topic.qualityVersion,
                    cardType: card.cardType,
                  }}
                />
                <ShareButton card={card} topic={topic} cardIndex={cardIndex} />
              </div>
            )}
          </div>

          <hr className="border-0 border-t border-[#10231A]/10 my-4 sm:my-5 shrink-0" />

          {/* Zone 3: Editorial Statement Body (DM Sans Regular, never light) */}
          <p className="max-w-[54ch] text-[18px] sm:text-[21px] font-sans font-normal text-[#10231A] leading-[1.58] select-text break-words">
            {cleanText}
          </p>
        </div>
      </div>
    </article>
  );
};
