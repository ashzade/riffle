import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ChevronRight, Compass } from 'lucide-react';
import { SaveButton } from '../SaveButton';
import { FeedCard, TopicDirectoryItem } from '../../types';
import { getCategoryGradient } from '../../utils/categoryGradients';
import { CardMoreMenu } from '../CardMoreMenu';
import { DisputeLabel } from '../DisputeLabel';
import { telemetryQueue } from '../../services/telemetryService';
import { getProxiedImageUrl } from '../../utils/imageProxy';
import { chapterPromiseCopy, endOfDeckCopy } from '../../utils/chapterPromise';
import { extractYouTubeVideoId, isVideoFileUrl, unwrapProxyUrl } from '../../utils/mediaIdentity';
import { isMediaSuppressed } from '../../services/mediaSuppression';
import { useLayoutMode } from '../../hooks/useLayoutMode';
import { WideBackButton } from '../WideCardFooterControls';

interface SummaryCardProps {
  card: FeedCard;
  topic: TopicDirectoryItem;
  isActive?: boolean;
  onScrollNextTopic: () => void;
  /** Next topic in the feed — rendered as the dominant hero card */
  nextTopic?: TopicDirectoryItem;
  /**
   * Related-topics graph: resolves a related title into a scrollable live
   * topic. When absent, the related rows are not rendered.
   */
  onRelatedTopicClick?: (title: string, id?: string) => void;
  /**
   * Canonical feed card id (the deck's hook card) — the key the ranking engine
   * scores. The summary card's own id is a synthetic `…::summary` id, so the
   * feedback control must be attributed to this id to affect ranking.
   */
  canonicalCardId?: string;
  /** V1 device-only Save toggle. */
  saved?: boolean;
  onToggleSave?: (topicId: string) => void;
  /** Index of this summary card within the deck — deep-links the share URL. */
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

interface RelatedListItem {
  key: string;
  title: string;
  id?: string;
}

const nextTopicResolvedCache = new Map<string, string | null>();

function pushImageCandidate(
  out: string[],
  seen: Set<string>,
  rawUrl?: string | null
): void {
  if (!rawUrl) return;
  const trimmed = rawUrl.trim();
  if (!trimmed || isVideoFileUrl(trimmed) || isMediaSuppressed(trimmed)) return;
  const proxied = getProxiedImageUrl(trimmed);
  if (!proxied || seen.has(proxied)) return;
  seen.add(proxied);
  out.push(proxied);
}

function collectNextTopicImageCandidates(topic?: TopicDirectoryItem): string[] {
  if (!topic) return [];
  const out: string[] = [];
  const seen = new Set<string>();

  // 1. Check topic leadImage & hook card first (independent of mediaType === 'text_dominant').
  const cards = topic.cards ?? [];
  const hookCard = cards[0];
  if (hookCard && hookCard.cardType !== 'summary') {
    pushImageCandidate(out, seen, hookCard.videoThumbnailUrl);
    pushImageCandidate(out, seen, hookCard.mediaUrl);
    pushImageCandidate(out, seen, hookCard.ambientVideoPoster);
    const hookYtId =
      hookCard.youtubeVideoId ||
      (hookCard.videoUrl ? extractYouTubeVideoId(unwrapProxyUrl(hookCard.videoUrl)) : null);
    if (hookYtId) {
      pushImageCandidate(out, seen, `https://i.ytimg.com/vi/${hookYtId}/hqdefault.jpg`);
    }
  }
  pushImageCandidate(out, seen, topic.leadImage);
  if (topic.youtubeVideoId) {
    pushImageCandidate(out, seen, `https://i.ytimg.com/vi/${topic.youtubeVideoId}/hqdefault.jpg`);
  }

  // 2. Fall back to any other non-summary card in the next topic's deck.
  for (let i = 1; i < cards.length; i += 1) {
    const c = cards[i];
    if (!c || c.cardType === 'summary') continue;
    pushImageCandidate(out, seen, c.videoThumbnailUrl);
    pushImageCandidate(out, seen, c.mediaUrl);
    pushImageCandidate(out, seen, c.ambientVideoPoster);
    const ytId =
      c.youtubeVideoId ||
      (c.videoUrl ? extractYouTubeVideoId(unwrapProxyUrl(c.videoUrl)) : null);
    if (ytId) {
      pushImageCandidate(out, seen, `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`);
    }
  }

  return out;
}

/**
 * End-of-deck / Summary Card:
 * Full-height white card showing the topic title with Save + More actions,
 * a dominant Next Topic image card with a deep green bottom CTA banner,
 * up to 2 related topic rows separated by a hairline divider, and a quiet
 * back arrow in the bottom-left corner.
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
  const { isWide, isTabletPortrait } = useLayoutMode();
  const saveTopicId = canonicalCardId ?? topic.cardId ?? topic.id;
  const hasPrevFact = cardIndex > 0 && Boolean(onPrevFact);
  const [candidateIndex, setCandidateIndex] = useState(0);
  const [resolvedFallbackUrl, setResolvedFallbackUrl] = useState<string | null>(null);

  const localCandidates = useMemo(
    () => collectNextTopicImageCandidates(nextTopic),
    [nextTopic]
  );

  const candidates = useMemo(() => {
    if (!resolvedFallbackUrl || localCandidates.includes(resolvedFallbackUrl)) {
      return localCandidates;
    }
    return [...localCandidates, resolvedFallbackUrl];
  }, [localCandidates, resolvedFallbackUrl]);

  const nextTopicId = nextTopic?.id ?? '';
  useEffect(() => {
    setCandidateIndex(0);
    setResolvedFallbackUrl(nextTopicId ? (nextTopicResolvedCache.get(nextTopicId) ?? null) : null);
  }, [nextTopicId]);

  const needsServerResolve =
    isActive &&
    Boolean(nextTopic?.displayName) &&
    candidateIndex >= candidates.length &&
    !nextTopicResolvedCache.has(nextTopicId);

  useEffect(() => {
    if (!needsServerResolve || !nextTopic) return;
    let cancelled = false;
    const key = nextTopic.id;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);

    fetch('/api/media/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: nextTopic.displayName,
        category: nextTopic.category || '',
        context: nextTopic.cards?.[0]?.extractText,
      }),
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return null;
        const ct = res.headers.get('content-type') || '';
        if (!ct.includes('json')) return null;
        return (await res.json()) as {
          mediaUrl?: string;
          videoThumbnailUrl?: string;
          youtubeVideoId?: string;
        };
      })
      .then((data) => {
        const raw =
          data?.videoThumbnailUrl ||
          data?.mediaUrl ||
          (data?.youtubeVideoId
            ? `https://i.ytimg.com/vi/${data.youtubeVideoId}/hqdefault.jpg`
            : undefined);
        const proxied =
          raw && !isVideoFileUrl(raw) && !isMediaSuppressed(raw)
            ? getProxiedImageUrl(raw) || null
            : null;
        nextTopicResolvedCache.set(key, proxied);
        if (!cancelled && proxied) {
          setResolvedFallbackUrl(proxied);
        }
      })
      .catch(() => {
        nextTopicResolvedCache.set(key, null);
      })
      .finally(() => {
        clearTimeout(timer);
      });

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [needsServerResolve, nextTopic]);

  const nextTopicImageUrl = candidates[candidateIndex] ?? null;

  /** Up to 2 related topics matching the end-card layout. */
  const relatedList = useMemo<RelatedListItem[]>(() => {
    const resolved = (topic.relatedResolved?.filter((r) => r && r.id && r.title) ?? []).slice(0, 2);
    if (resolved.length > 0) {
      return resolved.map((r) => ({ key: r.id, title: r.title, id: r.id }));
    }
    const fallback = (topic.relatedTopics ?? []).filter(Boolean).slice(0, 2);
    return fallback.map((title) => ({ key: title, title }));
  }, [topic.relatedResolved, topic.relatedTopics]);

