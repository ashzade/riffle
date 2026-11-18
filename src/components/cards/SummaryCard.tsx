import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowRight, BookOpen, Clock, ExternalLink, Loader2, Quote } from 'lucide-react';
import { FeedCard, TopicDirectoryItem } from '../../types';
import { getCategoryGradient } from '../../utils/categoryGradients';
import { ShareButton } from '../ShareButton';
import { SaveButton } from '../SaveButton';
import { FeedbackButtons } from '../FeedbackButtons';
import { telemetryQueue } from '../../services/telemetryService';
import { getDeckTakeaways, getDeckReadSeconds } from '../../utils/topicDeck';
import {
  isMediaSuppressed,
  subscribeToSuppressionChanges,
  getSuppressionVersion,
} from '../../services/mediaSuppression';
import { useLayoutMode } from '../../hooks/useLayoutMode';
import { WideCardFooter } from '../WideCardFooterControls';

interface SummaryCardProps {
  card: FeedCard;
  topic: TopicDirectoryItem;
  isActive?: boolean;
  isSaved?: boolean;
  onSaveToggle?: (cardId: string) => void;
  onScrollNextTopic: () => void;
  /** Next topic in the feed — rendered as an up-next teaser (v2 §4.2) */
  nextTopic?: TopicDirectoryItem;
  /**
   * Related-topics graph: resolves a related title into a live topic trail.
   */
  onRelatedTopicClick?: (title: string, fromTopicId: string) => void;
  /** Keep Reading: appends the next ordered article chapters before this card. */
  onKeepReading?: (topicId: string) => Promise<string | null> | void;
  isLoadingChapters?: boolean;
  /** Canonical feed card id (the deck's hook card) — the key the ranking engine scores. */
  canonicalCardId?: string;
  /** Index of this (takeaways) card within the deck — deep-links the share URL. */
  cardIndex?: number;
  totalCards?: number;
  onPrevFact?: () => void;
  isLoadingNextTopic?: boolean;
}

/**
 * Key Takeaway / Summary Card (docs/riffle-v2.md §2.1):
 * closes every topic deck with takeaways, estimated read time, Keep Reading
 * article chapter continuation, Related Topics trail links, and Up Next.
 */
