import { TopicDirectoryItem } from '../types';

/**
 * V1 Related Topics rabbit hole (docs/v2/phase_5 task 1):
 * insert-below-current navigation helper. Kept pure so the exact feed
 * mutation order is unit-testable — App owns the state, this function owns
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
