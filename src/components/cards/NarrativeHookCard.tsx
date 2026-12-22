import React, { useCallback, useState, useEffect, useMemo, useRef } from 'react';
import { ExternalLink } from 'lucide-react';
import { FeedCard, TopicDirectoryItem } from '../../types';
import { RiffleMediaViewer } from '../media/RiffleMediaViewer';
import { SaveButton } from '../SaveButton';
import { CardMoreMenu } from '../CardMoreMenu';
import { FEEDBACK_SYNC_EVENT } from '../FeedbackButtons';
import { getCategoryGradient } from '../../utils/categoryGradients';
import { stripCitations, sanitizeHeadlineHook } from '../../utils/textCleaner';
import { ensureTerminalPunctuation } from '../../utils/sentenceChunk';
import { telemetryQueue } from '../../services/telemetryService';
import {
  ReplacementMedia,
  isMediaSuppressed,
} from '../../services/mediaSuppression';
import { getFeedConfig } from '../../config/feedConfig';
import { extractMediaKeys, isVideoFileUrl } from '../../utils/mediaIdentity';
import { sourceRevisionUrl } from '../../utils/sourceRevision';
import { useLayoutMode } from '../../hooks/useLayoutMode';
import { WideCardFooter } from '../WideCardFooterControls';
import { DisputeLabel } from '../DisputeLabel';
import { formatAssociatedTopicLabel, formatFeedReasonLabel } from '../../utils/categoryCadence';

interface NarrativeHookCardProps {
  card: FeedCard;
  topic?: TopicDirectoryItem;
  isActive?: boolean;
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
  /** V1 "Dive deeper" (docs/v2/phase_4 task 4): topic has post-deck chapters. */
  hasMoreChapters?: boolean;
}

