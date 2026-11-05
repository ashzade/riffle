/**
 * Mixed-media pacing rhythm (docs/mixed-media.md §3.3):
 * ~75% of fact cards carry rich visual media; ~25% act as editorial
 * text-dominant pacing cards.
 *
 * The rhythm is positional (every Nth card) rather than random so pacing
 * cards appear periodically and stay stable across reloads.
 */
export interface MediaCadenceTarget {
  mediaType?: 'video' | 'image' | 'text_dominant';
  mediaUrl?: string;
  videoUrl?: string;
  videoThumbnailUrl?: string;
  youtubeVideoId?: string;
}

/** Every 4th fact card becomes a text-dominant pacing card (~25%). */
export const PACING_INTERVAL = 4;

/**
 * Marks every PACING_INTERVAL-th card as a text-dominant pacing card.
 * The card's mediaUrl is intentionally retained: StatementTwistCard renders
 * it as a subtle background wash while omitting the media viewer.
 */
export function applyMediaCadence<T extends MediaCadenceTarget>(cards: T[]): T[] {
  return cards.map((card, i) =>
    (i + 1) % PACING_INTERVAL === 0 ? { ...card, mediaType: 'text_dominant' } : card
  );
}
