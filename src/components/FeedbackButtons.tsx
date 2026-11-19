import { useState, useEffect, useRef, useCallback } from 'react';
import { telemetryQueue } from '../services/telemetryService';

export type Vote = 'up' | 'down' | null;
export type FeedbackVote = Vote;

export const FEEDBACK_STORAGE_KEY = 'riffle_feedback';
export const FEEDBACK_SYNC_EVENT = 'riffle:feedback-sync';

export interface CardVoteFeatures {
  score?: number;
  focusTag?: string;
  labelSource?: string;
  sourceLabel?: string;
  qualityVersion?: number;
  cardType?: string;
}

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

export { loadVotes as loadFeedbackVotes, persistVote as persistFeedbackVote };

export interface CardVoteContext {
  /** Topic id, for analytics attribution. */
  topicId?: string;
  feedPool?: string;
  isResurfaced?: boolean;
  features?: CardVoteFeatures;
}

/**
 * Device-side vote state for one canonical card id (docs/riffle-improvements.md §1.1 & §2).
 *
 * The thumbs-up button was retired (Save is the "I like this" signal); the only
 * remaining explicit vote is "down", surfaced as "Show less like this" in the
 * card's "…" menu. Casting the currently-active vote clears it. State syncs
 * across every card in the same topic via FEEDBACK_SYNC_EVENT.
 */
export function useCardVote(cardId: string | undefined, context: CardVoteContext) {
  const { topicId, feedPool, isResurfaced, features } = context;
  const [vote, setVote] = useState<Vote>(() => (cardId ? loadVotes()[cardId] ?? null : null));

  // Refs so the cast callback stays stable (callers pass inline context
  // objects whose identity changes every render).
  const voteRef = useRef(vote);
  voteRef.current = vote;
  const ctxRef = useRef({ topicId, feedPool, isResurfaced, features });
  ctxRef.current = { topicId, feedPool, isResurfaced, features };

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

  const castVote = useCallback(
    (target: Exclude<Vote, null>) => {
      if (!cardId) return;
      // Casting the already-active vote clears it.
      const next: Vote = voteRef.current === target ? null : target;
      setVote(next);
      const { topicId: tId, feedPool: pool, isResurfaced: resurfaced, features: feats } = ctxRef.current;
      const extraObj = {
        ...(pool ? { pool } : {}),
        ...(resurfaced !== undefined ? { isResurfaced: resurfaced } : {}),
        ...(feats || {}),
      };
      const extra = Object.keys(extraObj).length > 0 ? extraObj : undefined;
      if (next === 'up') telemetryQueue.recordFeedback(cardId, tId, true, extra);
      else if (next === 'down') telemetryQueue.recordFeedback(cardId, tId, false, extra);
      else telemetryQueue.clearFeedback(cardId, tId);
      persistVote(cardId, next);
    },
    [cardId]
  );

  return { vote, castVote };
}
