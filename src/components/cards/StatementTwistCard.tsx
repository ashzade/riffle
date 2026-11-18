import React, { useState, useEffect, useMemo } from 'react';
import { ExternalLink, Quote } from 'lucide-react';
import { FeedCard, TopicDirectoryItem } from '../../types';
import { RiffleMediaViewer } from '../media/RiffleMediaViewer';
import { ShareButton } from '../ShareButton';
import { SaveButton } from '../SaveButton';
import { FeedbackButtons } from '../FeedbackButtons';
import { getCategoryGradient } from '../../utils/categoryGradients';
import { stripCitations } from '../../utils/textCleaner';
import { ensureTerminalPunctuation } from '../../utils/sentenceChunk';
import { telemetryQueue } from '../../services/telemetryService';
import { ReplacementMedia } from '../../services/mediaSuppression';
import { useLayoutMode } from '../../hooks/useLayoutMode';
import { WideCardFooter } from '../WideCardFooterControls';

interface StatementTwistCardProps {
  card: FeedCard;
  topic?: TopicDirectoryItem;
  isActive?: boolean;
  suppressMedia?: boolean;
  cardIndex?: number;
  totalCards?: number;
  canonicalCardId?: string;
  /** User tapped REPORT in the info sheet (docs/media-reporting.md) */
  onMediaReported?: () => void;
  /** Server cascade resolved a replacement asset for a reported card */
  onMediaReplaced?: (media: ReplacementMedia) => void;
  /**
   * V1 "Keep reading" (docs/v2/phase_4 task 4): unobtrusive trigger shown on
   * the last fact slide when the article continues past this deck.
   */
  showKeepReading?: boolean;
  keepReadingLoading?: boolean;
  onKeepReading?: () => void;
  /** Wide-screen footer callbacks */
  onPrevFact?: () => void;
  onNextFact?: () => void;
  onScrollNextTopic?: () => void;
  isLoadingNextTopic?: boolean;
  onMediaFailed?: () => void;
  /** V1 device-only Save toggle (docs/v2/phase_5 task 2). */
  saved?: boolean;
  onToggleSave?: (topicId: string) => void;
}

