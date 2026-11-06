import React, { useState, useRef, useEffect } from 'react';
import { Film, Image as ImageIcon } from 'lucide-react';
import { FeedCard } from '../../types';
import { getProxiedImageUrl } from '../../utils/imageProxy';

export interface SmartScrollMediaViewerProps {
  card: FeedCard;
  isActive?: boolean;
  className?: string;
  /** Fired when the image source is definitively dead (proxy AND direct URL
      both failed). Parents use this to drop the empty frame and reflow to
      text-only instead of showing a caption over a blank window. */
  onMediaFailed?: () => void;
}

// Module-level session blacklist for un-embeddable or deleted YouTube videos
const brokenYouTubeEmbeds = new Set<string>();

/**
 * Reports a definitively-dead media URL to the server so it can be queued for
 * replacement (the pool's re-resolution pass swaps the card to a live
 * Smithsonian / Wikipedia / YouTube source). Fire-and-forget: telemetry only,
 * never block or surface UI on this.
 */
function reportMediaFailure(url: string | null | undefined, cardId?: string): void {
  if (!url) return;
  try {
    void fetch('/api/media/failure', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, cardId }),
    }).catch(() => {});
  } catch {
    // Non-essential telemetry — ignore.
  }
}

export const SmartScrollMediaViewer: React.FC<SmartScrollMediaViewerProps> = ({
  card,
  isActive = true,
  className = '',
  onMediaFailed,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [videoFailed, setVideoFailed] = useState(() => {
    return Boolean(card.youtubeVideoId && brokenYouTubeEmbeds.has(card.youtubeVideoId));
  });
  const [usingProxy, setUsingProxy] = useState(false);

  // Image loading / fallback state
  const [imageLoaded, setImageLoaded] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const rawPoster = card.videoThumbnailUrl || card.mediaUrl;
  const [currentPosterSrc, setCurrentPosterSrc] = useState(() => {
    const proxied = getProxiedImageUrl(rawPoster);
    return proxied || null;
  });

  // Current direct video source (proxy fallback if direct fails)
  const currentVideoSrc = React.useMemo(() => {
    if (!card.videoUrl) return null;
    if (usingProxy) {
      return `/api/proxy-video?url=${encodeURIComponent(card.videoUrl)}`;
    }
    return card.videoUrl;
  }, [card.videoUrl, usingProxy]);

  // Determine media resolution
  const hasDirectVideo = Boolean(currentVideoSrc && !videoFailed);
  const hasYouTubeVideo = Boolean(
    card.youtubeVideoId &&
    !hasDirectVideo &&
    !videoFailed &&
    !brokenYouTubeEmbeds.has(card.youtubeVideoId)
  );
  const isVideoMode = (hasDirectVideo || hasYouTubeVideo) && card.mediaType !== 'image';
  const showImageMode = !isVideoMode || videoFailed;

  // Source badge shown above the media, top-right
  const badge = React.useMemo(() => {
    if (!showImageMode && hasDirectVideo) {
      return {
        label: card.mediaTier === 1 ? 'Commons Video' : 'NASA Footage',
        icon: <Film className="w-2.5 h-2.5 text-amber-400" />,
        href: card.videoUrl || undefined,
      };
    }
    if (!showImageMode && hasYouTubeVideo && card.youtubeVideoId) {
      return {
        label: 'YouTube CC Explainer',
        icon: <Film className="w-2.5 h-2.5 text-red-400" />,
        href: `https://www.youtube.com/watch?v=${card.youtubeVideoId}`,
      };
    }
    return {
      // Source-based badge (never a blanket license claim): the label is the
      // media's actual source, e.g. "Wikipedia" or "Wikimedia Commons Archive".
      label: card.mediaSource || 'Image',
      icon: <ImageIcon className="w-2.5 h-2.5 text-sky-400" />,
      href: card.mediaUrl || undefined,
    };
  }, [showImageMode, hasDirectVideo, hasYouTubeVideo, card.mediaTier, card.videoUrl, card.youtubeVideoId, card.mediaUrl]);

  // License badge: shown only when the attribution string actually names a
  // known license — never inferred or guessed for unattributed images.
  const licenseBadge = React.useMemo(() => {
    const a = (card.mediaAttribution || card.leadAttribution || '').toLowerCase();
    if (/public domain|cc0/.test(a)) return 'Public Domain';
    if (/cc by-sa|cc-by-sa/.test(a)) return 'CC BY-SA';
    if (/cc by|cc-by/.test(a)) return 'CC-BY';
    return null;
  }, [card.mediaAttribution, card.leadAttribution]);

  const badgeClasses = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-black/75 backdrop-blur-xs border border-white/10 text-[9px] font-mono tracking-wider uppercase text-neutral-200';

  // Reset state when card changes
  useEffect(() => {
    setVideoFailed(Boolean(card.youtubeVideoId && brokenYouTubeEmbeds.has(card.youtubeVideoId)));
    setUsingProxy(false);
    setImageLoaded(false);
    setImageFailed(false);
    const proxied = getProxiedImageUrl(card.videoThumbnailUrl || card.mediaUrl);
    setCurrentPosterSrc(proxied || null);
  }, [card.id, card.videoUrl, card.youtubeVideoId, card.mediaUrl, card.videoThumbnailUrl]);

  // The <img> stays hidden (opacity-0) until `onLoad` fires, but the event can
  // be lost: when the element is recreated with an already-cached src, browsers
  // report `complete` without dispatching a new `load`, and a stalled request
  // (slow CDN / hung proxy) fires neither `load` nor `error`. Sync from the
  // element's real state, then force-reveal on a timeout so the "Loading
  // Archive Record..." placeholder can never stick.
  useEffect(() => {
    if (!currentPosterSrc) return;
    const el = imgRef.current;
    if (el?.complete && el.naturalWidth > 0) {
      setImageLoaded(true);
      return;
    }
    const t = setTimeout(() => setImageLoaded(true), 10000);
    return () => clearTimeout(t);
  }, [currentPosterSrc]);

  // Handle YouTube postMessage error codes
  useEffect(() => {
    if (!card.youtubeVideoId || brokenYouTubeEmbeds.has(card.youtubeVideoId)) return;

    const handleMessage = (event: MessageEvent) => {
      if (
        event.origin !== 'https://www.youtube.com' &&
        event.origin !== 'https://www.youtube-nocookie.com'
      ) {
        return;
      }

      try {
        const payload = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
        if (!payload) return;

        const isErrorEvent = payload.event === 'onError' || payload.info === 'onError';
        if (!isErrorEvent) return;

        if (card.youtubeVideoId) {
          brokenYouTubeEmbeds.add(card.youtubeVideoId);
        }
        setVideoFailed(true);
      } catch {
        // Ignore non-JSON postMessage events
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
    };
  }, [card.youtubeVideoId]);

  // Handle active scroll playback for native video
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !hasDirectVideo) return;

    if (isActive) {
      const playPromise = video.play();
      if (playPromise !== undefined) {
        playPromise.catch(() => {
          video.muted = true;
          video.play().catch(() => {});
        });
      }
    } else {
      video.pause();
    }

    // Guard: if anything starts playback while this card is not the active
    // one (swipe in progress, browser resume, user tapping controls on a
    // half-visible card), force it back to paused so audio never follows the
    // user off-card.
    const forcePause = () => {
      if (!isActive) video.pause();
    };
    video.addEventListener('play', forcePause);
    return () => video.removeEventListener('play', forcePause);
  }, [isActive, hasDirectVideo, currentVideoSrc]);

  // YouTube embeds can't be paused from outside the iframe — send the player
  // API commands via postMessage so the audio stops when the card is no
  // longer the active one. (If the player isn't ready yet the message is a
  // no-op, but then the video is still in its muted autoplay state.)
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe || !hasYouTubeVideo) return;
    const command = JSON.stringify({
      event: 'command',
      func: isActive ? 'playVideo' : 'pauseVideo',
      args: [],
    });
    iframe.contentWindow?.postMessage(command, '*');
  }, [isActive, hasYouTubeVideo]);

  const handleVideoError = () => {
    console.warn(`[SmartScrollMediaViewer] Video load error for "${card.title}".`);
    if (!usingProxy && card.videoUrl) {
      setUsingProxy(true);
    } else {
      setVideoFailed(true);
      reportMediaFailure(card.videoUrl, card.id);
    }
  };

  const handlePosterError = () => {
    if (rawPoster && currentPosterSrc !== rawPoster) {
      setCurrentPosterSrc(rawPoster);
    } else {
      setImageFailed(true);
      reportMediaFailure(rawPoster, card.id);
      onMediaFailed?.();
    }
  };

  return (
    <div className={`w-full ${className}`}>
      {/* Source badge row — above player, aligned to the video's right edge */}
      {!showImageMode && (
        <div className="flex justify-end mb-1.5 mx-auto w-full">
          {badge.href ? (
            <a
              href={badge.href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className={`${badgeClasses} hover:bg-black/90 transition-colors`}
              title="Open source"
            >
              {badge.icon}
              <span>{badge.label}</span>
            </a>
          ) : (
            <span className={badgeClasses}>
              {badge.icon}
              <span>{badge.label}</span>
            </span>
          )}
        </div>
      )}

      {/* Media container: videos span the FULL horizontal width and keep their
          16:9 aspect ratio (object-contain). The height cap only prevents the
          frame from overflowing the viewport on wide screens — when it binds,
          the video letterboxes inside the full-width frame instead of the
          frame shrinking and floating centered. Images render at their natural
          aspect ratio capped at max-h-[32dvh]. */}
      <div
        className={`relative mx-auto w-full ${
          showImageMode
            ? ''
            : 'aspect-video max-h-[32dvh] sm:max-h-[36dvh]'
        } rounded-xl overflow-hidden bg-black border border-neutral-200/80 shadow-xs`}
      >
        {/* 1. DIRECT HTML5 VIDEO (Tier 1 Wikimedia & Tier 2 NASA) with OS Native Controls */}
        {hasDirectVideo && currentVideoSrc && (
          <video
            ref={videoRef}
            key={currentVideoSrc}
            src={currentVideoSrc}
            poster={currentPosterSrc || undefined}
            controls
            playsInline
            loop
            preload="metadata"
            muted
            autoPlay={isActive}
            onError={handleVideoError}
            className="w-full h-full object-contain bg-black block"
          />
        )}

        {/* 2. YOUTUBE CREATIVE COMMONS EMBED with Full 16:9 Clearance */}
        {hasYouTubeVideo && card.youtubeVideoId && (
          <iframe
            ref={iframeRef}
            title={card.title}
            src={`https://www.youtube-nocookie.com/embed/${card.youtubeVideoId}?autoplay=1&mute=1&loop=1&playlist=${card.youtubeVideoId}&controls=1&modestbranding=1&rel=0&playsinline=1`}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
            allowFullScreen
            className="w-full h-full border-0 block"
            onError={() => {
              if (card.youtubeVideoId) brokenYouTubeEmbeds.add(card.youtubeVideoId);
              setVideoFailed(true);
            }}
          />
        )}

        {/* 3. AUTHENTIC HIGH-RES IMAGE (Tier 4 or Video Fallback) — full width,
            natural aspect ratio, height-capped so the card's text keeps room */}
        {(!isVideoMode || videoFailed) && (
          <div
            className="relative w-full max-h-[32dvh] sm:max-h-[36dvh] bg-neutral-900 flex justify-center items-center overflow-hidden"
          >
            {!imageLoaded && !imageFailed && currentPosterSrc && (
              <div className="absolute inset-0 bg-neutral-200/60 animate-pulse flex items-center justify-center">
                <span className="text-[10px] font-mono uppercase tracking-widest text-neutral-400">Loading Archive Record...</span>
              </div>
            )}

            {!imageFailed && currentPosterSrc ? (
              <img
                key={currentPosterSrc}
                ref={imgRef}
                src={currentPosterSrc}
                alt={card.title}
                loading="eager"
                decoding="async"
                onLoad={() => setImageLoaded(true)}
                onError={handlePosterError}
                className={`block w-full h-auto max-h-[32dvh] sm:max-h-[36dvh] object-contain bg-neutral-900 transition-all duration-700 hover:scale-[1.02] ${
                  imageLoaded ? '' : 'min-h-[18dvh]'
                } ${imageLoaded ? 'opacity-100' : 'opacity-0'}`}
              />
            ) : (
              <div className="w-full min-h-[24dvh] flex flex-col items-center justify-center bg-stone-100 text-stone-400 p-6 text-center">
                <ImageIcon className="w-8 h-8 mb-2 stroke-1 text-stone-300" />
                <span className="text-xs font-mono uppercase tracking-wider">{card.title}</span>
              </div>
            )}

            {/* Bottom Archival Metadata Bar for Images */}
            {(card.mediaAttribution || card.leadAttribution || card.mediaSource) && (
              <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent p-3 pt-6 text-[10px] text-white/90 font-mono tracking-tight flex items-center justify-between z-10 pointer-events-none">
                <span className="truncate max-w-[78%]">
                  {card.mediaAttribution || card.leadAttribution || card.mediaSource}
                </span>
                {licenseBadge && <span className="shrink-0 text-white/60">{licenseBadge}</span>}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
