/**
 * Phase 4: Interestingness filters, visual quality scoring, lead-image evaluation,
 * and kind-specific resolution floors.
 */

import { getMediaFlags, getResolutionFloors } from './mediaConfig.js';
import {
  isWikimediaUiArtifact,
  isWikimediaUiArtifactUrl,
  WIKIMEDIA_UI_NOISE_RE,
} from '../src/utils/mediaIdentity.js';

export const VISUAL_BLOCKLIST_REGEX =
  /\b(logo|flag|map|locator|coat[_ ]of[_ ]arms|signature|diagram|chart|icon|stub|wordmark|seal[_ ]of|emblem|insignia|symbol|blank[_ ]map|administrative[_ ]map|ambox|disambig|commons-logo|wikipedia|question[_ ]book)\b/i;

export const FILENAME_NOISE_REGEX =
  /(ambox|disambig|edit-|crystal_clear|icon|logo|flag[_ ]of|map[_ ]of|locator|coat[_ ]of[_ ]arms|signature|diagram|chart|wordmark|blank_map|stub|commons-logo|wikipedia|question[_ -]book|wiki[_ -]letter|merge-arrows|edit-clear|refimprove|unreferenced|citation[_ -]needed)/i;

export const GRAPHIC_OR_NUDITY_RE =
  /\b(corpse|dead bod(?:y|ies)|autopsy|mutilat\w*|gore|gory|decapitat\w*|severed|execution photo|bloodied|bloodbath|nude|nudity|naked|nsfw|genitalia|explicit|wounded bod(?:y|ies)|mass grave|lynching photo|victim bod(?:y|ies)|skeletal remains)\b/i;

export const SENSITIVE_MEDIA_EXTRA_BLOCK_RE =
  /\b(casualt\w*|victim\w*|skull|skeleton|gallows|guillotine|massacre|bombing|wreckage|grave|coffin|execution|torture|blood|wound\w*|corpse|hanging|hanged)\b/i;

export const HARD_UI_NOISE_RE = WIKIMEDIA_UI_NOISE_RE;

export const NON_SUBJECT_ICON_RE =
  /(?:^|[\s_./-])(logo|flag[_ ]of|coat[_ ]of[_ ]arms|seal[_ ]of|emblem|insignia|locator[_ ]map|blank[_ ]map|administrative[_ ]map|icon)(?:[\s_./-]|$)/i;

export function isFlagOrEmblemTopic(topicTitle?: string): boolean {
  return Boolean(
    topicTitle && /\b(flag|emblem|crest|coat of arms|seal|insignia|heraldry|logo|map)\b/i.test(topicTitle)
  );
}

export function classifyUnsafeMedia(input: {
  url?: string;
  title?: string;
  description?: string;
  categories?: string[];
  topicTitle?: string;
  sensitiveSubject?: boolean;
}): 'graphic' | 'non_subject' | null {
  const combined = `${input.url || ''} ${input.title || ''} ${input.description || ''} ${(input.categories || []).join(' ')}`;
  if (!combined.trim()) return null;
  if (GRAPHIC_OR_NUDITY_RE.test(combined)) return 'graphic';
  if (input.sensitiveSubject && SENSITIVE_MEDIA_EXTRA_BLOCK_RE.test(combined)) return 'graphic';
  if (
    isWikimediaUiArtifactUrl(input.url) ||
    isWikimediaUiArtifact(input.title) ||
    HARD_UI_NOISE_RE.test(combined)
  ) {
    return 'non_subject';
  }
  if (NON_SUBJECT_ICON_RE.test(combined) && !isFlagOrEmblemTopic(input.topicTitle)) {
    return 'non_subject';
  }
  return null;
}

export interface VisualScoreInput {
  url?: string;
  filename?: string;
  mime?: string;
  width?: number;
  height?: number;
  categories?: string[];
  description?: string;
  isPersonTopic?: boolean;
  topicTitle?: string;
  sensitiveSubject?: boolean;
}

export interface VisualScoreResult {
  score: number; // 0..1
  passed: boolean;
  reasons: string[];
  hasQualityTag: boolean;
}

export function extractCommonsQualityTags(categories: string[] = []): boolean {
  return categories.some((c) =>
    /(featured pictures|quality images|valued images|pictures of the day|picture of the year)/i.test(c)
  );
}

/**
 * Kind-specific resolution floor check (Phase 4):
 * Images >= 800x600 (tunable), Video >= 640x360 (tunable).
 * Unknown dimensions (0/missing) pass through gracefully.
 */
export function meetsResolutionFloor(
  info: { width?: number; height?: number } | null | undefined,
  kind: 'image' | 'video' = 'image'
): boolean {
  const w = Number(info?.width) || 0;
  const h = Number(info?.height) || 0;
  if (!w || !h) return true;
  const floors = getResolutionFloors();
  if (kind === 'video') {
    return w >= floors.videoMinWidth && h >= floors.videoMinHeight;
  }
  return w >= floors.imageMinWidth && h >= floors.imageMinHeight;
}

