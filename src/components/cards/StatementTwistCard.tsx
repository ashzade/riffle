import React, { useState, useEffect, useMemo } from 'react';
import { ExternalLink } from 'lucide-react';
import { FeedCard, TopicDirectoryItem } from '../../types';
import { RiffleMediaViewer } from '../media/RiffleMediaViewer';
import { SaveButton } from '../SaveButton';
import { CardMoreMenu } from '../CardMoreMenu';
import { getCategoryGradient } from '../../utils/categoryGradients';
import { stripCitations } from '../../utils/textCleaner';
import { ensureTerminalPunctuation } from '../../utils/sentenceChunk';
import { telemetryQueue } from '../../services/telemetryService';
import { ReplacementMedia } from '../../services/mediaSuppression';
import { useLayoutMode } from '../../hooks/useLayoutMode';
import { WideCardFooter } from '../WideCardFooterControls';
import { DisputeLabel } from '../DisputeLabel';
import { ContentNoteTag } from './ContentNoteTag';
import { formatAssociatedTopicLabel, formatFeedReasonLabel } from '../../utils/categoryCadence';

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
  onPrevFact,
  onNextFact,
  onScrollNextTopic,
  isLoadingNextTopic = false,
  onMediaFailed,
  saved = false,
  onToggleSave,
}) => {
  const { isWide, isDesktop, isTabletPortrait } = useLayoutMode();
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
  // V1 audit (UX §2): surface the sensitivity context on statement slides too,
  // so deep-linked mid-deck visitors still receive the content note.
  const contentNoteTag = topic?.contentNote ? <ContentNoteTag contentNote={topic.contentNote} /> : null;
  const sourceLabel = topic?.sourceLabel || 'Wiki';
  const sourceUrl = card.sourceUrl || topic?.cards[0]?.sourceUrl;
  // Content-derived label only (fallback FACT) — never slot-forced from positional arcStage.
  const categoryLabel = (card.focusTag || 'FACT').toUpperCase();
  const associatedTopicLabel = formatAssociatedTopicLabel(topic?.category);
  const chipLabel = topic?.isTodaysTopic ? "Today's topic" : (topic?.feedReason ?? null);
  const displayChipLabel = chipLabel ? formatFeedReasonLabel(chipLabel) : undefined;

  const handleWikiClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (topic) {
      telemetryQueue.recordWikiClick(effectiveCardId, topic.id);
    }
  };

  // Determine whether this slide is Mode A (Media) or Mode B (Text-Only)
  const hasMediaSource = Boolean(card.videoUrl || card.youtubeVideoId || card.mediaUrl);
  const isMediaMode = hasMediaSource && card.mediaType !== 'text_dominant' && !suppressMedia && !mediaFailed;

  // Topic/dispute badge pinned top-left across all card types, sized to match the bookmarks menu button (h-11 / md:h-9).
  const overlayTopicBadge = topic?.disputeLabel ? (
    <DisputeLabel label={topic.disputeLabel} variant="pill" />
  ) : associatedTopicLabel ? (
    <span
      title={associatedTopicLabel}
      className="inline-flex items-center h-11 md:h-9 px-4 max-w-full rounded-full border border-[#10231A]/10 bg-[#F7F5EE]/95 backdrop-blur font-sans font-medium text-[12px] text-[#10231A] tracking-[0.01em] shadow-[0_2px_10px_rgba(16,35,26,0.12)]"
    >
      <span className="min-w-0 truncate leading-normal">{associatedTopicLabel}</span>
    </span>
  ) : null;

  const extractLength = cleanText.length;
  const isLongTextOnly = extractLength > 300;
  const textOnlyBodyClass =
    extractLength > 440
      ? 'text-[13.5px] sm:text-[15px] leading-[1.45]'
      : extractLength > 300
        ? 'text-[14.5px] sm:text-[16px] leading-[1.48]'
        : extractLength > 180
          ? 'text-[16px] sm:text-[18px] leading-[1.52]'
          : 'text-[18px] sm:text-[21px] leading-[1.58]';
  const wideTextOnlyBodyClass =
    extractLength > 400
      ? isDesktop
        ? 'text-[17px] leading-[1.5]'
        : 'text-[16px] leading-[1.5]'
      : extractLength > 240
        ? isDesktop
          ? 'text-[20px] leading-[1.55]'
          : 'text-[18px] leading-[1.55]'
        : isDesktop
          ? 'text-[24px] leading-[1.6]'
          : 'text-[21px] leading-[1.6]';

  // Inline title + Save + "…" action row (content warning hugs the title bottom).
  const renderTitleActionRow = (titleClassName: string, wide: boolean) => (
    <div className={wide ? 'flex items-start justify-between shrink-0 gap-4' : `flex flex-col shrink-0 ${contentNoteTag ? 'gap-1 mb-4' : 'mb-2.5'}`}>
      <div className={wide ? 'contents' : 'flex items-start justify-between gap-2.5'}>
        <div className={`min-w-0 flex-1 ${wide && contentNoteTag ? 'flex flex-col gap-1' : ''}`}>
          {renderTitle(titleClassName, wide)}
          {wide && contentNoteTag}
        </div>

        {topic && (
          // story: e06s02 — the save/more pair's 44px hit boxes cannot coexist at a 6px gap: measured, the walk off
          //    Save's right edge answered "More options", i.e. the two padded boxes overlapped. 16px is the least
          //    gap that lets two 28px circles each own 44px.
          <div className={`flex items-center shrink-0 ml-auto ${wide ? 'gap-2 pt-1' : 'gap-4 -mt-[3px] sm:-mt-[1px]'}`}>
            <SaveButton topicId={saveTopicId} saved={saved} onToggle={onToggleSave} size={wide ? 'wide' : 'compact'} />
            <CardMoreMenu
              card={card}
              topic={topic}
              cardId={effectiveCardId}
              cardIndex={cardIndex}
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
              size={wide ? 'wide' : 'compact'}
              feedReasonLabel={displayChipLabel}
            />
          </div>
        )}
      </div>
      {!wide && contentNoteTag}
    </div>
  );

  const renderTitle = (className: string, wide: boolean) => (
    <h3 className={className} title={topicTitle}>
      {topic && sourceUrl ? (
        <a
          href={sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={handleWikiClick}
          title={`Read “${topicTitle}” on ${sourceLabel}`}
          aria-label={`Read the full source article on ${sourceLabel}`}
          className="group inline hover:text-[#18623D] transition-colors cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
        >
          {topicTitle}
          <ExternalLink
            className={`ml-2 inline-block shrink-0 align-[0.02em] text-[#5B6B61] opacity-75 transition-opacity group-hover:opacity-100 group-hover:text-[#18623D] ${
              wide ? 'w-5 h-5' : 'w-[15px] h-[15px]'
            }`}
            strokeWidth={1.75}
          />
        </a>
      ) : (
        topicTitle
      )}
    </h3>
  );

  // ============================================================================
  // WIDE-SCREEN LAYOUTS (Tablet Landscape 768–1199px + Desktop 1200px+)
  // ============================================================================
  if (isWide) {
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
              topicLeadImage={topic?.leadImage}
              topicLeadAttribution={topic?.leadAttribution}
              wideLayout={true}
              topLeftBadge={overlayTopicBadge}
            />
          </div>

          {/* Right Column: Info Card */}
          <div className="bg-white rounded-[28px] shadow-[0_2px_14px_rgba(16,35,26,0.10)] p-8 xl:p-12 flex flex-col min-h-0 min-w-0 overflow-hidden">
            <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col gap-5">
              <div className={`flex flex-col ${contentNoteTag ? 'gap-4' : 'gap-5'} my-auto shrink-0 min-w-0`}>
              {renderTitleActionRow(
                'font-display font-semibold text-[#10231A] leading-[1.05] tracking-[-0.02em] text-[40px] xl:text-[clamp(2.5rem,3.6vw,3.5rem)] text-balance',
                true
              )}

              <p className="w-full font-sans font-normal text-[19px] xl:text-[22px] leading-[1.6] text-[#10231A] select-text break-words">
                {cleanText}
              </p>

              </div>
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
        {overlayTopicBadge && (
          <div className="w-full max-w-[1360px] flex justify-start shrink-0">
            {overlayTopicBadge}
          </div>
        )}
        <div className="w-full max-w-[1360px] min-h-0 bg-white rounded-[32px] shadow-[0_12px_40px_rgba(16,35,26,0.10)] p-9 xl:p-12 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col gap-5">
            <div className={`flex flex-col ${contentNoteTag ? 'gap-4' : 'gap-5'} my-auto shrink-0 min-w-0`}>
              {renderTitleActionRow(
                isDesktop
                  ? 'font-display font-semibold text-[#10231A] leading-[1.04] tracking-[-0.025em] text-[clamp(2.25rem,3.6vw,3.75rem)] text-balance break-words [overflow-wrap:anywhere]'
                  : 'font-display font-semibold text-[#10231A] leading-[1.03] tracking-[-0.025em] text-[52px] text-balance',
                true
              )}

              <p
                className={`font-sans font-normal text-[#10231A] select-text break-words w-full ${wideTextOnlyBodyClass}`}
              >
                {cleanText}
              </p>

            </div>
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
  // TABLET-PORTRAIT LAYOUT (768–1199px portrait)
  // Full-width inset magazine card with content-hugging sheet & full-width text.
  // ============================================================================
  if (isTabletPortrait) {
    if (isMediaMode) {
      return (
        <article className="w-full h-full px-6 pb-6 flex flex-col min-h-0 select-none overflow-hidden">
          <div className="w-full h-full min-h-0 bg-white rounded-[28px] shadow-[0_8px_28px_rgba(16,35,26,0.10)] flex flex-col overflow-hidden">
            {/* Top Artwork Pane */}
            <div className="relative flex-1 min-h-[48%] min-w-0 w-full bg-[#C8D2D8] overflow-hidden">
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
                topicLeadImage={topic?.leadImage}
                topicLeadAttribution={topic?.leadAttribution}
                wideLayout={true}
                topLeftBadge={overlayTopicBadge}
              />
            </div>

            {/* Bottom Content-Hugging Editorial Sheet */}
            <div className="shrink-0 max-h-[46%] bg-white px-8 pt-6 pb-6 flex flex-col min-w-0 overflow-hidden">
              <div className={`min-h-0 overflow-y-auto no-scrollbar flex flex-col ${contentNoteTag ? 'gap-4' : 'gap-3'}`}>
                {renderTitleActionRow(
                  'font-display font-semibold text-[#10231A] leading-[1.1] tracking-[-0.02em] text-[28px] text-balance',
                  true
                )}

                <p className="w-full font-sans font-normal text-[18px] leading-[1.6] text-[#10231A] select-text break-words">
                  {cleanText}
                </p>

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
          </div>
        </article>
      );
    }

    // TABLET-PORTRAIT MODE B: Framed Text-Only Card
    return (
      <article className="w-full h-full flex flex-col items-center justify-center gap-5 px-6 pb-6 min-h-0 select-none overflow-hidden">
        {overlayTopicBadge && (
          <div className="w-full flex justify-start shrink-0">
            {overlayTopicBadge}
          </div>
        )}
        <div className="w-full min-h-0 bg-white rounded-[28px] shadow-[0_12px_40px_rgba(16,35,26,0.10)] p-9 flex flex-col overflow-hidden">
          <div className={`min-h-0 overflow-y-auto no-scrollbar flex flex-col ${contentNoteTag ? 'gap-4' : 'gap-5'}`}>
            {renderTitleActionRow(
              'font-display font-semibold text-[#10231A] leading-[1.06] tracking-[-0.025em] text-[40px] text-balance',
              true
            )}

            <p className={`font-sans font-normal text-[#10231A] select-text break-words w-full ${wideTextOnlyBodyClass}`}>
              {cleanText}
            </p>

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
  // MOBILE LAYOUT (<768px) (unchanged)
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
              topicLeadImage={topic?.leadImage}
              topicLeadAttribution={topic?.leadAttribution}
              topLeftBadge={overlayTopicBadge}
          />
        </div>

        {/* Bottom Overlay Content Sheet (z-10) */}
        <div className="relative z-10 shrink-0 w-full min-h-[34%] max-h-[58%] bg-white rounded-t-[28px] shadow-[0_-8px_24px_rgba(16,35,26,0.12)] flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-5 sm:px-6 pt-5 sm:pt-6 pb-3 flex flex-col">
            {/* Inline Topic Title + Save + More Actions */}
            {renderTitleActionRow(
              'font-display font-semibold text-[#10231A] leading-[1.1] text-xl sm:text-2xl tracking-tight line-clamp-2 text-balance',
              false
            )}


            {/* Zone 3: Fact / Blurb Body (DM Sans Regular, never light) */}
            <p className="w-full text-[16px] sm:text-[17px] leading-[1.6] text-[#10231A] font-sans font-normal select-text break-words">
              {cleanText}
            </p>
          </div>
        </div>
      </article>
    );
  }

  // MODE B: Framed Content-Hugging Card over Category Gradient Backdrop
  return (
    <article className={`relative w-full h-full ${getCategoryGradient(topic?.category)} flex flex-col items-center justify-center px-4 sm:px-8 pt-[4.25rem] sm:pt-[4.5rem] pb-4 sm:pb-8 select-none overflow-hidden`}>
      <div className="relative z-10 w-full max-w-xl max-h-full bg-white rounded-[24px] sm:rounded-[28px] shadow-[0_12px_32px_rgba(16,35,26,0.08)] flex flex-col overflow-hidden">
        <div
          className={`min-h-0 overflow-y-auto no-scrollbar px-5 sm:px-8 ${
            isLongTextOnly ? 'py-5 sm:py-7' : 'py-6 sm:py-8'
          } flex flex-col`}
        >
          {/* Inline Topic Title + Save + More Actions */}
          {renderTitleActionRow(
            'font-display font-semibold text-[#10231A] leading-[1.12] text-xl sm:text-2xl tracking-tight text-balance',
            false
          )}

          <hr
            className={`border-0 border-t border-[#10231A]/10 ${
              contentNoteTag
                ? isLongTextOnly
                  ? 'mb-3 sm:mb-4'
                  : 'mb-4 sm:mb-5'
                : isLongTextOnly
                  ? 'my-3 sm:my-4'
                  : 'my-4 sm:my-5'
            } shrink-0`}
          />


          {/* Zone 3: Editorial Statement Body (DM Sans Regular, never light) */}
          <p className={`w-full ${textOnlyBodyClass} font-sans font-normal text-[#10231A] select-text break-words`}>
            {cleanText}
          </p>
        </div>
      </div>

      {overlayTopicBadge && (
        <div className="absolute top-3 left-3 md:top-4 md:left-4 z-20 max-w-[calc(100%-4.75rem)] min-h-11 md:min-h-9 flex items-center pointer-events-none select-none">
          {overlayTopicBadge}
        </div>
      )}
    </article>
  );
};
