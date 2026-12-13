import React, { useEffect, useMemo, useRef } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { SaveButton } from '../SaveButton';
import { FeedCard, RelatedTopicRef, TopicDirectoryItem } from '../../types';
import { getCategoryGradient } from '../../utils/categoryGradients';
import { CardMoreMenu } from '../CardMoreMenu';
import { telemetryQueue } from '../../services/telemetryService';
import { getDeckTakeaways, getDeckReadSeconds } from '../../utils/topicDeck';
import { chapterPromiseCopy, endOfDeckCopy } from '../../utils/chapterPromise';
import { useLayoutMode } from '../../hooks/useLayoutMode';
import { WideBackButton } from '../WideCardFooterControls';
import { RiffleLogo } from '../RiffleLogo';
import { DisputeLabel } from '../DisputeLabel';

interface SummaryCardProps {
  card: FeedCard;
  topic: TopicDirectoryItem;
  isActive?: boolean;
  onScrollNextTopic: () => void;
  /** Next topic in the feed — rendered as the up-next footer pill (v2 §4.2) */
  nextTopic?: TopicDirectoryItem;
  /**
   * Related-topics graph (docs/riffle-improvements.md §3): resolves a
   * related title into a scrollable live topic. When absent, the related
   * chips are not rendered.
   */
  onRelatedTopicClick?: (title: string, id?: string) => void;
  /**
   * Canonical feed card id (the deck's hook card) — the key the ranking engine
   * scores. The summary card's own id is a synthetic `…::summary` id, so the
   * feedback control must be attributed to this id to affect ranking.
   */
  canonicalCardId?: string;
  /** V1 device-only Save toggle (docs/v2/phase_5 task 2). */
  saved?: boolean;
  onToggleSave?: (topicId: string) => void;
  /** Index of this (takeaways) card within the deck — deep-links the share URL. */
  cardIndex?: number;
  totalCards?: number;
  onPrevFact?: () => void;
  isLoadingNextTopic?: boolean;
  /**
   * V1 "Dive deeper" (docs/v2/phase_4 task 4): the article continues past
   * this deck — render the primary "Dive deeper — Next chapter" CTA.
   */
  hasMoreChapters?: boolean;
  keepReadingLoading?: boolean;
  keepReadingError?: string;
  onKeepReading?: () => void;
  /** The deck now covers the full article (no chapters remain). */
  fullArticleCovered?: boolean;
  /**
   * e02s03: a dive deeper asked for chapters and the source had none. The deck
   * ran out of supply — which is not the same claim as covering every chapter.
   */
  chaptersUnavailable?: boolean;
}

/**
 * Key Takeaway / Summary Card (docs/riffle-v2.md §2.1):
 * injected as the final card (N+1) of every topic deck. 3 extracted
 * takeaways + estimated read time + "Keep exploring" rail.
 *
 * Footer hierarchy: this card is the deck's depth-conversion moment — a
 * reader who reached it is interested. When chapters remain, "Dive deeper"
 * owns the thumb-zone footer and up-next drops to a quiet row beneath it;
 * otherwise the standard up-next pill remains, as on every other card.
 */