/**
 * Evaluates how visually compelling / photographic an image candidate is.
 * Penalizes SVGs, GIFs, diagrams, flags, maps, logos, coats of arms, signatures,
 * and boosts landscape framing, high resolution, and Commons Featured/Quality tags.
 */
export function computeVisualScore(input: VisualScoreInput): VisualScoreResult {
  const reasons: string[] = [];
  let score = 0.62;

  const mime = (input.mime || '').toLowerCase();
  const url = (input.url || '').toLowerCase();
  const fname = (input.filename || '').toLowerCase();
  const cats = (input.categories || []).map((c) => c.toLowerCase());
  const combinedMeta = `${fname} ${url} ${cats.join(' ')} ${(input.description || '').toLowerCase()}`;

  const unsafe = classifyUnsafeMedia({
    url: input.url,
    title: input.filename,
    description: input.description,
    categories: input.categories,
    topicTitle: input.topicTitle,
    sensitiveSubject: input.sensitiveSubject,
  });
  if (unsafe) {
    reasons.push(unsafe === 'graphic' ? 'graphic_or_nudity' : 'non_subject_icon');
    return { score: 0, passed: false, reasons, hasQualityTag: false };
  }

  // 1. MIME / extension penalties
  if (mime === 'image/svg+xml' || /\.svg(\?|$)/i.test(url)) {
    score -= 0.48;
    reasons.push('svg_vector');
  } else if (mime === 'image/gif' || /\.gif(\?|$)/i.test(url)) {
    score -= 0.25;
    reasons.push('gif_format');
  } else if (
    (mime === 'image/png' || /\.png(\?|$)/i.test(url)) &&
    /(diagram|chart|graph|map|scheme|timeline|logo|flag|formula)/i.test(combinedMeta)
  ) {
    score -= 0.35;
    reasons.push('png_diagram');
  }

  // 2. Blocklisted non-photographic / cliché types
  if (FILENAME_NOISE_REGEX.test(fname) || FILENAME_NOISE_REGEX.test(url)) {
    score -= 0.45;
    reasons.push('filename_blocklist');
  } else if (VISUAL_BLOCKLIST_REGEX.test(combinedMeta)) {
    score -= 0.32;
    reasons.push('metadata_blocklist');
  }

  if (cats.some((c) => /(locator maps|maps of|flags of|coats of arms|logos|signatures|diagrams|charts)/i.test(c))) {
    score -= 0.35;
    reasons.push('category_diagram_or_emblem');
  }

  // 3. Aspect ratio & pixel count
  const w = Number(input.width) || 0;
  const h = Number(input.height) || 0;
  if (w > 0 && h > 0) {
    const ratio = w / h;
    if (ratio >= 1.2 && ratio <= 2.05) {
      score += 0.14;
      reasons.push('landscape_framing');
    } else if (ratio >= 0.75 && ratio < 1.2) {
      score += 0.04;
    } else if (ratio < 0.55 || ratio > 2.8) {
      score -= 0.18;
      reasons.push('extreme_aspect');
    }

    const mp = (w * h) / 1_000_000;
    if (mp >= 2.0) {
      score += 0.12;
      reasons.push('high_megapixels');
    } else if (mp >= 0.75) {
      score += 0.06;
    } else if (mp < 0.35) {
      score -= 0.18;
      reasons.push('low_pixel_count');
    }
  }

  // 4. Portrait check for non-person topics (e.g. a founder headshot on an institution/concept)
  if (
    input.isPersonTopic === false &&
    w > 0 &&
    h > 0 &&
    h > w * 1.15 &&
    /(portrait|headshot|bust of)/i.test(combinedMeta)
  ) {
    score -= 0.15;
    reasons.push('non_person_portrait');
  }

  // 5. Commons Featured / Quality / Valued signals
  const hasQualityTag = extractCommonsQualityTags(input.categories);
  if (hasQualityTag) {
    score += 0.22;
    reasons.push('commons_quality_tag');
  }

  const clamped = Math.max(0, Math.min(1, Number(score.toFixed(4))));
  const minVisualPass = getMediaFlags().visualFilters ? 0.38 : 0;

  return {
    score: clamped,
    passed: clamped >= minVisualPass,
    reasons,
    hasQualityTag,
  };
}

/**
 * Evaluates whether Wikipedia's lead thumbnail is visually interesting enough to
 * use as primary media instead of preferring a better article/category image.
 */
export function isLeadImageInteresting(input: VisualScoreInput): boolean {
  if (!getMediaFlags().visualFilters) return true;
  if (!input.url) return false;
  const result = computeVisualScore(input);
  return result.passed;
}
