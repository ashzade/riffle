/**
 * Shared canonical media identity & normalization utilities (browser + Node).
 *
 * Ensures that reporting ANY representation of an asset (proxied URL,
 * Wikimedia thumbnail vs full-res file, URL with utm_* tracking params,
 * YouTube video id vs i.ytimg.com thumbnail) suppresses ALL representations
 * consistently across client and server.
 */

const TRACKING_QUERY_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'retry',
]);

/** Pure-JS synchronous SHA-256 (works in both browser and Node without crypto imports). */
function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const W = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      W[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  return Array.from(H)
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

export function unwrapProxyUrl(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/api/proxy-image?') || trimmed.startsWith('/api/proxy-video?')) {
    const qIdx = trimmed.indexOf('?');
    if (qIdx !== -1) {
      const params = new URLSearchParams(trimmed.slice(qIdx + 1));
      const inner = params.get('url');
      if (inner) return inner.trim();
    }
  }
  return trimmed;
}

export function normalizeMediaUrl(raw: string): string {
  const unwrapped = unwrapProxyUrl(raw);
  if (!unwrapped) return '';
  if (!/^https?:\/\//i.test(unwrapped)) return unwrapped;

  try {
    const u = new URL(unwrapped);
    u.hash = '';
    for (const key of Array.from(u.searchParams.keys())) {
      if (TRACKING_QUERY_PARAMS.has(key.toLowerCase())) {
        u.searchParams.delete(key);
      }
    }
    return u.toString();
  } catch {
    return unwrapped;
  }
}

/** Extensions a `<video>` element can be pointed at. */
const VIDEO_EXT_RE = /\.(mp4|m4v|webm|ogv|ogg|mov)(\?|#|$)/i;
/** Extensions that are always stills (never playable video). */
const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|avif|bmp|svg)(\?|#|$)/i;

/**
 * Whether a URL names a playable video file rather than a still/poster.
 * Unknown schemes (YouTube watch pages, `yt:<id>`, extension-less CDN paths)
 * are deliberately NOT video files — callers decide what to do with them.
 */
export function isVideoFileUrl(raw?: string | null): boolean {
  const s = unwrapProxyUrl(raw || '');
  if (!s) return false;
  if (IMAGE_EXT_RE.test(s)) return false;
  return VIDEO_EXT_RE.test(s);
}

/** Whether a URL names an image (a poster / still), not a video stream. */
export function isImageUrl(raw?: string | null): boolean {
  const s = unwrapProxyUrl(raw || '');
  return Boolean(s) && IMAGE_EXT_RE.test(s);
}

/**
 * Canonical pattern for Wikipedia/Wikimedia maintenance, template, protection,
 * stub, and interface chrome files that must never render as card media
 * (e.g. `Question_book-new.svg`, `Ambox_important.svg`, `Commons-logo.svg`,
 * `Edit-clear.svg`, `Merge-arrows.svg`, `Wiki_letter_w.svg`, `Padlock.svg`).
 *
 * Anchored on filename/path token boundaries so ordinary article titles and
 * editorial photographs are unaffected.
 */
export const WIKIMEDIA_UI_NOISE_RE =
  /(?:^|[\s_./:-])(?:ambox(?:[ _-][a-z0-9_-]+)?|ombox(?:[ _-][a-z0-9_-]+)?|cmbox(?:[ _-][a-z0-9_-]+)?|tmbox(?:[ _-][a-z0-9_-]+)?|fmbox(?:[ _-][a-z0-9_-]+)?|imbox(?:[ _-][a-z0-9_-]+)?|dmbox(?:[ _-][a-z0-9_-]+)?|disambig(?:uation)?(?:[ _-](?:gray|blue|red|icon|colour|color))?|question[ _-]book(?:[ _-][a-z0-9_-]*)?|text[ _-]document[ _-]with[ _-]red[ _-]question[ _-]mark|wiki[ _-]letter[ _-][a-z0-9]|commons-logo|wikipedia-logo|wikipedia[ _-]puzzle|wikisource-logo|wikidata-logo|wiktionary-logo|wikiquote-logo|wikibooks-logo|wikinews-logo|wikivoyage-logo|wikiversity-logo|wikispecies-logo|mediawiki-\d{4}-logo|mediawiki-logo|wikimedia-logo|favicon|wordmark|edit-icon|edit-clear(?:[ _-][a-z0-9_-]*)?|crystal[ _-]clear(?:[ _-][a-z0-9_-]*)?|stub[ _-]icon|puzzle[ _-]stub|portal-puzzle|placeholder|merge-arrows(?:[ _-][a-z0-9_-]*)?|mergefrom|mergeto|splitsection|symbol[ _-](?:question|delete|support|oppose|neutral|keep|merge|wait|comment|information|warning|star|dot|voting|redirect)(?:[ _-][a-z0-9_-]*)?|padlock-(?:silver|gold|olive|red|blue|green|pink|black|gray|grey|icon)(?:[ _-][a-z0-9_-]*)?|semi-protection-shackle|full-protection-shackle|move-protection-shackle|cascade-protection-shackle|oojs[ _-]ui[ _-]icon[ _-][a-z0-9_-]*|broom[ _-]icon|folder[ _-]hexagonal[ _-]icon|nuvola[ _-]apps[ _-][a-z0-9_-]*|tango[ _-](?:style|icon)[ _-][a-z0-9_-]*|gnome-mime[ _-][a-z0-9_-]*|loudspeaker(?:\.svg|[ _-](?:rtl|ltr|icon))|speaker[ _-]icon|translation[ _-]arrow|red[ _-]question[ _-]mark|blue[ _-]pencil|dialog-warning|emblem-important|info[ _-]simple|info[ _-]non-talk|unbalanced[ _-]scales|increase[ _-]negative|decrease[ _-]positive|steady2|clock[ _-]icon|magnifying[ _-]glass[ _-]icon|refimprove|unreferenced|citation[ _-]needed|notice[ _-]icon|warning[ _-]icon)(?:$|[?#.]|[\s_./-])/i;

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * True when a bare filename or `File:` title names a Wikimedia UI/maintenance
 * artifact rather than topical media.
 */
export function isWikimediaUiArtifact(name?: string | null): boolean {
  if (!name || typeof name !== 'string') return false;
  const cleaned = decodeSafe(name).replace(/^File:/i, '').trim();
  if (!cleaned) return false;
  return WIKIMEDIA_UI_NOISE_RE.test(cleaned);
}

/**
 * True when a media URL (raw, thumbnail, or `/api/proxy-image?url=...`) points
 * to a Wikimedia UI/maintenance artifact like `Question_book-new.svg`.
 */
export function isWikimediaUiArtifactUrl(raw?: string | null): boolean {
  if (!raw || typeof raw !== 'string') return false;
  const unwrapped = unwrapProxyUrl(raw);
  if (!unwrapped) return false;
  const wikimediaKey = extractWikimediaFileKey(unwrapped);
  if (wikimediaKey) {
    const file = wikimediaKey.replace(/^commons-file:/, '');
    if (isWikimediaUiArtifact(file)) return true;
  }
  const pathPart = unwrapped.split(/[?#]/)[0];
  const segments = pathPart.split('/').filter(Boolean);
  for (const seg of segments.slice(-2)) {
    const bare = decodeSafe(seg).replace(/^\d+px-/, '');
    if (isWikimediaUiArtifact(bare)) return true;
  }
  return false;
}

export function extractYouTubeVideoId(raw: string): string | null {
  const s = unwrapProxyUrl(raw);
  if (!s) return null;
  if (s.startsWith('yt:')) {
    const id = s.slice(3).trim();
    return /^[a-zA-Z0-9_-]{6,20}$/.test(id) ? id : null;
  }
  try {
    const u = new URL(s);
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'i.ytimg.com' || host === 'img.youtube.com') {
      const m = u.pathname.match(/^\/vi(?:_webp)?\/([a-zA-Z0-9_-]{6,20})\//);
      if (m) return m[1];
    }
    if (host === 'youtube.com' || host === 'youtube-nocookie.com' || host === 'm.youtube.com') {
      const embedMatch = u.pathname.match(/^\/embed\/([a-zA-Z0-9_-]{6,20})/);
      if (embedMatch) return embedMatch[1];
      const vParam = u.searchParams.get('v');
      if (vParam && /^[a-zA-Z0-9_-]{6,20}$/.test(vParam)) return vParam;
    }
    if (host === 'youtu.be') {
      const id = u.pathname.replace(/^\/+/, '').split('/')[0];
      if (/^[a-zA-Z0-9_-]{6,20}$/.test(id)) return id;
    }
  } catch {
    // Non-URL string
  }
  return null;
}

export function extractWikimediaFileKey(raw: string): string | null {
  const normalized = normalizeMediaUrl(raw);
  if (!/^https?:\/\//i.test(normalized)) return null;
  try {
    const u = new URL(normalized);
    const host = u.hostname.toLowerCase();
    if (!host.endsWith('wikimedia.org') && !host.endsWith('wikipedia.org')) {
      return null;
    }
    const parts = u.pathname.split('/').filter(Boolean);
    const thumbIdx = parts.indexOf('thumb');
    let filename = '';
    if (thumbIdx !== -1 && parts.length >= thumbIdx + 4) {
      // /wikipedia/commons/thumb/<h1?>/<h2?>/<OriginalFile>/<size>px-<ThumbFile>
      // Note: page1-960px-... for pdf/djvu still sits under <OriginalFile>
      filename = parts[parts.length - 2] || '';
    } else if (parts.includes('commons') || parts.includes('en')) {
      filename = parts[parts.length - 1] || '';
    }
    if (!filename) return null;
    let decoded = filename;
    try {
      decoded = decodeURIComponent(filename);
    } catch {
      // Keep raw segment if malformed percent-encoding
    }
    const cleaned = decoded.replace(/^\d+px-/, '').trim().toLowerCase();
    return cleaned ? `commons-file:${cleaned}` : null;
  } catch {
    return null;
  }
}

/**
 * Extracts source-specific canonical IDs (Phase 6.2) so reporting or failing
 * one representation (thumb, cropped, CDN edge) suppresses every representation
 * of that underlying asset.
 */
export function extractSourceCanonicalKey(raw: string): string | null {
  const normalized = normalizeMediaUrl(raw);
  if (!normalized) return null;

  // Allow direct canonical ids like ia:..., loc:..., openverse:..., pexels:..., pixabay:...
  if (/^(ia|loc|openverse|met|artic|rijks|cma|inat|gbif|nasa|esa|eso|noaa|usgs|pexels|pixabay|smithsonian):[a-zA-Z0-9._-]+$/i.test(normalized)) {
    return normalized.toLowerCase();
  }

  if (!/^https?:\/\//i.test(normalized)) return null;
  try {
    const u = new URL(normalized);
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    const path = u.pathname;

    // Internet Archive: archive.org/download/<identifier>/<file> or archive.org/details/<identifier>
    if (host === 'archive.org' || host.endsWith('.archive.org')) {
      const m = path.match(/^\/(?:download|details|embed)\/([^/]+)/i);
      if (m) return `ia:${m[1].toLowerCase()}`;
    }

    // Openverse API / live image URLs
    if (host === 'api.openverse.org' || host === 'api.openverse.engineering') {
      const m = path.match(/\/(?:images|thumbs)\/([a-f0-9-]{8,})/i);
      if (m) return `openverse:${m[1].toLowerCase()}`;
    }

    // Library of Congress: tile.loc.gov or loc.gov/item/<id>
    if (host === 'loc.gov' || host.endsWith('.loc.gov')) {
      const itemM = path.match(/\/item\/([^/]+)/i);
      if (itemM) return `loc:${itemM[1].toLowerCase()}`;
      const tileM = path.match(/\/image-services\/iiif\/([^/]+)/i);
      if (tileM) return `loc:${tileM[1].toLowerCase()}`;
    }

    // NASA Images API: images-assets.nasa.gov/(image|video)/<nasa_id>/...
    if (host === 'images-assets.nasa.gov') {
      const m = path.match(/^\/(?:image|video)\/([^/]+)/i);
      if (m) return `nasa:${m[1].toLowerCase()}`;
    }

    // Smithsonian: ids.si.edu/ids/deliveryService?id=<id>
    if (host === 'ids.si.edu') {
      const id = u.searchParams.get('id');
      if (id) return `smithsonian:${id.toLowerCase()}`;
    }

    // Art Institute of Chicago IIIF: www.artic.edu/iiif/2/<image_id>/...
    if (host === 'artic.edu' && path.includes('/iiif/')) {
      const m = path.match(/\/iiif\/\d+\/([^/]+)/i);
      if (m) return `artic:${m[1].toLowerCase()}`;
    }

    // Met Museum: images.metmuseum.org/CRDImages/.../<filename>
    if (host === 'images.metmuseum.org') {
      const seg = path.split('/').filter(Boolean).pop();
      if (seg) return `met:${seg.toLowerCase()}`;
    }

    // Rijksmuseum CDN (lh3.googleusercontent.com or rijksmuseum.nl)
    if (host === 'rijksmuseum.nl') {
      const m = path.match(/\/collection\/([^/]+)/i);
      if (m) return `rijks:${m[1].toLowerCase()}`;
    }

    // Cleveland Museum of Art
    if (host === 'openaccess-cdn.clevelandart.org') {
      const seg = path.split('/').filter(Boolean)[0];
      if (seg) return `cma:${seg.toLowerCase()}`;
    }

    // iNaturalist: inaturalist-open-data.s3.amazonaws.com/photos/<id>/... or static.inaturalist.org/photos/<id>/...
    if (host.includes('inaturalist')) {
      const m = path.match(/\/photos\/(\d+)\//i);
      if (m) return `inat:${m[1]}`;
    }

    // Pexels video / image: videos.pexels.com/video-files/<id>/... or images.pexels.com/photos/<id>/...
    if (host.endsWith('pexels.com')) {
      const m = path.match(/\/(?:video-files|photos)\/(\d+)\b/i);
      if (m) return `pexels:${m[1]}`;
    }

    // Pixabay: cdn.pixabay.com/.../<slug>-<id> or player.vimeo/pixabay
    if (host.endsWith('pixabay.com')) {
      const m = path.match(/-(\d+)(?:_\d+)?\.[a-z0-9]+$/i) || path.match(/\/(\d+)\b/);
      if (m) return `pixabay:${m[1]}`;
    }

    // ESA / ESO / Webb / NOAA / USGS
    if (host.endsWith('esa.int') || host.endsWith('esahubble.org') || host.endsWith('eso.org') || host.endsWith('webbtelescope.org')) {
      const seg = path.split('/').filter(Boolean).pop();
      if (seg) return `${host.split('.')[0]}:${seg.toLowerCase()}`;
    }
  } catch {
    // Malformed URL
  }
  return null;
}

/**
 * Extracts all canonical lookup keys for a single URL or canonical media id.
 */
export function extractMediaKeys(raw?: string | null): string[] {
  if (!raw || typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];

  const keys = new Set<string>();
  keys.add(trimmed);

  const unwrapped = unwrapProxyUrl(trimmed);
  if (unwrapped) keys.add(unwrapped);

  const normalized = normalizeMediaUrl(unwrapped);
  if (normalized) keys.add(normalized);

  const ytId = extractYouTubeVideoId(unwrapped);
  if (ytId) keys.add(`yt:${ytId}`);

  const commonsKey = extractWikimediaFileKey(unwrapped);
  if (commonsKey) keys.add(commonsKey);

  const sourceKey = extractSourceCanonicalKey(unwrapped);
  if (sourceKey) keys.add(sourceKey);

  return Array.from(keys);
}

export interface MediaBearingFields {
  videoUrl?: string | null;
  mediaUrl?: string | null;
  imageUrl?: string | null;
  videoThumbnailUrl?: string | null;
  youtubeVideoId?: string | null;
}

/**
 * Extracts all canonical lookup keys across every media field on a card/fact.
 */
export function extractCardMediaKeys(item: MediaBearingFields): string[] {
  const keys = new Set<string>();
  const addAll = (val?: string | null) => {
    for (const k of extractMediaKeys(val)) {
      keys.add(k);
    }
  };

  addAll(item.videoUrl);
  if (item.youtubeVideoId) {
    addAll(`yt:${item.youtubeVideoId}`);
  }
  addAll(item.mediaUrl);
  addAll(item.imageUrl);
  addAll(item.videoThumbnailUrl);

  return Array.from(keys);
}

/**
 * Deterministic, Firestore-safe document ID (`^[a-zA-Z0-9_-]+$`, max 128 chars)
 * for a canonical media identifier.
 */
export function mediaReportDocId(mediaId: string): string {
  const normalized = normalizeMediaUrl(mediaId) || mediaId.trim();
  return `rm_${sha256Hex(normalized).slice(0, 40)}`;
}