export const SummaryCard: React.FC<SummaryCardProps> = ({
  card,
  topic,
  isActive = true,
  isSaved = false,
  onSaveToggle,
  onScrollNextTopic,
  nextTopic,
  onRelatedTopicClick,
  onKeepReading,
  isLoadingChapters = false,
  canonicalCardId,
  cardIndex = 0,
  totalCards = 1,
  onPrevFact,
  isLoadingNextTopic = false,
}) => {
  const { isWide, isDesktop } = useLayoutMode();
  const takeaways = useMemo(
    () => getDeckTakeaways(topic),
    [topic.cards, topic.featuredQuote]
  );

  const readSeconds = useMemo(
    () => getDeckReadSeconds(topic),
    [topic.cards, topic.featuredQuote]
  );
  const shownUpNextReasonRef = useRef<string | null>(null);
  const suppressionVersion = useSyncExternalStore(subscribeToSuppressionChanges, getSuppressionVersion);
  const sourceLabel = topic.sourceLabel || 'Wiki';
  const sourceUrl = card.sourceUrl || topic.cards[0]?.sourceUrl;
  const effectiveCardId = canonicalCardId ?? topic.cardId ?? card.id;
  const relatedList = (topic.relatedTopics || []).slice(0, 5);
  const canKeepReading = Boolean(topic.hasMoreChapters && onKeepReading);
  const loadedExtraChapters = topic.loadedExtraChapters ?? 0;
  const [localLoadingChapter, setLocalLoadingChapter] = useState(false);
  const chapterLoading = isLoadingChapters || localLoadingChapter;
  const disputeLabel = topic.disputeLabel ?? null;
  const deckPositionLabel = `${Math.min(cardIndex + 1, Math.max(1, totalCards))} / ${Math.max(1, totalCards)}`;

  useEffect(() => {
    if (!isLoadingChapters) {
      setLocalLoadingChapter(false);
    }
  }, [isLoadingChapters]);

  const showNextTopicImage = useMemo(() => {
    void suppressionVersion;
    if (!nextTopic?.leadImage) return false;
    if (isMediaSuppressed(nextTopic.leadImage)) return false;
    if (nextTopic.youtubeVideoId && isMediaSuppressed(`yt:${nextTopic.youtubeVideoId}`)) return false;
    if (
      nextTopic.videoUrl &&
      isMediaSuppressed(nextTopic.videoUrl) &&
      nextTopic.leadImage === nextTopic.cards?.[0]?.videoThumbnailUrl
    ) {
      return false;
    }
    return true;
  }, [nextTopic, suppressionVersion]);

  useEffect(() => {
    if (!isActive || !nextTopic?.feedReason) return;
    const key = `${topic.id}:${nextTopic.id}:${nextTopic.feedReason}`;
    if (shownUpNextReasonRef.current === key) return;
    shownUpNextReasonRef.current = key;
    telemetryQueue.recordFeedReasonShown(
      nextTopic.cardId ?? nextTopic.id,
      nextTopic.id,
      nextTopic.feedReason,
      'up_next'
    );
  }, [isActive, nextTopic, topic.id]);

  const handleUpNextClick = () => {
    if (nextTopic?.feedReason) {
      telemetryQueue.recordFeedReasonClicked(
        nextTopic.cardId ?? nextTopic.id,
        nextTopic.id,
        nextTopic.feedReason,
        'up_next'
      );
    }
    onScrollNextTopic();
  };

  const handleWikiClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    telemetryQueue.recordWikiClick(effectiveCardId, topic.id);
  };

  const handleKeepReadingClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!onKeepReading || chapterLoading) return;
    setLocalLoadingChapter(true);
    telemetryQueue.recordKeepReading(effectiveCardId, topic.id, topic.lastLoadedSectionIndex ?? 0);
    void Promise.resolve(onKeepReading(topic.id)).finally(() => {
      setLocalLoadingChapter(false);
    });
  };

  const handleRelatedClick = (title: string) => {
    telemetryQueue.recordRelatedTopicClick(effectiveCardId, topic.id, title);
    onRelatedTopicClick?.(title, topic.id);
  };

  const keepReadingControl = canKeepReading ? (
    <button
      type="button"
      onClick={handleKeepReadingClick}
      disabled={chapterLoading}
      className="min-h-[44px] px-4 py-2 rounded-full border border-[#1F7A4D] bg-[#CFE8D5]/55 hover:bg-[#CFE8D5] text-xs font-mono font-medium uppercase tracking-[0.12em] text-[#10231A] inline-flex items-center gap-2 transition-colors cursor-pointer active:scale-95 disabled:opacity-60"
    >
      {chapterLoading ? (
        <Loader2 className="w-4 h-4 animate-spin text-[#1F7A4D] shrink-0" />
      ) : (
        <BookOpen className="w-4 h-4 text-[#1F7A4D] shrink-0" />
      )}
      <span>{chapterLoading ? 'Loading chapters…' : 'Keep reading — Next chapter'}</span>
    </button>
  ) : loadedExtraChapters > 0 ? (
    <p className="text-xs font-mono uppercase tracking-[0.12em] text-[#5B6B61]">
      Full article covered
    </p>
  ) : null;

  if (isWide) {
    const categoryRow = (
      <div className="inline-flex items-center gap-2 min-w-0 flex-wrap text-[13px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
        <Quote className="w-[18px] h-[18px] text-[#5B6B61] shrink-0" />
        <span className="truncate">Key Takeaways</span>
        <span aria-hidden="true">·</span>
        <span className="tabular-nums shrink-0 whitespace-nowrap">{deckPositionLabel}</span>
        {disputeLabel && (
          <>
            <span aria-hidden="true">·</span>
            <span className="text-[#8A5A12] shrink-0 whitespace-nowrap">{disputeLabel}</span>
          </>
        )}
        {readSeconds ? (
          <span className="inline-flex items-center gap-1 text-[12px] font-mono normal-case tracking-normal text-[#5B6B61] ml-1 shrink-0 whitespace-nowrap tabular-nums">
            <Clock className="w-3.5 h-3.5" />
            {readSeconds}s
          </span>
        ) : null}
      </div>
    );

    const wikiLink = sourceUrl ? (
      <a
        href={sourceUrl}
        target="_blank"
        rel="noopener noreferrer"
        onClick={handleWikiClick}
        className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-full border border-[#C9CFC8] hover:border-[#1F7A4D] bg-transparent text-[11px] font-mono font-medium uppercase tracking-[0.08em] text-[#10231A] hover:text-[#1F7A4D] transition-colors cursor-pointer shrink-0 whitespace-nowrap active:scale-95 focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
        title={`Read full article on ${sourceLabel}`}
        aria-label={`Read full article on ${sourceLabel}`}
      >
        <span>{sourceLabel}</span>
        <ExternalLink className="w-3.5 h-3.5 shrink-0" />
      </a>
    ) : null;

    const actionRow = (
      <div className="flex items-center gap-2 flex-wrap">
        <FeedbackButtons
          cardId={effectiveCardId}
          topicId={topic.id}
          feedPool={topic.feedPool}
          isResurfaced={topic.isResurfaced}
          size="wide"
          features={{
            focusTag: 'KEY TAKEAWAYS',
            sourceLabel,
            qualityVersion: topic.qualityVersion,
            cardType: card.cardType,
          }}
        />
        {onSaveToggle && (
          <SaveButton
            isSaved={isSaved}
            onToggle={() => onSaveToggle(effectiveCardId)}
            size="wide"
          />
        )}
        <ShareButton card={card} topic={topic} cardIndex={cardIndex} size="wide" />
      </div>
    );

    const takeawaysBody = (
      <>
        {takeaways.length > 0 ? (
          <ul className="space-y-3.5">
            {takeaways.map((t, i) => (
              <li key={i} className="flex items-start gap-3">
                <span className="w-6 h-6 shrink-0 rounded-full bg-[#CFE8D5] text-[#10231A] text-[12px] font-mono font-medium flex items-center justify-center mt-0.5 tabular-nums">
                  {i + 1}
                </span>
                <span className="text-[17px] xl:text-[18px] font-sans font-normal text-[#10231A] leading-[1.6] min-w-0 break-words">
                  {t}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[17px] font-sans font-normal text-[#5B6B61] leading-[1.6]">
            End of the archive for this topic.
          </p>
        )}

        {keepReadingControl && <div className="pt-1">{keepReadingControl}</div>}

        {nextTopic && (
          <button
            type="button"
            onClick={handleUpNextClick}
            className="w-full text-left flex items-center gap-3 p-3.5 rounded-2xl border border-[#10231A]/12 hover:border-[#1F7A4D]/50 bg-white/80 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
          >
            {showNextTopicImage && nextTopic.leadImage ? (
              <img
                src={nextTopic.leadImage}
                alt=""
                referrerPolicy="no-referrer"
                className="w-12 h-12 rounded-xl object-cover border border-[#10231A]/10 shrink-0"
              />
            ) : null}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[10px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61] mb-0.5 truncate">
                <span>Up Next</span>
                {nextTopic.feedReason ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="normal-case tracking-normal text-[12px] font-sans font-medium text-[#1F7A4D] truncate">
                      {nextTopic.feedReason}
                    </span>
                  </>
                ) : null}
              </div>
              <div className="truncate text-base font-display font-medium text-[#10231A] leading-[1.15]">
                {nextTopic.displayName}
              </div>
              <div className="truncate text-[10px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61] mt-0.5">
                {nextTopic.category}
              </div>
            </div>
            <ArrowRight className="w-4 h-4 text-[#5B6B61] shrink-0" />
          </button>
        )}

        {relatedList.length > 0 && onRelatedTopicClick && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61] mr-0.5">
              Related
            </span>
            {relatedList.map((title) => (
              <button
                key={title}
                type="button"
                onClick={() => handleRelatedClick(title)}
                className="min-h-[44px] px-3.5 py-1.5 rounded-full bg-[#CFE8D5]/65 hover:bg-[#CFE8D5] border border-[#1F7A4D]/15 text-[13px] font-sans font-medium text-[#10231A] transition-colors active:scale-95 cursor-pointer focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
              >
                {title}
              </button>
            ))}
          </div>
        )}
      </>
    );

    return (
      <article className="w-full h-full flex flex-col items-center justify-center gap-5 px-8 pb-6 xl:px-12 xl:pb-10 min-h-0 select-none overflow-hidden">
        <div className="w-full max-w-[1360px] min-h-0 bg-[#F5F4EF] rounded-[32px] shadow-[0_12px_40px_rgba(16,35,26,0.10)] p-9 xl:p-12 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col gap-5">
            <div className="flex items-center justify-between gap-3 shrink-0">
              {categoryRow}
              {wikiLink}
            </div>

            {isDesktop ? (
              <div className="grid grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] gap-12 items-start">
                <div className="flex flex-col justify-between gap-6 min-w-0">
                  <h1
                    className="font-display font-semibold text-[#10231A] leading-[1.04] tracking-[-0.025em] text-[clamp(2.25rem,3.6vw,3.5rem)] text-balance break-words [overflow-wrap:anywhere]"
                    title={topic.displayName}
                  >
                    {topic.displayName}
                  </h1>

                  {actionRow}
                </div>

                <div className="flex flex-col justify-center gap-5 min-w-0">
                  {takeawaysBody}
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-5">
                <h1
                  className="font-display font-semibold text-[#10231A] leading-[1.05] tracking-[-0.02em] text-[40px] text-balance"
                  title={topic.displayName}
                >
                  {topic.displayName}
                </h1>
                {actionRow}
                {takeawaysBody}
              </div>
            )}
          </div>

          <WideCardFooter
            currentIndex={cardIndex}
            totalCards={totalCards}
            onPrevFact={onPrevFact}
            onScrollNextTopic={onScrollNextTopic}
            isLoadingNextTopic={isLoadingNextTopic}
          />
        </div>
      </article>
    );
  }

  return (
    <article
      className={`relative w-full h-full flex flex-col items-center justify-center p-4 sm:p-8 select-none overflow-hidden ${getCategoryGradient(topic.category)}`}
    >
      <div className="relative z-10 w-full max-w-xl max-h-full bg-[#F7F5EE] rounded-[24px] sm:rounded-[28px] shadow-[0_12px_32px_rgba(16,35,26,0.08)] flex flex-col overflow-hidden">
        <div className="min-h-0 overflow-y-auto no-scrollbar px-5 sm:px-8 py-6 sm:py-8 flex flex-col">
          {/* Zone 1: Topic Title + source link (inline, right side) */}
          <div className="flex items-start justify-between gap-3 mb-2.5 shrink-0">
            <h1
              className="flex-1 min-w-0 font-display font-semibold text-[#10231A] leading-[1.12] text-xl sm:text-2xl tracking-tight text-balance"
              title={topic.displayName}
            >
              {topic.displayName}
            </h1>
            {sourceUrl && (
              <a
                href={sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={handleWikiClick}
                className="inline-flex items-center gap-1 min-h-[44px] min-w-[44px] px-3 rounded-full border border-[#10231A]/15 hover:border-[#1F7A4D] bg-[#F7F5EE] text-[10px] font-mono font-medium uppercase tracking-[0.14em] text-[#10231A] hover:text-[#1F7A4D] transition-colors cursor-pointer shrink-0 active:scale-95"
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
            <div className="inline-flex items-center gap-1.5 min-w-0 flex-wrap text-[11px] sm:text-[12px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
              <Quote className="w-3.5 h-3.5 text-[#1F7A4D] shrink-0" />
              <span className="truncate">Key Takeaways</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums shrink-0 whitespace-nowrap">{deckPositionLabel}</span>
              {disputeLabel && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#8A5A12] shrink-0 whitespace-nowrap">{disputeLabel}</span>
                </>
              )}
              {readSeconds ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-mono normal-case tracking-normal text-[#5B6B61] ml-1 shrink-0 whitespace-nowrap tabular-nums">
                  <Clock className="w-3 h-3" />
                  {readSeconds}s
                </span>
              ) : null}
            </div>

            <div className="flex items-center gap-1.5 shrink-0 ml-auto">
              <FeedbackButtons
                cardId={effectiveCardId}
                topicId={topic.id}
                feedPool={topic.feedPool}
                isResurfaced={topic.isResurfaced}
                features={{
                  focusTag: 'KEY TAKEAWAYS',
                  sourceLabel,
                  qualityVersion: topic.qualityVersion,
                  cardType: card.cardType,
                }}
              />
              {onSaveToggle && (
                <SaveButton
                  isSaved={isSaved}
                  onToggle={() => onSaveToggle(effectiveCardId)}
                  size="compact"
                />
              )}
              <ShareButton card={card} topic={topic} cardIndex={cardIndex} />
            </div>
          </div>

          <hr className="border-0 border-t border-[#10231A]/10 my-4 sm:my-5 shrink-0" />

          {/* Zone 3: 3 extracted key takeaways + Keep reading + Next Topic + Up Next + Related */}
          {takeaways.length > 0 ? (
            <ul className="space-y-3 mb-5 relative z-10">
              {takeaways.map((t, i) => (
                <li key={i} className="flex items-start gap-3">
                  <span className="w-5 h-5 shrink-0 rounded-full bg-[#CFE8D5] text-[#10231A] text-[11px] font-mono font-medium flex items-center justify-center mt-0.5 tabular-nums">
                    {i + 1}
                  </span>
                  <span className="text-[15px] sm:text-[16px] font-sans font-normal text-[#10231A] leading-[1.6] min-w-0 break-words">
                    {t}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[15px] font-sans font-normal text-[#5B6B61] leading-[1.6] mb-5 relative z-10">
              End of the archive for this topic.
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2.5 relative z-10">
            {keepReadingControl}

            {/* Next Topic primary action trigger in Riffle Green */}
            <button
              type="button"
              onClick={onScrollNextTopic}
              className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#1F7A4D] hover:bg-[#18623D] text-xs font-mono font-medium uppercase tracking-[0.14em] text-[#F7F5EE] transition-colors cursor-pointer active:scale-95 shadow-xs"
            >
              <span>Next Topic</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Up-next teaser */}
          {nextTopic && (
            <button
              type="button"
              onClick={handleUpNextClick}
              className="mt-5 w-full text-left flex items-center gap-3 p-3 rounded-2xl border border-[#10231A]/12 hover:border-[#1F7A4D]/50 bg-white/75 transition-colors cursor-pointer relative z-10"
            >
              {showNextTopicImage && nextTopic.leadImage ? (
                <img
                  src={nextTopic.leadImage}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="w-12 h-12 rounded-xl object-cover border border-[#10231A]/10 shrink-0"
                />
              ) : null}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-[10px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61] mb-0.5 truncate">
                  <span>Up Next</span>
                  {nextTopic.feedReason ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="normal-case tracking-normal text-[11px] font-sans font-medium text-[#1F7A4D] truncate">
                        {nextTopic.feedReason}
                      </span>
                    </>
                  ) : null}
                </div>
                <div className="truncate text-base font-display font-medium text-[#10231A] leading-[1.15]">
                  {nextTopic.displayName}
                </div>
                <div className="truncate text-[10px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61] mt-0.5">
                  {nextTopic.category}
                </div>
              </div>
              <ArrowRight className="w-4 h-4 text-[#5B6B61] shrink-0" />
            </button>
          )}

          {/* Related-topics trail links */}
          {relatedList.length > 0 && onRelatedTopicClick && (
            <div className="mt-4 flex flex-wrap items-center gap-1.5 relative z-10">
              <span className="text-[10px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61] mr-0.5">
                Related
              </span>
              {relatedList.map((title) => (
                <button
                  key={title}
                  type="button"
                  onClick={() => handleRelatedClick(title)}
                  className="min-h-[44px] px-3 py-1.5 rounded-full bg-[#CFE8D5]/65 hover:bg-[#CFE8D5] border border-[#1F7A4D]/15 text-[12px] font-sans font-medium text-[#10231A] transition-colors active:scale-95 cursor-pointer"
                >
                  {title}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </article>
  );
};
