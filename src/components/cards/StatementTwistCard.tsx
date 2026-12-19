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
import { cleanChapterTitle } from '../../utils/cardFlow';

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
  // V1 audit (UX §2): surface the sensitivity context on statement slides too,
  // so deep-linked mid-deck visitors still receive the content note.
  const contentNoteLine = topic?.contentNote ? (
    <p className="text-[11px] font-mono font-medium uppercase tracking-[0.12em] text-[#5B6B61]">
      {topic.contentNote}
    </p>
  ) : null;
  const sourceLabel = topic?.sourceLabel || 'Wiki';
  const sourceUrl = card.sourceUrl || topic?.cards[0]?.sourceUrl;
  // Content-derived label only (fallback FACT) — never slot-forced from positional arcStage.
  const categoryLabel = (card.focusTag || 'FACT').toUpperCase();
  const chapterLabel = card.isChapterStart
    ? cleanChapterTitle(card.chapterTitle, topicTitle)
    : undefined;

  const handleWikiClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (topic) {
      telemetryQueue.recordWikiClick(effectiveCardId, topic.id);
    }
  };

  // Determine whether this slide is Mode A (Media) or Mode B (Text-Only)
  const hasMediaSource = Boolean(card.videoUrl || card.youtubeVideoId || card.mediaUrl);
  const isMediaMode = hasMediaSource && card.mediaType !== 'text_dominant' && !suppressMedia && !mediaFailed;

  // Unified source + category line (mockup): a single outbound link to the
  // source with Save + the "…" menu pinned right. Rendered above the title.
  const renderSourceCategoryRow = (wide: boolean) => (
    <div className={`flex items-center justify-between shrink-0 mb-2.5 ${wide ? 'gap-3' : 'gap-2'}`}>
      <div className="flex min-w-0 items-baseline gap-2">
        {topic?.disputeLabel && <DisputeLabel label={topic.disputeLabel} variant="pill" />}
        {topic && sourceUrl ? (
          <a
            href={sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={handleWikiClick}
            title={`Read “${categoryLabel}” on ${sourceLabel}`}
            aria-label={`Read the full source article on ${sourceLabel}`}
            className={`group shrink-0 whitespace-nowrap font-mono font-medium uppercase tracking-[0.14em] leading-[1.35] text-[#5B6B61] hover:text-[#18623D] transition-colors cursor-pointer ${
              wide ? 'text-[13px]' : 'text-[11px]'
            }`}
          >
            {categoryLabel}
            <ExternalLink className={`ml-1.5 inline-block shrink-0 align-[-1.5px] opacity-40 transition-opacity group-hover:opacity-100 ${wide ? 'w-3.5 h-3.5' : 'w-3 h-3'}`} />
          </a>
        ) : (
          <span
            className={`shrink-0 whitespace-nowrap font-mono font-medium uppercase tracking-[0.14em] leading-[1.35] text-[#5B6B61] ${
              wide ? 'text-[13px]' : 'text-[11px]'
            }`}
          >
            {categoryLabel}
          </span>
        )}
        {chapterLabel && (
          <>
            <span aria-hidden="true" className={`shrink-0 text-[#5B6B61] ${wide ? 'text-[13px]' : 'text-[11px]'}`}>
              ·
            </span>
            <span
              title={chapterLabel}
              className={`min-w-0 truncate font-mono font-medium tracking-[0.04em] leading-[1.35] text-[#5B6B61] ${
                wide ? 'text-[13px]' : 'text-[11px]'
              }`}
            >
              {chapterLabel}
            </span>
          </>
        )}
      </div>

      {topic && (
                // story: e06s02 — the save/more pair's 44px hit boxes cannot coexist at a 6px gap: measured, the walk off
        //    Save's right edge answered "More options", i.e. the two padded boxes overlapped. 16px is the least
        //    gap that lets two 28px circles each own 44px. 
        <div className={`flex items-center shrink-0 ml-auto ${wide ? 'gap-2' : 'gap-4'}`}>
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
          />
        </div>
      )}
    </div>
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
            />
          </div>

          {/* Right Column: Info Card */}
          <div className="bg-white rounded-[28px] shadow-[0_2px_14px_rgba(16,35,26,0.10)] p-8 xl:p-12 flex flex-col min-h-0 min-w-0 overflow-hidden">
            <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col gap-5">
              {/* Unified source + category link + card actions */}
              {renderSourceCategoryRow(true)}

              <div className="flex flex-col gap-5 my-auto shrink-0 min-w-0">
              <h3
                className="font-display font-semibold text-[#10231A] leading-[1.05] tracking-[-0.02em] text-[40px] xl:text-[clamp(2.5rem,3.6vw,3.5rem)] text-balance"
                title={topicTitle}
              >
                {topicTitle}
              </h3>

              <p className="font-sans font-normal text-[19px] xl:text-[22px] leading-[1.6] text-[#10231A] max-w-[540px] select-text break-words">
                {cleanText}
              </p>

              {contentNoteLine}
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
        <div className="w-full max-w-[1360px] min-h-0 bg-white rounded-[32px] shadow-[0_12px_40px_rgba(16,35,26,0.10)] p-9 xl:p-12 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col gap-5">
            {renderSourceCategoryRow(true)}

            <div className="flex flex-col gap-5 my-auto shrink-0 min-w-0">
            {isDesktop ? (
              <div className="grid grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] gap-12 items-start">
                <div className="flex flex-col gap-4 min-w-0">
                  <h3
                    className="font-display font-semibold text-[#10231A] leading-[1.04] tracking-[-0.025em] text-[clamp(2.25rem,3.6vw,3.75rem)] text-balance break-words [overflow-wrap:anywhere]"
                    title={topicTitle}
                  >
                    {topicTitle}
                  </h3>
                </div>

                <div className="flex flex-col justify-center gap-7 min-w-0">
                  <p className="font-sans font-normal text-[24px] leading-[1.6] text-[#10231A] select-text break-words w-full">
                    {cleanText}
                  </p>

                  {contentNoteLine}
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-6">
                <h3
                  className="font-display font-semibold text-[#10231A] leading-[1.03] tracking-[-0.025em] text-[52px] text-balance"
                  title={topicTitle}
                >
                  {topicTitle}
                </h3>

                <p className="font-sans font-normal text-[21px] leading-[1.6] text-[#10231A] select-text break-words w-full">
                  {cleanText}
                </p>

                {contentNoteLine}
              </div>
            )}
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
              topicLeadImage={topic?.leadImage}
              topicLeadAttribution={topic?.leadAttribution}
          />
        </div>

        {/* Bottom Overlay Content Sheet (z-10) */}
        <div className="relative z-10 shrink-0 w-full min-h-[34%] max-h-[58%] bg-white rounded-t-[28px] shadow-[0_-8px_24px_rgba(16,35,26,0.12)] flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-5 sm:px-6 pt-5 sm:pt-6 pb-3 flex flex-col">
            {/* Zone 1: Unified source + category link (outbound) above the title + actions */}
            {renderSourceCategoryRow(false)}

            {/* Zone 2: Topic Title */}
            <h3
              className="mb-2.5 shrink-0 font-display font-semibold text-[#10231A] leading-[1.1] text-xl sm:text-2xl tracking-tight line-clamp-2 text-balance"
              title={topicTitle}
            >
              {topicTitle}
            </h3>

            {contentNoteLine && <div className="mb-1.5 shrink-0">{contentNoteLine}</div>}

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
      <div className="relative z-10 w-full max-w-xl max-h-full bg-white rounded-[24px] sm:rounded-[28px] shadow-[0_12px_32px_rgba(16,35,26,0.08)] flex flex-col overflow-hidden">
        <div className="min-h-0 overflow-y-auto no-scrollbar px-5 sm:px-8 py-6 sm:py-8 flex flex-col">
          {/* Zone 1: Unified source + category link (outbound) above the title + actions */}
          {renderSourceCategoryRow(false)}

          {/* Zone 2: Topic Title */}
          <h3
            className="mb-2.5 shrink-0 font-display font-semibold text-[#10231A] leading-[1.12] text-xl sm:text-2xl tracking-tight text-balance"
            title={topicTitle}
          >
            {topicTitle}
          </h3>

          <hr className="border-0 border-t border-[#10231A]/10 my-4 sm:my-5 shrink-0" />

          {contentNoteLine && <div className="mb-2 shrink-0">{contentNoteLine}</div>}

          {/* Zone 3: Editorial Statement Body (DM Sans Regular, never light) */}
          <p className="max-w-[54ch] text-[18px] sm:text-[21px] font-sans font-normal text-[#10231A] leading-[1.58] select-text break-words">
            {cleanText}
          </p>
        </div>
      </div>
    </article>
  );
};
