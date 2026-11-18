import React, { useState, useEffect } from 'react';
import { ThumbsUp, ThumbsDown } from 'lucide-react';
import { telemetryQueue } from '../services/telemetryService';

type Vote = 'up' | 'down' | null;

export const FEEDBACK_STORAGE_KEY = 'riffle_feedback';
export const FEEDBACK_SYNC_EVENT = 'riffle:feedback-sync';

/**
 * Load the device's persisted votes, keyed by canonical card id.
 * Kept in localStorage so a vote survives re-renders and re-opens of the same
 * topic (the backend also dedupes, but this keeps the UI state stable).
 */
function loadVotes(): Record<string, Vote> {
  try {
    const raw = localStorage.getItem(FEEDBACK_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, Vote>) : {};
  } catch {
    return {};
  }
}

function persistVote(cardId: string, vote: Vote) {
  try {
    const votes = loadVotes();
    if (vote === null) delete votes[cardId];
    else votes[cardId] = vote;
    localStorage.setItem(FEEDBACK_STORAGE_KEY, JSON.stringify(votes));
  } catch {
    // localStorage unavailable — the vote still fires to the backend.
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(FEEDBACK_SYNC_EVENT, { detail: { cardId, vote } }));
  }
}

interface FeedbackButtonsProps {
  /** Canonical feed card id (the deck's hook card) — the key the ranking engine scores. */
  cardId: string;
  /** Topic id, for analytics attribution. */
  topicId?: string;
  feedPool?: string;
  isResurfaced?: boolean;
  features?: {
    score?: number;
    focusTag?: string;
    labelSource?: string;
    sourceLabel?: string;
    qualityVersion?: number;
    cardType?: string;
  };
  size?: 'compact' | 'wide';
  className?: string;
}

/**
 * Explicit feedback control (docs/riffle-improvements.md §1.1 & §2):
 * always-visible thumbs-up ("more like this") and thumbs-down ("less like this")
 * pair. Clicking a thumb records the vote to the telemetry queue and syncs across
 * all cards in the same topic; clicking the active thumb again clears it.
 */
export const FeedbackButtons: React.FC<FeedbackButtonsProps> = ({
  cardId,
  topicId,
  feedPool,
  isResurfaced,
  features,
  size = 'compact',
  className = '',
}) => {
  const [vote, setVote] = useState<Vote>(() => (cardId ? loadVotes()[cardId] ?? null : null));

  useEffect(() => {
    setVote(cardId ? loadVotes()[cardId] ?? null : null);
    if (!cardId || typeof window === 'undefined') return;
    const onSync = (e: Event) => {
      const detail = (e as CustomEvent<{ cardId: string; vote: Vote }>).detail;
      if (detail?.cardId === cardId) {
        setVote(detail.vote);
      }
    };
    window.addEventListener(FEEDBACK_SYNC_EVENT, onSync);
    return () => window.removeEventListener(FEEDBACK_SYNC_EVENT, onSync);
  }, [cardId]);

  const handleVote = (target: Exclude<Vote, null>) => (e: React.MouseEvent) => {
    e.stopPropagation();
    // Tapping the already-active thumb clears the vote.
    const next: Vote = vote === target ? null : target;
    setVote(next);
    if (!cardId) return;
    const extraObj = {
      ...(feedPool ? { pool: feedPool } : {}),
      ...(isResurfaced !== undefined ? { isResurfaced } : {}),
      ...(features || {}),
    };
    const extra = Object.keys(extraObj).length > 0 ? extraObj : undefined;
    if (next === 'up') telemetryQueue.recordFeedback(cardId, topicId, true, extra);
    else if (next === 'down') telemetryQueue.recordFeedback(cardId, topicId, false, extra);
    else telemetryQueue.clearFeedback(cardId, topicId);
    persistVote(cardId, next);
  };

  const isWide = size === 'wide';
  const base = isWide
    ? 'w-11 h-11 rounded-full border flex items-center justify-center transition-colors active:scale-90 cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2'
    : 'w-11 h-11 rounded-full border flex items-center justify-center transition-colors active:scale-90 cursor-pointer shrink-0';
  const idle = isWide
    ? 'border-[#C9CFC8] bg-transparent text-[#10231A] hover:text-[#1F7A4D] hover:border-[#1F7A4D]'
    : 'border-[#10231A]/15 bg-[#F7F5EE] text-[#5B6B61] hover:text-[#10231A] hover:border-[#1F7A4D]';
  const upActive = 'border-[#1F7A4D] bg-[#CFE8D5]/70 text-[#1F7A4D]';
  const downActive = 'border-rose-600/40 bg-rose-50 text-rose-700';
  const iconClass = isWide ? 'w-4 h-4' : 'w-3.5 h-3.5';

  return (
    <div className={`inline-flex items-center ${isWide ? 'gap-2' : 'gap-1'} shrink-0 ${className}`} role="group" aria-label="Rate this topic">
      <button
        type="button"
        onClick={handleVote('up')}
        className={`${base} ${vote === 'up' ? upActive : idle}`}
        aria-pressed={vote === 'up'}
        aria-label="More like this"
        title="More like this"
      >
        <ThumbsUp className={iconClass} />
      </button>
      <button
        type="button"
        onClick={handleVote('down')}
        className={`${base} ${vote === 'down' ? downActive : idle}`}
        aria-pressed={vote === 'down'}
        aria-label="Less like this"
        title="Less like this"
      >
        {isWide ? (
          <ThumbsUp className={`${iconClass} rotate-180`} />
        ) : (
          <ThumbsDown className={iconClass} />
        )}
      </button>
    </div>
  );
};
