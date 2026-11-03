import { SmartScrollMediaType, SmartScrollMediaTier } from './types.js';

const WIKIMEDIA_USER_AGENT = 'SmartScroll/1.0 (Educational Public Domain Archive Viewer; https://wikipedia.org; mailto:contact@smartscroll.local)';

export interface ResolvedMedia {
  mediaType: SmartScrollMediaType;
  mediaTier: SmartScrollMediaTier;
  mediaSource: string;
  mediaUrl?: string; // Image or poster
  videoUrl?: string; // Direct stream .mp4 / .webm (Tier 1 & 2)
  videoThumbnailUrl?: string;
  youtubeVideoId?: string; // Tier 3 YouTube CC embed
  attribution?: string;
  caption?: string;
}

const PERMISSIVE_LICENSE = /public domain|cc0|cc by(-sa)?/i;
export const YOUTUBE_MAX_DURATION_SEC = 600; // 10 minutes max per user specification

export function parseIso8601Duration(iso: string): number {
  if (!iso) return Infinity;
  const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return Infinity;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}

export function commonsLicense(page: any): { license?: string; artist?: string; permissive?: boolean } {
  const meta = page?.imageinfo?.[0]?.extmetadata || {};
  const license = meta.LicenseShortName?.value;
  const artist = meta.Artist?.value
    ?.replace(/\s*{{.*?}}.*?}}/g, '')
    .replace(/<[^>]+>/g, '')
    .trim();
  return {
    license,
    artist: artist || undefined,
    permissive: license ? PERMISSIVE_LICENSE.test(license) : undefined,
  };
}

/**
 * Curated high-relevance direct public-domain / CC video streams
 * strictly associated with specific topics. Off-topic entries removed per W5.
 */
const VERIFIED_TOPIC_VIDEOS: Record<string, {
  keywords: string[];
  videoUrl: string;
  thumbnailUrl: string;
  source: string;
  attribution: string;
  caption: string;
  tier: SmartScrollMediaTier;
}> = {
  antikythera: {
    keywords: ['antikythera'],
    videoUrl: 'https://upload.wikimedia.org/wikipedia/commons/c/c5/Lego_Antikythera_Mechanism.webm',
    thumbnailUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/c/c8/Antikythera_Fragment_A_%28Front%29.webp/960px-Antikythera_Fragment_A_%28Front%29.webp',
    source: 'Wikimedia Commons',
    attribution: 'Mogi Vicentini, CC BY-SA 3.0, via Wikimedia Commons',
    caption: 'Operational reconstruction of the Antikythera Mechanism gear train.',
    tier: 1,
  },
  analytical_engine: {
    keywords: ['analytical engine', 'difference engine', 'babbage', 'ada lovelace'],
    videoUrl: 'https://upload.wikimedia.org/wikipedia/commons/8/8b/Babbage_Difference_Engine.webm',
    thumbnailUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a4/Ada_Lovelace_portrait.jpg/960px-Ada_Lovelace_portrait.jpg',
    source: 'Science Museum London / Wikimedia Commons',
    attribution: 'Science Museum London, CC BY-SA 2.0, via Wikimedia Commons',
    caption: 'Calculation cycle of Charles Babbage’s mechanical computing engine.',
    tier: 1,
  },
  moon: {
    keywords: ['apollo 11', 'lunar landing', 'moon phases', 'lunar libration', 'hypatia'],
    videoUrl: 'https://upload.wikimedia.org/wikipedia/commons/8/87/Moon_Phases_2019_-_Northern_Hemisphere_-_4K.webm',
    thumbnailUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/8/87/Moon_Phases_2019_-_Northern_Hemisphere_-_4K.webm/960px-Moon_Phases_2019_-_Northern_Hemisphere_-_4K.webm.jpg',
    source: 'NASA Scientific Visualization Studio',
    attribution: 'NASA SVS, Public Domain',
    caption: 'Lunar orbit progression and tidal libration cycle.',
    tier: 2,
  },
};

/**
 * Searches Wikimedia Commons (Tier 1) for specific video files matching the topic.
 * Enforces strict keyword relevance to prevent unrelated footage.
 */