export const NarrativeHookCard: React.FC<NarrativeHookCardProps> = ({
  card,
  topic,
  isActive = true,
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
  hasMoreChapters: _hasMoreChapters,
}) => {
  const { isWide, isDesktop, isTabletPortrait } = useLayoutMode();
  const saveTopicId = canonicalCardId ?? topic?.cardId ?? topic?.id;
  const [mediaFailed, setMediaFailed] = useState(false);
  // Media this hook has already failed on. The fallback chain has to move PAST
  // them: re-picking the same dead asset (or its poster twin) would put the
  // reader straight back on "Media unavailable".
  const [failedMediaKeys, setFailedMediaKeys] = useState<Set<string>>(() => new Set());
  const [dislikePromptOpen, setDislikePromptOpen] = useState(false);
  const shownReasonForRef = useRef<string | null>(null);

  useEffect(() => {
    setMediaFailed(false);
    setFailedMediaKeys(new Set());
    setDislikePromptOpen(false);
  }, [card.id]);

  const effectiveCardId = canonicalCardId ?? topic?.cardId ?? card.id;
  const feedReason = topic?.feedReason ?? null;
  // V1 rabbit-hole pin: the daily feature owns the chip slot — it REPLACES the
  // feed-reason chip (both answer "what/why is this on my screen"; stacking two
  // pills would compete for the same meta position).
  const isTodaysFeature = Boolean(topic?.isTodaysTopic);
  const chipLabel = isTodaysFeature ? "Today's topic" : feedReason;
  const displayChipLabel = chipLabel ? formatFeedReasonLabel(chipLabel) : null;

  useEffect(() => {
    if (!getFeedConfig().flags.optionalDislikeReasonPrompt) return;
    if (typeof window === 'undefined') return;
    const onSync = (e: Event) => {
      const detail = (e as CustomEvent<{ cardId: string; vote: 'up' | 'down' | null }>).detail;
      if (detail?.cardId === effectiveCardId) {
        setDislikePromptOpen(detail.vote === 'down');
      }
    };
    window.addEventListener(FEEDBACK_SYNC_EVENT, onSync);
    return () => window.removeEventListener(FEEDBACK_SYNC_EVENT, onSync);
  }, [effectiveCardId]);

  useEffect(() => {
    if (!isActive || !chipLabel || !topic) return;
    const key = `${topic.id}:${chipLabel}`;
    if (shownReasonForRef.current === key) return;
    shownReasonForRef.current = key;
    telemetryQueue.recordFeedReasonShown(effectiveCardId, topic.id, chipLabel, 'hook');
  }, [isActive, chipLabel, topic, effectiveCardId]);

  const handleReasonViewed = useCallback(() => {
    if (!chipLabel || !topic) return;
    telemetryQueue.recordFeedReasonClicked(effectiveCardId, topic.id, chipLabel, 'hook');
  }, [chipLabel, topic, effectiveCardId]);

  const displayExtract = useMemo(() => {
    return ensureTerminalPunctuation(stripCitations(card.extractText));
  }, [card.extractText]);

  const displayHeadline = sanitizeHeadlineHook(card.headlineHook, card.title);
  const topicTitle = topic?.displayName || displayHeadline;
  const sourceLabel = topic?.sourceLabel || 'Wiki';
  const sourceUrl = card.sourceUrl || topic?.cards[0]?.sourceUrl;
  // ADR-0005: the exact source revision this deck was cut from, as an oldid permalink. A reader
  // affordance only — no click handler, no telemetry (phase-0 guardrail #1, ADR-0003).
  const sourceRevisionHref = sourceRevisionUrl(sourceUrl, card.sourceRevisionId);

  const handleWikiClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (topic) {
      telemetryQueue.recordWikiClick(effectiveCardId, topic.id);
    }
  };

  // Determine whether this slide is Mode A (Media) or Mode B (Text-Only).
  // A topic's first card should always carry media (docs/mixed-media.md §3.3):
  // when the hook's own media is missing, text-only-typed, or has failed at
  // runtime (dead video + poster), fall back to the topic's image — the lead
  // image, or the first image on a fact card. Mode B (text-only) renders only
  // when the topic has no usable image at all.
  const hasOwnMediaSource = Boolean(card.videoUrl || card.youtubeVideoId || card.mediaUrl);
  const ownMediaUsable =
    hasOwnMediaSource && card.mediaType !== 'text_dominant' && !mediaFailed;

  const fallbackImage = useMemo(() => {
    if (ownMediaUsable) return null;
    const dead = new Set<string>(
      [card.mediaUrl, card.videoThumbnailUrl, card.videoUrl].filter((u): u is string => Boolean(u))
    );
    for (const u of dead) for (const k of extractMediaKeys(u)) dead.add(k);
    for (const k of failedMediaKeys) dead.add(k);
    const isDead = (url: string) =>
      dead.has(url) || extractMediaKeys(url).some((k) => dead.has(k));
    const options: { url: string; attribution?: string }[] = [
      ...(topic?.leadImage
        ? [{ url: topic.leadImage, attribution: topic.leadAttribution || undefined }]
        : []),
      ...(topic?.cards ?? [])
        .map((c) => ({ url: c.mediaUrl || c.videoThumbnailUrl || '', attribution: c.mediaAttribution }))
        .filter((o) => Boolean(o.url)),
    ];
    // A clip URL cannot render as the fallback `<img>` — offering one would just
    // fail again and burn another media-failure report.
    return options.find((o) => !isVideoFileUrl(o.url) && !isDead(o.url) && !isMediaSuppressed(o.url)) ?? null;
  }, [ownMediaUsable, card.mediaUrl, card.videoThumbnailUrl, card.videoUrl, failedMediaKeys, topic]);

  const isMediaMode = ownMediaUsable || Boolean(fallbackImage);

  // What the media viewer renders: the hook's own media when usable,
  // otherwise the topic's fallback image as a plain image card.
  const mediaCard = useMemo(
    () =>
      ownMediaUsable
        ? card
        : {
            ...card,
            mediaUrl: fallbackImage?.url,
            mediaType: 'image' as const,
            mediaTier: undefined,
            mediaSource: 'Wikimedia Commons',
            videoUrl: undefined,
            videoThumbnailUrl: undefined,
            youtubeVideoId: undefined,
            mediaAttribution: fallbackImage?.attribution || 'Via Wikipedia',
          },
    [ownMediaUsable, card, fallbackImage],
  );

  // A card the viewer cannot show: remember every key of what was on screen and
  // ask for the topic's own image instead (docs/mixed-media.md §3.3).
  const handleMediaFailed = useCallback(() => {
    const shown = [
      mediaCard.mediaUrl,
      mediaCard.videoUrl,
      mediaCard.videoThumbnailUrl,
      mediaCard.youtubeVideoId ? `yt:${mediaCard.youtubeVideoId}` : undefined,
    ].filter((u): u is string => Boolean(u));
    if (shown.length) {
      setFailedMediaKeys((prev) => {
        const next = new Set(prev);
        for (const u of shown) {
          next.add(u);
          for (const k of extractMediaKeys(u)) next.add(k);
        }
        return next;
      });
    }
    setMediaFailed(true);
    onMediaFailed?.();
  }, [mediaCard, onMediaFailed]);

  // V1 (docs/v2/phase_4 task 3): inline "New" kicker — the daily feature's pin
  // now lives in the "…" menu (see feedReasonLabel), so only "New" remains inline,
  // and only when no chip already carries the message.
  const kicker = !isTodaysFeature && topic?.isNewSinceLastVisit ? 'New' : null;
  const dispute = topic?.disputeLabel;
  const associatedTopicLabel = formatAssociatedTopicLabel(topic?.category);
  const contentNoteLine = topic?.contentNote ? (
    <p className="text-[11px] font-mono font-medium uppercase tracking-[0.12em] text-[#5B6B61] shrink-0">
      {topic.contentNote}
    </p>
  ) : null;

  const dislikeReasonBlock =
    dislikePromptOpen && topic ? (
      <div className="mb-2.5 shrink-0 relative z-10 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-[11px] font-sans font-normal text-[#5B6B61]">
          Optional:
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            telemetryQueue.recordDislikeReason(effectiveCardId, topic.id, 'not_for_me');
            setDislikePromptOpen(false);
          }}
          className="text-[11px] font-sans font-medium text-[#18623D] hover:text-[#10231A] transition-colors cursor-pointer whitespace-nowrap"
        >
          Not for me
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            telemetryQueue.recordDislikeReason(effectiveCardId, topic.id, 'low_quality');
            setDislikePromptOpen(false);
          }}
          className="text-[11px] font-sans font-medium text-[#18623D] hover:text-[#10231A] transition-colors cursor-pointer whitespace-nowrap"
        >
          Inaccurate or low quality
        </button>
      </div>
    ) : null;

  // Topic/dispute badge pinned top-left across all card types, sized to match the bookmarks menu button (h-11 / md:h-9).
  const overlayTopicBadge = dispute ? (
    <DisputeLabel label={dispute} variant="pill" />
  ) : associatedTopicLabel ? (
    <span
      title={associatedTopicLabel}
      className="inline-flex items-center h-11 md:h-9 px-4 max-w-full rounded-full border border-[#10231A]/10 bg-[#F7F5EE]/95 backdrop-blur font-sans font-medium text-[12px] text-[#10231A] tracking-[0.01em] shadow-[0_2px_10px_rgba(16,35,26,0.12)]"
    >
      <span className="min-w-0 truncate leading-normal">{associatedTopicLabel}</span>
    </span>
  ) : null;

  const extractLength = displayExtract.length;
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

  // ADR-0005: quiet version marker — the article as its author saw it.
  // Plain anchor by design: it must never feed a ranking signal.
  const sourceRevisionLink =
    card.sourceRevisionId && sourceRevisionHref ? (
      <a
        href={sourceRevisionHref}
        target="_blank"
        rel="noopener noreferrer"
        title={`Read the article as of revision ${card.sourceRevisionId}`}
        aria-label={`Read the source article as of revision ${card.sourceRevisionId}`}
        className="shrink-0 whitespace-nowrap py-0.5 font-sans text-[11px] leading-[1.35] text-[#8FA598] hover:text-[#18623D] transition-colors"
      >
        v{card.sourceRevisionId}
      </a>
    ) : null;

  const metaLine =
    contentNoteLine || sourceRevisionLink ? (
      <div className="shrink-0 flex flex-wrap items-center gap-x-3 gap-y-1">
        {contentNoteLine}
        {sourceRevisionLink}
      </div>
    ) : null;

  // Inline title + Save + "…" action row.
  const renderTitleActionRow = (titleClassName: string, wide: boolean) => (
    <div className={`flex items-start justify-between shrink-0 ${wide ? 'gap-4' : 'gap-2.5 mb-2.5'}`}>
      <div className="min-w-0 flex-1">
        {renderTitle(titleClassName, wide)}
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
              focusTag: card.focusTag || 'OVERVIEW',
              labelSource: card.labelSource,
              sourceLabel,
              qualityVersion: topic.qualityVersion,
              cardType: card.cardType,
            }}
            size={wide ? 'wide' : 'compact'}
            feedReasonLabel={displayChipLabel ?? undefined}
            onReasonViewed={handleReasonViewed}
          />
        </div>
      )}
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
              card={mediaCard}
              isActive={isActive}
              category={topic?.category}
              topicId={topic?.id}
              sourceUrl={sourceUrl}
              onMediaFailed={handleMediaFailed}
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
              <div className="flex flex-col gap-5 my-auto shrink-0 min-w-0">
              {kicker && !feedReason && (
                <p className="text-[11px] font-mono font-medium uppercase tracking-[0.16em] text-[#18623D] shrink-0">
                  {kicker}
                </p>
              )}

              {renderTitleActionRow(
                'font-display font-semibold text-[#10231A] leading-[1.05] tracking-[-0.02em] text-[40px] xl:text-[clamp(2.5rem,3.6vw,3.5rem)] text-balance',
                true
              )}

              <p className="font-sans font-normal text-[19px] xl:text-[22px] leading-[1.6] text-[#10231A] max-w-[540px] select-text break-words">
                {displayExtract}
              </p>

              {metaLine}
              {dislikeReasonBlock}
              </div>
            </div>

            {/* Footer pinned at bottom */}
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
          <div className="w-full max-w-[1360px] flex items-center justify-start shrink-0">
            {overlayTopicBadge}
          </div>
        )}

        <div className="w-full max-w-[1360px] min-h-0 bg-white rounded-[32px] shadow-[0_12px_40px_rgba(16,35,26,0.10)] p-9 xl:p-12 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col gap-5">
            <div className="flex flex-col gap-5 my-auto shrink-0 min-w-0">
              {kicker && !feedReason && (
                <p className="text-[11px] font-mono font-medium uppercase tracking-[0.16em] text-[#18623D]">
                  {kicker}
                </p>
              )}
              {renderTitleActionRow(
                isDesktop
                  ? 'font-display font-semibold text-[#10231A] leading-[1.04] tracking-[-0.025em] text-[clamp(2.25rem,3.6vw,3.75rem)] text-balance break-words [overflow-wrap:anywhere]'
                  : 'font-display font-semibold text-[#10231A] leading-[1.03] tracking-[-0.025em] text-[52px] text-balance',
                true
              )}

              <p
                className={`font-sans font-normal text-[#10231A] select-text break-words w-full max-w-[65ch] ${wideTextOnlyBodyClass}`}
              >
                {displayExtract}
              </p>

              {metaLine}
              {dislikeReasonBlock}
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
  // Full-width inset magazine card with content-hugging sheet & capped measure.
  // ============================================================================
  if (isTabletPortrait) {
    if (isMediaMode) {
      return (
        <article className="w-full h-full px-6 pb-6 flex flex-col min-h-0 select-none overflow-hidden">
          <div className="w-full h-full min-h-0 bg-white rounded-[28px] shadow-[0_8px_28px_rgba(16,35,26,0.10)] flex flex-col overflow-hidden">
            {/* Top Artwork Pane */}
            <div className="relative flex-1 min-h-[48%] min-w-0 w-full bg-[#C8D2D8] overflow-hidden">
              <RiffleMediaViewer
                card={mediaCard}
                isActive={isActive}
                category={topic?.category}
                topicId={topic?.id}
                sourceUrl={sourceUrl}
                onMediaFailed={handleMediaFailed}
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
              <div className="min-h-0 overflow-y-auto no-scrollbar flex flex-col gap-3">
                {kicker && !feedReason && (
                  <p className="text-[11px] font-mono font-medium uppercase tracking-[0.16em] text-[#18623D] shrink-0">
                    {kicker}
                  </p>
                )}

                {renderTitleActionRow(
                  'font-display font-semibold text-[#10231A] leading-[1.1] tracking-[-0.02em] text-[28px] text-balance',
                  true
                )}

                <p className="font-sans font-normal text-[18px] leading-[1.6] text-[#10231A] max-w-[62ch] select-text break-words">
                  {displayExtract}
                </p>

                {metaLine}
                {dislikeReasonBlock}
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
          <div className="w-full flex items-center justify-start shrink-0">
            {overlayTopicBadge}
          </div>
        )}

        <div className="w-full min-h-0 bg-white rounded-[28px] shadow-[0_12px_40px_rgba(16,35,26,0.10)] p-9 flex flex-col overflow-hidden">
          <div className="min-h-0 overflow-y-auto no-scrollbar flex flex-col gap-5">
            {kicker && !feedReason && (
              <p className="text-[11px] font-mono font-medium uppercase tracking-[0.16em] text-[#18623D]">
                {kicker}
              </p>
            )}
            {renderTitleActionRow(
              'font-display font-semibold text-[#10231A] leading-[1.06] tracking-[-0.025em] text-[40px] text-balance',
              true
            )}

            <p className={`font-sans font-normal text-[#10231A] select-text break-words w-full max-w-[62ch] ${wideTextOnlyBodyClass}`}>
              {displayExtract}
            </p>

            {metaLine}
            {dislikeReasonBlock}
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
            card={mediaCard}
            isActive={isActive}
            category={topic?.category}
            topicId={topic?.id}
            sourceUrl={sourceUrl}
            onMediaFailed={handleMediaFailed}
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
            {kicker && !feedReason && (
              <p className="mb-1.5 shrink-0 text-[11px] font-mono font-medium uppercase tracking-[0.16em] text-[#18623D]">
                {kicker}
              </p>
            )}
            {/* Inline Topic Title + Save + More Actions */}
            {renderTitleActionRow(
              'font-display font-semibold text-[#10231A] leading-[1.1] text-xl sm:text-2xl tracking-tight line-clamp-2 text-balance',
              false
            )}

            {dislikeReasonBlock}

            {/* Zone 3: Fact / Blurb Body (DM Sans Regular, never light) */}
            <p className="text-[16px] sm:text-[17px] leading-[1.6] text-[#10231A] font-sans font-normal select-text break-words">
              {displayExtract}
            </p>
            {metaLine && <div className="mt-2 shrink-0">{metaLine}</div>}
          </div>
        </div>
      </article>
    );
  }

  // MODE B: Framed Content-Hugging Card over Category Gradient Backdrop
  return (
    <article
      className={`relative w-full h-full ${getCategoryGradient(topic?.category)} flex flex-col items-center justify-center px-4 sm:px-8 pt-[4.25rem] sm:pt-[4.5rem] pb-4 sm:pb-8 select-none overflow-hidden`}
    >
      <div className="relative z-10 w-full max-w-xl max-h-full bg-white rounded-[24px] sm:rounded-[28px] shadow-[0_12px_32px_rgba(16,35,26,0.08)] flex flex-col overflow-hidden">
        <div
          className={`min-h-0 overflow-y-auto no-scrollbar px-5 sm:px-8 ${
            isLongTextOnly ? 'py-5 sm:py-7' : 'py-6 sm:py-8'
          } flex flex-col`}
        >
          {kicker && !feedReason && (
            <p className="mb-1.5 shrink-0 text-[11px] font-mono font-medium uppercase tracking-[0.16em] text-[#18623D]">
              {kicker}
            </p>
          )}
          {/* Inline Topic Title + Save + More Actions */}
          {renderTitleActionRow(
            'font-display font-semibold text-[#10231A] leading-[1.08] text-2xl sm:text-[28px] tracking-tight text-balance',
            false
          )}

          {dislikeReasonBlock}

          <hr
            className={`border-0 border-t border-[#10231A]/10 ${
              isLongTextOnly ? 'my-3 sm:my-4' : 'my-4 sm:my-5'
            } shrink-0`}
          />

          {/* Zone 3: Editorial Blurb Body */}
          <p className={`max-w-[54ch] ${textOnlyBodyClass} font-sans font-normal text-[#10231A] select-text break-words`}>
            "{displayExtract}"
          </p>
          {metaLine && <div className="mt-3 shrink-0">{metaLine}</div>}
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
