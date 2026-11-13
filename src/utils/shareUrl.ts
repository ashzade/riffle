import { TopicDirectoryItem } from '../types';

/**
 * Build a share URL for a topic (docs/smartscroll-improvements.md §4).
 *
 * The URL deep-links into the topic at an optional card index:
 *   - topic-level:  `<origin>/?t=<cardId>`
 *   - card-level:   `<origin>/?t=<cardId>&c=<cardIndex>`
 *
 * It carries only the content id and card index — no device id, session token,
 * or other identifier of the sharer (privacy requirement in §4). Topics with no
 * resolvable `cardId` (e.g. local seed topics) fall back to the app origin.
 */
export function buildShareUrl(topic: TopicDirectoryItem, cardIndex?: number): string {
  const origin =
    typeof window !== 'undefined' && window.location.origin ? window.location.origin : '';
  if (!topic.cardId) return origin;
  let url = `${origin}/?t=${encodeURIComponent(topic.cardId)}`;
  if (cardIndex && cardIndex > 0) url += `&c=${cardIndex}`;
  return url;
}
