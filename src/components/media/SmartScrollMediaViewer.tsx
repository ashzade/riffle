import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Check, ChevronDown, Flag, Film, Image as ImageIcon, Volume2, VolumeX, Maximize2, Minimize2, Info, X, ExternalLink, Play, Pause, Subtitles, RefreshCw } from 'lucide-react';
import { FeedCard } from '../../types';
import { getProxiedImageUrl } from '../../utils/imageProxy';
import { getCategoryGradient } from '../../utils/categoryGradients';
import { telemetryQueue } from '../../services/telemetryService';

export interface SmartScrollMediaViewerProps {
  card: FeedCard;
  isActive?: boolean;
  className?: string;
  onMediaFailed?: () => void;
  /** Topic category — selects the light abstract fallback gradient (§3.2) */
  category?: string;
}

// Module-level session blacklist for un-embeddable or deleted YouTube videos
const brokenYouTubeEmbeds = new Set<string>();

function formatTime(seconds: number): string {
  if (isNaN(seconds) || seconds < 0) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

function reportMediaFailure(url: string | null | undefined, cardId?: string): void {
  if (!url) return;
  try {
    void fetch('/api/media/failure', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, cardId }),
    }).catch(() => {});
  } catch {
    // Non-essential telemetry
  }
}

export const SmartScrollMediaViewer: React.FC<SmartScrollMediaViewerProps> = ({
  card,
  isActive = true,
  className = '',
  onMediaFailed,
  category,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const scrubberTrackRef = useRef<HTMLDivElement>(null);

  const [videoFailed, setVideoFailed] = useState(() => {
    return Boolean(card.youtubeVideoId && brokenYouTubeEmbeds.has(card.youtubeVideoId));
  });
  const [usingProxy, setUsingProxy] = useState(false);

  // Custom Video Player State
  const [isMuted, setIsMuted] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Playback lifecycle (docs/smartscroll-ux-ui-fixes.md #4): the frame must
  // never be an unexplained black box — poster until the first frame, spinner
  // while buffering, explicit play overlay when paused, "tap to unmute" hint.
  const [videoStarted, setVideoStarted] = useState(false);
  const [isBuffering, setIsBuffering] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [posterOk, setPosterOk] = useState(false);
  const [hasCaptions, setHasCaptions] = useState(false);
  const [captionsOn, setCaptionsOn] = useState(false);
  // YouTube embed: stays hidden (poster shown) until the player reports ready
  const [embedReady, setEmbedReady] = useState(false);
  const [ytMuted, setYtMuted] = useState(true);

  // Single Info / Attribution Sheet State (Requirement 2)
  const [showAttributionSheet, setShowAttributionSheet] = useState(false);

  // Image loading / fallback state
  const [imageLoaded, setImageLoaded] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  // Retry nonce (docs/smartscroll-ux-ui-fixes.md #6): bumped by the Retry
  // button to cache-bust the poster URL after a failure.
  const [retryNonce, setRetryNonce] = useState(0);
  const rawPoster = card.videoThumbnailUrl || card.mediaUrl;
  const [currentPosterSrc, setCurrentPosterSrc] = useState(() => {
    const proxied = getProxiedImageUrl(rawPoster);
    return proxied || null;
  });

  // Poster URL actually used for rendering/preloading — includes the retry
  // cache-buster so a Retry request cannot be served from a negative cache.
  const effectivePosterSrc = React.useMemo(() => {
    if (!currentPosterSrc || retryNonce === 0) return currentPosterSrc;
    const sep = currentPosterSrc.includes('?') ? '&' : '?';
    return `${currentPosterSrc}${sep}retry=${retryNonce}`;
  }, [currentPosterSrc, retryNonce]);

  // Whether the card is in video mode — a dead poster must be reported from
  // the preload path there (the poster never mounts as an <img> that could
  // fire onError); image mode reports via the <img> error handler instead.
  const videoModeRef = useRef(false);

  const currentVideoSrc = React.useMemo(() => {
    if (!card.videoUrl) return null;
    if (usingProxy) {
      return `/api/proxy-video?url=${encodeURIComponent(card.videoUrl)}`;
    }
    return card.videoUrl;
  }, [card.videoUrl, usingProxy]);

  const hasDirectVideo = Boolean(currentVideoSrc && !videoFailed);
  const hasYouTubeVideo = Boolean(
    card.youtubeVideoId &&
    !hasDirectVideo &&
    !videoFailed &&
    !brokenYouTubeEmbeds.has(card.youtubeVideoId)
  );
  const isVideoMode = (hasDirectVideo || hasYouTubeVideo) && card.mediaType !== 'image';
  const showImageMode = !isVideoMode || videoFailed;

  useEffect(() => {
    videoModeRef.current = hasDirectVideo || hasYouTubeVideo;
  }, [hasDirectVideo, hasYouTubeVideo]);

  // License badge
  const licenseBadge = React.useMemo(() => {
    const a = (card.mediaAttribution || card.leadAttribution || '').toLowerCase();
    if (/public domain|cc0/.test(a)) return 'Public Domain';
    if (/cc by-sa|cc-by-sa/.test(a)) return 'CC BY-SA';
    if (/cc by|cc-by/.test(a)) return 'CC-BY';
    return 'Public Domain';
  }, [card.mediaAttribution, card.leadAttribution]);

  // (docs/smartscroll-ux-ui-fixes.md #16) License names are opaque — lead with
  // one plain-language line so the license is understood at a glance.
  const licensePlain = React.useMemo(() => {
    switch (licenseBadge) {
      case 'CC BY-SA':
        return 'Free to share and adapt with credit — new works must use the same license.';
      case 'CC-BY':
        return 'Free to share and adapt, as long as the source is credited.';
      default:
        return 'Free to use for anything — no restrictions.';
    }
  }, [licenseBadge]);

  const [showLicenseDetails, setShowLicenseDetails] = useState(false);

  // (docs/smartscroll-ux-ui-fixes.md #20) User-initiated report of broken media.
  const [mediaReported, setMediaReported] = useState(false);

  // Reset state on card switch
  useEffect(() => {
    setVideoFailed(Boolean(card.youtubeVideoId && brokenYouTubeEmbeds.has(card.youtubeVideoId)));
    setUsingProxy(false);
    setImageLoaded(false);
    setImageFailed(false);
    setCurrentTime(0);
    setDuration(0);
    setShowAttributionSheet(false);
    setShowLicenseDetails(false);
    setMediaReported(false);
    setVideoStarted(false);
    setIsBuffering(true);
    setIsPlaying(false);
    setPosterOk(false);
    setHasCaptions(false);
    setCaptionsOn(false);
    setEmbedReady(false);
    setYtMuted(true);
    setRetryNonce(0);
    const proxied = getProxiedImageUrl(card.videoThumbnailUrl || card.mediaUrl);
    setCurrentPosterSrc(proxied || null);
  }, [card.id, card.videoUrl, card.youtubeVideoId, card.mediaUrl, card.videoThumbnailUrl]);

  // Preload the poster so we know whether it will render — a broken poster
  // URL must fall back to the gradient + "media unavailable" state, never a
  // silent black frame. In video mode the preload is the only failure signal
  // (no <img> mounts), so it reports the dead URL for the server failure log.
  useEffect(() => {
    if (!effectivePosterSrc) {
      setPosterOk(false);
      return;
    }
    let cancelled = false;
    const tryLoad = (src: string, isFallback: boolean) => {
      const img = new Image();
      img.onload = () => {
        if (!cancelled) setPosterOk(true);
      };
      img.onerror = () => {
        if (cancelled) return;
        if (!isFallback && rawPoster && src !== rawPoster) {
          tryLoad(rawPoster, true);
        } else {
          setPosterOk(false);
          if (videoModeRef.current && rawPoster) {
            reportMediaFailure(rawPoster, card.id);
          }
        }
      };
      img.src = src;
    };
    tryLoad(effectivePosterSrc, false);
    return () => {
      cancelled = true;
    };
  }, [effectivePosterSrc, rawPoster, card.id]);

  useEffect(() => {
    if (!effectivePosterSrc) return;
    const el = imgRef.current;
    if (el?.complete && el.naturalWidth > 0) {
      setImageLoaded(true);
      return;
    }
    const t = setTimeout(() => setImageLoaded(true), 10000);
    return () => clearTimeout(t);
  }, [effectivePosterSrc]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !hasDirectVideo) return;

    if (isActive) {
      video.muted = isMuted;
      const playPromise = video.play();
      if (playPromise !== undefined) {
        playPromise.catch(() => {
          video.muted = true;
          setIsMuted(true);
          video.play().catch(() => {});
        });
      }
    } else {
      video.pause();
    }

    const forcePause = () => {
      if (!isActive) video.pause();
    };
    video.addEventListener('play', forcePause);
    return () => video.removeEventListener('play', forcePause);
  }, [isActive, hasDirectVideo, currentVideoSrc, isMuted]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !hasDirectVideo) return;

    const onTimeUpdate = () => setCurrentTime(video.currentTime);
    const onDurationChange = () => setDuration(video.duration || 0);
    const onLoadedMetadata = () => {
      setDuration(video.duration || 0);
      setCurrentTime(video.currentTime || 0);
      setHasCaptions(video.textTracks.length > 0);
    };
    const onLoadedData = () => {
      setVideoStarted(true);
      setIsBuffering(false);
    };
    const onWaiting = () => setIsBuffering(true);
    const onPlaying = () => {
      setIsBuffering(false);
      setVideoStarted(true);
    };
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);

    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('durationchange', onDurationChange);
    video.addEventListener('loadedmetadata', onLoadedMetadata);
    video.addEventListener('loadeddata', onLoadedData);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);

    return () => {
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('durationchange', onDurationChange);
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('loadeddata', onLoadedData);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
    };
  }, [hasDirectVideo, currentVideoSrc]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  // YouTube: reveal the iframe only once the player reports ready (or after a
  // fallback timeout) so the poster covers the pre-load black frame.
  useEffect(() => {
    if (!hasYouTubeVideo) return;
    const onMessage = (e: MessageEvent) => {
      if (typeof e.data === 'string' && e.data.includes('"onReady"')) {
        setEmbedReady(true);
      }
    };
    window.addEventListener('message', onMessage);
    const t = setTimeout(() => setEmbedReady(true), 8000);
    return () => {
      window.removeEventListener('message', onMessage);
      clearTimeout(t);
    };
  }, [hasYouTubeVideo, card.youtubeVideoId]);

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

  // Retry after a failure (docs/smartscroll-ux-ui-fixes.md #6): clear the
  // failed state and cache-bust the URL so the request is genuinely re-made.
  const handleRetryMedia = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      setImageFailed(false);
      setImageLoaded(false);
      setPosterOk(false);
      setRetryNonce((n) => n + 1);
    },
    []
  );

  // Report broken media (docs/smartscroll-ux-ui-fixes.md #20): the user confirms
  // what the auto-detection can't — the asset is wrong or broken. Reports the
  // canonical source URL so the server marks it known-dead (never re-issued)
  // and re-resolves the card's media from the pool.
  const handleReportMedia = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (mediaReported) return;
      reportMediaFailure(rawPoster || effectivePosterSrc, card.id);
      setMediaReported(true);
    },
    [mediaReported, rawPoster, effectivePosterSrc, card.id]
  );

  const handleToggleMute = useCallback(
    (e?: React.MouseEvent) => {
      e?.stopPropagation();
      const video = videoRef.current;
      if (!video) return;
      const next = !video.muted;
      video.muted = next;
      setIsMuted(next);
    },
    []
  );

  // Single tap on the frame toggles playback (docs #4: "playable with one tap")
  const handleFrameTap = useCallback(() => {
    const video = videoRef.current;
    if (!video || !hasDirectVideo || !videoStarted) return;
    if (video.paused) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, [hasDirectVideo, videoStarted]);

  const handleCaptionsToggle = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      const video = videoRef.current;
      if (!video || !hasCaptions || !video.textTracks?.length) return;
      const next = !captionsOn;
      video.textTracks[0].mode = next ? 'showing' : 'hidden';
      setCaptionsOn(next);
    },
    [hasCaptions, captionsOn]
  );

  const handleYtUnmute = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    iframeRef.current?.contentWindow?.postMessage(
      JSON.stringify({ event: 'command', func: 'unMute', args: [] }),
      '*'
    );
    setYtMuted(false);
  }, []);

  const handleScrubberClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.stopPropagation();
      const video = videoRef.current;
      const track = scrubberTrackRef.current;
      if (!video || !track || !duration) return;

      const rect = track.getBoundingClientRect();
      const clickX = Math.max(0, Math.min(e.clientX - rect.left, rect.width));
      const ratio = clickX / rect.width;
      const targetTime = ratio * duration;
      video.currentTime = targetTime;
      setCurrentTime(targetTime);
    },
    [duration]
  );

  const handleFullscreenToggle = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    const container = containerRef.current || videoRef.current;
    if (!container) return;

    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    } else {
      if (container.requestFullscreen) {
        container.requestFullscreen().catch(() => {});
      } else if ((container as any).webkitRequestFullscreen) {
        (container as any).webkitRequestFullscreen();
      } else if ((videoRef.current as any)?.webkitEnterFullscreen) {
        (videoRef.current as any).webkitEnterFullscreen();
      }
    }
  }, []);

  const progressPercent = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;
  const attributionText = card.mediaAttribution || card.leadAttribution || card.mediaSource || 'Public Domain Archive';

  // Shared "Licensing Details" sheet trigger (info button + dropdown)
  const attributionSheet = (
    <div className="absolute top-2.5 right-2.5 z-40">
      <button
        onClick={(e) => {
          e.stopPropagation();
          setShowAttributionSheet((prev) => !prev);
        }}
        className="w-7 h-7 rounded-full bg-black/60 hover:bg-black/85 backdrop-blur-md border border-white/20 text-white/90 hover:text-white flex items-center justify-center transition-all cursor-pointer shadow-md active:scale-90"
        title="Image licensing & attribution details"
        aria-label="Licensing details"
      >
        {showAttributionSheet ? <X className="w-3.5 h-3.5" /> : <Info className="w-3.5 h-3.5" />}
      </button>

      {showAttributionSheet && (
        <div
          className="absolute right-0 top-9 w-64 max-w-[85vw] p-3 rounded-xl bg-neutral-950/95 backdrop-blur-lg border border-neutral-700/80 text-white shadow-2xl z-50 text-left animate-in fade-in zoom-in-95 duration-150"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between mb-1.5 pb-1 border-b border-neutral-800">
            <span className="text-[10px] font-mono uppercase tracking-widest text-neutral-400">
              Licensing Details
            </span>
            <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-white/10 text-emerald-400 font-medium">
              {licenseBadge}
            </span>
          </div>
          {/* Plain-language license first (docs/smartscroll-ux-ui-fixes.md #16) */}
          <p className="text-[12px] font-sans text-neutral-200 leading-snug mb-2">
            {licensePlain}
          </p>
          <button
            onClick={() => setShowLicenseDetails((prev) => !prev)}
            className="inline-flex items-center gap-1 text-[10px] font-mono uppercase tracking-wider text-neutral-400 hover:text-white transition-colors cursor-pointer"
          >
            {showLicenseDetails ? 'Hide details' : 'Details'}
            <ChevronDown className={`w-3 h-3 transition-transform ${showLicenseDetails ? 'rotate-180' : ''}`} />
          </button>
          {showLicenseDetails && (
            <>
              <p className="text-[11px] font-sans text-neutral-300 leading-snug mt-2 mb-2">
                {attributionText}
              </p>
              {card.mediaUrl && (
                <a
                  href={card.mediaUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => telemetryQueue.recordSourceClick(card.id, card.topicId)}
                  className="inline-flex items-center gap-1 text-[10px] font-mono text-sky-400 hover:text-sky-300 underline underline-offset-2"
                >
                  <span>View Archival Source</span>
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div className={`w-full h-full ${className}`}>
      {/* 1. DIRECT HTML5 VIDEO: Frame matches aspect ratio + dedicated controls bar below */}
      {hasDirectVideo && currentVideoSrc ? (
        <div
          ref={containerRef}
          className="relative mx-auto w-full h-full rounded-2xl overflow-hidden bg-neutral-950 border border-neutral-200/90 shadow-sm flex flex-col select-none"
        >
          {/* Frame claims all the space left after the control bar (docs/smartscroll-ux-ui-fixes.md
              #19 + user direction): the media is as large as the viewport allows, and the
              object-contain video/poster letterbox inside it instead of the frame wasting room. */}
          <div
            className="relative flex-1 min-h-0 w-full overflow-hidden flex items-center justify-center bg-black cursor-pointer"
            onClick={handleFrameTap}
            role="button"
            aria-label={isPlaying ? 'Pause video' : 'Play video'}
          >
            {/* Ambient blur layer (only when the poster is known-good) */}
            {posterOk && effectivePosterSrc && (
              <div
                className="absolute inset-0 bg-cover bg-center filter blur-2xl scale-125 opacity-30 pointer-events-none"
                style={{ backgroundImage: `url(${effectivePosterSrc})` }}
              />
            )}
            {/* Gradient fallback: the frame is never an unexplained black box */}
            {!posterOk && (
              <div className={`absolute inset-0 ${getCategoryGradient(category)} pointer-events-none`} />
            )}
            <div className="absolute inset-0 bg-neutral-950/25 pointer-events-none" />

            <video
              ref={videoRef}
              key={currentVideoSrc}
              src={currentVideoSrc}
              poster={posterOk ? effectivePosterSrc || undefined : undefined}
              playsInline
              loop
              preload="metadata"
              muted={isMuted}
              autoPlay={isActive}
              onError={handleVideoError}
              className="w-full h-full object-contain relative z-10 block pointer-events-none select-none"
            />

            {/* Poster image until the first frame renders */}
            {!videoStarted && posterOk && effectivePosterSrc && (
              <img
                src={effectivePosterSrc}
                alt=""
                aria-hidden
                className="absolute inset-0 w-full h-full object-contain z-20 pointer-events-none"
              />
            )}

            {/* Loading spinner while buffering / before the first frame */}
            {(isBuffering || !videoStarted) && (
              <div className="absolute inset-0 z-30 flex items-center justify-center pointer-events-none">
                <div className="w-8 h-8 rounded-full border-2 border-white/30 border-t-white animate-spin" aria-label="Loading video" />
              </div>
            )}

            {/* Explicit play overlay when paused */}
            {videoStarted && !isPlaying && (
              <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/30 pointer-events-none">
                <div className="w-14 h-14 rounded-full bg-black/60 backdrop-blur-md border border-white/30 flex items-center justify-center shadow-xl">
                  <Play fill="white" className="w-6 h-6 text-white ml-0.5" />
                </div>
              </div>
            )}

            {/* Visible "tap to unmute" hint while muted */}
            {videoStarted && isMuted && (
              <button
                onClick={handleToggleMute}
                className="absolute bottom-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/70 backdrop-blur-md border border-white/25 text-white text-[11px] font-medium shadow-lg active:scale-95 transition cursor-pointer"
              >
                <VolumeX className="w-3.5 h-3.5" />
                Tap to unmute
              </button>
            )}

            {attributionSheet}
          </div>

          {/* Dedicated Media Control Bar below video: Space so controls don't overlap with the video */}
          <div
            className="w-full px-3 py-2 bg-neutral-950 flex items-center justify-between gap-2 border-t border-white/10 text-white shadow-sm z-20 shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={handleFrameTap}
              className="p-1 rounded hover:bg-white/20 active:scale-95 text-white/90 hover:text-white transition cursor-pointer shrink-0"
              title={isPlaying ? 'Pause' : 'Play'}
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? (
                <Pause className="w-4 h-4 text-white" />
              ) : (
                <Play className="w-4 h-4 text-white" />
              )}
            </button>

            <button
              onClick={handleToggleMute}
              className="p-1 rounded hover:bg-white/20 active:scale-95 text-white/90 hover:text-white transition cursor-pointer shrink-0"
              title={isMuted ? 'Unmute video audio' : 'Mute video audio'}
              aria-label={isMuted ? 'Unmute' : 'Mute'}
            >
              {isMuted ? (
                <VolumeX className="w-4 h-4 text-white/80" />
              ) : (
                <Volume2 className="w-4 h-4 text-white" />
              )}
            </button>

            {hasCaptions && (
              <button
                onClick={handleCaptionsToggle}
                className={`p-1 rounded hover:bg-white/20 active:scale-95 transition cursor-pointer shrink-0 ${
                  captionsOn ? 'text-emerald-400' : 'text-white/60'
                }`}
                title={captionsOn ? 'Hide captions' : 'Show captions'}
                aria-label={captionsOn ? 'Hide captions' : 'Show captions'}
              >
                <Subtitles className="w-4 h-4" />
              </button>
            )}

            <div
              ref={scrubberTrackRef}
              onClick={handleScrubberClick}
              className="relative flex-1 h-3 flex items-center cursor-pointer group"
              title="Seek video timeline"
              role="slider"
              aria-valuenow={currentTime}
              aria-valuemin={0}
              aria-valuemax={duration || 1}
            >
              <div className="w-full h-1.5 bg-white/30 group-hover:h-2 rounded-full overflow-hidden transition-all relative">
                <div
                  className="h-full bg-white rounded-full transition-all duration-75"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>

            <span className="text-[10px] font-mono tabular-nums text-white/80 shrink-0 select-none">
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>

            <button
              onClick={handleFullscreenToggle}
              className="p-1 rounded hover:bg-white/20 active:scale-95 text-white/90 hover:text-white transition cursor-pointer shrink-0"
              title={isFullscreen ? 'Exit fullscreen' : 'Expand to native fullscreen'}
              aria-label="Fullscreen"
            >
              {isFullscreen ? (
                <Minimize2 className="w-3.5 h-3.5" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          {/* Source credit (docs #4: "the source is credited") */}
          <div className="w-full px-3 py-1 bg-neutral-950 border-t border-white/5 shrink-0">
            <p className="text-[9px] font-mono text-neutral-500 truncate text-center">
              Source: {attributionText}
            </p>
          </div>
        </div>
      ) : hasYouTubeVideo && card.youtubeVideoId ? (
        /* 2. YOUTUBE CREATIVE COMMONS EMBED - exact 16:9 aspect ratio */
        <div
          ref={containerRef}
          className="relative mx-auto w-full h-full rounded-2xl overflow-hidden bg-black border border-neutral-200/90 shadow-sm flex items-center justify-center select-none"
        >
          {/* Poster behind the iframe until the player reports ready */}
          {posterOk && effectivePosterSrc && (
            <img
              src={effectivePosterSrc}
              alt=""
              aria-hidden
              className="absolute inset-0 w-full h-full object-cover z-10 pointer-events-none"
            />
          )}
          {!posterOk && <div className={`absolute inset-0 ${getCategoryGradient(category)} z-10 pointer-events-none`} />}

          <iframe
            ref={iframeRef}
            title={card.title}
            src={`https://www.youtube-nocookie.com/embed/${card.youtubeVideoId}?autoplay=1&mute=1&loop=1&playlist=${card.youtubeVideoId}&controls=1&modestbranding=1&rel=0&playsinline=1`}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
            allowFullScreen
            className={`w-full h-full border-0 block relative z-20 transition-opacity duration-300 ${
              embedReady ? 'opacity-100' : 'opacity-0'
            }`}
            onError={() => {
              if (card.youtubeVideoId) brokenYouTubeEmbeds.add(card.youtubeVideoId);
              setVideoFailed(true);
            }}
          />

          {/* Loading spinner until the embed is ready */}
          {!embedReady && (
            <div className="absolute inset-0 z-30 flex items-center justify-center pointer-events-none">
              <div className="w-8 h-8 rounded-full border-2 border-white/30 border-t-white animate-spin" aria-label="Loading video" />
            </div>
          )}

          {/* Visible "tap to unmute" hint while the embed is muted */}
          {embedReady && ytMuted && (
            <button
              onClick={handleYtUnmute}
              className="absolute bottom-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/70 backdrop-blur-md border border-white/25 text-white text-[11px] font-medium shadow-lg active:scale-95 transition cursor-pointer"
            >
              <VolumeX className="w-3.5 h-3.5" />
              Tap to unmute
            </button>
          )}

          {attributionSheet}
        </div>
      ) : (
        /* 3. AUTO-FITTING IMAGE: Balanced height preserving space for text */
        <div
          ref={containerRef}
          className="relative mx-auto w-full h-full rounded-2xl overflow-hidden bg-neutral-900 border border-neutral-200/90 shadow-sm flex items-center justify-center select-none"
        >
          {/* Blurred ambient background layer */}
          {effectivePosterSrc && (
            <div
              className="absolute inset-0 bg-cover bg-center filter blur-2xl scale-125 opacity-35 pointer-events-none"
              style={{ backgroundImage: `url(${effectivePosterSrc})` }}
            />
          )}
          <div className="absolute inset-0 bg-neutral-950/25 pointer-events-none" />

          <div className="relative w-full h-full flex items-center justify-center overflow-hidden">
            {!imageLoaded && !imageFailed && effectivePosterSrc && (
              <div className="absolute inset-0 bg-neutral-900/60 animate-pulse flex items-center justify-center z-20">
                <span className="text-[10px] font-mono uppercase tracking-widest text-neutral-400">
                  Loading Archive Record...
                </span>
              </div>
            )}

            {!imageFailed && effectivePosterSrc ? (
              <img
                key={effectivePosterSrc}
                ref={imgRef}
                src={effectivePosterSrc}
                alt={card.title}
                loading="eager"
                decoding="async"
                onLoad={() => setImageLoaded(true)}
                onError={handlePosterError}
                className={`block w-full h-full object-contain relative z-10 transition-opacity duration-500 ${
                  imageLoaded ? 'opacity-100' : 'opacity-0'
                }`}
              />
            ) : (
              /* Media unavailable fallback (docs/smartscroll-ux-ui-fixes.md #6):
                 explained state + retry — never an unexplained blank box */
              <div className={`relative w-full h-full flex flex-col items-center justify-center text-neutral-500 z-10 select-none overflow-hidden ${getCategoryGradient(category)}`}>
                <div className="absolute -top-12 -right-12 w-48 h-48 bg-white/60 rounded-full blur-3xl pointer-events-none" />
                <div className="absolute -bottom-12 -left-12 w-48 h-48 bg-white/40 rounded-full blur-3xl pointer-events-none" />

                <div className="relative z-10 flex flex-col items-center justify-center p-6 text-center">
                  <div className="w-12 h-12 rounded-2xl bg-white/70 border border-neutral-200 flex items-center justify-center mb-3 shadow-inner">
                    <ImageIcon className="w-6 h-6 text-neutral-400 stroke-1" />
                  </div>
                  <span className="text-[10px] font-mono uppercase tracking-[0.3em] text-neutral-500">
                    Media Unavailable
                  </span>
                  <p className="mt-2 text-xs font-sans text-neutral-500">
                    Reading the text instead.
                  </p>
                  <div className="mt-4 flex items-center gap-2">
                    {rawPoster && (
                      <button
                        onClick={handleRetryMedia}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white/80 border border-neutral-200 text-xs font-mono font-medium text-neutral-700 hover:text-neutral-950 hover:border-neutral-300 transition-all cursor-pointer active:scale-95 shadow-xs"
                        title="Retry loading the media"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Retry Media
                      </button>
                    )}
                    <button
                      onClick={handleReportMedia}
                      disabled={mediaReported}
                      className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border text-xs font-mono font-medium transition-all active:scale-95 shadow-xs ${
                        mediaReported
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-700 cursor-default'
                          : 'bg-white/80 border-neutral-200 text-neutral-700 hover:text-neutral-950 hover:border-neutral-300 cursor-pointer'
                      }`}
                      title={mediaReported ? 'Reported — the source will be replaced' : 'Report this media as broken'}
                    >
                      {mediaReported ? <Check className="w-3.5 h-3.5" /> : <Flag className="w-3.5 h-3.5" />}
                      {mediaReported ? 'Reported' : 'Report'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {attributionSheet}
        </div>
      )}
    </div>
  );
};