  const shownUpNextReasonRef = useRef<string | null>(null);
  const sourceLabel = topic.sourceLabel || 'Wiki';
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

  // Depth conversion owns the footer: when chapters remain, "Dive deeper"
  // is the card's primary action. The redesigned summary keeps the Next-topic
  // hero as the up-next surface; the CTA and its promise line render beneath it.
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

  // One end-of-topic message family: earned coverage, exhausted supply, or a
  // deck that never had a chapter supply (endOfDeckCopy picks between them).
  // Suppressed while the dive-deeper CTA is on screen: a promise of more
  // chapters and a closing coverage claim are contradictory (e02s03).
  const endNote =
    !hasDiveDeeper ? (
      <p className="relative z-10 font-sans text-[14px] sm:text-[15px] leading-[1.6] text-[#5B6B61]">
        {endOfDeckCopy({ fullArticleCovered, chaptersUnavailable })}
      </p>
    ) : null;

  const keepReadingBlock =
    hasDiveDeeper || endNote || keepReadingError ? (
      <div className="shrink-0 flex flex-col gap-1.5 pt-3">
        {endNote}
        {hasDiveDeeper && (
          <>
            {renderDiveDeeper(false)}
            {chapterPromise}
            {keepReadingErrorLine}
          </>
        )}
      </div>
    ) : null;

