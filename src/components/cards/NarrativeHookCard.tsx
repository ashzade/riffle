import React, { useCallback, useState, useEffect, useMemo, useRef } from 'react';
import { Compass, ExternalLink, RotateCcw, Shuffle, Sparkles, Sunrise, TrendingUp } from 'lucide-react';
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

/**
 * One voice for the hook card's category line regardless of dataset casing:
 * enum-style ALL_CAPS values ("CULTURAL_LORE") are rewritten to sentence case
 * ("Cultural lore"); values already written in prose casing are preserved.
 */
function normalizeCategoryLabel(raw: string): string {
  const spaced = raw.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  if (!spaced) return spaced;
  const looksLikeEnum = spaced === spaced.toUpperCase() && /[A-Z]/.test(spaced);
  if (!looksLikeEnum) return spaced;
  const lower = spaced.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function describeReasonDetail(reason: string): string {
  if (reason === 'Skipped earlier — still curious?') {
    return 'You passed over this earlier without diving in — here is a second look.';
  }
  if (reason === 'New since your last visit' || reason === 'New topic') {
    return 'Recently added to the archive since your previous visit.';
  }
  if (reason === 'Something different' || reason === 'Wildcard') {
    return 'Selected outside your usual topics to keep discovery fresh.';
  }
  if (reason.startsWith('Related to ')) {
    return 'Connected to topics you spent time reading earlier.';
  }
  if (reason.startsWith('Because you explored ')) {
    return 'Selected from categories you spent time exploring.';
  }
  if (reason === 'Popular with readers') {
    return 'Top-ranked globally from reader deep dives and saves.';
  }
  return 'Matched deterministically from your recent topic activity.';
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
  const { isWide, isDesktop } = useLayoutMode();
  const saveTopicId = canonicalCardId ?? topic?.cardId ?? topic?.id;
  const [mediaFailed, setMediaFailed] = useState(false);
  // Media this hook has already failed on. The fallback chain has to move PAST
  // them: re-picking the same dead asset (or its poster twin) would put the
  // reader straight back on "Media unavailable".
  const [failedMediaKeys, setFailedMediaKeys] = useState<Set<string>>(() => new Set());
  const [reasonExpanded, setReasonExpanded] = useState(false);
  const [dislikePromptOpen, setDislikePromptOpen] = useState(false);
  const shownReasonForRef = useRef<string | null>(null);

  useEffect(() => {
    setMediaFailed(false);
    setFailedMediaKeys(new Set());
    setReasonExpanded(false);
    setDislikePromptOpen(false);
  }, [card.id]);

  const effectiveCardId = canonicalCardId ?? topic?.cardId ?? card.id;
  const feedReason = topic?.feedReason ?? null;
  // V1 rabbit-hole pin: the daily feature owns the chip slot — it REPLACES the
  // feed-reason chip (both answer "what/why is this on my screen"; stacking two
  // pills would compete for the same meta position).
  const isTodaysFeature = Boolean(topic?.isTodaysTopic);
  const chipLabel = isTodaysFeature ? "Today's topic" : feedReason;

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

  const handleReasonClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!chipLabel || !topic) return;
    telemetryQueue.recordFeedReasonClicked(effectiveCardId, topic.id, chipLabel, 'hook');
    setReasonExpanded((prev) => !prev);
  };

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
  const categoryText = normalizeCategoryLabel(topic?.category || card.focusTag || 'PRIMARY OVERVIEW');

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
  const mediaCard = ownMediaUsable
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
      };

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

  const chipDetail = isTodaysFeature
    ? "Hand-picked as today's featured topic."
    : feedReason
      ? describeReasonDetail(feedReason)
      : null;

  const reasonIcon = (() => {
    if (!chipLabel) return null;
    if (isTodaysFeature) return <Sunrise className="w-3.5 h-3.5 shrink-0" />;
    if (feedReason === 'Something different' || feedReason === 'Wildcard') return <Shuffle className="w-3.5 h-3.5 shrink-0" />;
    if (feedReason === 'New topic' || feedReason === 'New since your last visit') return <Sparkles className="w-3.5 h-3.5 shrink-0" />;
    if (feedReason?.startsWith('Related to ') || feedReason?.startsWith('Because you explored ')) {
      return <Compass className="w-3.5 h-3.5 shrink-0" />;
    }
    if (feedReason === 'Popular with readers') return <TrendingUp className="w-3.5 h-3.5 shrink-0" />;
    return <RotateCcw className="w-3.5 h-3.5 shrink-0" />;
  })();

  // Unified chip (mobile): absolute top-left overlay over the media. The daily
  // feature chip is solid lime on ink — the app's existing alert/feature accent
  // — so it reads as "the pin", not "a note about you".
  const chipSurface = isTodaysFeature
    ? 'bg-[#C6F04A] border-[#C6F04A] text-[#10231A] hover:bg-[#D6F77A] focus-visible:outline-[#10231A]'
    : 'bg-[#10231A]/80 border-white/10 text-[#F7F5EE] hover:bg-[#10231A]/90 focus-visible:outline-white';
  const reasonChipOverlay = chipLabel ? (
    <div className="absolute top-4 left-4 sm:top-5 sm:left-5 z-20 max-w-[calc(100%-2rem)] sm:max-w-[calc(100%-2.5rem)]">
      <button
        type="button"
        onClick={handleReasonClick}
        aria-expanded={reasonExpanded}
        className={`inline-flex items-center gap-2 min-h-[44px] pl-3.5 pr-4 rounded-full backdrop-blur-md border text-[13px] font-sans font-medium shadow-[0_4px_16px_rgba(16,35,26,0.25)] transition-colors cursor-pointer active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 ${chipSurface}`}
      >
        {reasonIcon}
        <span className="truncate">{chipLabel}</span>
      </button>
      {reasonExpanded && chipDetail && (
        <p className="mt-2 px-3.5 py-2.5 rounded-2xl bg-[#10231A]/80 backdrop-blur-md border border-white/10 text-[11px] font-sans font-normal text-[#F7F5EE]/85 leading-snug max-w-[240px]">
          {chipDetail}
        </p>
      )}
    </div>
  ) : null;

  const wideReasonButton = chipLabel ? (
    <div className="relative flex flex-col items-start">
      <button
        type="button"
        onClick={handleReasonClick}
        aria-expanded={reasonExpanded}
        className={`inline-flex items-center gap-2 min-h-[44px] pl-3.5 pr-4 rounded-full backdrop-blur-md border text-[14px] font-sans font-medium transition-colors cursor-pointer active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 ${isTodaysFeature ? 'bg-[#C6F04A] border-[#C6F04A] text-[#10231A] hover:bg-[#D6F77A] focus-visible:outline-[#10231A] shadow-[0_4px_16px_rgba(16,35,26,0.25)]' : 'bg-[#10231A]/78 border-transparent text-white hover:bg-[#10231A]/90 focus-visible:outline-white'}`}
      >
        {reasonIcon}
        <span className="truncate">{chipLabel}</span>
      </button>
      {reasonExpanded && chipDetail && (
        <p className="mt-2 px-3.5 py-2.5 rounded-2xl bg-[#10231A]/88 backdrop-blur-md border border-white/10 text-[12px] font-sans font-normal text-[#F7F5EE]/90 leading-snug max-w-[280px] z-30">
          {chipDetail}
        </p>
      )}
    </div>
  ) : null;

  // V1 (docs/v2/phase_4 task 3): inline "New" kicker — the daily feature's pin
  // now lives in the chip slot (see chipLabel), so only "New" remains inline,
  // and only when no chip already carries the message.
  const kicker = !isTodaysFeature && topic?.isNewSinceLastVisit ? 'New' : null;
  const dispute = topic?.disputeLabel;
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

  // Unified source + category line (mockup): a single outbound link to the
  // source ("WIKIPEDIA DYK ⧉") with Save + the "…" menu pinned right.
  // Rendered above the topic title in every layout.
  const renderSourceCategoryRow = (wide: boolean) => (
    <div className={`flex items-center justify-between shrink-0 mb-2.5 ${wide ? 'gap-3' : 'gap-2'}`}>
      <div className="flex min-w-0 items-baseline gap-2">
        {dispute && <DisputeLabel label={dispute} variant="pill" />}
        {topic && sourceUrl ? (
          <a
            href={sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={handleWikiClick}
            title={`Read “${categoryText}” on ${sourceLabel}`}
            aria-label={`Read the full source article on ${sourceLabel}`}
            // story: e06s02 — the source link's 17px line was the target. py-1 puts 25px of pressable box
            // around the same text; 2.5.8's inline exemption does not cover it, because it sits alone in the
            // row rather than inside a sentence, so it has to clear 24 on its own merits.
            className={`group inline-flex items-center min-w-0 break-words py-1 font-sans font-normal leading-[1.35] text-[#3D4A42] hover:text-[#18623D] transition-colors cursor-pointer ${
              wide ? 'text-[13.5px]' : 'text-[12.5px]'
            }`}
          >
            {categoryText}
            <ExternalLink className={`ml-1 inline-block shrink-0 align-[-1.5px] opacity-40 transition-opacity group-hover:opacity-100 ${wide ? 'w-3.5 h-3.5' : 'w-3 h-3'}`} />
          </a>
        ) : (
          <span
            className={`min-w-0 break-words font-sans font-normal leading-[1.35] text-[#3D4A42] ${
              wide ? 'text-[13.5px]' : 'text-[12.5px]'
            }`}
          >
            {categoryText}
          </span>
        )}
        {/* ADR-0005: quiet version marker beside the source line — the article as its author saw it.
            Plain anchor by design: it must never feed a ranking signal. */}
        {card.sourceRevisionId && sourceRevisionHref ? (
          <a
            href={sourceRevisionHref}
            target="_blank"
            rel="noopener noreferrer"
            title={`Read the article as of revision ${card.sourceRevisionId}`}
            aria-label={`Read the source article as of revision ${card.sourceRevisionId}`}
            className="shrink-0 whitespace-nowrap py-1 font-sans text-[11px] leading-[1.35] text-[#8FA598] hover:text-white transition-colors"
          >
            v{card.sourceRevisionId}
          </a>
        ) : null}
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
              focusTag: card.focusTag || 'OVERVIEW',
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
            />
            {chipLabel && (
              <div className="absolute top-5 left-5 z-20 max-w-[calc(100%-2.5rem)]">
                {wideReasonButton}
              </div>
            )}
          </div>

          {/* Right Column: Info Card */}
          <div className="bg-white rounded-[28px] shadow-[0_2px_14px_rgba(16,35,26,0.10)] p-8 xl:p-12 flex flex-col min-h-0 min-w-0 overflow-hidden">
            <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col gap-5">
              {/* Unified source + category link + card actions */}
              {renderSourceCategoryRow(true)}

              <div className="flex flex-col gap-5 my-auto shrink-0 min-w-0">
              {kicker && !feedReason && (
                <p className="text-[11px] font-mono font-medium uppercase tracking-[0.16em] text-[#18623D] shrink-0">
                  {kicker}
                </p>
              )}

              <h3
                className="font-display font-semibold text-[#10231A] leading-[1.05] tracking-[-0.02em] text-[40px] xl:text-[clamp(2.5rem,3.6vw,3.5rem)] text-balance"
                title={topicTitle}
              >
                {topicTitle}
              </h3>

              <p className="font-sans font-normal text-[19px] xl:text-[22px] leading-[1.6] text-[#10231A] max-w-[540px] select-text break-words">
                {displayExtract}
              </p>

              {contentNoteLine}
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
        {chipLabel && (
          <div className="w-full max-w-[1360px] flex justify-start shrink-0">
            {wideReasonButton}
          </div>
        )}

        <div className="w-full max-w-[1360px] min-h-0 bg-white rounded-[32px] shadow-[0_12px_40px_rgba(16,35,26,0.10)] p-9 xl:p-12 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col gap-5">
            {renderSourceCategoryRow(true)}

            <div className="flex flex-col gap-5 my-auto shrink-0 min-w-0">
            {isDesktop ? (
              <div className="grid grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] gap-12 items-start">
                {/* Left Column: Title */}
                <div className="flex flex-col gap-4 min-w-0">
                  {kicker && !feedReason && (
                    <p className="text-[11px] font-mono font-medium uppercase tracking-[0.16em] text-[#18623D]">
                      {kicker}
                    </p>
                  )}
                  <h3
                    className="font-display font-semibold text-[#10231A] leading-[1.04] tracking-[-0.025em] text-[clamp(2.25rem,3.6vw,3.75rem)] text-balance break-words [overflow-wrap:anywhere]"
                    title={topicTitle}
                  >
                    {topicTitle}
                  </h3>
                </div>

                {/* Right Column: Body + Action Row */}
                <div className="flex flex-col justify-center gap-7 min-w-0">
                  <p className="font-sans font-normal text-[24px] leading-[1.6] text-[#10231A] select-text break-words w-full">
                    {displayExtract}
                  </p>

                  {contentNoteLine}
                  {dislikeReasonBlock}
                </div>
              </div>
            ) : (
              /* Tablet Landscape: single column */
              <div className="flex flex-col gap-6">
                {kicker && !feedReason && (
                  <p className="text-[11px] font-mono font-medium uppercase tracking-[0.16em] text-[#18623D]">
                    {kicker}
                  </p>
                )}
                <h3
                  className="font-display font-semibold text-[#10231A] leading-[1.03] tracking-[-0.025em] text-[52px] text-balance"
                  title={topicTitle}
                >
                  {topicTitle}
                </h3>

                <p className="font-sans font-normal text-[21px] leading-[1.6] text-[#10231A] select-text break-words w-full">
                  {displayExtract}
                </p>

                {contentNoteLine}
                {dislikeReasonBlock}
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
            {dislikeReasonBlock}

            {/* Zone 3: Fact / Blurb Body (DM Sans Regular, never light) */}
            <p className="text-[16px] sm:text-[17px] leading-[1.6] text-[#10231A] font-sans font-normal select-text break-words">
              {displayExtract}
            </p>
          </div>
        </div>

        {reasonChipOverlay}
      </article>
    );
  }

  // MODE B: Framed Content-Hugging Card over Category Gradient Backdrop
  return (
    <article className={`relative w-full h-full ${getCategoryGradient(topic?.category)} flex flex-col items-center justify-center p-4 sm:p-8 select-none overflow-hidden`}>
      <div className="relative z-10 w-full max-w-xl max-h-full bg-white rounded-[24px] sm:rounded-[28px] shadow-[0_12px_32px_rgba(16,35,26,0.08)] flex flex-col overflow-hidden">
        <div className="min-h-0 overflow-y-auto no-scrollbar px-5 sm:px-8 py-6 sm:py-8 flex flex-col">
          {kicker && !feedReason && (
            <p className="mb-1.5 shrink-0 text-[11px] font-mono font-medium uppercase tracking-[0.16em] text-[#18623D]">
              {kicker}
            </p>
          )}
          {/* Zone 1: Unified source + category link (outbound) above the title + actions */}
          {renderSourceCategoryRow(false)}

          {/* Zone 2: Topic Title */}
          <h3
            className="mb-2.5 shrink-0 font-display font-semibold text-[#10231A] leading-[1.08] text-2xl sm:text-[28px] tracking-tight text-balance"
            title={topicTitle}
          >
            {topicTitle}
          </h3>

          {contentNoteLine && <div className="mb-1.5 shrink-0">{contentNoteLine}</div>}
          {dislikeReasonBlock}

          <hr className="border-0 border-t border-[#10231A]/10 my-4 sm:my-5 shrink-0" />

          {/* Zone 3: Editorial Blurb Body */}
          <p className="max-w-[54ch] text-[18px] sm:text-[21px] font-sans font-normal text-[#10231A] leading-[1.58] select-text break-words">
            "{displayExtract}"
          </p>
        </div>
      </div>

      {reasonChipOverlay}
    </article>
  );
};
