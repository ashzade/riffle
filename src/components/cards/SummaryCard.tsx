import React, { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { ArrowRight, Clock, ExternalLink, Quote } from 'lucide-react';
import { FeedCard, TopicDirectoryItem } from '../../types';
import { getCategoryGradient } from '../../utils/categoryGradients';
import { ShareButton } from '../ShareButton';
import { FeedbackButtons } from '../FeedbackButtons';
import { telemetryQueue } from '../../services/telemetryService';
import { getDeckTakeaways, getDeckReadSeconds } from '../../utils/topicDeck';
import {
  isMediaSuppressed,
  subscribeToSuppressionChanges,
  getSuppressionVersion,
} from '../../services/mediaSuppression';

interface SummaryCardProps {
  card: FeedCard;
  topic: TopicDirectoryItem;
  isActive?: boolean;
  onScrollNextTopic: () => void;
  /** Next topic in the feed — rendered as an up-next teaser (v2 §4.2) */
  nextTopic?: TopicDirectoryItem;
  /**
   * Related-topics graph (docs/riffle-improvements.md §3): resolves a
   * related title into a scrollable live topic. When absent, the related
   * chips are not rendered.
   */
  onRelatedTopicClick?: (title: string) => void;
  /**
   * Canonical feed card id (the deck's hook card) — the key the ranking engine
   * scores. The summary card's own id is a synthetic `…::summary` id, so the
   * feedback control must be attributed to this id to affect ranking.
   */
  canonicalCardId?: string;
  /** Index of this (takeaways) card within the deck — deep-links the share URL. */
  cardIndex?: number;
}

/**
 * Key Takeaway / Summary Card (docs/riffle-v2.md §2.1):
 * injected as the final card (N+1) of every topic deck. 3 extracted
 * takeaways + estimated read time + `Next Topic →` trigger + up-next teaser.
 */
export const SummaryCard: React.FC<SummaryCardProps> = ({
  card,
  topic,
  isActive = true,
  onScrollNextTopic,
  nextTopic,
  onRelatedTopicClick,
  canonicalCardId,
  cardIndex,
}) => {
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
              <span className="truncate">Key Takeaways</span>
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
              <ShareButton card={card} topic={topic} cardIndex={cardIndex} />
            </div>
          </div>

          <hr className="border-0 border-t border-[#10231A]/10 my-4 sm:my-5 shrink-0" />

          {/* Zone 3: 3 extracted key takeaways + Up Next + Related */}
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

          {/* Next Topic primary action trigger in Riffle Green */}
          <button
            type="button"
            onClick={onScrollNextTopic}
            className="self-start inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#1F7A4D] hover:bg-[#18623D] text-xs font-mono font-medium uppercase tracking-[0.14em] text-[#F7F5EE] transition-colors cursor-pointer active:scale-95 shadow-xs relative z-10"
          >
            <span>Next Topic</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>

          {/* Up-next teaser (v2 §4.2 + §1.2 honest feed reason) */}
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

          {/* Related-topics graph (Mint chips) */}
          {topic.relatedTopics && topic.relatedTopics.length > 0 && onRelatedTopicClick && (
            <div className="mt-4 flex flex-wrap items-center gap-1.5 relative z-10">
              <span className="text-[10px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61] mr-0.5">
                Related
              </span>
              {topic.relatedTopics.slice(0, 3).map((title) => (
                <button
                  key={title}
                  type="button"
                  onClick={() => onRelatedTopicClick(title)}
                  className="px-2.5 py-1 rounded-full bg-[#CFE8D5]/65 hover:bg-[#CFE8D5] border border-[#1F7A4D]/15 text-[12px] font-sans font-medium text-[#10231A] transition-colors active:scale-95 cursor-pointer"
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
