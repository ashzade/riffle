import { TopicDirectoryItem } from '../types';

/**
 * V1 Related Topics rabbit hole (docs/v2/phase_5 task 1): trail-stack +
 * insert-below-current navigation helpers. Kept pure so the exact feed
 * mutation order is unit-testable — App owns the state, these functions own
 * the rules.
 */

export interface InsertBelowResult {
  topics: TopicDirectoryItem[];
  /** Index of the target topic row in the returned list. */
  targetIndex: number;
  /** True when the topic was already in the feed (jump, no insert). */
  alreadyPresent: boolean;
}

/**
 * Inserts a freshly resolved topic immediately below the reader's current
 * row, or reports the existing row's index when the topic is already loaded
 * (in which case the feed is untouched and the caller scrolls to it).
 * The origin row is identified by id (not index) because the insert itself
 * shifts everything after it.
 */
export function insertTopicBelowCurrent(
  topics: TopicDirectoryItem[],
  originTopicId: string | null,
  newTopic: TopicDirectoryItem
): InsertBelowResult {
  const existingIndex = topics.findIndex(
    (t) => t.id === newTopic.id || (newTopic.cardId ? t.cardId === newTopic.cardId : false)
  );
  if (existingIndex >= 0) {
    return { topics, targetIndex: existingIndex, alreadyPresent: true };
  }

  const next = [...topics];
  let originIndex = originTopicId ? next.findIndex((t) => t.id === originTopicId) : -1;
  if (originIndex < 0) originIndex = next.length - 1;
  next.splice(originIndex + 1, 0, newTopic);
  return { topics: next, targetIndex: originIndex + 1, alreadyPresent: false };
}

/**
 * The trail stack (docs/v2/phase_5 task 1): origin topic ids pushed when the
 * reader descends a related link / saved-topic jump, popped by "← Back to
 * feed". Rows survive in the feed (they are never removed), so popping
 * scrolls back to the origin row — whose horizontal position was preserved
 * in the DOM — i.e. the reader's exact previous position.
 */
export function pushTrail(trail: string[], originTopicId: string | null): string[] {
  return originTopicId ? [...trail, originTopicId] : trail;
}

export function popTrail(trail: string[]): { trail: string[]; popped: string | null } {
  if (trail.length === 0) return { trail, popped: null };
  const popped = trail[trail.length - 1];
  return { trail: trail.slice(0, -1), popped };
}
