/**
 * Media-slot invariants (browser + Node).
 *
 * A deck card carries three media slots — `mediaUrl` (still), `videoUrl`
 * (playable clip) and `youtubeVideoId` (embed) — plus `videoThumbnailUrl` as
 * the poster. Producers have historically put a STILL in the video slot (a
 * YouTube asset is indexed by its `i.ytimg.com/vi/<id>/hqdefault.jpg`
 * thumbnail, and an archived deck keeps a single media column per slide) and
 * have shipped `mediaType:'video'` cards with no poster at all.
 *
 * That combination is a guaranteed dead end in the viewer: `<video>` cannot
 * decode a JPEG, the retry through `/api/proxy-video` cannot either, and with
 * no poster there is nothing left to paint — the reader sees "Media
 * unavailable" on a topic's first card while the next card in the same topic
 * shows a real image.
 *
 * `normalizeMediaSlots()` restores the invariant at every boundary that hands
 * a card to the client: a still in the video slot becomes the poster it always
 * was (and the YouTube id it implies), and a card left with nothing playable
 * is retyped to what it can actually show.
 */
import { extractYouTubeVideoId, isImageUrl, isVideoFileUrl } from './mediaIdentity';

export interface MediaSlotFields {
  mediaType?: 'video' | 'image' | 'text_dominant' | string;
  mediaUrl?: string;
  videoUrl?: string;
  videoThumbnailUrl?: string;
  youtubeVideoId?: string;
  /** Topic lead image — a still slot on hook cards (`RiffleCard` has no `mediaUrl`). */
  imageUrl?: string;
}

/** A slot the viewer can put on screen as motion: a clip URL or an embed id. */
export function hasPlayableVideo(
  card: Pick<MediaSlotFields, 'videoUrl' | 'youtubeVideoId'>
): boolean {
  return Boolean(card.youtubeVideoId || card.videoUrl);
}

/**
 * Re-type a video card that has nothing playable. Returns the card untouched
 * when it already agrees with its own media.
 */
export function normalizeMediaSlots<T extends MediaSlotFields>(card: T): T {
  const video = (card.videoUrl || '').trim();
  const poster = card.videoThumbnailUrl || card.mediaUrl;
  let next = card;

  // Demote a still sitting in the video slot. Only act on URLs we can name:
  // an image extension, or a YouTube watch/embed/thumbnail URL. Anything else
  // (an extension-less CDN link) stays a video — guessing there would drop
  // working clips.
  if (video && !isVideoFileUrl(video)) {
    const still = isImageUrl(video) ? video : undefined;
    const embedId = card.youtubeVideoId || extractYouTubeVideoId(video);
    if (still || embedId) {
      next = {
        ...next,
        videoUrl: undefined,
        youtubeVideoId: embedId,
        videoThumbnailUrl: poster || still,
        mediaUrl: next.mediaUrl || still,
      };
    }
  }

  // The mirror of the rule above: a clip URL can never render as an `<img>`,
  // so a clip found in the POSTER slot is not a poster. (`mediaUrl` is left
  // alone: producers store a video's URL there alongside `videoUrl`, and the
  // viewer only reads it as a poster when it names an image.)
  const stillPoster =
    next.videoThumbnailUrl && !isVideoFileUrl(next.videoThumbnailUrl)
      ? next.videoThumbnailUrl
      : undefined;
  if (next.videoThumbnailUrl !== stillPoster) {
    next = { ...next, videoThumbnailUrl: stillPoster };
  }

  // Nothing playable left: show what the card does have. An extension-less
  // clip URL that survived the demotion above is still a video.
  const hasStill = Boolean(next.mediaUrl || next.videoThumbnailUrl || next.imageUrl);
  if (next.mediaType === 'video' && !hasPlayableVideo(next)) {
    next = {
      ...next,
      mediaType: hasStill ? 'image' : 'text_dominant',
    };
  } else if (next.mediaType === 'image' && !hasStill) {
    next = { ...next, mediaType: hasPlayableVideo(next) ? 'video' : 'text_dominant' };
  }

  return next;
}
