import React, { useState, useEffect, useMemo, useRef } from 'react';
import { ExternalLink, Quote } from 'lucide-react';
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
  const topicTitle = topic?.displayName || displayHeadline;
  const sourceLabel = topic?.sourceLabel || 'Wiki';
  const sourceUrl = card.sourceUrl || topic?.cards[0]?.sourceUrl;

  const handleWikiClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (topic) {
      telemetryQueue.recordWikiClick(effectiveCardId, topic.id);
    }
  };

  // Determine whether this slide is Mode A (Media) or Mode B (Text-Only)
  const hasMediaSource = Boolean(card.videoUrl || card.youtubeVideoId || card.mediaUrl);
  const isMediaMode = hasMediaSource && card.mediaType !== 'text_dominant' && !mediaFailed;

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

  const metadataRow = (
    <div className="flex items-center justify-between gap-2 mb-3 shrink-0 flex-wrap">
      <div className="inline-flex items-center gap-1.5 min-w-0 text-[10px] font-mono uppercase tracking-widest text-neutral-500">
        <Quote className="w-3.5 h-3.5 text-amber-600/80 shrink-0" />
        <span className="truncate">{topic?.category || card.focusTag || 'PRIMARY OVERVIEW'}</span>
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

            {reasonBlock}

            {/* Zone 3: Fact / Blurb Body */}
            <p className="text-[15px] sm:text-base leading-[1.55] text-[#333333] font-sans select-text break-words">
              {displayExtract}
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

          {reasonBlock}

          {/* Zone 3: Editorial Blurb Body */}
          <div className="my-auto py-2">
            <p className="text-lg sm:text-xl font-display italic text-[#333333] leading-[1.5] select-text break-words">
              "{displayExtract}"
            </p>
          </div>
        </div>
      </div>
    </article>
  );
};
