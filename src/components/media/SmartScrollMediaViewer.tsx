import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Volume2, VolumeX, Play, Pause, Film, Image as ImageIcon, ExternalLink } from 'lucide-react';
import { FeedCard } from '../../types';
import { getProxiedImageUrl } from '../../utils/imageProxy';

export interface SmartScrollMediaViewerProps {
  card: FeedCard;
  isActive?: boolean;
  onOpenDeepDive?: (card: FeedCard) => void;
  className?: string;
}

// Module-level session blacklist for un-embeddable or deleted YouTube videos
const brokenYouTubeEmbeds = new Set<string>();

export const SmartScrollMediaViewer: React.FC<SmartScrollMediaViewerProps> = ({
  card,
  isActive = true,
  onOpenDeepDive,
  className = '',
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [isMuted, setIsMuted] = useState(true);
  const [isPlaying, setIsPlaying] = useState(true);
  const [videoFailed, setVideoFailed] = useState(() => {
    return Boolean(card.youtubeVideoId && brokenYouTubeEmbeds.has(card.youtubeVideoId));
  });
  const [usingProxy, setUsingProxy] = useState(false);
  const [feedbackIcon, setFeedbackIcon] = useState<'muted' | 'unmuted' | 'play' | 'pause' | null>(null);
  const feedbackTimeoutRef = useRef<any>(null);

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

  // Reset state when card changes
  useEffect(() => {
    setIsMuted(true);
    setIsPlaying(true);
    setVideoFailed(Boolean(card.youtubeVideoId && brokenYouTubeEmbeds.has(card.youtubeVideoId)));
    setUsingProxy(false);
    setImageLoaded(false);
    setImageFailed(false);
    const proxied = getProxiedImageUrl(card.videoThumbnailUrl || card.mediaUrl);
    setCurrentPosterSrc(proxied || null);
  }, [card.id, card.videoUrl, card.youtubeVideoId]);

  // W4: Listen to YouTube player cross-origin postMessage events (onError 100, 101, 150)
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

        // Only react to actual player error events. onStateChange payloads carry
        // state numbers in `data` (2 = paused, 5 = cued) which must NOT be
        // mistaken for error codes.
        const isErrorEvent = payload.event === 'onError' || payload.info === 'onError';
        if (!isErrorEvent) return;

        const errorCode = Number(payload.data ?? payload.info);
        console.warn(`[SmartScrollMediaViewer] YouTube player error code ${errorCode} for "${card.youtubeVideoId}". Fallback to thumbnail.`);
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

  // Handle active scroll playback
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !hasDirectVideo) return;

    if (isActive) {
      if (isPlaying) {
        const playPromise = video.play();
        if (playPromise !== undefined) {
          playPromise.catch(() => {
            // Browser autoplay policy might require mute
            video.muted = true;
            setIsMuted(true);
            video.play().catch(() => {});
          });
        }
      }
    } else {
      video.pause();
    }
  }, [isActive, isPlaying, hasDirectVideo, currentVideoSrc]);

  // Show temporary center feedback toast
  const triggerFeedback = useCallback((type: 'muted' | 'unmuted' | 'play' | 'pause') => {
    setFeedbackIcon(type);
    clearTimeout(feedbackTimeoutRef.current);
    feedbackTimeoutRef.current = setTimeout(() => {
      setFeedbackIcon(null);
    }, 900);
  }, []);

  // Handle tap to toggle mute and playback
  const handleContainerTap = (e: React.MouseEvent) => {
    // If clicking a sub-control button, ignore
    if ((e.target as HTMLElement).closest('button')) {
      return;
    }

    if (hasDirectVideo && videoRef.current) {
      const video = videoRef.current;
      // If currently paused, play
      if (video.paused) {
        video.play().then(() => {
          setIsPlaying(true);
          triggerFeedback('play');
        }).catch(() => {});
        return;
      }

      // If muted, unmute (first tap priority: sound toggle)
      if (isMuted) {
        video.muted = false;
        setIsMuted(false);
        triggerFeedback('unmuted');
      } else {
        // If already unmuted, toggle pause or mute
        video.muted = true;
        setIsMuted(true);
        triggerFeedback('muted');
      }
    } else if (!hasDirectVideo && onOpenDeepDive) {
      onOpenDeepDive(card);
    }
  };

  const handlePlayPauseToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!videoRef.current) return;
    if (videoRef.current.paused) {
      videoRef.current.play().then(() => {
        setIsPlaying(true);
        triggerFeedback('play');
      }).catch(() => {});
    } else {
      videoRef.current.pause();
      setIsPlaying(false);
      triggerFeedback('pause');
    }
  };

  const handleMuteToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!videoRef.current) return;
    const nextMuted = !isMuted;
    videoRef.current.muted = nextMuted;
    setIsMuted(nextMuted);
    triggerFeedback(nextMuted ? 'muted' : 'unmuted');
  };

  const handleVideoError = () => {
    console.warn(`[SmartScrollMediaViewer] Video load error for "${card.title}".`);
    // Attempt proxy once if direct URL had CORS or range issues
    if (!usingProxy && card.videoUrl) {
      console.log(`[SmartScrollMediaViewer] Attempting /api/proxy-video fallback for "${card.title}"...`);
      setUsingProxy(true);
    } else {
      // Proxy also failed, fallback to authentic Wikipedia image poster
      setVideoFailed(true);
    }
  };

  const handlePosterError = () => {
    if (rawPoster && currentPosterSrc !== rawPoster) {
      setCurrentPosterSrc(rawPoster);
    } else {
      setImageFailed(true);
    }
  };

  return (
    <div
      onClick={handleContainerTap}
      className={`relative w-full rounded-2xl overflow-hidden border border-neutral-200/80 bg-neutral-900 shadow-xs aspect-[16/10] max-h-[36dvh] select-none cursor-pointer group ${className}`}
    >
      {/* 1. DIRECT HTML5 VIDEO (Tier 1 Wikimedia & Tier 2 NASA) */}
      {hasDirectVideo && currentVideoSrc && (
        <div className="relative w-full h-full bg-black">
          <video
            ref={videoRef}
            key={currentVideoSrc}
            src={currentVideoSrc}
            poster={currentPosterSrc || undefined}
            playsInline
            loop
            muted={isMuted}
            autoPlay={isActive}
            onError={handleVideoError}
            className="w-full h-full object-cover"
          />

          {/* Quick HUD controls overlay */}
          <div className="absolute top-2.5 right-2.5 z-20 flex items-center gap-1.5 opacity-90 group-hover:opacity-100 transition-opacity">
            <button
              onClick={handleMuteToggle}
              className="p-1.5 rounded-full bg-black/60 hover:bg-black/80 backdrop-blur-md text-white border border-white/10 transition-colors shadow-sm"
              title={isMuted ? 'Unmute (Tap to unmute)' : 'Mute'}
              aria-label={isMuted ? 'Unmute' : 'Mute'}
            >
              {isMuted ? <VolumeX className="w-3.5 h-3.5 text-neutral-300" /> : <Volume2 className="w-3.5 h-3.5 text-amber-400" />}
            </button>
            <button
              onClick={handlePlayPauseToggle}
              className="p-1.5 rounded-full bg-black/60 hover:bg-black/80 backdrop-blur-md text-white border border-white/10 transition-colors shadow-sm"
              title={isPlaying ? 'Pause' : 'Play'}
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? <Pause className="w-3.5 h-3.5 text-neutral-300" /> : <Play className="w-3.5 h-3.5 text-white fill-white" />}
            </button>
          </div>

          {/* Video media tier badge */}
          <div className="absolute top-2.5 left-2.5 z-20">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-black/60 backdrop-blur-md border border-white/10 text-[9px] font-mono tracking-wider uppercase text-neutral-200">
              <Film className="w-2.5 h-2.5 text-amber-400" />
              <span>{card.mediaTier === 1 ? 'Commons Video' : 'NASA Footage'}</span>
            </span>
          </div>
        </div>
      )}

      {/* 2. YOUTUBE CREATIVE COMMONS EMBED (Tier 3 Fallback with YouTube API) */}
      {hasYouTubeVideo && card.youtubeVideoId && (
        <div className="relative w-full h-full bg-black">
          <iframe
            title={card.title}
            src={`https://www.youtube-nocookie.com/embed/${card.youtubeVideoId}?autoplay=1&mute=1&loop=1&playlist=${card.youtubeVideoId}&controls=0&modestbranding=1&rel=0&playsinline=1&enablejsapi=1`}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="w-full h-full pointer-events-none border-0"
            onError={() => {
              if (card.youtubeVideoId) brokenYouTubeEmbeds.add(card.youtubeVideoId);
              setVideoFailed(true);
            }}
          />

          {/* YouTube Tier 3 Tag */}
          <div className="absolute top-2.5 left-2.5 z-20">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-black/70 backdrop-blur-md border border-white/10 text-[9px] font-mono tracking-wider uppercase text-neutral-200">
              <Film className="w-2.5 h-2.5 text-red-400" />
              <span>YouTube CC Explainer</span>
            </span>
          </div>

          {/* Floating link to original YouTube video */}
          <a
            href={`https://www.youtube.com/watch?v=${card.youtubeVideoId}`}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="absolute top-2.5 right-2.5 z-20 p-1.5 rounded-full bg-black/60 hover:bg-black/80 backdrop-blur-md text-white border border-white/10 transition-colors shadow-sm"
            title="Open video on YouTube"
          >
            <ExternalLink className="w-3.5 h-3.5 text-neutral-300" />
          </a>
        </div>
      )}

      {/* 3. AUTHENTIC HIGH-RES IMAGE (Tier 4 or Video Fallback) */}
      {(!isVideoMode || videoFailed) && (
        <div className="relative w-full h-full bg-neutral-100">
          {!imageLoaded && !imageFailed && currentPosterSrc && (
            <div className="absolute inset-0 bg-neutral-200/60 animate-pulse flex items-center justify-center">
              <span className="text-[10px] font-mono uppercase tracking-widest text-neutral-400">Loading Archive Record...</span>
            </div>
          )}

          {!imageFailed && currentPosterSrc ? (
            <img
              key={currentPosterSrc}
              src={currentPosterSrc}
              alt={card.title}
              loading="eager"
              decoding="async"
              onLoad={() => setImageLoaded(true)}
              onError={handlePosterError}
              className={`w-full h-full object-cover transition-all duration-700 hover:scale-105 ${
                imageLoaded ? 'opacity-100' : 'opacity-0'
              }`}
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center bg-stone-100 text-stone-400 p-6 text-center">
              <ImageIcon className="w-8 h-8 mb-2 stroke-1 text-stone-300" />
              <span className="text-xs font-mono uppercase tracking-wider">{card.title}</span>
            </div>
          )}

          {/* Image Archival Badge */}
          <div className="absolute top-2.5 left-2.5 z-20">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-black/50 backdrop-blur-md border border-white/10 text-[9px] font-mono tracking-wider uppercase text-neutral-200">
              <ImageIcon className="w-2.5 h-2.5 text-sky-400" />
              <span>Public Domain Archive</span>
            </span>
          </div>
        </div>
      )}

      {/* Center Transient Feedback HUD Icon (Toast on tap) */}
      {feedbackIcon && (
        <div className="absolute inset-0 flex items-center justify-center z-30 pointer-events-none">
          <div className="p-3.5 rounded-full bg-black/75 backdrop-blur-md text-white border border-white/20 animate-fade-in shadow-xl">
            {feedbackIcon === 'unmuted' && <Volume2 className="w-7 h-7 text-amber-400" />}
            {feedbackIcon === 'muted' && <VolumeX className="w-7 h-7 text-neutral-300" />}
            {feedbackIcon === 'play' && <Play className="w-7 h-7 text-white fill-white" />}
            {feedbackIcon === 'pause' && <Pause className="w-7 h-7 text-white fill-white" />}
          </div>
        </div>
      )}

      {/* Bottom Archival Metadata & Attribution Bar */}
      {(card.mediaAttribution || card.leadAttribution || card.mediaSource) && (
        <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent p-3 pt-6 text-[10px] text-white/90 font-mono tracking-tight flex items-center justify-between z-10">
          <span className="truncate max-w-[78%]">
            {card.mediaAttribution || card.leadAttribution || card.mediaSource}
          </span>
          <span className="shrink-0 text-white/60">
            {/public domain|cc0/i.test(card.leadAttribution || '') ? 'Public Domain' : 'CC-BY'}
          </span>
        </div>
      )}
    </div>
  );
};
