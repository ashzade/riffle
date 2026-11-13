import React, { useEffect, useRef } from 'react';
import { ArrowRight, Clock, ExternalLink, Quote } from 'lucide-react';
import { FeedCard, TopicDirectoryItem } from '../../types';
import { getCategoryGradient } from '../../utils/categoryGradients';
import { ShareButton } from '../ShareButton';
import { FeedbackButtons } from '../FeedbackButtons';
import { telemetryQueue } from '../../services/telemetryService';

interface SummaryCardProps {
  card: FeedCard;
  topic: TopicDirectoryItem;
  isActive?: boolean;
  onScrollNextTopic: () => void;
  /** Next topic in the feed — rendered as an up-next teaser (v2 §4.2) */
  nextTopic?: TopicDirectoryItem;
  /**
   * Related-topics graph (docs/smartscroll-improvements.md §3): resolves a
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
 * Key Takeaway / Summary Card (docs/smartscroll-v2.md §2.1):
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
  const takeaways = topic.takeaways || [];
  const readSeconds = topic.estimatedReadSeconds;
  const shownUpNextReasonRef = useRef<string | null>(null);
  const sourceLabel = topic.sourceLabel || 'Wiki';
  const sourceUrl = card.sourceUrl || topic.cards[0]?.sourceUrl;
  const effectiveCardId = canonicalCardId ?? topic.cardId ?? card.id;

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
      className={`relative w-full h-full flex flex-col justify-end select-none overflow-hidden ${getCategoryGradient(topic.category)}`}
    >
      <div className="mt-auto relative z-10 w-full min-h-[78%] max-h-[92%] bg-[#FAFAFA] rounded-t-[28px] shadow-[0_-8px_24px_rgba(0,0,0,0.08)] flex flex-col overflow-hidden">
        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-5 sm:px-6 pt-6 sm:pt-7 pb-4 flex flex-col">
          {/* Zone 1: Topic Title + source link (inline, right side) */}
          <div className="flex items-start justify-between gap-2 mb-2.5 shrink-0">
            <h1
              className="flex-1 min-w-0 font-display font-bold text-[#1A1A1A] leading-[1.2] text-xl sm:text-2xl tracking-tight line-clamp-2 text-balance"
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
          <div className="flex items-center justify-between gap-2 mb-4 shrink-0 flex-wrap">
            <div className="inline-flex items-center gap-1.5 min-w-0 text-[10px] font-mono uppercase tracking-widest text-neutral-500">
              <Quote className="w-3.5 h-3.5 text-amber-600/80 shrink-0" />
              <span className="truncate">Key Takeaways</span>
              {readSeconds ? (
                <span className="inline-flex items-center gap-1 text-[10px] font-mono normal-case tracking-normal text-neutral-500 ml-1 shrink-0 whitespace-nowrap">
                  <Clock className="w-3 h-3" />
                  {readSeconds}s
                </span>
              ) : null}
            </div>

            <div className="flex items-center gap-1.5 shrink-0 ml-auto">
              <FeedbackButtons cardId={effectiveCardId} topicId={topic.id} />
              <ShareButton card={card} topic={topic} cardIndex={cardIndex} />
            </div>
          </div>

          {/* Zone 3: 3 extracted key takeaways + Up Next + Related */}
          {takeaways.length > 0 ? (
            <ul className="space-y-3 mb-5 relative z-10">
              {takeaways.map((t, i) => (
                <li key={i} className="flex items-start gap-3">
                  <span className="w-5 h-5 shrink-0 rounded-full bg-[#141414] text-white text-[10px] font-mono flex items-center justify-center mt-0.5 tabular-nums">
                    {i + 1}
                  </span>
                  <span className="text-[15px] sm:text-base text-[#333333] leading-[1.55] min-w-0 break-words">
                    {t}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[15px] text-neutral-500 leading-[1.55] mb-5 relative z-10">
              End of the archive for this topic.
            </p>
          )}

          {/* Next Topic action trigger */}
          <button
            type="button"
            onClick={onScrollNextTopic}
            className="self-start inline-flex items-center gap-2 px-4 py-2 rounded-full border border-[#E2E2E2] hover:border-neutral-900 bg-white text-xs font-mono uppercase tracking-widest text-neutral-800 hover:text-neutral-950 transition-colors cursor-pointer active:scale-95 relative z-10"
          >
            <span>Next Topic</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>

          {/* Up-next teaser (v2 §4.2 + §1.2 honest feed reason) */}
          {nextTopic && (
            <button
              type="button"
              onClick={handleUpNextClick}
              className="mt-5 w-full text-left flex items-center gap-3 p-3 rounded-2xl border border-[#E2E2E2] hover:border-neutral-400 bg-white transition-colors cursor-pointer relative z-10"
            >
              {nextTopic.leadImage ? (
                <img
                  src={nextTopic.leadImage}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="w-12 h-12 rounded-xl object-cover border border-[#E2E2E2] shrink-0"
                />
              ) : null}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-[9px] font-mono uppercase tracking-[0.25em] text-neutral-400 mb-0.5 truncate">
                  <span>Up Next</span>
                  {nextTopic.feedReason ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="normal-case tracking-normal text-[10px] font-sans font-medium text-amber-800/90 truncate">
                        {nextTopic.feedReason}
                      </span>
                    </>
                  ) : null}
                </div>
                <div className="truncate text-sm font-display text-[#1A1A1A]">
                  {nextTopic.displayName}
                </div>
                <div className="truncate text-[10px] font-mono uppercase tracking-wider text-neutral-500">
                  {nextTopic.category}
                </div>
              </div>
              <ArrowRight className="w-4 h-4 text-neutral-400 shrink-0" />
            </button>
          )}

          {/* Related-topics graph */}
          {topic.relatedTopics && topic.relatedTopics.length > 0 && onRelatedTopicClick && (
            <div className="mt-4 flex flex-wrap items-center gap-1.5 relative z-10">
              <span className="text-[9px] font-mono uppercase tracking-[0.25em] text-neutral-400">Related</span>
              {topic.relatedTopics.slice(0, 3).map((title) => (
                <button
                  key={title}
                  type="button"
                  onClick={() => onRelatedTopicClick(title)}
                  className="px-2.5 py-1 rounded-full border border-[#E2E2E2] bg-white text-[11px] text-neutral-700 hover:border-neutral-900 hover:text-neutral-950 transition-colors active:scale-95 cursor-pointer"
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
