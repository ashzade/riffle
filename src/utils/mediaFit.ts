import { unwrapProxyUrl } from './mediaIdentity';

/**
 * Consistent aspect/fit policy for Riffle media surfaces.
 *
 * - Editorial photography fills the frame cleanly with `object-cover object-[center_20%]`
 *   (protecting faces and upper subjects) as long as cropping stays moderate.
 * - Dense visual references (maps, diagrams, charts, schematics, timelines, SVGs)
 *   always render with `object-contain` so no labels, legends, axes, or borders clip.
 * - Extreme aspect-ratio images (panoramas, tall posters/scans) also switch to
 *   `object-contain` once the crop factor exceeds `MAX_COVER_CROP_FACTOR`.
 */
export const MAX_COVER_CROP_FACTOR = 1.85;
export const EXTREME_WIDE_RATIO = 2.2;
export const EXTREME_TALL_RATIO = 0.5;
export const MIN_FULLBLEED_IMAGE_WIDTH = 600;
export const MIN_FULLBLEED_IMAGE_HEIGHT = 450;

export type MediaFitMode = 'cover' | 'contain';

export interface MediaFitInput {
  url?: string | null;
  caption?: string | null;
  naturalWidth?: number | null;
  naturalHeight?: number | null;
  containerWidth?: number | null;
  containerHeight?: number | null;
}

export interface MediaFitPolicy {
  fitMode: MediaFitMode;
  isDenseVisual: boolean;
  isSvg: boolean;
  /** True when transparent diagram/map artwork should sit on a light neutral plate. */
  showLightPlate: boolean;
  /**
   * 'labeled' — subtle "Inspect" trigger for dense maps/diagrams.
   * 'icon'    — quiet icon-only expand button for heavily cropped non-dense assets.
   * 'hover'   — unobtrusive hover/focus cue on standard well-fitted photos.
   */
  zoomTrigger: 'labeled' | 'icon' | 'hover';
  objectPosition: 'center_20%' | 'center';
  cropFactor: number | null;
}

const SVG_EXT_RE = /\.svgz?(\?|#|$)/i;

/**
 * High-precision tokens indicating structured/labeled reference imagery in a filename.
 * Matches underscore/hyphen/dot/space delimited segments (common Wikimedia naming).
 */
const DENSE_FILENAME_RE =
  /(?:^|[\s_\-./(])(map|maps|diagram|diagrams|chart|charts|graph|graphs|schematic|schematics|infographic|blueprint|floor[\s_-]?plan|cross[\s_-]?section|timeline|flowchart|cladogram|phylogen(?:y|etic)|anatomy|anatomical|circuit|locator|route[\s_-]?map|atlas|topograph(?:y|ic)|geolog(?:y|ical)|bathymetr(?:y|ic)|histogram|boxplot|box[\s_-]?plot|scatter[\s_-]?plot|spectrum|phase[\s_-]?diagram|venn|orbit(?:al)?[\s_-]?(?:diagram|map|path)?|trajectory|elevation[\s_-]?(?:map|profile)|distribution[\s_-]?map|range[\s_-]?map|campaign[\s_-]?map|location[\s_-]?map|isotherm|isobar)(?:$|[\s_\-./),])/i;

/**
 * High-precision caption phrases indicating dense maps, diagrams, or data graphics.
 */
const DENSE_CAPTION_RE =
  /\b(map|maps|diagram|diagrams|chart|charts|graph|graphs|schematic|schematics|infographic|blueprint|floor\s+plan|cross[- ]section|timeline|flowchart|cladogram|phylogen(?:y|etic)|circuit\s+diagram|locator\s+map|topograph(?:y|ic)\s+map|geolog(?:y|ical)\s+map|route\s+map|anatomical\s+(?:diagram|chart|illustration)|phase\s+diagram|venn\s+diagram|scatter\s+plot|histogram|bar\s+chart|pie\s+chart|line\s+chart|orbital\s+(?:diagram|path)|trajectory\s+(?:map|diagram)|distribution\s+map|range\s+map|location\s+map|family\s+tree|tree\s+diagram|cutaway)\b/i;

function extractFilenameSegment(rawUrl?: string | null): string {
  if (!rawUrl) return '';
  const unwrapped = unwrapProxyUrl(rawUrl);
  const withoutQuery = unwrapped.split(/[?#]/)[0];
  const lastSlash = withoutQuery.lastIndexOf('/');
  const segment = lastSlash >= 0 ? withoutQuery.slice(lastSlash + 1) : withoutQuery;
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function isSvgMediaUrl(rawUrl?: string | null): boolean {
  if (!rawUrl) return false;
  return SVG_EXT_RE.test(unwrapProxyUrl(rawUrl));
}

/**
 * Returns true when URL or caption clearly indicates a dense map, diagram,
 * chart, schematic, timeline, or SVG graphic whose labels must never be cropped.
 */
export function isDenseVisualMedia(url?: string | null, caption?: string | null): boolean {
  if (isSvgMediaUrl(url)) return true;
  const filename = extractFilenameSegment(url);
  if (filename && DENSE_FILENAME_RE.test(filename)) return true;
  if (caption && DENSE_CAPTION_RE.test(caption)) return true;
  return false;
}

function positiveFinite(value?: number | null): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Computes the single locked aspect/fit decision for an image card.
 */
export function resolveMediaFitPolicy(input: MediaFitInput): MediaFitPolicy {
  const isSvg = isSvgMediaUrl(input.url);
  const isDenseVisual = isDenseVisualMedia(input.url, input.caption);

  const natW = positiveFinite(input.naturalWidth);
  const natH = positiveFinite(input.naturalHeight);
  const boxW = positiveFinite(input.containerWidth);
  const boxH = positiveFinite(input.containerHeight);

  const naturalRatio = natW && natH ? natW / natH : null;
  const containerRatio = boxW && boxH ? boxW / boxH : null;

  const cropFactor =
    naturalRatio && containerRatio
      ? Math.max(naturalRatio / containerRatio, containerRatio / naturalRatio)
      : null;

  const isExtremeRatio =
    naturalRatio !== null &&
    (naturalRatio >= EXTREME_WIDE_RATIO || naturalRatio <= EXTREME_TALL_RATIO);
  const exceedsCropLimit = cropFactor !== null && cropFactor > MAX_COVER_CROP_FACTOR;

  const fitMode: MediaFitMode =
    isDenseVisual || exceedsCropLimit || (cropFactor === null && isExtremeRatio)
      ? 'contain'
      : 'cover';

  const zoomTrigger: MediaFitPolicy['zoomTrigger'] = isDenseVisual
    ? 'labeled'
    : fitMode === 'contain'
      ? 'icon'
      : 'hover';

  return {
    fitMode,
    isDenseVisual,
    isSvg,
    showLightPlate: isSvg || isDenseVisual,
    zoomTrigger,
    objectPosition: fitMode === 'cover' ? 'center_20%' : 'center',
    cropFactor,
  };
}

/**
 * Returns true when a loaded raster image is too small for crisp full-bleed
 * display and should trigger a replacement fetch. SVGs and unknown sizes
 * return false.
 */
export function isLowResolutionImage(input: {
  url?: string | null;
  naturalWidth?: number | null;
  naturalHeight?: number | null;
}): boolean {
  if (isSvgMediaUrl(input.url)) return false;
  const w = positiveFinite(input.naturalWidth);
  const h = positiveFinite(input.naturalHeight);
  if (w === null || h === null) return false;
  return w < MIN_FULLBLEED_IMAGE_WIDTH || h < MIN_FULLBLEED_IMAGE_HEIGHT;
}
