/**
 * Mixed-media pacing rhythm (docs/mixed-media.md §3.3 + media-improvements.md
 * Phase 1.1).
 *
 * ~75% of fact cards carry rich visual media; ~25% act as editorial
 * text-dominant pacing cards.
 *
 * Phase 1.1: the pacing slot is no longer purely positional. For each pacing
 * position we pick the card with the WEAKEST media (no media, or a tier-4 lead
 * image only) within a small window, so a card with a good tier 1–3 video is
 * never demoted to a pacing card while a media-less candidate is available.
 * If no weak card exists in the window we fall back to the positional card,
 * preserving the ~25% cadence.
 */
export interface MediaCadenceTarget {
  mediaType?: 'video' | 'image' | 'text_dominant';
  mediaUrl?: string;
  videoUrl?: string;
  videoThumbnailUrl?: string;
  youtubeVideoId?: string;
  mediaTier?: number;
}

/** Every 4th fact card becomes a text-dominant pacing card (~25%). */
export const PACING_INTERVAL = 4;

/** How far around a pacing anchor we search for a weak card. */
const SEARCH_WINDOW = PACING_INTERVAL;

/**
 * How "weak" a card's media is. Higher = weaker = better pacing candidate.
 *   3 = no media at all
 *   2 = tier-4 image only (lead image, no video)
 *   1 = image (tier 1–3)
 *   0 = video (tier 1–3) — never a good pacing pick
 */
export function mediaWeakness(card: MediaCadenceTarget): number {
  const hasAnyMedia = Boolean(card.mediaUrl || card.videoUrl || card.youtubeVideoId);
  if (!hasAnyMedia) return 3;
  const tier = card.mediaTier ?? 4;
  if (card.mediaType === 'video' || (card.videoUrl || card.youtubeVideoId) && tier <= 3) return 0;
  if (tier <= 3) return 1; // image, real media
  return 2; // tier-4 image only
}

/** A card is a valid pacing pick only if its media is genuinely weak. */
const DEMOTABLE_WEAKNESS = 2;

/**
 * Marks ~25% of cards as text-dominant pacing cards, choosing the weakest-media
 * card near each pacing position so good video is never wasted on a pacing slot.
 * The chosen card's mediaUrl is retained: StatementTwistCard renders it as a
 * subtle background wash while omitting the media viewer.
 */
export function applyMediaCadence<T extends MediaCadenceTarget>(cards: T[]): T[] {
  const result = cards.map((c) => ({ ...c }));
  const n = result.length;
  if (n === 0) return result;

  const numPacing = Math.floor(n / PACING_INTERVAL);
  const used = new Set<number>();

  for (let slot = 0; slot < numPacing; slot++) {
    const anchor = (slot + 1) * PACING_INTERVAL - 1; // 0-indexed positional anchor
    if (anchor >= n) break;

    // Search a window around the anchor for the weakest demotable card.
    let bestIdx = -1;
    let bestWeakness = -1;
    const lo = Math.max(0, anchor - SEARCH_WINDOW);
    const hi = Math.min(n, anchor + SEARCH_WINDOW + 1);
    for (let i = lo; i < hi; i++) {
      if (used.has(i)) continue;
      const w = mediaWeakness(result[i]);
      if (w >= DEMOTABLE_WEAKNESS && w > bestWeakness) {
        bestWeakness = w;
        bestIdx = i;
      }
    }

    // Prefer a genuinely weak card; otherwise fall back to the positional anchor.
    const pick = bestIdx >= 0 ? bestIdx : anchor;
    if (pick >= 0 && pick < n && !used.has(pick)) {
      result[pick] = { ...result[pick], mediaType: 'text_dominant' };
      used.add(pick);
    }
  }

  return result;
}
