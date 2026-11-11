import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Film, Image as ImageIcon, Volume2, VolumeX, Maximize2, Minimize2, Sparkles, Info, X, ExternalLink } from 'lucide-react';
import { FeedCard } from '../../types';
import { getProxiedImageUrl } from '../../utils/imageProxy';
import { getCategoryGradient } from '../../utils/categoryGradients';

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

  // Single Info / Attribution Sheet State (Requirement 2)
  const [showAttributionSheet, setShowAttributionSheet] = useState(false);

  // Image loading / fallback state
  const [imageLoaded, setImageLoaded] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const rawPoster = card.videoThumbnailUrl || card.mediaUrl;
  const [currentPosterSrc, setCurrentPosterSrc] = useState(() => {
    const proxied = getProxiedImageUrl(rawPoster);
    return proxied || null;
  });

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

  const [videoAspectRatio, setVideoAspectRatio] = useState<number | null>(null);

  // License badge
  const licenseBadge = React.useMemo(() => {
    const a = (card.mediaAttribution || card.leadAttribution || '').toLowerCase();
    if (/public domain|cc0/.test(a)) return 'Public Domain';
    if (/cc by-sa|cc-by-sa/.test(a)) return 'CC BY-SA';
    if (/cc by|cc-by/.test(a)) return 'CC-BY';
    return 'Public Domain';
  }, [card.mediaAttribution, card.leadAttribution]);

  // Reset state on card switch
  useEffect(() => {
    setVideoFailed(Boolean(card.youtubeVideoId && brokenYouTubeEmbeds.has(card.youtubeVideoId)));
    setUsingProxy(false);
    setImageLoaded(false);
    setImageFailed(false);
    setCurrentTime(0);
    setDuration(0);
    setVideoAspectRatio(null);
    setShowAttributionSheet(false);
    const proxied = getProxiedImageUrl(card.videoThumbnailUrl || card.mediaUrl);
    setCurrentPosterSrc(proxied || null);
  }, [card.id, card.videoUrl, card.youtubeVideoId, card.mediaUrl, card.videoThumbnailUrl]);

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
      if (video.videoWidth && video.videoHeight) {
        setVideoAspectRatio(video.videoWidth / video.videoHeight);
      }
    };

    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('durationchange', onDurationChange);
    video.addEventListener('loadedmetadata', onLoadedMetadata);

    return () => {
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('durationchange', onDurationChange);
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
    };
  }, [hasDirectVideo, currentVideoSrc]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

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

  const handleToggleMute = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    const video = videoRef.current;
    if (!video) return;
    const next = !video.muted;
    video.muted = next;
    setIsMuted(next);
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

  return (
    <div className={`w-full ${className}`}>
      {/* 1. DIRECT HTML5 VIDEO: Frame matches aspect ratio + dedicated controls bar below */}
      {hasDirectVideo && currentVideoSrc ? (
        <div
          ref={containerRef}
          className="relative mx-auto w-full rounded-2xl overflow-hidden bg-neutral-950 border border-neutral-200/90 shadow-sm flex flex-col select-none"
        >
          {/* Frame strictly matches the video's aspect ratio - eliminates blank space above and below */}
          <div
            className="relative w-full overflow-hidden flex items-center justify-center bg-black"
            style={{
              aspectRatio: videoAspectRatio ? `${videoAspectRatio}` : '16 / 9',
              maxHeight: '40vh',
            }}
          >
            {/* Ambient blur layer */}
            {currentPosterSrc && (
              <div
                className="absolute inset-0 bg-cover bg-center filter blur-2xl scale-125 opacity-30 pointer-events-none"
                style={{ backgroundImage: `url(${currentPosterSrc})` }}
              />
            )}
            <video
              ref={videoRef}
              key={currentVideoSrc}
              src={currentVideoSrc}
              poster={currentPosterSrc || undefined}
              playsInline
              loop
              preload="metadata"
              muted={isMuted}
              autoPlay={isActive}
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                if (v.videoWidth && v.videoHeight) {
                  setVideoAspectRatio(v.videoWidth / v.videoHeight);
                }
              }}
              onError={handleVideoError}
              className="w-full h-full object-contain relative z-10 block pointer-events-none select-none"
            />

            {/* Info / Attribution Sheet Trigger */}
            <div className="absolute top-2.5 right-2.5 z-30">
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
                  className="absolute right-0 top-9 w-64 max-w-[85vw] p-3 rounded-xl bg-neutral-950/95 backdrop-blur-lg border border-neutral-700/80 text-white shadow-2xl z-40 text-left animate-in fade-in zoom-in-95 duration-150"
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
                  <p className="text-[11px] font-sans text-neutral-300 leading-snug mb-2">
                    {attributionText}
                  </p>
                  {card.mediaUrl && (
                    <a
                      href={card.mediaUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[10px] font-mono text-sky-400 hover:text-sky-300 underline underline-offset-2"
                    >
                      <span>View Archival Source</span>
                      <ExternalLink className="w-2.5 h-2.5" />
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Dedicated Media Control Bar below video: Space so controls don't overlap with the video */}
          <div
            className="w-full px-3 py-2 bg-neutral-950 flex items-center justify-between gap-2.5 border-t border-white/10 text-white shadow-sm z-20 shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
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
        </div>
      ) : hasYouTubeVideo && card.youtubeVideoId ? (
        /* 2. YOUTUBE CREATIVE COMMONS EMBED - exact 16:9 aspect ratio */
        <div
          ref={containerRef}
          className="relative mx-auto w-full aspect-video max-h-[40vh] rounded-2xl overflow-hidden bg-black border border-neutral-200/90 shadow-sm flex items-center justify-center select-none"
        >
          <iframe
            ref={iframeRef}
            title={card.title}
            src={`https://www.youtube-nocookie.com/embed/${card.youtubeVideoId}?autoplay=1&mute=1&loop=1&playlist=${card.youtubeVideoId}&controls=1&modestbranding=1&rel=0&playsinline=1`}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
            allowFullScreen
            className="w-full h-full border-0 block relative z-10"
            onError={() => {
              if (card.youtubeVideoId) brokenYouTubeEmbeds.add(card.youtubeVideoId);
              setVideoFailed(true);
            }}
          />

          <div className="absolute top-2.5 right-2.5 z-30">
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
                className="absolute right-0 top-9 w-64 max-w-[85vw] p-3 rounded-xl bg-neutral-950/95 backdrop-blur-lg border border-neutral-700/80 text-white shadow-2xl z-40 text-left animate-in fade-in zoom-in-95 duration-150"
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
                <p className="text-[11px] font-sans text-neutral-300 leading-snug mb-2">
                  {attributionText}
                </p>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* 3. AUTO-FITTING IMAGE: Balanced height preserving space for text */
        <div
          ref={containerRef}
          className="relative mx-auto w-full h-[28vh] sm:h-[32vh] max-h-[35vh] rounded-2xl overflow-hidden bg-neutral-900 border border-neutral-200/90 shadow-sm flex items-center justify-center select-none"
        >
          {/* Blurred ambient background layer */}
          {currentPosterSrc && (
            <div
              className="absolute inset-0 bg-cover bg-center filter blur-2xl scale-125 opacity-35 pointer-events-none"
              style={{ backgroundImage: `url(${currentPosterSrc})` }}
            />
          )}
          <div className="absolute inset-0 bg-neutral-950/25 pointer-events-none" />

          <div className="relative w-full h-full flex items-center justify-center overflow-hidden">
            {!imageLoaded && !imageFailed && currentPosterSrc && (
              <div className="absolute inset-0 bg-neutral-900/60 animate-pulse flex items-center justify-center z-20">
                <span className="text-[10px] font-mono uppercase tracking-widest text-neutral-400">
                  Loading Archive Record...
                </span>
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
                className={`block w-full h-full object-contain relative z-10 transition-opacity duration-500 ${
                  imageLoaded ? 'opacity-100' : 'opacity-0'
                }`}
              />
            ) : (
              <div className={`relative w-full h-full flex flex-col items-center justify-center text-neutral-500 z-10 select-none overflow-hidden ${getCategoryGradient(category)}`}>
                <div className="absolute -top-12 -right-12 w-48 h-48 bg-white/60 rounded-full blur-3xl pointer-events-none" />
                <div className="absolute -bottom-12 -left-12 w-48 h-48 bg-white/40 rounded-full blur-3xl pointer-events-none" />

                <div className="relative z-10 flex flex-col items-center justify-center p-6 text-center">
                  <div className="w-12 h-12 rounded-2xl bg-white/70 border border-neutral-200 flex items-center justify-center mb-3 shadow-inner">
                    <ImageIcon className="w-6 h-6 text-neutral-400 stroke-1" />
                  </div>
                  <span className="text-[10px] font-mono uppercase tracking-[0.3em] text-neutral-500">
                    Archival Record
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Info Sheet Button */}
          <div className="absolute top-2.5 right-2.5 z-30">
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
                className="absolute right-0 top-9 w-64 max-w-[85vw] p-3 rounded-xl bg-neutral-950/95 backdrop-blur-lg border border-neutral-700/80 text-white shadow-2xl z-40 text-left animate-in fade-in zoom-in-95 duration-150"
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
                <p className="text-[11px] font-sans text-neutral-300 leading-snug mb-2">
                  {attributionText}
                </p>
                {card.mediaUrl && (
                  <a
                    href={card.mediaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[10px] font-mono text-sky-400 hover:text-sky-300 underline underline-offset-2"
                  >
                    <span>View Archival Source</span>
                    <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