export const SummaryCard: React.FC<SummaryCardProps> = ({
  card,
  topic,
  isActive = true,
  onScrollNextTopic,
  nextTopic,
  onRelatedTopicClick,
  canonicalCardId,
  cardIndex = 0,
  onPrevFact,
  isLoadingNextTopic = false,
  hasMoreChapters,
  keepReadingLoading,
  keepReadingError,
  onKeepReading,
  fullArticleCovered,
  chaptersUnavailable,
  saved = false,
  onToggleSave,
}) => {
  const { isWide } = useLayoutMode();
  const saveTopicId = canonicalCardId ?? topic.cardId ?? topic.id;
  const hasPrevFact = cardIndex > 0 && Boolean(onPrevFact);

  const takeaways = useMemo(
    () => getDeckTakeaways(topic),
    [topic.cards, topic.featuredQuote]
  );

  const readSeconds = useMemo(
    () => getDeckReadSeconds(topic),
    [topic.cards, topic.featuredQuote]
  );

  /** "Keep exploring" rail: server-resolved related topics (capped at 3 —
   * the decision card must not stack a second feed). */
  const relatedItems = useMemo(
    () => (topic.relatedResolved?.filter((r) => r && r.id && r.title) ?? []).slice(0, 3),
    [topic.relatedResolved]
  );

  const shownUpNextReasonRef = useRef<string | null>(null);
  const sourceLabel = topic.sourceLabel || 'Wiki';
  const sourceUrl = card.sourceUrl || topic.cards[0]?.sourceUrl;
  const effectiveCardId = canonicalCardId ?? topic.cardId ?? card.id;

  // Depth conversion owns the footer: when chapters remain, "Dive deeper"
  // is the card's primary action and the up-next pill yields to a quiet row.
  const hasDiveDeeper = Boolean(hasMoreChapters && onKeepReading);

  const renderDiveDeeper = (wide: boolean) => (
    <button
      type="button"
      onClick={onKeepReading}
      disabled={keepReadingLoading}
      className={`inline-flex items-center justify-center gap-2 min-h-[52px] px-6 rounded-full bg-[#18623D] hover:bg-[#134C2F] disabled:opacity-60 text-[13px] font-mono font-medium uppercase tracking-[0.14em] text-[#F7F5EE] transition-colors cursor-pointer active:scale-[0.99] shadow-xs disabled:cursor-wait focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2 flex-1 ${
        wide ? 'max-w-[420px]' : 'min-w-0'
      }`}
      aria-label="Dive deeper — load the next chapter"
    >
      {keepReadingLoading ? (
        <>
          <span
            className="w-4 h-4 rounded-full border-[1.5px] border-[#F7F5EE]/40 border-t-[#F7F5EE] animate-spin riffle-motion"
            aria-hidden
          />
          Loading chapter…
        </>
      ) : (
        <>
          <span>Dive deeper</span>
          <ArrowRight className="w-4 h-4" />
        </>
      )}
    </button>
  );

  // e02s03: `topic.chaptersRemaining` is already the server's count of chapters left
  // AFTER this deck, so the serve-time promise is that number and cannot exceed the
  // supply. The clamp for chapters actually consumed lives in App's dive deeper; here
  // subtracting the deck length would silence the promise entirely (proved on a
  // headless run: 8-card deck, 30 chapters left, nothing promised).
  const promiseText = chapterPromiseCopy(topic?.chaptersRemaining ?? 0, Boolean(hasMoreChapters));
  const chapterPromise = promiseText ? (
    <p className="px-1.5 text-[11px] font-mono tracking-[0.02em] text-[#5B6B61] leading-[1.5]">
      {promiseText}
    </p>
  ) : null;

  const keepReadingErrorLine =
    hasDiveDeeper && keepReadingError && !keepReadingLoading ? (
      <p className="px-1.5 text-[12px] font-sans text-[#8A6420]" role="status">
        {keepReadingError}
      </p>
    ) : null;

  // Quiet up-next: same destination, half the voice — rendered only when
  // "Dive deeper" holds the footer.
  const renderQuietUpNext = () => (
    <button
      type="button"
      onClick={handleUpNextClick}
      className="w-full min-h-[40px] inline-flex items-center gap-2.5 px-1.5 text-left rounded-full text-[#5B6B61] hover:text-[#10231A] transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
      aria-label={`Up next: ${nextTopic?.displayName ?? 'next topic'}`}
    >
      <span className="shrink-0 text-[11px] font-mono font-medium uppercase tracking-[0.14em]">
        Next{nextTopic?.feedReason ? ` · ${nextTopic.feedReason}` : ''}
      </span>
      <span className="min-w-0 flex-1 font-display font-semibold text-[14px] leading-tight truncate text-[#10231A]">
        {nextTopic?.displayName ?? 'Next topic'}
      </span>
      {isLoadingNextTopic ? (
        <span
          className="w-3.5 h-3.5 rounded-full border-[1.5px] border-[#5B6B61]/30 border-t-[#10231A] animate-spin riffle-motion shrink-0"
          aria-hidden
        />
      ) : (
        <ArrowRight className="w-4 h-4 shrink-0" />
      )}
    </button>
  );

  // Wide: up-next keeps pill geometry but drops to an outlined ghost beside
  // the solid primary — horizontal room fits both honestly.
  const renderQuietUpNextWide = () => (
    <button
      type="button"
      onClick={handleUpNextClick}
      className="shrink-0 min-w-0 max-w-[360px] inline-flex items-center gap-2.5 min-h-[44px] pl-4 pr-3 rounded-full border border-[#1F7A4D]/40 hover:border-[#1F7A4D] hover:bg-[#CFE8D5]/40 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
      aria-label={`Up next: ${nextTopic?.displayName ?? 'next topic'}`}
    >
      <span className="shrink-0 text-[11px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
        Up next
      </span>
      <span className="min-w-0 font-display font-semibold text-[14px] leading-tight truncate text-[#18623D]">
        {nextTopic?.displayName ?? 'Next topic'}
      </span>
      {isLoadingNextTopic ? (
        <span
          className="w-3.5 h-3.5 rounded-full border-[1.5px] border-[#5B6B61]/30 border-t-[#10231A] animate-spin riffle-motion shrink-0"
          aria-hidden
        />
      ) : (
        <ArrowRight className="w-4 h-4 shrink-0 text-[#18623D]" />
      )}
    </button>
  );

  const contentNoteBlock = topic.contentNote ? (
    <p className="text-[11px] font-mono font-medium uppercase tracking-[0.12em] text-[#5B6B61]">
      {topic.contentNote}
    </p>
  ) : null;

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

  // Header row (mockup): "{SOURCE} KEY TAKEAWAYS · 48s" on the left (single
  // outbound link to the source, no icons); Save + "…" + "✕" circular
  // buttons pinned right.
  const sourceLine = 'Key Takeaways';
  const renderSourceCategoryRow = (wide: boolean) => (
    <div className={`flex items-center justify-between shrink-0 mb-4 ${wide ? 'gap-3' : 'gap-2'}`}>
      {/* story: e06s02 — this row was `min-w-0` with the default flex-shrink, inside a justify-between row whose
      //   other child is `shrink-0`. At 390x844 the wrapper measured 21px wide, the `truncate` link inside it
      //   measured **0px**, and the heading "Key Takeaways" rendered as invisible ink: the gate could not find
      //   the copy, and the reader could not have read it either. flex-shrink is the variable; 0 restores the
      //   label to its measured 115px and leaves 181px between it and the save/more pair. */}
      <div className="inline-flex items-baseline gap-1.5 min-w-0 shrink-0 font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
        {sourceUrl ? (
          <a
            href={sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={handleWikiClick}
            className={`inline-flex min-w-0 truncate hover:text-[#18623D] transition-colors cursor-pointer ${
              wide ? 'text-[13px]' : 'text-[11px]'
            }`}
            title={`Read full article on ${sourceLabel}`}
            aria-label={`Read full article on ${sourceLabel}`}
          >
            {sourceLine}
          </a>
        ) : (
          <span className={`min-w-0 truncate ${wide ? 'text-[13px]' : 'text-[11px]'}`}>
            {sourceLine}
          </span>
        )}
        {readSeconds ? (
          <span
            className={`shrink-0 whitespace-nowrap normal-case tracking-[0.02em] text-[#5B6B61] tabular-nums ${
              wide ? 'text-[12px]' : 'text-[11px]'
            }`}
          >
            · {readSeconds}s
          </span>
        ) : null}
        {topic.disputeLabel && <DisputeLabel label={topic.disputeLabel} variant="bare" />}
      </div>

              {/* story: e06s02 — the save/more pair's 44px hit boxes cannot coexist at a 6px gap: measured, the walk off
        //    Save's right edge answered "More options", i.e. the two padded boxes overlapped. 16px is the least
        //    gap that lets two 28px circles each own 44px. */}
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
            focusTag: 'KEY TAKEAWAYS',
            sourceLabel,
            qualityVersion: topic.qualityVersion,
            cardType: card.cardType,
          }}
          size={wide ? 'wide' : 'compact'}
        />
      </div>
    </div>
  );

  // One "Keep exploring" card (mockup): category pill + display title +
  // "Ns read" footer, arrow on the wide layout.
  const renderRelatedCard = (ref: RelatedTopicRef, wide: boolean) => (
    <button
      key={ref.id}
      type="button"
      onClick={() => onRelatedTopicClick?.(ref.title, ref.id)}
      className={`group min-w-0 text-left rounded-2xl bg-white border border-[#10231A]/10 hover:border-[#1F7A4D]/50 ${wide ? 'p-4 min-h-[150px]' : 'p-3.5 w-full'} flex flex-col ${wide ? 'gap-2.5' : 'gap-1.5'} transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2`}
    >
      <span className="self-start rounded-full bg-[#CFE8D5]/70 px-2.5 py-1 text-[11px] font-sans font-medium text-[#10231A] leading-none">
        {(ref.category || topic.category).replace(/_/g, ' ')}
      </span>
      <span className="font-display font-semibold text-[15px] leading-snug text-[#10231A] line-clamp-3 break-words">
        {ref.title}
      </span>
      <span className="mt-auto flex items-center justify-between gap-2 text-[11px] font-mono font-medium tracking-[0.02em] text-[#5B6B61]">
        <span>{ref.readSeconds ? `${ref.readSeconds}s read` : ''}</span>
        {wide ? (
          <ArrowRight className="w-3.5 h-3.5 shrink-0 transition-transform group-hover:translate-x-0.5" />
        ) : null}
      </span>
    </button>
  );

  // "Keep exploring" rail: full-width stacked cards on mobile; 3-column
  // grid on wide with a "{n} related stories" count.
  const renderKeepExploring = (wide: boolean) => {
    if (relatedItems.length > 0) {
      return (
        <div className="w-full relative z-10 mt-1">
          <div className="flex items-baseline justify-between gap-3 mb-2.5">
            <span className="text-[11px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
              Keep exploring
            </span>
            {wide ? (
              <span className="text-[11px] font-mono font-medium tracking-[0.02em] text-[#5B6B61]">
                {relatedItems.length} related stories
              </span>
            ) : null}
          </div>
          {wide ? (
            <div className="grid grid-cols-2 min-[900px]:grid-cols-3 gap-3">
              {relatedItems.map((ref) => renderRelatedCard(ref, true))}
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {relatedItems.map((ref) => renderRelatedCard(ref, false))}
            </div>
          )}
        </div>
      );
    }
    // Legacy fallback: unresolved title chips.
    if (topic.relatedTopics && topic.relatedTopics.length > 0) {
      return (
        <div className="flex flex-wrap items-center gap-2 relative z-10">
          <span className="text-[11px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61] mr-0.5">
            Related
          </span>
          {topic.relatedTopics.slice(0, 3).map((title) => (
            <button
              key={title}
              type="button"
              onClick={() => onRelatedTopicClick?.(title)}
              className="min-h-[40px] px-3.5 py-1.5 rounded-full bg-[#CFE8D5]/65 hover:bg-[#CFE8D5] border border-[#1F7A4D]/15 text-[13px] font-sans font-medium text-[#10231A] transition-colors active:scale-95 cursor-pointer focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
            >
              {title}
            </button>
          ))}
        </div>
      );
    }
    return null;
  };

  // Up-next pill (mockup footer): brand icon + "NEXT · {reason}" over the
  // topic name + arrow. Replaces the old "Next Topic" button and teaser box.
  const renderUpNextPill = (wide: boolean) => (
    <button
      type="button"
      onClick={handleUpNextClick}
      className="flex-1 min-w-0 inline-flex items-center gap-3 rounded-full bg-[#18623D] hover:bg-[#134C2F] text-[#F7F5EE] pl-2.5 pr-4 sm:pr-5 py-2 transition-colors cursor-pointer active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
      aria-label={`Up next: ${nextTopic?.displayName ?? 'next topic'}`}
    >
      <span
        className={`rounded-full bg-[#CFE8D5] flex items-center justify-center shrink-0 ${
          wide ? 'w-9 h-9' : 'w-8 h-8'
        }`}
      >
        <RiffleLogo variant="app" size={wide ? 20 : 18} />
      </span>
      <span className="min-w-0 flex-1 text-left">
        <span className="block text-[11px] font-mono font-medium uppercase tracking-[0.16em] text-[#F7F5EE]/95 truncate">
          {wide ? 'Up Next' : 'Next'}
          {nextTopic?.feedReason ? ` · ${nextTopic.feedReason}` : ''}
        </span>
        <span className="block text-[15px] sm:text-[16px] font-display font-semibold leading-tight truncate text-[#F7F5EE]">
          {nextTopic?.displayName ?? 'Next topic'}
        </span>
      </span>
      {isLoadingNextTopic ? (
        <span
          className="w-4 h-4 rounded-full border-[1.5px] border-[#F7F5EE]/40 border-t-[#F7F5EE] animate-spin riffle-motion shrink-0"
          aria-hidden
        />
      ) : (
        <ArrowRight className="w-4 h-4 shrink-0" />
      )}
    </button>
  );

  // One end-of-topic message family: earned coverage, exhausted supply, or a
  // deck that never had a chapter supply (endOfDeckCopy picks between them).

  const endNote =
    !hasDiveDeeper && takeaways.length > 0 ? (
      <p className="relative z-10 font-sans text-[14px] sm:text-[15px] leading-[1.6] text-[#5B6B61]">
        {endOfDeckCopy({ fullArticleCovered, chaptersUnavailable })}
      </p>
    ) : null;

  const takeawaysList = (wide: boolean) =>
    takeaways.length > 0 ? (
      <ul className={`space-y-4 relative z-10`}>
        {takeaways.map((t, i) => (
          <li key={i} className="flex items-start gap-3">
            <span
              className={`${wide ? 'w-6 h-6 text-[12px]' : 'w-6 h-6 text-[12px]'} shrink-0 rounded-full bg-[#CFE8D5] text-[#10231A] font-mono font-medium flex items-center justify-center mt-0.5 tabular-nums`}
            >
              {i + 1}
            </span>
            <span
              className={`font-sans font-normal text-[#10231A] leading-[1.65] min-w-0 break-words ${
                wide ? 'text-[17px] xl:text-[18px]' : 'text-[15px] sm:text-[16px]'
              }`}
            >
              {t}
            </span>
          </li>
        ))}
      </ul>
    ) : hasDiveDeeper ? null : (
      <p className={`font-sans font-normal text-[#5B6B61] leading-[1.6] relative z-10 ${wide ? 'text-[17px]' : 'text-[15px]'}`}>
        {endOfDeckCopy({ fullArticleCovered, chaptersUnavailable })}
      </p>
    );

  const keepReadingBlock =
    contentNoteBlock || endNote ? (
      <>
        {contentNoteBlock && <div className="relative z-10">{contentNoteBlock}</div>}
        {endNote}
      </>
    ) : null;

  if (isWide) {
    return (
      <article className="w-full h-full flex flex-col items-center justify-center gap-5 px-8 pb-6 xl:px-12 xl:pb-10 min-h-0 overflow-hidden">
        <div className="w-full max-w-[1360px] min-h-0 bg-white rounded-[32px] shadow-[0_12px_40px_rgba(16,35,26,0.10)] p-9 xl:p-12 flex flex-col overflow-hidden select-none">
          {renderSourceCategoryRow(true)}

          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col gap-5">
            <div className="flex flex-col gap-5 my-auto shrink-0">
            <h3
              className="font-display font-semibold text-[#10231A] leading-[1.05] tracking-[-0.02em] text-[clamp(2.25rem,3.4vw,3.4rem)] text-balance break-words [overflow-wrap:anywhere]"
              title={topic.displayName}
            >
              {topic.displayName}
            </h3>
            <div className="flex flex-col gap-5 select-text">
              {takeawaysList(true)}
              {keepReadingBlock}
              {renderKeepExploring(true)}
            </div>
            </div>
          </div>

          <div className="shrink-0 mt-5 border-t border-[#E1E3DC] pt-5">
            <div className="flex items-center gap-2.5 flex-wrap">
              <WideBackButton currentIndex={cardIndex} onPrevFact={onPrevFact} />
              {hasDiveDeeper ? (
                <>
                  {renderDiveDeeper(true)}
                  {renderQuietUpNextWide()}
                </>
              ) : (
                renderUpNextPill(true)
              )}
            </div>
            {hasDiveDeeper && (
              <div className="mt-1.5 flex flex-col gap-1">
                {chapterPromise}
                {keepReadingErrorLine}
              </div>
            )}
            <p className="mt-2 text-[11px] font-mono tracking-[0.06em] text-[#5B6B61]">
              ← → flip cards · ↑ ↓ next topic
            </p>
          </div>
        </div>
      </article>
    );
  }

  return (
    <article
      className={`relative w-full h-full flex flex-col items-center justify-center px-4 pt-[4.75rem] pb-4 sm:px-8 sm:pt-[4.75rem] sm:pb-6 overflow-hidden ${getCategoryGradient(topic.category)}`}
    >
      <div className="relative z-10 w-full max-w-xl max-h-full bg-white rounded-[24px] sm:rounded-[28px] shadow-[0_12px_32px_rgba(16,35,26,0.08)] flex flex-col overflow-hidden select-none">
        <div className="min-h-0 flex-1 overflow-y-auto no-scrollbar px-5 sm:px-7 pt-5 sm:pt-6 pb-2 flex flex-col">
          {renderSourceCategoryRow(false)}

          <h3
            className="mb-4 shrink-0 font-display font-semibold text-[#10231A] leading-[1.12] text-[26px] sm:text-[30px] tracking-[-0.01em] text-balance select-text"
            title={topic.displayName}
          >
            {topic.displayName}
          </h3>

          <div className="mb-5 select-text">{takeawaysList(false)}</div>
          <div className="flex flex-col gap-3 mb-5">{keepReadingBlock}</div>
          {renderKeepExploring(false)}
        </div>

        {/* Footer: depth conversion first. Dive deeper (when chapters
            remain) shares the thumb zone with back; up-next yields to a
            quiet row beneath. Otherwise the standard pill stands alone. */}
        <div className="shrink-0 px-4 pb-4 pt-1 sm:px-5 sm:pb-5 flex flex-col gap-1.5">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={hasPrevFact ? onPrevFact : undefined}
              disabled={!hasPrevFact}
              aria-label="Previous card"
              title="Previous card (←)"
              className="w-12 h-12 shrink-0 rounded-full border border-[#C9CFC8] bg-transparent text-[#5B6B61] hover:text-[#10231A] hover:border-[#1F7A4D] flex items-center justify-center transition-colors cursor-pointer active:scale-95 disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:text-[#5B6B61] disabled:hover:border-[#C9CFC8] disabled:active:scale-100 focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            {hasDiveDeeper ? renderDiveDeeper(false) : renderUpNextPill(false)}
          </div>
          {hasDiveDeeper ? (
            <>
              {chapterPromise}
              {renderQuietUpNext()}
              {keepReadingErrorLine}
            </>
          ) : null}
        </div>
      </div>
    </article>
  );
};