export const StatementTwistCard: React.FC<StatementTwistCardProps> = ({
  card,
  topic,
  isActive = true,
  suppressMedia = false,
  cardIndex = 0,
  totalCards = 1,
  canonicalCardId,
  onMediaReported,
  onMediaReplaced,
  showKeepReading,
  keepReadingLoading,
  onKeepReading,
  onPrevFact,
  onNextFact,
  onScrollNextTopic,
  isLoadingNextTopic = false,
  onMediaFailed,
  saved = false,
  onToggleSave,
}) => {
  const { isWide, isDesktop } = useLayoutMode();
  const saveTopicId = canonicalCardId ?? (topic?.cardId ?? topic?.id);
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

  // V1 (docs/v2/phase_4 task 4): "Keep reading" trigger on the last fact
  // slide. The loading state flips inline under 100ms (App sets it
  // synchronously on click).
  const keepReadingButton = showKeepReading && onKeepReading ? (
    <button
      type="button"
      onClick={onKeepReading}
      disabled={keepReadingLoading}
      className="mt-3 shrink-0 inline-flex items-center gap-1.5 text-[13px] font-sans font-medium text-[#1F7A4D] hover:text-[#10231A] disabled:opacity-60 transition-colors cursor-pointer disabled:cursor-wait"
      aria-label="Keep reading — load the next chapter"
    >
      {keepReadingLoading ? (
        <>
          <span
            className="w-3 h-3 rounded-full border-[1.5px] border-[#1F7A4D]/30 border-t-[#1F7A4D] animate-spin"
            aria-hidden
          />
          Loading…
        </>
      ) : (
        'Keep reading ↓'
      )}
    </button>
  ) : null;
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
          <SaveButton topicId={saveTopicId} saved={saved} onToggle={onToggleSave} />
        </div>
      )}
    </div>
  );

  // ============================================================================
  // WIDE-SCREEN LAYOUTS (Tablet Landscape 768–1199px + Desktop 1200px+)
  // ============================================================================
  if (isWide) {
    const wideSourceLink = topic && sourceUrl ? (
      <a
        href={sourceUrl}
        target="_blank"
        rel="noopener noreferrer"
        onClick={handleWikiClick}
        className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full border border-[#C9CFC8] hover:border-[#1F7A4D] bg-transparent text-[11px] font-mono font-medium uppercase tracking-[0.08em] text-[#10231A] hover:text-[#1F7A4D] transition-colors cursor-pointer shrink-0 whitespace-nowrap active:scale-95 focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
        title={`Read full article on ${sourceLabel}`}
        aria-label={`Read full article on ${sourceLabel}`}
      >
        <span>{sourceLabel}</span>
        <ExternalLink className="w-3.5 h-3.5 shrink-0" />
      </a>
    ) : null;

    if (isMediaMode) {
      return (
        <article className="w-full h-full max-w-[1440px] mx-auto px-8 pb-6 xl:px-12 xl:pb-10 grid grid-cols-2 xl:grid-cols-[1.3fr_1fr] gap-7 xl:gap-12 min-h-0 select-none overflow-hidden">
          {/* Left Column: Media Pane */}
          <div className="relative min-h-0 min-w-0 h-full rounded-[28px] overflow-hidden bg-[#C8D2D8]">
            <RiffleMediaViewer
              card={card}
              isActive={isActive}
              category={topic?.category}
              topicId={topic?.id}
              sourceUrl={sourceUrl}
              onMediaFailed={() => {
                setMediaFailed(true);
                onMediaFailed?.();
              }}
              onMediaReported={onMediaReported}
              onMediaReplaced={onMediaReplaced}
              wideLayout={true}
            />
          </div>

          {/* Right Column: Info Card */}
          <div className="bg-white rounded-[28px] shadow-[0_2px_14px_rgba(16,35,26,0.10)] p-8 xl:p-12 flex flex-col min-h-0 min-w-0 overflow-hidden">
            <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col gap-5">
              <div className="flex items-center justify-between gap-3 shrink-0">
                <div className="inline-flex items-center gap-2 min-w-0 text-[13px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
                  <Quote className="w-[18px] h-[18px] text-[#F2B138] fill-[#F2B138] shrink-0" />
                  <span className="truncate">{categoryLabel}</span>
                  <span aria-hidden className="text-[#5B6B61]/40 select-none">·</span>
                  <span className="tabular-nums whitespace-nowrap shrink-0">
                    {cardIndex + 1} of {totalCards}
                  </span>
                  {topic?.disputeLabel && (
                    <>
                      <span aria-hidden className="text-[#5B6B61]/40 select-none">·</span>
                      <span className="whitespace-nowrap shrink-0 text-[#B98A2F]">{topic.disputeLabel}</span>
                    </>
                  )}
                </div>
                {wideSourceLink}
              </div>

              <h1
                className="font-display font-semibold text-[#10231A] leading-[1.05] tracking-[-0.02em] text-[40px] xl:text-[clamp(2.5rem,3.6vw,3.5rem)] text-balance"
                title={topicTitle}
              >
                {topicTitle}
              </h1>

              <p className="font-sans font-normal text-[19px] xl:text-[22px] leading-[1.6] text-[#10231A] max-w-[540px] select-text break-words">
                {cleanText}
              </p>

              {keepReadingButton}

              {topic && (
                <div className="flex items-center gap-2 flex-wrap shrink-0">
                  <FeedbackButtons
                    cardId={effectiveCardId}
                    topicId={topic.id}
                    feedPool={topic.feedPool}
                    isResurfaced={topic.isResurfaced}
                    size="wide"
                    features={{
                      score: card.score,
                      focusTag: categoryLabel,
                      labelSource: card.labelSource,
                      sourceLabel,
                      qualityVersion: topic.qualityVersion,
                      cardType: card.cardType,
                    }}
                  />
                  <ShareButton card={card} topic={topic} cardIndex={cardIndex} size="wide" />
                  <SaveButton topicId={saveTopicId} saved={saved} onToggle={onToggleSave} />
                </div>
              )}
            </div>

            <WideCardFooter
              currentIndex={cardIndex}
              totalCards={totalCards}
              onPrevFact={onPrevFact}
              onNextFact={onNextFact}
              onScrollNextTopic={onScrollNextTopic}
              isLoadingNextTopic={isLoadingNextTopic}
            />
          </div>
        </article>
      );
    }

    // WIDE MODE B: Text-Only Card
    return (
      <article className="w-full h-full flex flex-col items-center justify-center gap-5 px-8 pb-6 xl:px-12 xl:pb-10 min-h-0 select-none overflow-hidden">
        <div className="w-full max-w-[1360px] min-h-0 bg-[#F5F4EF] rounded-[32px] shadow-[0_12px_40px_rgba(16,35,26,0.10)] p-9 xl:p-12 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col gap-5">
            <div className="flex items-center justify-between gap-3 shrink-0">
              <div className="inline-flex items-center gap-2 min-w-0 text-[13px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
                <Quote className="w-[18px] h-[18px] text-[#5B6B61] shrink-0" />
                <span className="truncate">{categoryLabel}</span>
              </div>
              {wideSourceLink}
            </div>

            {isDesktop ? (
              <div className="grid grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] gap-12 items-start">
                <div className="flex flex-col gap-4 min-w-0">
                  <h1
                    className="font-display font-semibold text-[#10231A] leading-[1.04] tracking-[-0.025em] text-[clamp(2.25rem,3.6vw,3.75rem)] text-balance break-words [overflow-wrap:anywhere]"
                    title={topicTitle}
                  >
                    {topicTitle}
                  </h1>
                </div>

                <div className="flex flex-col justify-center gap-7 min-w-0">
                  <p className="font-sans font-normal text-[24px] leading-[1.6] text-[#10231A] max-w-[640px] select-text break-words">
                    {cleanText}
                  </p>

                  {topic && (
                    <div className="flex items-center gap-2 flex-wrap">
                      <FeedbackButtons
                        cardId={effectiveCardId}
                        topicId={topic.id}
                        feedPool={topic.feedPool}
                        isResurfaced={topic.isResurfaced}
                        size="wide"
                        features={{
                          score: card.score,
                          focusTag: categoryLabel,
                          labelSource: card.labelSource,
                          sourceLabel,
                          qualityVersion: topic.qualityVersion,
                          cardType: card.cardType,
                        }}
                      />
                      <ShareButton card={card} topic={topic} cardIndex={cardIndex} size="wide" />
                      <SaveButton topicId={saveTopicId} saved={saved} onToggle={onToggleSave} />
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-6">
                <h1
                  className="font-display font-semibold text-[#10231A] leading-[1.03] tracking-[-0.025em] text-[52px] text-balance"
                  title={topicTitle}
                >
                  {topicTitle}
                </h1>

                <p className="font-sans font-normal text-[21px] leading-[1.6] text-[#10231A] max-w-[600px] select-text break-words">
                  {cleanText}
                </p>

                {topic && (
                  <div className="flex items-center gap-2 flex-wrap">
                    <FeedbackButtons
                      cardId={effectiveCardId}
                      topicId={topic.id}
                      feedPool={topic.feedPool}
                      isResurfaced={topic.isResurfaced}
                      size="wide"
                      features={{
                        score: card.score,
                        focusTag: categoryLabel,
                        labelSource: card.labelSource,
                        sourceLabel,
                        qualityVersion: topic.qualityVersion,
                        cardType: card.cardType,
                      }}
                    />
                    <ShareButton card={card} topic={topic} cardIndex={cardIndex} size="wide" />
                    <SaveButton topicId={saveTopicId} saved={saved} onToggle={onToggleSave} />
                  </div>
                )}
              </div>
            )}
          </div>

          <WideCardFooter
            currentIndex={cardIndex}
            totalCards={totalCards}
            onPrevFact={onPrevFact}
            onNextFact={onNextFact}
            onScrollNextTopic={onScrollNextTopic}
            isLoadingNextTopic={isLoadingNextTopic}
          />
        </div>
      </article>
    );
  }

  // ============================================================================
  // MOBILE & TABLET-PORTRAIT LAYOUTS (unchanged)
  // ============================================================================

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
            onMediaFailed={() => {
              setMediaFailed(true);
              onMediaFailed?.();
            }}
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
            {/* V1 (docs/v2/phase_4 task 3): unboxed middot metadata —
                category · deck position · dispute label. */}
            <div className="inline-flex items-center gap-1.5 min-w-0 text-[11px] sm:text-[12px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
              <Quote className="w-3.5 h-3.5 text-[#1F7A4D] shrink-0" />
              <span className="truncate">{categoryLabel}</span>
              <span aria-hidden className="text-[#5B6B61]/40 select-none">·</span>
              <span className="tabular-nums whitespace-nowrap shrink-0">
                {cardIndex + 1} of {totalCards}
              </span>
              {topic?.disputeLabel && (
                <>
                  <span aria-hidden className="text-[#5B6B61]/40 select-none">·</span>
                  <span className="whitespace-nowrap shrink-0 text-[#B98A2F]">{topic.disputeLabel}</span>
                </>
              )}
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
                <SaveButton topicId={saveTopicId} saved={saved} onToggle={onToggleSave} />
              </div>
            )}
          </div>

          <hr className="border-0 border-t border-[#10231A]/10 my-4 sm:my-5 shrink-0" />

          {/* Zone 3: Editorial Statement Body (DM Sans Regular, never light) */}
          <p className="max-w-[54ch] text-[18px] sm:text-[21px] font-sans font-normal text-[#10231A] leading-[1.58] select-text break-words">
            {cleanText}
          </p>

          {keepReadingButton}
        </div>
      </div>
    </article>
  );
};
