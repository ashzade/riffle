/**
 * Text-only fallback rule (docs/mixed-media.md §3.3).
 *
 * Every card should carry at least an image. `text_dominant` is NOT a
 * pacing percentage — it is purely the fallback for cards that have no
 * usable media at all (no image, no video). Cards with an image of any
 * tier, or a video, always keep their media.
 *
 * (Supersedes the former ~75/25 cadence, which demoted a fixed share of
 * cards — including tier-4 image cards — to text-dominant at serve time.)
 */
export interface MediaCadenceTarget {
  mediaType?: 'video' | 'image' | 'text_dominant';
  mediaUrl?: string;
  videoUrl?: string;
  videoThumbnailUrl?: string;
  youtubeVideoId?: string;
  mediaTier?: number;
}

/** True when the card has no usable media of any kind. */
export function hasNoMedia(card: MediaCadenceTarget): boolean {
  return !card.mediaUrl && !card.videoUrl && !card.youtubeVideoId;
}

/**
 * Marks media-less cards as text-dominant. Cards that have an image (any
 * tier) or a video are left untouched — the goal is maximum media coverage,
 * not an editorial rhythm.
 *
 * Also repairs legacy data: cards demoted by the old ~25% cadence kept their
 * image as a background wash while typed `text_dominant`. Under the new rule
 * a retained image is promoted back to an image card (a text_dominant card
 * whose only media is an ambient video is left alone).
 */
export function applyTextOnlyFallback<T extends MediaCadenceTarget>(cards: T[]): T[] {
  return cards.map((c) => {
    if (hasNoMedia(c)) return { ...c, mediaType: 'text_dominant' as const };
    if (c.mediaType === 'text_dominant' && c.mediaUrl) {
      return { ...c, mediaType: 'image' as const };
    }
    return c;
  });
}