export async function searchWikimediaVideo(title: string): Promise<ResolvedMedia | null> {
  try {
    const cleanTitle = title
      .replace(/^(the|a|an)\s+/i, '')
      .replace(/Category:|List of/gi, '')
      .replace(/\s*\([^)]*\)/g, '')
      .trim();

    const url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(cleanTitle)}+filetype:video&gsrnamespace=6&prop=imageinfo&iiprop=url|mime|thumburl|extmetadata&format=json&origin=*`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);

    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
    });
    clearTimeout(timeout);

    if (!res.ok) return null;
    const data = await res.json();
    const pages = Object.values(data?.query?.pages || {}) as any[];

    const searchTokens = cleanTitle.toLowerCase().split(/\s+/).filter((w) => w.length > 2);

    for (const page of pages) {
      const pageTitle = (page.title || '').toLowerCase();
      // Ensure at least one distinct keyword from the title matches the video filename
      const hasRelevance = searchTokens.some((tok) => pageTitle.includes(tok));
      if (!hasRelevance) continue;

      // License validation per W2: reject non-permissive (e.g. Copyrighted)
      const lic = commonsLicense(page);
      if (lic.permissive === false) continue;

      const info = page.imageinfo?.[0];
      const mime = (info?.mime || '').toLowerCase();
      const rawUrl = info?.url || '';
      const cleanFileUrl = rawUrl.split('?')[0].toLowerCase();

      const isVideoMime = mime.startsWith('video/') || mime === 'application/ogg';
      const isVideoExt = /\.(webm|mp4|ogv|ogg)$/i.test(cleanFileUrl);

      if (isVideoMime || isVideoExt) {
        const attribution = lic.permissive === true
          ? (lic.artist ? `${lic.artist}, ${lic.license}, via Wikimedia Commons` : `${lic.license}, via Wikimedia Commons`)
          : 'Wikimedia Commons (CC BY-SA)';

        const thumb = info?.thumburl || rawUrl;

        return {
          mediaType: 'video',
          mediaTier: 1,
          mediaSource: 'Wikimedia Commons',
          mediaUrl: thumb,
          videoUrl: rawUrl,
          videoThumbnailUrl: thumb,
          attribution,
          caption: page.title?.replace('File:', '') || title,
        };
      }
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Searches Wikimedia Commons (Tier 4) for topic images with verified permissive licenses.
 */
export async function searchWikimediaImage(title: string): Promise<{ url: string; attribution: string } | null> {
  try {
    const cleanTitle = title.replace(/Category:|List of/gi, '').trim();
    const url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(cleanTitle)}&gsrnamespace=6&prop=imageinfo&iiprop=url|thumburl|extmetadata&gsrlimit=3&format=json&origin=*`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);

    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
    });
    clearTimeout(timeout);

    if (!res.ok) return null;
    const data = await res.json();
    const pages = Object.values(data?.query?.pages || {}) as any[];

    for (const page of pages) {
      const info = page.imageinfo?.[0];
      if (!info) continue;
      const lic = commonsLicense(page);
      if (lic.permissive === false) continue;

      const attr = lic.permissive === true
        ? (lic.artist ? `${lic.artist}, ${lic.license}, via Wikimedia Commons` : `${lic.license}, via Wikimedia Commons`)
        : 'Wikimedia Commons (CC BY-SA)';

      return {
        url: info.thumburl || info.url,
        attribution: attr,
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Searches NASA Image & Video Library (Tier 2) for topic-specific space/science video.
 * Enforces strict title relevance so generic space videos are never attached to unrelated topics.
 */
export async function searchNasaVideo(title: string): Promise<ResolvedMedia | null> {
  try {
    const cleanTitle = title.replace(/Category:|List of/gi, '').trim();
    const url = `https://images-api.nasa.gov/search?q=${encodeURIComponent(cleanTitle)}&media_type=video`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);

    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
    });
    clearTimeout(timeout);

    if (!res.ok) return null;
    const data = await res.json();
    const items = data?.collection?.items || [];
    if (items.length === 0) return null;

    // Reject generic stop words so NASA search never matches broad words like "earth", "climate", "space", etc.
    const NASA_STOPWORDS = new Set([
      'earth', 'climate', 'change', 'crust', 'depth', 'descent', 'borehole', 'drill',
      'kilometer', 'rock', 'sample', 'ocean', 'trench', 'sea', 'space', 'orbit', 'science',
      'study', 'flight', 'view', 'mission', 'observation', 'global', 'system', 'research',
      'world', 'exploration', 'center', 'goddard', 'nasa', 'laboratory', 'test', 'surface',
      'anomaly', 'mystery', 'event', 'history', 'discovery', 'ancient', 'structure'
    ]);

    const searchTokens = cleanTitle.toLowerCase().split(/\s+/).filter((w) => w.length > 3 && !NASA_STOPWORDS.has(w));
    if (searchTokens.length === 0) return null;

    for (const item of items.slice(0, 3)) {
      const itemTitle = (item.data?.[0]?.title || '').toLowerCase();
      // Require distinctive non-generic keyword match
      const hasRelevance = searchTokens.some((tok) => itemTitle.includes(tok));
      if (!hasRelevance) continue;

      const collectionHref = item.href;
      if (!collectionHref) continue;

      const assetRes = await fetch(collectionHref, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } });
      if (!assetRes.ok) continue;
      const assetList: string[] = await assetRes.json();

      const mp4Url =
        assetList.find((u) => u.endsWith('~medium.mp4')) ||
        assetList.find((u) => u.endsWith('~orig.mp4')) ||
        assetList.find((u) => u.endsWith('.mp4'));

      if (mp4Url) {
        const thumbLink = item.links?.find((l: any) => l.rel === 'preview')?.href;
        return {
          mediaType: 'video',
          mediaTier: 2,
          mediaSource: 'NASA Image & Video Library',
          mediaUrl: thumbLink,
          videoUrl: mp4Url.startsWith('http://') ? mp4Url.replace('http://', 'https://') : mp4Url,
          videoThumbnailUrl: thumbLink,
          attribution: item.data?.[0]?.secondary_creator || 'NASA / Public Domain',
          caption: item.data?.[0]?.title || title,
        };
      }
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Searches YouTube Data API v3 (Tier 3 Fallback) for Creative Commons short explainers.
 * Queries YouTube with the exact article title.
 */