  const renderHeaderRow = (wide: boolean) => (
    <div className={`flex items-center justify-between shrink-0 ${wide ? 'gap-4 mb-6' : 'gap-3 mb-5'}`}>
      <h3
        className={`min-w-0 flex-1 font-display font-bold text-[#10231A] tracking-[-0.02em] text-balance select-text break-words [overflow-wrap:anywhere] ${
          wide
            ? 'leading-[1.08] text-[clamp(2rem,3vw,3rem)]'
            : 'leading-[1.12] text-[24px] sm:text-[28px] line-clamp-2'
        }`}
        title={topic.displayName}
      >
        {topic.displayName}
      </h3>

      <div className={`flex items-center shrink-0 ml-auto ${wide ? 'gap-2' : 'gap-4'}`}>
        <SaveButton
          topicId={saveTopicId}
          saved={saved}
          onToggle={onToggleSave}
          size={wide ? 'wide' : 'compact'}
        />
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

  const renderNextTopicHero = (wide: boolean) => (
    <button
      type="button"
      onClick={handleUpNextClick}
      aria-label={`Up next: ${nextTopic?.displayName ?? 'next topic'}`}
      className={`group w-full min-h-[260px] overflow-hidden border border-[#10231A]/10 bg-[#D5E6DA] flex flex-col text-left cursor-pointer active:scale-[0.99] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2 ${
        wide ? 'h-full rounded-[24px]' : 'flex-1 rounded-[20px]'
      }`}
    >
      {/* Top: next topic image */}
      <div className="relative w-full flex-1 min-h-[160px] overflow-hidden bg-[#D5E6DA]">
        {nextTopicImageUrl ? (
          <img
            key={nextTopicImageUrl}
            src={nextTopicImageUrl}
            alt={nextTopic?.displayName ? `Preview for ${nextTopic.displayName}` : 'Next topic preview'}
            referrerPolicy="no-referrer"
            onError={() => setCandidateIndex((i) => i + 1)}
            className="w-full h-full object-cover object-center transition-transform duration-300 group-hover:scale-[1.02]"
          />
        ) : (
          <div
            className={`w-full h-full flex items-center justify-center ${getCategoryGradient(nextTopic?.category)}`}
            aria-hidden="true"
          >
            <Compass className="w-10 h-10 text-[#18623D]/40" strokeWidth={1.5} />
          </div>
        )}
      </div>

      {/* Bottom: deep green CTA banner */}
      <div
        className={`w-full shrink-0 bg-[#18623D] group-hover:bg-[#134C2F] transition-colors flex items-center justify-between gap-4 ${
          wide ? 'px-7 py-6' : 'px-5 py-4 sm:px-6 sm:py-5'
        }`}
      >
        <span className="min-w-0 flex-1">
          <span
            className={`block font-sans font-medium text-white/90 leading-snug mb-1 ${
              wide ? 'text-[14px]' : 'text-[13px] sm:text-[14px]'
            }`}
          >
            Next
          </span>
          <span
            className={`block font-display font-bold text-white leading-[1.15] tracking-[-0.02em] line-clamp-3 break-words ${
              wide ? 'text-[26px] xl:text-[30px]' : 'text-[22px] sm:text-[26px]'
            }`}
          >
            {nextTopic?.displayName ?? 'Next topic'}
          </span>
        </span>

        {isLoadingNextTopic ? (
          <span
            className="w-5 h-5 rounded-full border-2 border-white/40 border-t-white animate-spin riffle-motion shrink-0"
            aria-hidden="true"
          />
        ) : (
          <ArrowRight
            className={`text-white shrink-0 transition-transform duration-150 group-hover:translate-x-1 ${
              wide ? 'w-7 h-7' : 'w-6 h-6'
            }`}
            strokeWidth={2.2}
          />
        )}
      </div>
    </button>
  );

  const renderRelatedTopicsList = (wide: boolean) => {
    if (relatedList.length === 0) return null;
    return (
      <div className={`w-full shrink-0 flex flex-col ${wide ? 'justify-center' : 'mt-3 sm:mt-4'}`}>
        {relatedList.map((item, idx) => (
          <button
            key={item.key}
            type="button"
            onClick={() => onRelatedTopicClick?.(item.title, item.id)}
            className={`group w-full flex items-center justify-between gap-4 text-left cursor-pointer hover:bg-[#10231A]/[0.02] transition-colors focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-[-2px] ${
              wide ? 'min-h-[64px] py-5' : 'min-h-[54px] py-4'
            } ${idx < relatedList.length - 1 ? 'border-b border-[#10231A]/10' : ''}`}
          >
            <span
              className={`font-display font-semibold text-[#10231A] leading-snug min-w-0 truncate ${
                wide ? 'text-[18px] xl:text-[20px]' : 'text-[16px] sm:text-[17px]'
              }`}
            >
              {item.title}
            </span>
            <ChevronRight
              className="w-4 h-4 text-[#5B6B61] group-hover:text-[#10231A] transition-transform duration-150 group-hover:translate-x-0.5 shrink-0"
              strokeWidth={2}
            />
          </button>
        ))}
      </div>
    );
  };

  if (isWide) {
    return (
      <article className="w-full h-full flex flex-col items-center justify-stretch px-8 pb-6 xl:px-12 xl:pb-10 min-h-0 overflow-hidden">
        <div className="w-full max-w-[1360px] flex-1 min-h-0 bg-white rounded-[32px] shadow-[0_12px_40px_rgba(16,35,26,0.10)] p-9 xl:p-12 flex flex-col overflow-hidden select-none">
          {renderHeaderRow(true)}

          <div
            className={`flex-1 min-h-0 overflow-y-auto no-scrollbar ${
              relatedList.length > 0
                ? 'grid grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] gap-8 xl:gap-10 items-stretch'
                : 'flex flex-col'
            }`}
          >
            <div className="min-h-0 flex flex-col flex-1">{renderNextTopicHero(true)}</div>
            {renderRelatedTopicsList(true)}
          </div>

          <div className="shrink-0 mt-5 border-t border-[#E1E3DC] pt-4 flex items-center justify-between gap-4">
            <WideBackButton currentIndex={cardIndex} onPrevFact={onPrevFact} />
            {/* story: e01s02 — the shared bare dispute chip belongs on every card that carries the
                datum; 3b88a9f's summary redesign dropped the third call site, and the disclosure
                regression is what tests/legibilityFloor.test.ts caught. It returns to the footer
                metadata row, where the bare treatment shares a row with quiet metadata. */}
            {topic.disputeLabel && <DisputeLabel label={topic.disputeLabel} variant="bare" />}
            <p className="text-[11px] font-mono tracking-[0.06em] text-[#5B6B61]">
              ← → flip cards · ↑ ↓ next topic
            </p>
          </div>
          {keepReadingBlock}
        </div>
      </article>
    );
  }

  if (isTabletPortrait) {
    return (
      <article className="w-full h-full flex flex-col items-center justify-stretch px-6 pb-6 min-h-0 overflow-hidden">
        <div className="w-full flex-1 min-h-0 bg-white rounded-[28px] shadow-[0_12px_40px_rgba(16,35,26,0.10)] p-8 flex flex-col overflow-hidden select-none">
          {renderHeaderRow(true)}

          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col gap-5">
            <div className="min-h-[280px] flex-1 flex flex-col">{renderNextTopicHero(true)}</div>
            {renderRelatedTopicsList(true)}
          </div>

          {keepReadingBlock}

          <div className="shrink-0 mt-5 border-t border-[#E1E3DC] pt-4 flex items-center justify-between gap-4">
            <WideBackButton currentIndex={cardIndex} onPrevFact={onPrevFact} />
            {topic.disputeLabel && <DisputeLabel label={topic.disputeLabel} variant="bare" />}
          </div>
        </div>
      </article>
    );
  }

  return (
    <article
      className={`relative w-full h-full flex flex-col items-stretch justify-stretch px-4 sm:px-6 pt-[4.25rem] sm:pt-[4.5rem] pb-4 sm:pb-6 overflow-hidden ${getCategoryGradient(topic.category)}`}
    >
      <div className="relative z-10 w-full max-w-xl mx-auto h-full bg-white rounded-[24px] sm:rounded-[28px] shadow-[0_12px_32px_rgba(16,35,26,0.08)] flex flex-col overflow-hidden select-none">
        <div className="min-h-0 flex-1 overflow-y-auto no-scrollbar px-5 sm:px-7 pt-5 sm:pt-6 pb-2 flex flex-col">
          {renderHeaderRow(false)}
          {renderNextTopicHero(false)}
          {renderRelatedTopicsList(false)}
          {keepReadingBlock}
        </div>

        {/* Quiet back arrow in bottom-left matching the mockup */}
        <div className="shrink-0 px-3 pb-3 pt-2 sm:px-5 sm:pb-4 flex items-center justify-start gap-3">
          <button
            type="button"
            onClick={hasPrevFact ? onPrevFact : undefined}
            disabled={!hasPrevFact}
            aria-label="Previous card"
            title="Previous card (←)"
            className="w-11 h-11 shrink-0 rounded-full bg-transparent hover:bg-[#10231A]/5 text-[#5B6B61] hover:text-[#10231A] flex items-center justify-center transition-colors cursor-pointer active:scale-95 disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-[#5B6B61] disabled:active:scale-100 focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
          >
            <ArrowLeft className="w-5 h-5" strokeWidth={1.9} />
          </button>
          {topic.disputeLabel && <DisputeLabel label={topic.disputeLabel} variant="bare" />}
        </div>
      </div>
    </article>
  );
};
