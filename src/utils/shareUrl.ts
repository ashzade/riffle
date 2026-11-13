import { TopicDirectoryItem } from '../types';

/**
 * Build a clean, tracking-free share URL for a topic (docs/smartscroll-improvements.md §4).
 *
 * The URL deep-links into the topic at an optional card index:
 *   - topic-level:  `<origin>/?t=<cardId>`
 *   - card-level:   `<origin>/?t=<cardId>&c=<cardIndex>`
 *
 * It carries only the content id and card index — no device id, session token,
 * or other identifier of the sharer (privacy requirement in §4).
 *
 * Returns `null` when the topic has no resolvable `cardId` (e.g. a local seed
 * topic that the server cannot reconstruct), so callers can hide the URL share.
 */
export function buildShareUrl(topic: TopicDirectoryItem, cardIndex?: number): string | null {
  if (!topic.cardId) return null;
  const origin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : '';
  let url = `${origin}/?t=${encodeURIComponent(topic.cardId)}`;
  if (cardIndex && cardIndex > 0) url += `&c=${cardIndex}`;
  return url;
}