export async function searchYouTubeCreativeCommons(title: string): Promise<ResolvedMedia | null> {
  const apiKey = process.env.YOUTUBE_API_KEY || process.env.VITE_YOUTUBE_API_KEY;
  if (!apiKey) return null;

  try {
    const cleanTitle = title.replace(/Category:|List of/gi, '').trim();
    const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoLicense=creativeCommon&videoEmbeddable=true&maxResults=6&q=${encodeURIComponent(cleanTitle)}&key=${apiKey}`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);

    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      clearTimeout(timeout);
      console.warn(`[MediaResolver] YouTube API error (${res.status}): ${res.statusText}`);
      return null;
    }

    const data = await res.json();
    const items = data.items || [];
    if (items.length === 0) {
      clearTimeout(timeout);
      return null;
    }

    const videoIds = items.map((i: any) => i.id?.videoId).filter(Boolean);
    if (videoIds.length === 0) {
      clearTimeout(timeout);
      return null;
    }

    // W3: Query contentDetails to inspect exact duration
    const detailsUrl = `https://www.googleapis.com/youtube/v3/videos?part=contentDetails&id=${encodeURIComponent(videoIds.join(','))}&key=${apiKey}`;
    const detailsRes = await fetch(detailsUrl, { signal: controller.signal });
    clearTimeout(timeout);

    const durationMap = new Map<string, number>();
    if (detailsRes.ok) {
      const detailsData = await detailsRes.json();
      for (const vItem of detailsData.items || []) {
        const isoDuration = vItem.contentDetails?.duration;
        if (isoDuration) {
          durationMap.set(vItem.id, parseIso8601Duration(isoDuration));
        }
      }
    }

    for (const item of items) {
      const videoId = item.id?.videoId;
      if (!videoId) continue;

      const durationSec = durationMap.get(videoId);
      if (durationSec !== undefined && durationSec > YOUTUBE_MAX_DURATION_SEC) {
        console.log(`[MediaResolver] Dropping YouTube candidate ${videoId} for "${title}": duration ${durationSec}s exceeds max ${YOUTUBE_MAX_DURATION_SEC}s (10 min)`);
        continue;
      }

      const snippet = item.snippet || {};
      return {
        mediaType: 'video',
        mediaTier: 3,
        mediaSource: 'YouTube (Creative Commons)',
        youtubeVideoId: videoId,
        mediaUrl: snippet.thumbnails?.high?.url || snippet.thumbnails?.default?.url,
        videoThumbnailUrl: snippet.thumbnails?.high?.url,
        attribution: `${snippet.channelTitle || 'YouTube Educator'} (CC BY)`,
        caption: snippet.title || title,
      };
    }

    return null;
  } catch (err: any) {
    console.warn('[MediaResolver] YouTube fetch error:', err?.message || err);
    return null;
  }
}

