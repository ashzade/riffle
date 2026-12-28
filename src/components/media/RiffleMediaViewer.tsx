import React, { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Flag, Image as ImageIcon, Volume2, VolumeX, Maximize2, Minimize2, Info, X, ExternalLink, Play, Pause, Subtitles, RefreshCw, ZoomIn, ZoomOut, RotateCcw } from 'lucide-react';
import { FeedCard } from '../../types';
import { getProxiedImageUrl } from '../../utils/imageProxy';
import { buildYouTubeEmbedUrl } from '../../utils/youtubeEmbed';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { getCategoryGradient } from '../../utils/categoryGradients';
import { telemetryQueue } from '../../services/telemetryService';
import { sendMediaSignal } from '../../services/mediaSignal';
import {
  canonicalMediaId,
  suppressMedia,
  reportMediaToServer,
  fetchReplacementMedia,
  isReplacementUsable,
  ReplacementMedia,
} from '../../services/mediaSuppression';
import {
  extractCardMediaKeys,
  extractMediaKeys,
  extractYouTubeVideoId,
  isImageUrl,
  isVideoFileUrl,
  unwrapProxyUrl,
} from '../../utils/mediaIdentity';
import { isLowResolutionImage, resolveMediaFitPolicy } from '../../utils/mediaFit';
import { isClientVideosEnabled } from '../../utils/mediaSlots';

export interface RiffleMediaViewerProps {
  card: FeedCard;
  isActive?: boolean;
  className?: string;
  onMediaFailed?: () => void;
  /** Topic category — selects the light abstract fallback gradient (§3.2) */
  category?: string;
  /** Topic id + sourceUrl fallbacks for admin reporting when omitted on card */
  topicId?: string;
  sourceUrl?: string;
  /**
   * Fired after the user taps REPORT in the info sheet (specs/tech-architecture/media-video-policy.md).
   * Suppression + the server report have already executed; the parent uses
   * this to advance the deck off the reported card.
   */
  onMediaReported?: () => void;
  /**
   * Fired when the server cascade resolves a replacement asset for a
   * reported card, so the parent can patch the deck (the reported card
   * should not stay blank).
   */
  onMediaReplaced?: (media: ReplacementMedia) => void;
  wideLayout?: boolean;
  /**
   * Topic lead image shown as the poster when the card's own asset carries no
   * frame (video-only assets). Keeps the first second editorial instead of a
   * dark plate; attribution follows the displayed asset.
   */
  topicLeadImage?: string;
  topicLeadAttribution?: string;
  /** Optional badge rendered at the top-left of the media frame (e.g. topic category) */
  topLeftBadge?: React.ReactNode;
}

// Module-level session blacklist for un-embeddable or deleted YouTube videos
const brokenYouTubeEmbeds = new Set<string>();

/** Badge name for an attribution string that asserts no licence the app can verify. */
const UNKNOWN_LICENSE = 'Unknown';
/** Named so the only unconditional Public-Domain return — the unseen-licence
 *  fallthrough this story removes — cannot come back uninvited (e03s02 verify gate). */
const PUBLIC_DOMAIN_LICENSE = 'Public Domain';

/*
 * story: e03s03 — one disclosure for both report affordances.
 *
 * A tap posts /api/report, which writes the permanent global reported-media blocklist and
 * strips the asset from the live pool for every reader (server.ts:832 →
 * stripReportedMediaFromPool; tests/mediaReporting.test.ts:146 proves the reach). The copy the
 * reader acts on used to say otherwise: the sheet promised a device-local hide, the
 * "Media Unavailable" panel promised a replacement instead, and one of the two called the
 * asset defective — a reason the reader never gave, which specs/tech-architecture/media-video-policy.md §2
 * lists as an explicit non-goal. Both buttons now read these strings; there is still exactly one
 * tap (§4.2), so the visible label stays one word.
 */
export const reportActionLabel = 'Report this media';
export const reportDisclosure =
  `${reportActionLabel} — it is hidden for every reader while we look for a replacement`;
export const reportConfirmation =
  'Reported — hidden for every reader while we look for a replacement';

/** Container mime types we can ask the element about (see `codecUnsupported`). */
const VIDEO_MIME: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm; codecs="vp8, vp9"',
  ogv: 'video/ogg; codecs="theora"',
  mov: 'video/quicktime',
};

/**
 * True when this browser cannot decode the container the clip asks for — the
 * classic case being Safari and a Wikimedia `.webm`. That is a capability gap,
 * not dead media: the file is fine for other browsers, so it must not be
 * reported to `/api/media/failure` (which suppresses the asset globally) and
 * re-fetching it through `/api/proxy-video` cannot help either, since the proxy
 * streams bytes rather than transcoding.
 */
