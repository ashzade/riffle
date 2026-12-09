/**
 * YouTube embed URL construction (media-video-policy.md R2).
 *
 * Extracted from RiffleMediaViewer so the card-friendly start window the
 * resolver computes (youtubeStart) has one named, testable home: before, the
 * URL was built inline with no start= param and every video played from 0:00.
 */

export interface YouTubeEmbedOptions {
  /** Start the playback window here (seconds). Emitted only when a positive
   *  finite number — 0 / negative / non-finite means "from the top". */
  startSec?: number;
  /** window.location.origin at render time; encoded into the embed origin param. */
  origin?: string;
}

export function buildYouTubeEmbedUrl(videoId: string, opts: YouTubeEmbedOptions = {}): string {
  const params = new URLSearchParams({
    autoplay: '1',
    mute: '1',
    loop: '1',
    playlist: videoId,
    controls: '1',
    modestbranding: '1',
    rel: '0',
    playsinline: '1',
    enablejsapi: '1',
  });
  const start = opts.startSec;
  if (start !== undefined && Number.isFinite(start) && start > 0) {
    params.set('start', String(Math.floor(start)));
  }
  if (opts.origin) params.set('origin', opts.origin);
  return `https://www.youtube-nocookie.com/embed/${videoId}?${params.toString()}`;
}