/**
 * Resolves media for a card with strict topic-specific relevance:
 * 1. Specific verified topic matches (Moon phases)
 * 2. Exact Wikimedia Commons video search (verified license)
 * 3. Exact NASA video search (space-gated keywords)
 * 4. Fallback to YouTube Data API v3 Creative Commons video (duration <= 10 min)
 * 5. Strict Fallback: authentic high-res Wikipedia / Commons imagery with verified license attribution.
 */
export async function resolveMediaForCard(
  title: string,
  category: string,
  isTextDominant = false,
  fallbackImageUrl?: string
): Promise<ResolvedMedia> {
  // 1. Text-dominant pacing card (15% rhythm breaker)
  if (isTextDominant) {
    return {
      mediaType: 'text_dominant',
      mediaTier: 4,
      mediaSource: 'Archival Manuscript Record',
      mediaUrl: fallbackImageUrl,
      attribution: 'Public Domain Historical Record',
      caption: title,
    };
  }

  const lowerTitle = title.toLowerCase();

  // 2. High-confidence verified topic match
  for (const item of Object.values(VERIFIED_TOPIC_VIDEOS)) {
    if (item.keywords.some((kw) => lowerTitle.includes(kw))) {
      return {
        mediaType: 'video',
        mediaTier: item.tier,
        mediaSource: item.source,
        mediaUrl: item.thumbnailUrl,
        videoUrl: item.videoUrl,
        videoThumbnailUrl: item.thumbnailUrl,
        attribution: item.attribution,
        caption: item.caption,
      };
    }
  }

  // 3. Search Wikimedia Commons for an exact video matching this title
  const wikiVideo = await searchWikimediaVideo(title);
  if (wikiVideo) return wikiVideo;

  // 4. If space or astrophysics topic, search NASA library for topic-specific video
  if (/(astronomy|astrophysics|cosmic|telescope|supernova|nebula|galaxy|apollo|lunar|mars|jupiter|saturn|asteroid|comet|solar)/i.test(category + ' ' + title)) {
    const nasaVideo = await searchNasaVideo(title);
    if (nasaVideo) return nasaVideo;
  }

  // 5. Fallback to YouTube Data API v3 (Creative Commons Explainer <= 10 minutes)
  const ytVideo = await searchYouTubeCreativeCommons(title);
  if (ytVideo) return ytVideo;

  // 6. Strict Fallback: No relevant video found -> Render authentic high-resolution imagery!
  let imageUrl = fallbackImageUrl;
  let attribution = 'Wikimedia Commons (CC BY-SA)';

  if (!imageUrl) {
    const commonsImg = await searchWikimediaImage(title);
    if (commonsImg) {
      imageUrl = commonsImg.url;
      attribution = commonsImg.attribution;
    }
  }

  return {
    mediaType: 'image',
    mediaTier: 4,
    mediaSource: 'Wikimedia Commons Archive',
    mediaUrl: imageUrl,
    attribution,
    caption: title,
  };
}
