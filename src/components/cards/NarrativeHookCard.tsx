import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Compass, ExternalLink, Quote, RotateCcw, Shuffle, Sparkles, TrendingUp } from 'lucide-react';
import { FeedCard, TopicDirectoryItem } from '../../types';
import { RiffleMediaViewer } from '../media/RiffleMediaViewer';
import { ShareButton } from '../ShareButton';
import { SaveButton } from '../SaveButton';
import { FeedbackButtons, FEEDBACK_SYNC_EVENT } from '../FeedbackButtons';
import { getCategoryGradient } from '../../utils/categoryGradients';
import { stripCitations, sanitizeHeadlineHook } from '../../utils/textCleaner';
import { ensureTerminalPunctuation } from '../../utils/sentenceChunk';
import { telemetryQueue } from '../../services/telemetryService';
import {
  ReplacementMedia,
  isMediaSuppressed,
} from '../../services/mediaSuppression';
import { getFeedConfig } from '../../config/feedConfig';
import { useLayoutMode } from '../../hooks/useLayoutMode';
import { WideCardFooter } from '../WideCardFooterControls';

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
}) => {
  const { isWide, isDesktop } = useLayoutMode();
  const saveTopicId = canonicalCardId ?? topic?.cardId ?? topic?.id;
  const [mediaFailed, setMediaFailed] = useState(false);
  const [reasonExpanded, setReasonExpanded] = useState(false);
  const [dislikePromptOpen, setDislikePromptOpen] = useState(false);
  const shownReasonForRef = useRef<string | null>(null);

  useEffect(() => {
    setMediaFailed(false);
    setReasonExpanded(false);
    setDislikePromptOpen(false);
  }, [card.id]);

  const effectiveCardId = canonicalCardId ?? topic?.cardId ?? card.id;
  const feedReason = topic?.feedReason ?? null;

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
  const categoryText = topic?.category || card.focusTag || 'PRIMARY OVERVIEW';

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
    const deadUrls = new Set<string>(
      [card.mediaUrl, card.videoThumbnailUrl].filter((u): u is string => Boolean(u))
    );
    const options: { url: string; attribution?: string }[] = [
      ...(topic?.leadImage
        ? [{ url: topic.leadImage, attribution: topic.leadAttribution || undefined }]
        : []),
      ...(topic?.cards ?? [])
        .map((c) => ({ url: c.mediaUrl || c.videoThumbnailUrl || '', attribution: c.mediaAttribution }))
        .filter((o) => Boolean(o.url)),
    ];
    return options.find((o) => o.url && !deadUrls.has(o.url) && !isMediaSuppressed(o.url)) ?? null;
  }, [ownMediaUsable, card.mediaUrl, card.videoThumbnailUrl, topic]);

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

  const reasonIcon = (() => {
    if (!feedReason) return null;
    if (feedReason === 'Something different' || feedReason === 'Wildcard') return <Shuffle className="w-3.5 h-3.5 shrink-0" />;
    if (feedReason === 'New topic' || feedReason === 'New since your last visit') return <Sparkles className="w-3.5 h-3.5 shrink-0" />;
    if (feedReason.startsWith('Because you explored ')) return <Compass className="w-3.5 h-3.5 shrink-0" />;
    if (feedReason === 'Popular with readers') return <TrendingUp className="w-3.5 h-3.5 shrink-0" />;
    return <RotateCcw className="w-3.5 h-3.5 shrink-0" />;
  })();

  // Mobile reason chip (absolute top-left overlay)
  const reasonChipOverlay = feedReason ? (
    <div className="absolute top-4 left-4 sm:top-5 sm:left-5 z-20 max-w-[calc(100%-2rem)] sm:max-w-[calc(100%-2.5rem)]">
      <button
        type="button"
        onClick={handleReasonClick}
        className="inline-flex items-center gap-1.5 h-8 pl-3 pr-3.5 rounded-full bg-[#10231A]/80 backdrop-blur-md border border-white/10 text-[12px] font-sans font-medium text-[#F7F5EE] shadow-[0_4px_16px_rgba(16,35,26,0.25)] transition-colors hover:bg-[#10231A]/90 cursor-pointer active:scale-95"
        aria-expanded={reasonExpanded}
      >
        {reasonIcon}
        <span className="truncate">{feedReason}</span>
      </button>
      {reasonExpanded && (
        <p className="mt-2 px-3.5 py-2.5 rounded-2xl bg-[#10231A]/80 backdrop-blur-md border border-white/10 text-[11px] font-sans font-normal text-[#F7F5EE]/85 leading-snug max-w-[240px]">
          {describeReasonDetail(feedReason)}
        </p>
      )}
    </div>
  ) : null;

  const wideReasonButton = feedReason ? (
    <div className="relative flex flex-col items-start">
      <button
        type="button"
        onClick={handleReasonClick}
        className="inline-flex items-center gap-2 min-h-[44px] pl-3.5 pr-4 rounded-full bg-[#10231A]/78 backdrop-blur-md text-[14px] font-sans font-medium text-white transition-colors hover:bg-[#10231A]/90 cursor-pointer active:scale-95 focus-visible:outline-2 focus-visible:outline-white focus-visible:outline-offset-2"
        aria-expanded={reasonExpanded}
      >
        {reasonIcon}
        <span className="truncate">{feedReason}</span>
      </button>
      {reasonExpanded && (
        <p className="mt-2 px-3.5 py-2.5 rounded-2xl bg-[#10231A]/88 backdrop-blur-md border border-white/10 text-[12px] font-sans font-normal text-[#F7F5EE]/90 leading-snug max-w-[280px] z-30">
          {describeReasonDetail(feedReason)}
        </p>
      )}
    </div>
  ) : null;

  // V1 (docs/v2/phase_4 task 3): Slide 0 kicker — "Today's topic" for the
  // pinned daily feature, "New" for topics published since last visit.
  const kicker = topic?.isTodaysTopic ? "Today's topic" : topic?.isNewSinceLastVisit ? 'New' : null;
  const deckPos = cardIndex + 1;
  const dispute = topic?.disputeLabel;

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
          className="text-[11px] font-sans font-medium text-[#1F7A4D] hover:text-[#18623D] transition-colors cursor-pointer whitespace-nowrap"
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
          className="text-[11px] font-sans font-medium text-[#1F7A4D] hover:text-[#18623D] transition-colors cursor-pointer whitespace-nowrap"
        >
          Inaccurate or low quality
        </button>
      </div>
    ) : null;

  const metadataRow = (
    <div className="flex items-center justify-between gap-2 mb-3 shrink-0 flex-wrap">
      {/* V1 (docs/v2/phase_4 task 3): unboxed middot metadata — category ·
          deck position · dispute label. */}
      <div className="inline-flex items-center gap-1.5 min-w-0 text-[11px] sm:text-[12px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
        <Quote className="w-3.5 h-3.5 text-[#F2B138] shrink-0" />
        <span className="truncate">{categoryText}</span>
        <span aria-hidden className="text-[#5B6B61]/40 select-none">·</span>
        <span className="tabular-nums whitespace-nowrap shrink-0">
          {deckPos} of {totalCards}
        </span>
        {dispute && (
          <>
            <span aria-hidden className="text-[#5B6B61]/40 select-none">·</span>
            <span className="whitespace-nowrap shrink-0 text-[#B98A2F]">{dispute}</span>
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
              focusTag: card.focusTag || 'OVERVIEW',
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
              card={mediaCard}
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
            {feedReason && (
              <div className="absolute top-5 left-5 z-20 max-w-[calc(100%-2.5rem)]">
                {wideReasonButton}
              </div>
            )}
          </div>

          {/* Right Column: Info Card */}
          <div className="bg-white rounded-[28px] shadow-[0_2px_14px_rgba(16,35,26,0.10)] p-8 xl:p-12 flex flex-col min-h-0 min-w-0 overflow-hidden">
            <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col gap-5">
              {/* Category label with filled marigold quote glyph + compact source link */}
              <div className="flex items-center justify-between gap-3 shrink-0">
                <div className="inline-flex items-center gap-2 min-w-0 text-[13px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
                  <Quote className="w-[18px] h-[18px] text-[#F2B138] fill-[#F2B138] shrink-0" />
                  <span className="truncate">{categoryText}</span>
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
                {displayExtract}
              </p>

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
                      focusTag: card.focusTag || 'OVERVIEW',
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

              {dislikeReasonBlock}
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
        {feedReason && (
          <div className="w-full max-w-[1360px] flex justify-start shrink-0">
            {wideReasonButton}
          </div>
        )}

        <div className="w-full max-w-[1360px] min-h-0 bg-[#F5F4EF] rounded-[32px] shadow-[0_12px_40px_rgba(16,35,26,0.10)] p-9 xl:p-12 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col gap-5">
            <div className="flex items-center justify-between gap-3 shrink-0">
              <div className="inline-flex items-center gap-2 min-w-0 text-[13px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
                <Quote className="w-[18px] h-[18px] text-[#5B6B61] shrink-0" />
                <span className="truncate">{categoryText}</span>
              </div>
              {wideSourceLink}
            </div>

            {isDesktop ? (
              <div className="grid grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] gap-12 items-start">
                {/* Left Column: Title */}
                <div className="flex flex-col gap-4 min-w-0">
                  {kicker && (
                    <p className="text-[11px] font-mono font-medium uppercase tracking-[0.16em] text-[#1F7A4D]">
                      {kicker}
                    </p>
                  )}
                  <h1
                    className="font-display font-semibold text-[#10231A] leading-[1.04] tracking-[-0.025em] text-[clamp(2.25rem,3.6vw,3.75rem)] text-balance break-words [overflow-wrap:anywhere]"
                    title={topicTitle}
                  >
                    {topicTitle}
                  </h1>
                </div>

                {/* Right Column: Body + Action Row */}
                <div className="flex flex-col justify-center gap-7 min-w-0">
                  <p className="font-sans font-normal text-[24px] leading-[1.6] text-[#10231A] max-w-[640px] select-text break-words">
                    {displayExtract}
                  </p>

                  {dislikeReasonBlock}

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
                          focusTag: card.focusTag || 'OVERVIEW',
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
              /* Tablet Landscape: single column */
              <div className="flex flex-col gap-6">
                {kicker && (
                  <p className="text-[11px] font-mono font-medium uppercase tracking-[0.16em] text-[#1F7A4D]">
                    {kicker}
                  </p>
                )}
                <h1
                  className="font-display font-semibold text-[#10231A] leading-[1.03] tracking-[-0.025em] text-[52px] text-balance"
                  title={topicTitle}
                >
                  {topicTitle}
                </h1>

                <p className="font-sans font-normal text-[21px] leading-[1.6] text-[#10231A] max-w-[600px] select-text break-words">
                  {displayExtract}
                </p>

                {dislikeReasonBlock}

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
                        focusTag: card.focusTag || 'OVERVIEW',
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
            card={mediaCard}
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
            {kicker && (
              <p className="mb-1.5 shrink-0 text-[11px] font-mono font-medium uppercase tracking-[0.16em] text-[#1F7A4D]">
                {kicker}
              </p>
            )}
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
      <div className="relative z-10 w-full max-w-xl max-h-full bg-[#F7F5EE] rounded-[24px] sm:rounded-[28px] shadow-[0_12px_32px_rgba(16,35,26,0.08)] flex flex-col overflow-hidden">
        <div className="min-h-0 overflow-y-auto no-scrollbar px-5 sm:px-8 py-6 sm:py-8 flex flex-col">
          {/* Zone 1: Topic Title + source link (inline, right side) */}
          <div className="flex items-start justify-between gap-3 mb-2.5 shrink-0">
            <h1
              className="flex-1 min-w-0 font-display font-semibold text-[#10231A] leading-[1.08] text-2xl sm:text-[28px] tracking-tight text-balance"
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
              <span className="truncate">{categoryText}</span>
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
                    focusTag: card.focusTag || 'OVERVIEW',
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
