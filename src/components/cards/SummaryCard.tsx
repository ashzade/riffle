import React, { useEffect, useRef } from 'react';
import { ArrowRight, Clock, Quote } from 'lucide-react';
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

  return (
    <article
      className={`relative w-full h-full flex flex-col justify-center px-4 sm:px-6 py-4 select-none overflow-hidden ${getCategoryGradient(topic.category)}`}
    >
      <div className="w-full my-auto z-10">
        <div className="bg-white/95 backdrop-blur-md rounded-3xl border border-neutral-200/90 shadow-sm px-7 py-8 sm:px-10 sm:py-10 flex flex-col min-h-[300px] sm:min-h-[360px] max-h-[72vh] overflow-y-auto no-scrollbar relative">
          {/* Subtle ambient mesh gradients — clipped to the card box so the
              negative offsets never add phantom scroll space to the
              overflow-y-auto container (that let text be dragged outside the card) */}
          <div className="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden="true">
            <div className="absolute -top-16 -right-16 w-60 h-60 bg-amber-500/5 rounded-full blur-3xl" />
            <div className="absolute -bottom-16 -left-16 w-60 h-60 bg-indigo-500/5 rounded-full blur-3xl" />
          </div>

          {/* my-auto centers content when it fits, but pins it to the top when it
              overflows (justify-center would clip the top out of scroll reach) */}
          <div className="my-auto relative z-10">
          {/* Header: metadata + read time + always-visible Feedback & Share */}
          <div className="flex items-center gap-2 mb-5 shrink-0 relative z-10">
            <Quote className="w-4 h-4 text-amber-600/80 shrink-0" />
            <span className="text-[11px] font-mono uppercase tracking-widest text-neutral-400 truncate">
              Key Takeaways
            </span>
            {readSeconds ? (
              <span className="inline-flex items-center gap-1 text-[11px] font-mono text-neutral-500 ml-1 shrink-0 whitespace-nowrap">
                <Clock className="w-3 h-3" />
                {readSeconds} sec read
              </span>
            ) : null}
            <div className="ml-auto flex items-center gap-1.5 shrink-0">
              <FeedbackButtons cardId={canonicalCardId ?? ''} topicId={topic.id} />
              <ShareButton card={card} topic={topic} cardIndex={cardIndex} />
            </div>
          </div>

          {/* 3 extracted key takeaways */}
          {takeaways.length > 0 ? (
            <ul className="space-y-3.5 mb-7 relative z-10">
              {takeaways.map((t, i) => (
                <li key={i} className="flex items-start gap-3">
                  <span className="w-5 h-5 shrink-0 rounded-full bg-neutral-950 text-white text-[10px] font-mono flex items-center justify-center mt-0.5">
                    {i + 1}
                  </span>
                  <span className="text-[15px] sm:text-base text-neutral-800 leading-relaxed min-w-0 break-words">
                    {t}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-neutral-500 leading-relaxed mb-7 relative z-10">
              End of the archive for this topic.
            </p>
          )}

          {/* Next Topic action trigger */}
          <button
            onClick={onScrollNextTopic}
            className="self-start inline-flex items-center gap-2 px-5 py-2.5 rounded-full border border-neutral-300 hover:border-neutral-900 bg-white/80 text-xs font-mono uppercase tracking-widest text-neutral-800 hover:text-neutral-950 transition-colors cursor-pointer active:scale-95 shadow-xs relative z-10"
          >
            <span>Next Topic</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>

          {/* Up-next teaser (v2 §4.2 + §1.2 honest feed reason) */}
          {nextTopic && (
            <button
              type="button"
              onClick={handleUpNextClick}
              className="mt-6 w-full text-left flex items-center gap-3 p-3 rounded-2xl border border-neutral-200 hover:border-neutral-400 bg-white/70 transition-colors cursor-pointer relative z-10"
            >
              {nextTopic.leadImage ? (
                <img
                  src={nextTopic.leadImage}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="w-12 h-12 rounded-xl object-cover border border-neutral-200 shrink-0"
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
                <div className="truncate text-sm font-display text-neutral-900">
                  {nextTopic.displayName}
                </div>
                <div className="truncate text-[10px] font-mono uppercase tracking-wider text-neutral-500">
                  {nextTopic.category}
                </div>
              </div>
              <ArrowRight className="w-4 h-4 text-neutral-400 shrink-0" />
            </button>
          )}

          {/* Related-topics graph (docs/smartscroll-improvements.md §3):
              related titles from the harvest, tappable to open a live topic. */}
          {topic.relatedTopics && topic.relatedTopics.length > 0 && onRelatedTopicClick && (
            <div className="mt-4 flex flex-wrap items-center gap-1.5 relative z-10">
              <span className="text-[9px] font-mono uppercase tracking-[0.25em] text-neutral-400">Related</span>
              {topic.relatedTopics.slice(0, 3).map((title) => (
                <button
                  key={title}
                  onClick={() => onRelatedTopicClick(title)}
                  className="px-2.5 py-1.5 rounded-full border border-neutral-200 bg-white/70 text-[11px] text-neutral-700 hover:border-neutral-900 hover:text-neutral-950 transition-colors active:scale-95 cursor-pointer"
                >
                  {title}
                </button>
              ))}
            </div>
          )}
          </div>
        </div>
      </div>
    </article>
  );
};
