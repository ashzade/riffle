/**
 * Feedback vote persistence (shared by FeedbackButtons + skip
 * classification). Votes are keyed by topic id; `null` = cleared.
 */
export type Vote = 'up' | 'down' | null;

const STORAGE_KEY = 'riffle_feedback';
const SYNC_EVENT = 'riffle:feedback-sync';

export function loadVotes(): Record<string, Vote> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, Vote>;
  } catch {
    return {};
  }
}

export function saveVotes(votes: Record<string, Vote>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(votes));
  } catch {
    // ignore
  }
}

/** True if the user has ever cast a thumbs up/down for this topic. */
export function hasFeedbackVote(topicId: string): boolean {
  const vote = loadVotes()[topicId];
  return vote === 'up' || vote === 'down';
}

export function announceVoteChange(cardId: string, vote: Vote): void {
  window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: { cardId, vote } }));
}

export { SYNC_EVENT as FEEDBACK_SYNC_EVENT };

/** Test helper. */
export function _resetFeedbackState(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