function codecUnsupported(el: HTMLVideoElement | null, url?: string): boolean {
  if (!el || !url) return false;
  const path = unwrapProxyUrl(url).split(/[?#]/)[0].toLowerCase();
  const mime = VIDEO_MIME[path.slice(path.lastIndexOf('.') + 1)];
  if (!mime) return false;
  try {
    return el.canPlayType(mime) === '';
  } catch {
    return false;
  }
}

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

export const RiffleMediaViewer: React.FC<RiffleMediaViewerProps> = ({
  card,
  isActive = true,
  className = '',
  onMediaFailed,
  category,
  topicId,
  sourceUrl,
  onMediaReported,
  onMediaReplaced,
  wideLayout = false,
  topicLeadImage,
  topicLeadAttribution,
  topLeftBadge,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const scrubberTrackRef = useRef<HTMLDivElement>(null);

  // Media-engagement signal tracking (specs/tech-architecture/media-video-policy.md Phase 8).
  // media_view is fired once, on unmount, carrying the measured dwell (so a
  // view counts as exactly one impression); media_complete fires on video end.
  const viewStartRef = useRef<number | null>(null);
  const hasViewedRef = useRef(false);
  const hasCompletedRef = useRef(false);
  const flushedViewRef = useRef(false);
  const cardRef = useRef(card);
  cardRef.current = card;

  const buildSignalBase = useCallback(() => {
    const c = cardRef.current;
    return {
      assetKey: c.videoUrl || c.mediaUrl || c.videoThumbnailUrl || c.youtubeVideoId || '',
      source: c.mediaSource,
      tier: c.mediaTier,
      kind: (c.mediaType === 'video' ? 'video' : 'image') as 'video' | 'image',
      cardId: c.id,
      title: c.title,
    };
  }, []);

  /** Record that the media became visible (start of the dwell window). */
  const markViewed = useCallback(() => {
    if (hasViewedRef.current) return;
    hasViewedRef.current = true;
    viewStartRef.current = Date.now();
  }, []);

  // Fire the single media_view signal on unmount, carrying the measured dwell.
  useEffect(() => {
    return () => {
      if (!hasViewedRef.current || flushedViewRef.current) return;
      flushedViewRef.current = true;
      const dwellMs = viewStartRef.current ? Date.now() - viewStartRef.current : 0;
      sendMediaSignal({ ...buildSignalBase(), type: 'media_view', dwellMs });
    };
  }, [buildSignalBase]);

  const fireCompleteSignal = useCallback(() => {
    if (hasCompletedRef.current) return;
    hasCompletedRef.current = true;
    const dwellMs = viewStartRef.current ? Date.now() - viewStartRef.current : 0;
    sendMediaSignal({ ...buildSignalBase(), type: 'media_complete', dwellMs, completed: true });
  }, [buildSignalBase]);

  const [videoFailed, setVideoFailed] = useState(() => {
    return Boolean(card.youtubeVideoId && brokenYouTubeEmbeds.has(card.youtubeVideoId));
  });
  const [usingProxy, setUsingProxy] = useState(false);

  // Custom Video Player State
  const [isMuted, setIsMuted] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Playback lifecycle (specs/tech-architecture/media-video-policy.md #4): the frame must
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

  // Full-screen uncropped image modal & zoom/pan state
  const [isImageModalOpen, setIsImageModalOpen] = useState(false);
  const [modalZoom, setModalZoom] = useState(1);
  const [modalPan, setModalPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isModalDragging, setIsModalDragging] = useState(false);
  const imageModalRef = useRef<HTMLDivElement>(null);
  const modalViewportRef = useRef<HTMLDivElement>(null);
  const modalDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const imagePointerDownRef = useRef<{ x: number; y: number } | null>(null);

  // Intrinsic & container dimensions for the locked aspect/fit rule
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(() =>
    card.mediaWidth && card.mediaHeight ? { w: card.mediaWidth, h: card.mediaHeight } : null,
  );
  const [containerSize, setContainerSize] = useState<{ w: number; h: number } | null>(null);
  const lowResAttemptedRef = useRef<Set<string>>(new Set());
  const rawPosterRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Image loading / fallback state
  const [imageLoaded, setImageLoaded] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  // Retry nonce (specs/tech-architecture/media-video-policy.md #6): bumped by the Retry
  // button to cache-bust the poster URL after a failure.
  const [retryNonce, setRetryNonce] = useState(0);
  // A "video" slot can legitimately arrive holding a STILL: YouTube assets are
  // indexed by their thumbnail (`i.ytimg.com/vi/<id>/hqdefault.jpg`) and an
  // archived deck keeps one media column per slide, so a `mediaType:'video'`
  // card can reach the viewer with a JPEG in `videoUrl` and no poster. Mounting
  // `<video src="…jpg">` fails twice (raw, then proxy) and leaves nothing to
  // paint — that is the "Media unavailable" dead end on a topic's first card.
  // Treat a non-playable URL as the still it is, and recover the YouTube id the
  // poster implies so the clip is still playable.
  const declaredVideoUrl = card.videoUrl ? unwrapProxyUrl(card.videoUrl) : '';
  const stillEmbedId =
    declaredVideoUrl && !isVideoFileUrl(declaredVideoUrl)
      ? extractYouTubeVideoId(declaredVideoUrl)
      : null;
  const videoIsStill = Boolean(
    declaredVideoUrl && !isVideoFileUrl(declaredVideoUrl) && (isImageUrl(declaredVideoUrl) || stillEmbedId)
  );
  const videosEnabled = isClientVideosEnabled();
  const youtubeVideoId = card.youtubeVideoId || stillEmbedId || undefined;
  // A clip URL can never render as an `<img>`, so it is never a poster.
  const posterSlot = (u?: string) => (u && !isVideoFileUrl(u) ? u : undefined);
  const ytFallbackPoster =
    !videosEnabled && youtubeVideoId
      ? `https://i.ytimg.com/vi/${youtubeVideoId}/hqdefault.jpg`
      : undefined;
  const cardPoster =
    posterSlot(card.videoThumbnailUrl) ||
    posterSlot(card.mediaUrl) ||
    (videoIsStill ? declaredVideoUrl : undefined) ||
    ytFallbackPoster;
  // No frame of its own — borrow the topic's lead image so the video moment
  // opens on editorial imagery, not a void, while the clip buffers.
  const rawPoster = cardPoster || posterSlot(topicLeadImage);
  const usingLeadPoster = !cardPoster && Boolean(rawPoster);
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

  // Locked aspect/fit rule: cover for moderate editorial photos; contain (+ light
  // archival plate) for dense maps, diagrams, charts, schematics, SVGs, and
  // extreme aspect ratios whose edges or labels must not clip.
  const fitPolicy = React.useMemo(
    () =>
      resolveMediaFitPolicy({
        url: rawPoster,
        caption: card.mediaCaption,
        naturalWidth: naturalSize?.w ?? card.mediaWidth,
        naturalHeight: naturalSize?.h ?? card.mediaHeight,
        containerWidth: containerSize?.w,
        containerHeight: containerSize?.h,
      }),
    [rawPoster, card.mediaCaption, card.mediaWidth, card.mediaHeight, naturalSize, containerSize],
  );
  rawPosterRef.current = rawPoster ?? null;

  const clampModalPan = useCallback((x: number, y: number, zoom: number) => {
    if (zoom <= 1) return { x: 0, y: 0 };
    const box = modalViewportRef.current?.getBoundingClientRect();
    if (!box) return { x, y };
    const maxX = ((zoom - 1) * box.width) / 2;
    const maxY = ((zoom - 1) * box.height) / 2;
    return {
      x: Math.max(-maxX, Math.min(maxX, x)),
      y: Math.max(-maxY, Math.min(maxY, y)),
    };
  }, []);

  const applyModalZoom = useCallback(
    (nextZoom: number) => {
      const clamped = Math.max(1, Math.min(3, Math.round(nextZoom * 100) / 100));
      setModalZoom(clamped);
      setModalPan((prev) => clampModalPan(prev.x, prev.y, clamped));
    },
    [clampModalPan],
  );

  const resetModalView = useCallback(() => {
    setModalZoom(1);
    setModalPan({ x: 0, y: 0 });
    setIsModalDragging(false);
    modalDragRef.current = null;
  }, []);

  // e07s02: the image modal portals to document.body, so the background is the
  // whole app root; the restore target is the poster that opened it (role=
  // "button" tabIndex=0). The first DOM focusable inside the modal is the
  // close button, so the default focus-in landing is honest.
  useFocusTrap(imageModalRef, {
    active: isImageModalOpen && Boolean(effectivePosterSrc) && !imageFailed,
    getBackground: () => document.getElementById('root'),
    restoreFocusTo: () => imgRef.current,
  });

  // Whether the card is in video mode — a dead poster must be reported from
  // the preload path there (the poster never mounts as an <img> that could
  // fire onError); image mode reports via the <img> error handler instead.
  const videoModeRef = useRef(false);

  const currentVideoSrc = React.useMemo(() => {
    if (!videosEnabled || !card.videoUrl || videoIsStill) return null;
    if (usingProxy) {
      return `/api/proxy-video?url=${encodeURIComponent(card.videoUrl)}`;
    }
    return card.videoUrl;
  }, [videosEnabled, card.videoUrl, usingProxy, videoIsStill]);

  /**
   * Memory management: a `<video>` element keeps a decoder instance, a byte
   * buffer and decoded frame cache attached for as long as it holds a source.
   * The feed used to mount one per card, for every card ever swiped, so the
   * reader hit the tab's memory ceiling after a handful of topics (progressive
   * jank, then the browser discarded the page). The element keeps its `src`
   * only while its slide is on screen — the `poster` attribute keeps the frame
   * painted meanwhile, so swiping back looks unchanged apart from a re-buffer.
   */
  const attachedVideoSrc = isActive ? currentVideoSrc : null;

  const hasDirectVideo = videosEnabled && Boolean(currentVideoSrc && !videoFailed);
  const hasYouTubeVideo = videosEnabled && Boolean(
    youtubeVideoId &&
    !hasDirectVideo &&
    !videoFailed &&
    !brokenYouTubeEmbeds.has(youtubeVideoId)
  );
  const isVideoMode = (hasDirectVideo || hasYouTubeVideo) && card.mediaType !== 'image';
  const showImageMode = !isVideoMode || videoFailed;

  useEffect(() => {
    videoModeRef.current = hasDirectVideo || hasYouTubeVideo;
  }, [hasDirectVideo, hasYouTubeVideo]);

  const maybeUpgradeLowRes = useCallback(
    (natW: number, natH: number) => {
      if (!isActive || hasDirectVideo || hasYouTubeVideo || !onMediaReplaced || !rawPoster) return;
      if (lowResAttemptedRef.current.has(rawPoster)) return;
      if (!isLowResolutionImage({ url: rawPoster, naturalWidth: natW, naturalHeight: natH })) return;
      const attemptUrl = rawPoster;
      lowResAttemptedRef.current.add(attemptUrl);
      const excludeKeys = Array.from(new Set([attemptUrl, ...extractMediaKeys(attemptUrl)]));
      fetchReplacementMedia(card.title, category ?? '', card.extractText, excludeKeys)
        .then((replacement) => {
          if (!mountedRef.current || rawPosterRef.current !== attemptUrl) return;
          if (!replacement || !isReplacementUsable(replacement, excludeKeys)) return;
          onMediaReplaced(replacement);
        })
        .catch(() => {
          // Keep the loaded image if a higher-resolution replacement cannot be fetched.
        });
    },
    [isActive, hasDirectVideo, hasYouTubeVideo, onMediaReplaced, rawPoster, card.title, category, card.extractText],
  );

  // story: e03s02 — one resolved-attribution ladder. The badge and the sheet both derive
  // from this expression and the usingLeadPoster branch lives in exactly one place, so on
  // the rung where the topic lead image is what the reader sees, the licence claim follows
  // the displayed asset instead of the card's own, different, file.
  const resolvedAttribution = usingLeadPoster
    ? topicLeadAttribution || card.leadAttribution || ''
    : card.mediaAttribution || card.leadAttribution || card.mediaSource || '';

  // License badge. An attribution string none of the three patterns recognises is not
  // evidence of the most permissive licence that exists — it is an unseen licence, and it
  // reads as one. ('Public Domain Archive', the sheet's fallback, is a source name, not a
  // claim; it never enters the ladder above.)
  const licenseBadge = React.useMemo(() => {
    const a = resolvedAttribution.toLowerCase();
    if (/public domain|cc0/.test(a)) return PUBLIC_DOMAIN_LICENSE;
    if (/cc by-sa|cc-by-sa/.test(a)) return 'CC BY-SA';
    if (/cc by|cc-by/.test(a)) return 'CC-BY';
    return UNKNOWN_LICENSE;
  }, [resolvedAttribution]);

  // (specs/tech-architecture/media-video-policy.md #16) License names are opaque — lead with
  // one plain-language line so the license is understood at a glance.
  const licensePlain = React.useMemo(() => {
    switch (licenseBadge) {
      case 'CC BY-SA':
        return 'Free to share and adapt with credit — new works must use the same license.';
      case 'CC-BY':
        return 'Free to share and adapt, as long as the source is credited.';
      case 'Public Domain':
        return 'Free to use for anything — no restrictions.';
      default:
        // Unknown must look like silence, not like a failure and not like a licence.
        return 'The licence terms for this asset were not stated.';
    }
  }, [licenseBadge]);

  const [showLicenseDetails, setShowLicenseDetails] = useState(false);

  // (specs/tech-architecture/media-video-policy.md #20) User-initiated report of broken media.
  const [mediaReported, setMediaReported] = useState(false);

  // Reset state on card switch
  useEffect(() => {
    setVideoFailed(Boolean(youtubeVideoId && brokenYouTubeEmbeds.has(youtubeVideoId)));
    setUsingProxy(false);
    setImageLoaded(false);
    setImageFailed(false);
    setCurrentTime(0);
    setDuration(0);
    setShowAttributionSheet(false);
    setShowLicenseDetails(false);
    setIsImageModalOpen(false);
    resetModalView();
    setNaturalSize(
      card.mediaWidth && card.mediaHeight ? { w: card.mediaWidth, h: card.mediaHeight } : null,
    );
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
    const proxied = getProxiedImageUrl(rawPoster);
    setCurrentPosterSrc(proxied || null);
  }, [
    card.id,
    card.videoUrl,
    card.youtubeVideoId,
    card.mediaUrl,
    card.videoThumbnailUrl,
    card.mediaWidth,
    card.mediaHeight,
    rawPoster,
    youtubeVideoId,
    resetModalView,
  ]);

  // Measure the media frame so crop-factor checks stay consistent on resize/rotation.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !showImageMode) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setContainerSize((prev) =>
          prev && Math.abs(prev.w - rect.width) < 2 && Math.abs(prev.h - rect.height) < 2
            ? prev
            : { w: rect.width, h: rect.height },
        );
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [showImageMode, wideLayout, card.id]);

  // Reset zoom/pan whenever the lightbox closes.
  useEffect(() => {
    if (!isImageModalOpen) {
      resetModalView();
    }
  }, [isImageModalOpen, resetModalView]);

  // Close image modal if slide becomes inactive or image fails
  useEffect(() => {
    if (!isActive || imageFailed) {
      setIsImageModalOpen(false);
    }
  }, [isActive, imageFailed]);

  // Keyboard shortcuts while the lightbox modal is open (Escape, +, -, 0).
  useEffect(() => {
    if (!isImageModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setIsImageModalOpen(false);
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        e.stopPropagation();
        applyModalZoom(modalZoom + 0.5);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        e.stopPropagation();
        applyModalZoom(modalZoom - 0.5);
      } else if (e.key === '0') {
        e.preventDefault();
        e.stopPropagation();
        resetModalView();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isImageModalOpen, modalZoom, applyModalZoom, resetModalView]);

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
      if (el.naturalHeight > 0) {
        setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
        maybeUpgradeLowRes(el.naturalWidth, el.naturalHeight);
      }
      setImageLoaded(true);
      return;
    }
    // The grace window ends by asking what actually painted, never by assuming it did. An
    // <img> whose request is still hanging has `complete === false` and no bitmap, so
    // marking it loaded here hid the artwork behind `opacity-0`, skipped the plate, and left
    // the reader on a dark container forever — the exact void the watchdog above exists to
    // prevent. See tests/mediaRenderContract.test.ts, "media that hangs forever".
    const t = setTimeout(() => {
      const poster = imgRef.current;
      // No mounted <img> means the poster is not what the reader is looking at — a clip is
      // playing. Say nothing about it: judging an element that is not on screen would mark a
      // healthy video's poster failed and hand a working slide to onMediaFailed. Once the
      // clip does fail and image mode mounts the poster, the watchdog above takes over.
      if (!poster) return;
      if (poster.complete && poster.naturalWidth > 0) setImageLoaded(true);
      else handlePosterError();
    }, 10000);
    return () => clearTimeout(t);
    // handlePosterError is recreated every render; re-arming the grace window on each
    // render would let a continuously-re-rendering card never fire the fallback. The
    // window is deliberately armed only when the poster URL changes. Same convention
    // as the sibling watchdog below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  // Release the media resource the moment the slide leaves the screen.
  // Removing the attribute alone is not enough — load() is what aborts the
  // pending fetch and drops the buffered ranges / decoder buffers.
  useEffect(() => {
    if (attachedVideoSrc) return;
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    if (video.getAttribute('src') !== null) {
      video.removeAttribute('src');
      try {
        video.load();
      } catch {
        // Detaching a detached/unsupported element — nothing to free.
      }
    }
    setVideoStarted(false);
    setIsPlaying(false);
    setIsBuffering(true);
    setCurrentTime(0);
  }, [attachedVideoSrc]);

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
      markViewed();
    };
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onEnded = () => fireCompleteSignal();

    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('durationchange', onDurationChange);
    video.addEventListener('loadedmetadata', onLoadedMetadata);
    video.addEventListener('loadeddata', onLoadedData);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('ended', onEnded);

    return () => {
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('durationchange', onDurationChange);
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('loadeddata', onLoadedData);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('ended', onEnded);
    };
  }, [hasDirectVideo, currentVideoSrc, markViewed, fireCompleteSignal]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  // YouTube: reveal the iframe only once the player reports ready (or after a
  // fallback timeout) so the poster covers the pre-load black frame.
  //
  // The embed is mounted only while the slide is on screen: each iframe is a
  // separate browsing context with its own document, scripts and video
  // pipeline, so a handful of retained embeds is enough to blow the tab's
  // memory budget on mobile. Unmounting it also stops playback for free.
  useEffect(() => {
    if (!hasYouTubeVideo || !isActive) return;
    // An embed that never reports ready (consent walls, error 153/101/2
    // configurations) must NOT be revealed — its iframe renders a raw
    // "Video player configuration error" screen over a black void. Treat
    // silence as breakage: remember the id for the session and fall back
    // to the poster / image path, same as an explicit onError event.
    const markEmbedBroken = () => {
      if (youtubeVideoId) brokenYouTubeEmbeds.add(youtubeVideoId);
      setVideoFailed(true);
      if (!rawPoster) onMediaFailed?.();
    };
    // An embed that never speaks at all cannot be trusted to be healthy:
    // revealing it may paint the player's own error UI (153/101) over a
    // black void. If the postMessage channel produced events but no
    // onReady, reveal anyway (today's behaviour — the API is talking, the
    // player is almost certainly fine).
    let sawAnyMessage = false;
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== 'https://www.youtube-nocookie.com' || typeof e.data !== 'string') return;
      sawAnyMessage = true;
      let payload: { info?: { error_code?: number } } | null = null;
      try { payload = JSON.parse(e.data); } catch { /* not player JSON */ }
      const errorCode = payload?.info?.error_code;
      if (e.data.includes('"onError"') || typeof errorCode === 'number') {
        markEmbedBroken();
        return;
      }
      if (e.data.includes('"onReady"')) {
        setEmbedReady(true);
        markViewed();
        return;
      }
      // A raw enablejsapi iframe never posts literal "onReady" — it speaks
      // through infoDelivery events. Any healthy event means the player is
      // alive: reveal it now instead of waiting for the 8s fallback.
      setEmbedReady(true);
      markViewed();
    };
    window.addEventListener('message', onMessage);
    const t = setTimeout(() => {
      if (sawAnyMessage) setEmbedReady(true);
      else markEmbedBroken();
    }, 8000);
    return () => {
      window.removeEventListener('message', onMessage);
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasYouTubeVideo, youtubeVideoId, isActive]);

  // Re-arm the ready gate whenever the embed is torn down, so re-entering the
  // slide waits for the fresh player instead of painting an unready frame.
  useEffect(() => {
    if (isActive) return;
    setEmbedReady(false);
    setIsPlaying(false);
  }, [isActive]);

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
    // A container this browser cannot decode is not a dead asset: fail over to
    // the poster (or hand the card back) without reporting or re-fetching.
    if (codecUnsupported(videoRef.current, card.videoUrl)) {
      setVideoFailed(true);
      if (!rawPoster) onMediaFailed?.();
      return;
    }
    if (!usingProxy && card.videoUrl) {
      setUsingProxy(true);
      return;
    }
    setVideoFailed(true);
    reportMediaFailure(card.videoUrl, card.id);
    // A dead clip with no poster has nothing left in this component to show, so
    // hand the card back: the parent swaps in the topic's own image instead of
    // stranding the reader on "Media unavailable".
    if (!rawPoster) onMediaFailed?.();
  };

  const handlePosterError = () => {
    if (rawPoster && currentPosterSrc !== rawPoster) {
      setCurrentPosterSrc(rawPoster);
    } else {
      setImageFailed(true);
      reportMediaFailure(rawPoster, card.id);
      // Handing the card back here unmounts the fallback this component owns. The panel is the reader's
      // degraded state — Retry re-fetches with a fresh nonce, Report feeds the re-sourcing pipeline — and
      // the failure is already reported above, so escalation adds nothing except the disappearance of the
      // surface. Escalate only when there is no poster to retry, matching handleVideoError.
      if (!rawPoster) onMediaFailed?.();
    }
  };

  // A hanging load must reach the same designed fallback as a hard error.
  // Without this the reader sits on an endless spinner over a dark void on
  // flaky networks; with it, after the grace window the card shows "Media
  // unavailable" + Retry/Report (image mode) or fails over to the poster
  // (video mode), and the failure is reported so the parent can re-source.
  useEffect(() => {
    if (!isActive) return;
    if (hasDirectVideo) {
      if (videoStarted || videoFailed) return;
      const t = setTimeout(() => handleVideoError(), 10_000);
      return () => clearTimeout(t);
    }
    if (isVideoMode) return;
    if (imageLoaded || imageFailed || !effectivePosterSrc) return;
    const t = setTimeout(() => handlePosterError(), 8_000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, hasDirectVideo, usingProxy, videoStarted, videoFailed, isVideoMode, showImageMode, imageLoaded, imageFailed, effectivePosterSrc]);

  // Retry after a failure (specs/tech-architecture/media-video-policy.md #6): clear the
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

  // Report broken media (specs/tech-architecture/media-video-policy.md #20): the user confirms
  // what the auto-detection can't — the asset is wrong or broken. Suppresses
  // all keys immediately on device + persists globally to the server
  // (Postgres-backed blocklist, ADR-0008) so it never resurfaces after
  // refresh for anyone.
  const handleReportMedia = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (mediaReported) return;
      const cardMediaId = canonicalMediaId(card);
      const fallbackUrl = rawPoster || effectivePosterSrc || '';
      const activeMediaId = fallbackUrl || cardMediaId;
      const allKeys = Array.from(
        new Set([
          ...extractCardMediaKeys(card),
          ...(fallbackUrl ? [fallbackUrl] : []),
          ...(activeMediaId ? [activeMediaId] : []),
        ])
      );

      setMediaReported(true);
      // BUG-2026-11-27T13-18-08Z: feed the index's report-aware rules
      // (promotion guard + eviction). One signal per report action — the
      // server expands assetKey into all representations itself.
      sendMediaSignal({ ...buildSignalBase(), type: 'media_report' });
      if (allKeys.length > 0) {
        suppressMedia(allKeys);
      }
      reportMediaFailure(fallbackUrl || cardMediaId, card.id);
      const reportPromise = activeMediaId
        ? reportMediaToServer(card, {
            topicId: topicId || card.topicId,
            sourceUrl: sourceUrl || card.sourceUrl,
            mediaId: activeMediaId,
            mediaUrl: fallbackUrl,
            mediaKeys: allKeys,
          })
        : Promise.resolve();
      onMediaReported?.();
      void reportPromise
        .then(() => fetchReplacementMedia(card.title, category ?? '', card.extractText))
        .then((r) => {
          if (r && isReplacementUsable(r, allKeys)) {
            onMediaReplaced?.(r);
          }
        });
    },
    [mediaReported, rawPoster, effectivePosterSrc, card, topicId, sourceUrl, category, onMediaReported, onMediaReplaced, buildSignalBase]
  );

  // One-tap report from the Licensing Details sheet (specs/tech-architecture/media-video-policy.md
  // §4.2): no confirmation, no reason picker. Executes in order —
  //   1. close the sheet,
  //   2. suppress ALL canonical keys/variants in localStorage + memory,
  //   3. fire the global report to /api/report (the single write path),
  //   4. advance the deck off the reported card (parent callback), and
  //   5. ask the server cascade for a replacement asset so the card is not
  //      blank when the user swipes back.
  const handleSheetReport = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (mediaReported) return;
      const cardMediaId = canonicalMediaId(card);
      // If video playback failed and the viewer fell back to rendering the poster image,
      // the user is looking at rawPoster — suppress all keys so none resurface.
      const activeMediaId = videoFailed && rawPoster ? rawPoster : cardMediaId || rawPoster || '';
      if (!activeMediaId) return;
      const activeMediaUrl = videoFailed && rawPoster
        ? rawPoster
        : (card.videoUrl || card.mediaUrl || card.videoThumbnailUrl || '');
      const allKeys = Array.from(
        new Set([
          activeMediaId,
          ...(cardMediaId ? [cardMediaId] : []),
          ...(rawPoster ? [rawPoster] : []),
          ...extractCardMediaKeys(card),
        ])
      );

      setMediaReported(true);
      sendMediaSignal({ ...buildSignalBase(), type: 'media_report' });
      setShowAttributionSheet(false);
      suppressMedia(allKeys);
      const reportPromise = reportMediaToServer(card, {
        topicId: topicId || card.topicId,
        sourceUrl: sourceUrl || card.sourceUrl,
        mediaId: activeMediaId,
        mediaUrl: activeMediaUrl,
        mediaKeys: allKeys,
      });
      onMediaReported?.();
      void reportPromise.then(() =>
        fetchReplacementMedia(card.title, category ?? '', card.extractText)
      ).then((r) => {
        if (r && isReplacementUsable(r, allKeys)) {
          onMediaReplaced?.(r);
        }
      });
    },
    [mediaReported, card, videoFailed, rawPoster, topicId, sourceUrl, category, onMediaReported, onMediaReplaced, buildSignalBase]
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
  const attributionText = resolvedAttribution || 'Public Domain Archive';

  const hasCardCaptionOverlay =
    !hasDirectVideo &&
    !hasYouTubeVideo &&
    !imageFailed &&
    Boolean(effectivePosterSrc) &&
    Boolean(card.mediaCaption) &&
    imageLoaded;
  const isLightSurface =
    !hasDirectVideo && !hasYouTubeVideo && fitPolicy.showLightPlate && !hasCardCaptionOverlay;
  const infoPosClass = wideLayout
    ? 'bottom-4 right-4'
    : hasDirectVideo
      ? 'bottom-2.5 right-3'
      : 'bottom-9 right-3';
  const topLeftBadgeOverlay = topLeftBadge ? (
    <div
      className={`absolute ${wideLayout ? 'top-5 left-5 max-w-[calc(100%-2.5rem)] min-h-9' : 'top-3 left-3 md:top-4 md:left-4 max-w-[calc(100%-4.75rem)] min-h-11 md:min-h-9'} z-20 flex items-center pointer-events-none select-none`}
    >
      {topLeftBadge}
    </div>
  ) : null;

  // Shared "Licensing Details" sheet trigger (info button + upward popover)
  const attributionSheet = (
    <div className={`absolute ${infoPosClass} z-40`}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setShowAttributionSheet((prev) => !prev);
        }}
        className={`relative riffle-hit-44 ${wideLayout ? 'w-9 h-9' : 'w-7 h-7'} rounded-full flex items-center justify-center transition-all cursor-pointer active:scale-90 focus-visible:outline-2 focus-visible:outline-offset-2 ${
          isLightSurface
            ? 'bg-white/80 backdrop-blur-sm text-[#4A5950] hover:text-[#10231A] hover:bg-white shadow-sm focus-visible:outline-[#10231A]'
            : 'bg-transparent text-white/85 hover:text-white hover:bg-black/25 drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)] focus-visible:outline-white'
        }`}
        title="Licensing & attribution details"
        aria-label="Licensing details"
      >
        {showAttributionSheet ? (
          <X className={wideLayout ? 'w-[18px] h-[18px]' : 'w-4 h-4'} strokeWidth={1.75} />
        ) : (
          <Info className={wideLayout ? 'w-[18px] h-[18px]' : 'w-4 h-4'} strokeWidth={1.75} />
        )}
      </button>

      {showAttributionSheet && (
        <div
          className="absolute right-0 bottom-full mb-2 w-64 max-w-[85vw] p-3 rounded-xl bg-[#10231A]/95 backdrop-blur-lg border border-[#CFE8D5]/20 text-[#F7F5EE] shadow-2xl z-50 text-left"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between mb-1.5 pb-1 border-b border-white/10">
            <span className="text-[11px] font-mono font-medium uppercase tracking-[0.14em] text-[#CFE8D5]/80">
              Licensing Details
            </span>
            <span className="text-[11px] font-mono font-medium px-1.5 py-0.5 rounded bg-[#1F7A4D]/40 text-[#C6F04A]">
              {licenseBadge}
            </span>
          </div>
          {/* Plain-language license first (specs/tech-architecture/media-video-policy.md #16) */}
          <p className="text-[12px] font-sans font-normal text-[#F7F5EE]/90 leading-snug mb-2">
            {licensePlain}
          </p>
          {showLicenseDetails && (
            <>
              <p className="text-[11px] font-sans font-normal text-[#F7F5EE]/80 leading-snug mb-2">
                {attributionText}
              </p>
              {card.mediaUrl && (
                <a
                  href={card.mediaUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => telemetryQueue.recordSourceClick(card.id, card.topicId)}
                  className="inline-flex items-center gap-1 text-[11px] font-mono font-medium text-[#C6F04A] hover:underline underline-offset-2"
                >
                  <span>View Archival Source</span>
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              )}
            </>
          )}
          {/* Footer (specs/tech-architecture/media-video-policy.md §4.1): DETAILS left, REPORT
              bottom-right. Muted at rest, coral on hover. */}
          <div className="flex items-center justify-between mt-2 pt-2 border-t border-white/10">
            <button
              type="button"
              onClick={() => setShowLicenseDetails((prev) => !prev)}
              className="inline-flex items-center gap-1 text-[11px] font-mono font-medium uppercase tracking-[0.14em] text-[#CFE8D5]/80 hover:text-[#F7F5EE] transition-colors cursor-pointer"
            >
              {showLicenseDetails ? 'Hide details' : 'Details'}
              <ChevronDown className={`w-3 h-3 transition-transform ${showLicenseDetails ? 'rotate-180' : ''}`} />
            </button>
            <button
              type="button"
              onClick={handleSheetReport}
              disabled={mediaReported}
              className={`inline-flex items-center gap-1 text-[11px] font-mono font-medium uppercase tracking-[0.14em] transition-colors ${
                mediaReported
                  ? 'text-[#CFE8D5]/40 cursor-default'
                  : 'text-[#CFE8D5]/70 hover:text-[#F28C6B] cursor-pointer'
              }`}
              title={mediaReported ? reportConfirmation : reportDisclosure}
              aria-label={reportActionLabel}
            >
              {mediaReported ? <Check className="w-3 h-3" /> : <Flag className="w-3 h-3" />}
              {mediaReported ? 'Reported' : 'Report'}
            </button>
          </div>
        </div>
      )}
    </div>
  );

  const subjectImageEl =
    !imageFailed && effectivePosterSrc ? (
      <img
        key={effectivePosterSrc}
        ref={imgRef}
        src={effectivePosterSrc}
        alt={card.mediaCaption || card.title}
        loading={isActive ? 'eager' : 'lazy'}
        decoding="async"
        referrerPolicy="no-referrer"
        role="button"
        tabIndex={0}
        aria-label={`View full uncropped image: ${card.mediaCaption || card.title}`}
        onPointerDown={(e) => {
          imagePointerDownRef.current = { x: e.clientX, y: e.clientY };
        }}
        onClick={(e) => {
          e.stopPropagation();
          const start = imagePointerDownRef.current;
          imagePointerDownRef.current = null;
          if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) {
            return;
          }
          if (showAttributionSheet) {
            setShowAttributionSheet(false);
            return;
          }
          setIsImageModalOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            setShowAttributionSheet(false);
            setIsImageModalOpen(true);
          }
        }}
        onLoad={(e) => {
          const el = e.currentTarget;
          if (el.naturalWidth > 0 && el.naturalHeight > 0) {
            setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
            maybeUpgradeLowRes(el.naturalWidth, el.naturalHeight);
          }
          setImageLoaded(true);
          markViewed();
        }}
        onError={handlePosterError}
        className={`block w-full h-full object-cover ${
          fitPolicy.showLightPlate ? 'object-center' : 'object-[center_20%]'
        } relative z-10 transition-opacity duration-500 cursor-zoom-in focus-visible:outline-2 focus-visible:outline-white focus-visible:outline-offset-[-2px] ${
          imageLoaded ? 'opacity-100' : 'opacity-0'
        }`}
      />
    ) : null;

  return (
    <div className={`w-full h-full ${className}`}>
      {/* 1. DIRECT HTML5 VIDEO: Full-bleed frame + dedicated controls bar above bottom-sheet overlap */}
      {hasDirectVideo && currentVideoSrc ? (
        <div
          ref={containerRef}
          className={`relative mx-auto w-full h-full overflow-hidden bg-[#10231A] flex flex-col select-none ${wideLayout ? '' : 'pb-7'}`}
        >
          {/* Frame claims all the space left after the control bar */}
          <div
            className="relative flex-1 min-h-0 w-full overflow-hidden flex items-center justify-center bg-[#10231A] cursor-pointer"
            onClick={handleFrameTap}
            role="button"
            aria-label={isPlaying ? 'Pause video' : 'Play video'}
          >
            {/* Ambient blur layer (only when the poster is known-good). Composited
                blurs are GPU-memory hungry, so off-screen cards skip it. */}
            {isActive && posterOk && effectivePosterSrc && (
              <div
                className="absolute inset-0 bg-cover bg-center filter blur-2xl scale-125 opacity-30 pointer-events-none"
                style={{ backgroundImage: `url(${effectivePosterSrc})` }}
              />
            )}
            {/* Gradient fallback: the frame is never an unexplained black box */}
            {!posterOk && (
              <div className={`absolute inset-0 ${getCategoryGradient(category)} pointer-events-none`} />
            )}
            <div className="absolute inset-0 bg-[#10231A]/25 pointer-events-none" />

            <video
              ref={videoRef}
              key={currentVideoSrc}
              src={attachedVideoSrc ?? undefined}
              poster={posterOk ? effectivePosterSrc || undefined : undefined}
              playsInline
              loop
              preload={isActive ? 'metadata' : 'none'}
              muted={isMuted}
              autoPlay={isActive}
              onError={handleVideoError}
              className={`w-full h-full ${isFullscreen ? 'object-contain' : 'object-cover object-[center_20%]'} relative z-10 block pointer-events-none select-none`}
            />

            {/* Poster image until the first frame renders */}
            {!videoStarted && posterOk && effectivePosterSrc && (
              <img
                src={effectivePosterSrc}
                alt=""
                aria-hidden
                loading={isActive ? 'eager' : 'lazy'}
                decoding="async"
                onError={() => setPosterOk(false)}
                className="absolute inset-0 w-full h-full object-cover object-[center_20%] z-20 pointer-events-none"
              />
            )}

            {/* Loading spinner while buffering / before the first frame */}
            {/* Waiting for the first frame / buffering: the poster (or the
                category gradient when there is no poster) STAYS visible — the
                media frame never goes dark behind a spinner. Only a quiet
                shimmer sweep signals progress until playback begins. */}
            {isActive && (isBuffering || !videoStarted) && (
              <div className="absolute inset-0 z-30 pointer-events-none overflow-hidden">
                <div aria-hidden="true" className="absolute inset-y-0 -left-1/2 w-1/2 bg-gradient-to-r from-transparent via-[#CFE8D5]/18 to-transparent animate-[riffle-media-shimmer_1.7s_ease-in-out_infinite] riffle-motion" />
              </div>
            )}

            {/* Explicit play overlay when paused */}
            {isActive && videoStarted && !isPlaying && (
              <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/30 pointer-events-none">
                <div className="w-14 h-14 rounded-full bg-black/60 backdrop-blur-md border border-white/30 flex items-center justify-center shadow-xl">
                  <Play fill="white" className="w-6 h-6 text-white ml-0.5" />
                </div>
              </div>
            )}

            {/* Visible "tap to unmute" hint while muted */}
            {isActive && videoStarted && isMuted && (
              <button
                onClick={handleToggleMute}
                className="absolute bottom-3 left-1/2 -translate-x-1/2 z-30 riffle-hit-44-wide flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#10231A] border border-white/25 text-white text-[11px] font-medium shadow-lg active:scale-95 transition cursor-pointer"
              >
                <VolumeX className="w-3.5 h-3.5" />
                Tap to unmute
              </button>
            )}

            {topLeftBadgeOverlay}
            {attributionSheet}
          </div>

          {/* Dedicated Media Control Bar below video: Forest Ink surface */}
          <div
            // story: e06s02 — gap-2 let the play/mute/fullscreen 44px boxes overlap each other; the row
            // measures short on its own and is centred, so widening the gap costs the layout nothing.
            // story: e06s02 — the bar was py-2 around a 24px control, i.e. 40px of surface, so a 44px target
            // had nowhere to reach and the walk stopped at the bar's own edge. The bar is the constraint, not
            // the buttons.
            className="w-full px-3 py-2.5 bg-[#10231A] flex items-center justify-between gap-5 border-t border-white/10 text-[#F7F5EE] shadow-sm z-20 shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={handleFrameTap}
              className="relative riffle-hit-44 p-1 rounded hover:bg-white/15 active:scale-95 text-[#F7F5EE]/90 hover:text-[#F7F5EE] transition cursor-pointer shrink-0"
              title={isPlaying ? 'Pause' : 'Play'}
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? (
                <Pause className="w-4 h-4 text-[#F7F5EE]" />
              ) : (
                <Play className="w-4 h-4 text-[#F7F5EE]" />
              )}
            </button>

            <button
              onClick={handleToggleMute}
              className="relative riffle-hit-44 p-1 rounded hover:bg-white/15 active:scale-95 text-[#F7F5EE]/90 hover:text-[#F7F5EE] transition cursor-pointer shrink-0"
              title={isMuted ? 'Unmute video audio' : 'Mute video audio'}
              aria-label={isMuted ? 'Unmute' : 'Mute'}
            >
              {isMuted ? (
                <VolumeX className="w-4 h-4 text-[#F7F5EE]/80" />
              ) : (
                <Volume2 className="w-4 h-4 text-[#F7F5EE]" />
              )}
            </button>

            {hasCaptions && (
              <button
                onClick={handleCaptionsToggle}
                className={`p-1 rounded hover:bg-white/15 active:scale-95 transition cursor-pointer shrink-0 ${
                  captionsOn ? 'text-[#C6F04A]' : 'text-[#F7F5EE]/60'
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
              <div className="w-full h-1.5 bg-white/25 group-hover:h-2 rounded-full overflow-hidden transition-all relative">
                <div
                  className="h-full bg-[#C6F04A] rounded-full transition-all duration-75"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>

            <span className="text-[11px] font-mono font-medium tabular-nums text-[#CFE8D5]/85 shrink-0 select-none">
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>

            <button
              onClick={handleFullscreenToggle}
              className="relative riffle-hit-44 p-1 rounded hover:bg-white/15 active:scale-95 text-[#F7F5EE]/90 hover:text-[#F7F5EE] transition cursor-pointer shrink-0"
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
      ) : hasYouTubeVideo && youtubeVideoId ? (
        /* 2. YOUTUBE CREATIVE COMMONS EMBED - full-bleed with bottom overlap clearance */
        <div
          ref={containerRef}
          className={`relative mx-auto w-full h-full overflow-hidden bg-[#10231A] flex items-center justify-center select-none ${wideLayout ? '' : 'pb-7'}`}
        >
          {/* Poster behind the iframe until the player reports ready */}
          {posterOk && effectivePosterSrc && (
            <img
              src={effectivePosterSrc}
              alt=""
              aria-hidden
              loading={isActive ? 'eager' : 'lazy'}
              decoding="async"
              onError={() => setPosterOk(false)}
              className="absolute inset-0 w-full h-full object-cover object-[center_20%] z-10 pointer-events-none"
            />
          )}
          {!posterOk && <div className={`absolute inset-0 ${getCategoryGradient(category)} z-10 pointer-events-none`} />}

          {/* The embed is a separate browsing context (its own document, player
              scripts and video pipeline) — mounted only while this slide is the
              on-screen one, so swiping past never accumulates live players. */}
          {isActive && (
            <iframe
              ref={iframeRef}
              title={card.title}
              src={buildYouTubeEmbedUrl(youtubeVideoId, { startSec: card.youtubeStart, origin: window.location.origin })}
              onLoad={() => {
                // The player only starts posting once the parent registers as
                // a listener; without this handshake the channel stays silent
                // and every embed would hit the 8s "broken" fallback.
                try {
                  iframeRef.current?.contentWindow?.postMessage(
                    JSON.stringify({ event: 'listening', channel: 'widget', id: youtubeVideoId }),
                    'https://www.youtube-nocookie.com'
                  );
                } catch { /* the 8s watchdog still decides */ }
              }}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
              allowFullScreen
              className={`w-full h-full border-0 block relative z-20 transition-opacity duration-300 ${
                embedReady ? 'opacity-100' : 'opacity-0'
              }`}
              onError={() => {
                if (youtubeVideoId) brokenYouTubeEmbeds.add(youtubeVideoId);
                setVideoFailed(true);
                if (!rawPoster) onMediaFailed?.();
              }}
            />
          )}

          {/* Waiting for the embed: same image-first rule as the direct-video
              path — poster or gradient stays, a shimmer sweep signals progress,
              never a spinner over the art. */}
          {isActive && !embedReady && (
            <div className="absolute inset-0 z-30 pointer-events-none overflow-hidden">
              <div aria-hidden="true" className="absolute inset-y-0 -left-1/2 w-1/2 bg-gradient-to-r from-transparent via-[#CFE8D5]/18 to-transparent animate-[riffle-media-shimmer_1.7s_ease-in-out_infinite] riffle-motion" />
            </div>
          )}

          {/* Visible "tap to unmute" hint while the embed is muted */}
          {embedReady && ytMuted && (
            <button
              onClick={handleYtUnmute}
              className="absolute bottom-10 left-1/2 -translate-x-1/2 z-30 riffle-hit-44-wide flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#10231A] border border-white/25 text-white text-[11px] font-medium shadow-lg active:scale-95 transition cursor-pointer"
            >
              <VolumeX className="w-3.5 h-3.5" />
              Tap to unmute
            </button>
          )}

          {topLeftBadgeOverlay}
          {attributionSheet}
        </div>
      ) : (
        /* 3. IMAGE: full-bleed edge-to-edge (tap opens the uncropped zoomable lightbox) */
        <div
          ref={containerRef}
          className={`group/media relative mx-auto w-full h-full overflow-hidden flex items-center justify-center select-none ${
            fitPolicy.showLightPlate ? 'bg-white' : 'bg-[#10231A]'
          }`}
        >
          {/* Blurred ambient background layer (active slide only — skip on light plates
              so transparent SVGs and diagrams stay crisp without edge clutter). */}
          {isActive && effectivePosterSrc && !fitPolicy.showLightPlate && (
            <div
              className="absolute inset-0 bg-cover bg-center filter blur-2xl scale-125 opacity-35 pointer-events-none"
              style={{ backgroundImage: `url(${effectivePosterSrc})` }}
            />
          )}
          {!fitPolicy.showLightPlate && (
            <div className="absolute inset-0 bg-[#10231A]/25 pointer-events-none" />
          )}

          <div className="relative w-full h-full flex items-center justify-center overflow-hidden">
            {!isActive ? null : !imageLoaded && !imageFailed && effectivePosterSrc && (
              <div className="absolute inset-0 bg-[#0C1A14] overflow-hidden z-20 flex flex-col items-center justify-center gap-3">
                <div aria-hidden="true" className="absolute inset-y-0 -left-1/2 w-1/2 bg-gradient-to-r from-transparent via-[#CFE8D5]/12 to-transparent animate-[riffle-media-shimmer_1.7s_ease-in-out_infinite] riffle-motion" />
                <div className="relative w-8 h-8 rounded-full border-2 border-[#CFE8D5]/50 border-t-[#CFE8D5] animate-spin riffle-motion" />
                <span className="relative text-[12px] font-mono font-medium uppercase tracking-[0.14em] text-[#CFE8D5]">
                  Loading image…
                </span>
              </div>
            )}

            {subjectImageEl ? (
              subjectImageEl
            ) : (
              /* Media unavailable fallback: explained state + retry */
              <div className={`relative w-full h-full ${wideLayout ? '' : 'pb-7'} flex flex-col items-center justify-center text-[#5B6B61] z-10 select-none overflow-hidden ${getCategoryGradient(category)}`}>
                <div className="absolute inset-0 pointer-events-none bg-[radial-gradient(120%_90%_at_88%_-5%,rgba(247,245,238,0.75),transparent_55%),radial-gradient(120%_90%_at_12%_105%,rgba(207,232,213,0.6),transparent_55%)]" />

                <div className="relative z-10 flex flex-col items-center justify-center p-6 text-center">
                  <div className="w-12 h-12 rounded-2xl bg-[#F7F5EE]/85 border border-[#10231A]/10 flex items-center justify-center mb-3 shadow-xs">
                    <ImageIcon className="w-6 h-6 text-[#5B6B61] stroke-1" />
                  </div>
                  <span className="text-[11px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61]">
                    Media Unavailable
                  </span>
                  <p className="mt-2 text-xs font-sans font-normal text-[#5B6B61]">
                    Reading the text instead.
                  </p>
                  <div className="mt-4 flex items-center gap-2">
                    {rawPoster && (
                      <button
                        onClick={handleRetryMedia}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#F7F5EE] border border-[#10231A]/15 text-xs font-mono font-medium text-[#10231A] hover:border-[#18623D] hover:text-[#18623D] transition-all cursor-pointer active:scale-95 shadow-xs"
                        title="Retry loading the media"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Retry Media
                      </button>
                    )}
                    <button
                      onClick={handleReportMedia}
                      disabled={mediaReported}
                      className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full border text-xs font-mono font-medium transition-all active:scale-95 shadow-xs ${
                        mediaReported
                          ? 'bg-[#CFE8D5]/70 border-[#1F7A4D]/30 text-[#1F7A4D] cursor-default'
                          : 'bg-[#F7F5EE] border-[#10231A]/15 text-[#10231A] hover:border-[#18623D] hover:text-[#18623D] cursor-pointer'
                      }`}
                      title={mediaReported ? reportConfirmation : reportDisclosure}
                      aria-label={reportActionLabel}
                    >
                      {mediaReported ? <Check className="w-3.5 h-3.5" /> : <Flag className="w-3.5 h-3.5" />}
                      {mediaReported ? 'Reported' : 'Report'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {hasCardCaptionOverlay && (
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute inset-x-0 bottom-0 z-20 pt-10 ${
                wideLayout ? 'pb-4 px-14' : 'pb-9 pl-4 pr-12'
              } bg-gradient-to-t from-[#10231A]/90 via-[#10231A]/65 via-60% to-transparent`}
            >
              <p className="text-[12px] sm:text-[13px] font-sans font-normal text-[#F7F5EE] text-center leading-snug line-clamp-2 max-w-xl mx-auto">
                {card.mediaCaption}
              </p>
            </div>
          )}

          {topLeftBadgeOverlay}
          {attributionSheet}
        </div>
      )}

      {isImageModalOpen &&
        effectivePosterSrc &&
        !imageFailed &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={imageModalRef}
            role="dialog"
            aria-modal="true"
            aria-label={`Full image view: ${card.title}`}
            onClick={(e) => {
              e.stopPropagation();
              if (modalDragRef.current?.moved) {
                modalDragRef.current = null;
                return;
              }
              if (modalZoom > 1) return;
              setIsImageModalOpen(false);
            }}
            onTouchStart={(e) => e.stopPropagation()}
            onTouchEnd={(e) => e.stopPropagation()}
            onWheel={(e) => {
              e.stopPropagation();
              if (Math.abs(e.deltaY) < 4) return;
              const delta = e.deltaY < 0 ? 0.25 : -0.25;
              applyModalZoom(modalZoom + delta);
            }}
            className={`fixed inset-0 z-[100] w-screen h-[100dvh] bg-[#10231A]/95 backdrop-blur-md flex items-center justify-center p-4 sm:p-8 pb-[5.5rem] sm:pb-24 select-none overscroll-contain touch-none ${
              modalZoom > 1 ? (isModalDragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-zoom-out'
            }`}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsImageModalOpen(false);
              }}
              aria-label="Close full image"
              title="Close"
              className="fixed top-[max(1rem,env(safe-area-inset-top))] right-4 sm:top-6 sm:right-6 z-20 w-11 h-11 rounded-full bg-black/60 hover:bg-black/85 backdrop-blur-md border border-white/25 text-white/95 hover:text-white flex items-center justify-center transition-all cursor-pointer shadow-lg active:scale-90 focus-visible:outline-2 focus-visible:outline-white focus-visible:outline-offset-2"
            >
              <X className="w-5 h-5" />
            </button>

            <div
              ref={modalViewportRef}
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (modalZoom > 1) resetModalView();
                else applyModalZoom(2);
              }}
              onPointerDown={(e) => {
                if (modalZoom <= 1) return;
                e.stopPropagation();
                e.currentTarget.setPointerCapture?.(e.pointerId);
                modalDragRef.current = {
                  pointerId: e.pointerId,
                  startX: e.clientX,
                  startY: e.clientY,
                  originX: modalPan.x,
                  originY: modalPan.y,
                  moved: false,
                };
                setIsModalDragging(true);
              }}
              onPointerMove={(e) => {
                const drag = modalDragRef.current;
                if (!drag || drag.pointerId !== e.pointerId) return;
                const dx = e.clientX - drag.startX;
                const dy = e.clientY - drag.startY;
                if (!drag.moved && Math.hypot(dx, dy) > 4) {
                  drag.moved = true;
                }
                setModalPan(clampModalPan(drag.originX + dx, drag.originY + dy, modalZoom));
              }}
              onPointerUp={(e) => {
                const drag = modalDragRef.current;
                if (!drag || drag.pointerId !== e.pointerId) return;
                e.currentTarget.releasePointerCapture?.(e.pointerId);
                setIsModalDragging(false);
                if (!drag.moved) {
                  modalDragRef.current = null;
                }
              }}
              onPointerCancel={() => {
                setIsModalDragging(false);
                modalDragRef.current = null;
              }}
              className="w-full h-full flex items-center justify-center overflow-hidden"
            >
              <div
                className={`relative inline-flex items-center justify-center max-w-full max-h-full ${
                  fitPolicy.showLightPlate && fitPolicy.isSvg ? 'w-full h-full' : ''
                }`}
              >
                <img
                  src={effectivePosterSrc}
                  alt={card.mediaCaption || card.title}
                  referrerPolicy="no-referrer"
                  draggable={false}
                  style={{
                    transform: `translate3d(${modalPan.x}px, ${modalPan.y}px, 0) scale(${modalZoom})`,
                    transition: isModalDragging ? 'none' : 'transform 180ms cubic-bezier(0.16, 1, 0.3, 1)',
                    willChange: 'transform',
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (modalDragRef.current?.moved) {
                      modalDragRef.current = null;
                      return;
                    }
                    if (modalZoom === 1 && fitPolicy.isDenseVisual) {
                      applyModalZoom(2);
                    } else if (modalZoom === 1) {
                      setIsImageModalOpen(false);
                    }
                  }}
                  className={`${
                    fitPolicy.showLightPlate
                      ? `${fitPolicy.isSvg ? 'w-full h-full' : 'max-w-full max-h-[calc(100dvh-6.5rem)] sm:max-h-[calc(100dvh-8rem)] w-auto h-auto'} bg-[#EEF0EC] p-3 sm:p-4`
                      : 'max-w-full max-h-[calc(100dvh-6.5rem)] sm:max-h-[calc(100dvh-8rem)] w-auto h-auto'
                  } object-contain rounded-lg shadow-2xl ${
                    modalZoom > 1
                      ? isModalDragging
                        ? 'cursor-grabbing'
                        : 'cursor-grab'
                      : fitPolicy.isDenseVisual
                        ? 'cursor-zoom-in'
                        : 'cursor-zoom-out'
                  }`}
                />
                {card.mediaCaption && (
                  <div
                    className={`pointer-events-none absolute inset-x-0 bottom-0 z-10 rounded-b-lg pt-10 pb-3 px-4 bg-gradient-to-t from-[#10231A]/90 via-[#10231A]/65 via-60% to-transparent transition-opacity duration-200 ${
                      modalZoom > 1 ? 'opacity-0' : 'opacity-100'
                    }`}
                  >
                    <p className="text-[12px] sm:text-[13px] font-sans font-normal text-[#F7F5EE] text-center leading-snug line-clamp-2 max-w-xl mx-auto">
                      {card.mediaCaption}
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* Bottom zoom toolbar */}
            <div
              onClick={(e) => e.stopPropagation()}
              className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-20 flex flex-col items-center max-w-[92vw]"
            >
              <div className="inline-flex items-center gap-1 p-1 rounded-full bg-[#10231A]/90 backdrop-blur-md border border-white/20 shadow-[0_6px_20px_rgba(16,35,26,0.35)]">
                <button
                  type="button"
                  onClick={() => applyModalZoom(modalZoom - 0.5)}
                  disabled={modalZoom <= 1}
                  aria-label="Zoom out"
                  title="Zoom out (-)"
                  className="w-11 h-11 rounded-full flex items-center justify-center text-[#F7F5EE] hover:bg-white/15 disabled:opacity-40 disabled:hover:bg-transparent transition-colors cursor-pointer disabled:cursor-default focus-visible:outline-2 focus-visible:outline-white focus-visible:outline-offset-[-2px]"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={resetModalView}
                  aria-label={modalZoom > 1 ? 'Reset zoom to 100%' : 'Zoom level 100%'}
                  title="Reset zoom (0)"
                  className="min-h-[44px] min-w-[60px] px-3 rounded-full inline-flex items-center justify-center gap-1 text-[12px] font-mono font-medium tabular-nums text-[#F7F5EE] hover:bg-white/15 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-white focus-visible:outline-offset-[-2px]"
                >
                  {modalZoom > 1 && <RotateCcw className="w-3 h-3 shrink-0" />}
                  <span>{Math.round(modalZoom * 100)}%</span>
                </button>
                <button
                  type="button"
                  onClick={() => applyModalZoom(modalZoom + 0.5)}
                  disabled={modalZoom >= 3}
                  aria-label="Zoom in"
                  title="Zoom in (+)"
                  className="w-11 h-11 rounded-full flex items-center justify-center text-[#F7F5EE] hover:bg-white/15 disabled:opacity-40 disabled:hover:bg-transparent transition-colors cursor-pointer disabled:cursor-default focus-visible:outline-2 focus-visible:outline-white focus-visible:outline-offset-[-2px]"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
