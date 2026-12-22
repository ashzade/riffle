/**
 * Archive deck fidelity (V1 vision gap F-02, docs/v2/v1-gap-audit-and-plan.md).
 *
 * The permanent archive stores a topic as rows — one `topics` row plus an
 * ordered `topic_cards` slide list (hook, facts, summary). Before this module
 * the slide rows were rebuilt into a `RiffleCard` by hardcoding every fact to
 * `mediaType: 'text_dominant'`, dropping video slides, the dispute label, the
 * source provenance and the takeaways, and capping the deck at 20 slides. The
 * client then suppressed media it still had (a fact typed `text_dominant`
 * renders text-only), so every shared / retired / archive-only deep link lost
 * the images §5.2 promises ("each with its own relevant image") and the
 * myth/disputed labelling silently failed.
 *
 * `archiveDeckToCard()` is the single faithful slide→card mapping, exported
 * pure so the parity test (pool path vs archive path, same topic) runs without
 * Postgres. `deckExtrasFromCard()` is the matching ingest-side capture: the
 * fields a slide row cannot carry (media tier/source, aspect ratio, per-fact
 * labels, license, declared total) are stored on `topics.metadata.deckExtras`
 * so a later export round-trips them instead of inventing defaults.
 */
import type { RiffleCard, RiffleFact, RiffleMediaTier, RiffleMediaType } from './types.js';
import { MIN_FACTS } from './textUtils.js';
import { buildTakeaways, estimateReadSeconds } from './chronology.js';
import type { DisputeLabel } from './eligibility.js';
import {
  extractYouTubeVideoId,
  isImageUrl,
  isVideoFileUrl,
  isWikimediaUiArtifactUrl,
} from '../src/utils/mediaIdentity.js';

/** Slide shape (structurally identical to `ArchiveDeckSlide`; kept local to
 *  avoid an import cycle with archiveStore). */
export interface DeckSlideLike {
  slideIndex: number;
  cardType: 'hook' | 'fact' | 'summary' | string;
  headline: string | null;
  body: string | null;
  mediaType: string | null;
  mediaUrl: string | null;
  mediaAttribution: string | null;
  quote: string | null;
  sourceLabel: string | null;
  sourceUrl: string | null;
}

/** Archive topic row (the subset the mapping needs). */
export interface DeckTopicLike {
  id: string;
  title: string;
  category: string;
  tags: string[];
  sourceName: string | null;
  sourceLabel: string | null;
  sourceUrl: string | null;
  disputeLabel?: DisputeLabel | null;
  contentNote?: string | null;
  extract?: string | null;
  qualityScore?: number;
  hasMedia?: boolean;
}

export type ArchiveSourceKey =
  | 'apod'
  | 'dpla'
  | 'wiki-dyk'
  | 'simple-wiki'
  | 'en-wiki'
  | 'cleveland';

const SOURCE_KEYS: readonly ArchiveSourceKey[] = [
  'apod',
  'dpla',
  'wiki-dyk',
  'simple-wiki',
  'en-wiki',
  'cleveland',
];

/** Per-fact fidelity fields a slide row has no column for. */
export interface ArchiveFactExtras {
  focusTag?: string;
  labelSource?: 'llm' | 'section' | 'content' | 'default';
  arcStage?: 'background' | 'event' | 'outcome';
  score?: number;
  mediaTier?: RiffleMediaTier;
  mediaSource?: string;
  videoThumbnailUrl?: string;
  youtubeVideoId?: string;
  youtubeStart?: number;
  aspectRatio?: string;
  mediaCaption?: string;
  mediaAttribution?: string;
}

/** Deck-level fidelity fields stored on `topics.metadata.deckExtras`. */
export interface ArchiveDeckExtras {
  hook?: {
    mediaTier?: RiffleMediaTier;
    mediaSource?: string;
    videoThumbnailUrl?: string;
    youtubeVideoId?: string;
    youtubeStart?: number;
    aspectRatio?: string;
    mediaAttribution?: string;
  };
  facts?: ArchiveFactExtras[];
  takeaways?: string[];
  estimatedReadSeconds?: number;
  declaredCardCount?: number;
  leadAttribution?: string;
  focusTag?: string;
  mediaTier?: RiffleMediaTier;
  mediaSource?: string;
  videoThumbnailUrl?: string;
  youtubeVideoId?: string;
  youtubeStart?: number;
  aspectRatio?: string;
  license?: string;
  licenseUrl?: string;
  wordCount?: number;
  sourcedAt?: string;
  qualityVersion?: number;
  relatedTopics?: string[];
}

/**
 * Capture the fields a slide row cannot carry, at ingest. Written to
 * `topics.metadata.deckExtras` by `ArchiveStore.upsertCards()` and read back by
 * {@link archiveDeckToCard}. Deterministic and small (one entry per fact).
 */
export function deckExtrasFromCard(card: RiffleCard): ArchiveDeckExtras {
  const extras: ArchiveDeckExtras = {};
  if (card.mediaTier != null) extras.mediaTier = card.mediaTier;
  if (card.mediaSource) extras.mediaSource = card.mediaSource;
  if (card.videoThumbnailUrl) extras.videoThumbnailUrl = card.videoThumbnailUrl;
  if (card.youtubeVideoId) extras.youtubeVideoId = card.youtubeVideoId;
  if (card.youtubeStart != null) extras.youtubeStart = card.youtubeStart;
  if (card.aspectRatio) extras.aspectRatio = card.aspectRatio;
  if (card.leadAttribution) extras.leadAttribution = card.leadAttribution;
  if (card.focusTag) extras.focusTag = card.focusTag;
  if (card.takeaways?.length) extras.takeaways = card.takeaways;
  if (card.estimatedReadSeconds) extras.estimatedReadSeconds = card.estimatedReadSeconds;
  if (card.declaredCardCount) extras.declaredCardCount = card.declaredCardCount;
  if (card.license) extras.license = card.license;
  if (card.licenseUrl) extras.licenseUrl = card.licenseUrl;
  if (card.wordCount) extras.wordCount = card.wordCount;
  if (card.sourcedAt) extras.sourcedAt = card.sourcedAt;
  if (card.qualityVersion != null) extras.qualityVersion = card.qualityVersion;
  if (card.relatedTopics?.length) extras.relatedTopics = card.relatedTopics;
  if (card.imageUrl || card.videoUrl || card.youtubeVideoId) {
    extras.hook = {
      mediaTier: card.mediaTier,
      mediaSource: card.mediaSource,
      videoThumbnailUrl: card.videoThumbnailUrl,
      youtubeVideoId: card.youtubeVideoId,
      youtubeStart: card.youtubeStart,
      aspectRatio: card.aspectRatio,
      mediaAttribution: card.leadAttribution,
    };
  }
  const factExtras = (card.facts || []).map<ArchiveFactExtras>((f) => {
    const fe: ArchiveFactExtras = {};
    if (f.focusTag) fe.focusTag = f.focusTag;
    if (f.labelSource) fe.labelSource = f.labelSource;
    if (f.arcStage) fe.arcStage = f.arcStage;
    if (typeof f.score === 'number') fe.score = f.score;
    if (f.mediaTier != null) fe.mediaTier = f.mediaTier;
    if (f.mediaSource) fe.mediaSource = f.mediaSource;
    if (f.videoThumbnailUrl) fe.videoThumbnailUrl = f.videoThumbnailUrl;
    if (f.youtubeVideoId) fe.youtubeVideoId = f.youtubeVideoId;
    if (f.youtubeStart != null) fe.youtubeStart = f.youtubeStart;
    if (f.aspectRatio) fe.aspectRatio = f.aspectRatio;
    if (f.mediaCaption) fe.mediaCaption = f.mediaCaption;
    if (f.mediaAttribution) fe.mediaAttribution = f.mediaAttribution;
    return fe;
  });
  if (factExtras.some((fe) => Object.keys(fe).length > 0)) extras.facts = factExtras;
  return extras;
}

/** Media identity of a slide: `yt:<id>` for YouTube, otherwise the URL. */
function slideMediaKey(slide: DeckSlideLike): string {
  return slide.mediaUrl || '';
}

interface MappedMedia {
  mediaType: RiffleMediaType;
  mediaUrl?: string;
  videoUrl?: string;
  youtubeVideoId?: string;
  /** Poster implied by the slide's single media column (see `mapSlideMedia`). */
  poster?: string;
}

/**
 * Slide media columns → card media fields.
 *
 * `cardToDeckSlides()` stores a video as its direct URL or the `yt:<id>`
 * identity, an image as its URL, and a media-less slide as `none` — the
 * mapping reverses exactly that (and never guesses `text_dominant` for a
 * slide that carries media).
 *
 * A video slide's single media column can hold a STILL: YouTube assets are
 * indexed by their `i.ytimg.com/vi/<id>/hqdefault.jpg` thumbnail, and older
 * archived rows carry no poster in `deckExtras`. A JPEG is never a playable
 * clip — mounting `<video src="…jpg">` fails raw and proxied and, with no
 * poster either, strands the card on "Media unavailable". So a non-video URL
 * comes back as what it is: an embed plus its poster, or an image slide.
 */
export function mapSlideMedia(slide: DeckSlideLike): MappedMedia {
  const url = slideMediaKey(slide);
  const type = slide.mediaType;
  if (type === 'video' && url) {
    if (url.startsWith('yt:')) return { mediaType: 'video', youtubeVideoId: url.slice(3) };
    if (!isVideoFileUrl(url)) {
      const embedId = extractYouTubeVideoId(url);
      if (embedId) {
        return {
          mediaType: 'video',
          youtubeVideoId: embedId,
          poster: isImageUrl(url) ? url : undefined,
        };
      }
      if (isImageUrl(url)) return { mediaType: 'image', mediaUrl: url };
    }
    return { mediaType: 'video', videoUrl: url };
  }
  if (url && (type === 'image' || type == null)) {
    if (isWikimediaUiArtifactUrl(url)) return { mediaType: 'text_dominant' };
    return { mediaType: 'image', mediaUrl: url };
  }
  return { mediaType: 'text_dominant' };
}

function asSourceKey(value: unknown): ArchiveSourceKey | undefined {
  return SOURCE_KEYS.includes(value as ArchiveSourceKey) ? (value as ArchiveSourceKey) : undefined;
}

function asTier(value: unknown): RiffleMediaTier | undefined {
  return value === 1 || value === 2 || value === 3 || value === 4 ? value : undefined;
}

/**
 * Rebuild a complete `RiffleCard` from the archive row + its stored deck
 * slides.
 *
 * Returns `null` when the topic has no stored deck or fewer than MIN_FACTS
 * fact slides — an undocked archive row must never reach a reader (V1 §5.2
 * requires hook + 5–10 cards; the client's 5-fact backstop would silently drop
 * it anyway, which is worse than not serving it).
 */
export function archiveDeckToCard(params: {
  topic: DeckTopicLike;
  slides: DeckSlideLike[];
  /** Raw `topics.metadata` jsonb (carries `deckExtras` + harvest metadata). */
  metadata?: Record<string, unknown> | null;
  /** Chapters stored past the initial deck (Dive deeper availability). */
  chaptersRemaining?: number;
}): RiffleCard | null {
  const { topic, metadata = null } = params;
  const slides = [...params.slides].sort((a, b) => a.slideIndex - b.slideIndex);
  if (slides.length === 0) return null;

  const extras = (metadata?.deckExtras as ArchiveDeckExtras | undefined) ?? undefined;
  const harvestMeta = (metadata ?? {}) as Record<string, unknown>;

  const hookSlide = slides.find((s) => s.cardType === 'hook') || slides[0];
  const factSlides = slides.filter((s) => s.cardType === 'fact');
  const summarySlide = [...slides]
    .reverse()
    .find((s) => s.cardType === 'summary');

  if (factSlides.length < MIN_FACTS) return null;

  // ---- hook / lead media --------------------------------------------------
  const hookMedia = mapSlideMedia(hookSlide);
  const hookPoster =
    extras?.hook?.videoThumbnailUrl || extras?.videoThumbnailUrl || hookMedia.poster;
  const hookAttribution =
    hookSlide.mediaAttribution || extras?.hook?.mediaAttribution || extras?.leadAttribution || undefined;

  // ---- fact cards ---------------------------------------------------------
  const facts = factSlides.map((slide, i) => {
    const media = mapSlideMedia(slide);
    const fe = extras?.facts?.[i] || {};
    const fact: RiffleFact = {
      id: `${topic.id}_fact_${slide.slideIndex}`,
      title: slide.headline || `${topic.title} — Detail ${i + 1}`,
      text: slide.body || slide.quote || '',
      focusTag: fe.focusTag,
      score: typeof fe.score === 'number' ? fe.score : undefined,
      labelSource: fe.labelSource,
      arcStage: fe.arcStage,
      mediaType: media.mediaType,
      mediaUrl: media.mediaUrl,
      videoUrl: media.videoUrl,
      videoThumbnailUrl: fe.videoThumbnailUrl || media.poster,
      youtubeVideoId: media.youtubeVideoId || fe.youtubeVideoId,
      youtubeStart: fe.youtubeStart,
      aspectRatio: fe.aspectRatio,
      mediaTier: asTier(fe.mediaTier),
      mediaSource: fe.mediaSource,
      mediaAttribution: slide.mediaAttribution || fe.mediaAttribution,
      mediaCaption: fe.mediaCaption,
    };
    return fact;
  });

  // ---- takeaways + read time ---------------------------------------------
  const hookText = hookSlide.body || topic.extract || '';
  const takeaways =
    (summarySlide?.body
      ? summarySlide.body.split('\n').map((t) => t.trim()).filter(Boolean)
      : undefined) ||
    extras?.takeaways ||
    buildTakeaways(hookText, facts);
  const estimatedReadSeconds =
    extras?.estimatedReadSeconds || estimateReadSeconds(hookText, facts);

  const disputeLabel =
    (asDisputeLabel(harvestMeta.disputeLabel) ?? topic.disputeLabel ?? null);
  const contentNote =
    (typeof harvestMeta.contentNote === 'string' && harvestMeta.contentNote) ||
    topic.contentNote ||
    null;
  const sourceUrl = hookSlide.sourceUrl || topic.sourceUrl || undefined;
  const sourceKey = asSourceKey(harvestMeta.sourceName);

  const card: RiffleCard = {
    id: topic.id,
    title: topic.title || hookSlide.headline || topic.id,
    sourceUrl: sourceUrl || '',
    // Hook media (F-02: an archived image/video must survive export).
    imageUrl: hookMedia.mediaType === 'image' ? hookMedia.mediaUrl : hookPoster,
    mediaType: hookMedia.mediaType,
    mediaTier: asTier(harvestMeta.mediaTier) ?? asTier(extras?.mediaTier) ?? asTier(extras?.hook?.mediaTier),
    mediaSource:
      (typeof harvestMeta.mediaSource === 'string' && harvestMeta.mediaSource) ||
      extras?.mediaSource ||
      extras?.hook?.mediaSource,
    videoUrl: hookMedia.videoUrl,
    videoThumbnailUrl: hookPoster,
    youtubeVideoId: hookMedia.youtubeVideoId || extras?.youtubeVideoId || extras?.hook?.youtubeVideoId,
    youtubeStart: extras?.youtubeStart ?? extras?.hook?.youtubeStart,
    aspectRatio: extras?.aspectRatio || extras?.hook?.aspectRatio,
    leadAttribution: hookAttribution,
    hookSection: {
      title: hookSlide.headline || topic.title || topic.id,
      rawText: hookText,
    },
    metadata: {
      curationType:
        harvestMeta.curationType === 'user_theme' ? 'user_theme' : 'automatic',
      ...(typeof harvestMeta.sourceRevisionId === 'string' && harvestMeta.sourceRevisionId
        ? { sourceRevisionId: harvestMeta.sourceRevisionId }
        : {}),
      ...(harvestMeta.deckProvenance === 'riffle-pipeline'
        ? { deckProvenance: 'riffle-pipeline' as const }
        : {}),
      ...(typeof harvestMeta.deckContentHash === 'string' && harvestMeta.deckContentHash
        ? { deckContentHash: harvestMeta.deckContentHash }
        : {}),
      slotIndex: 0,
      narrativeGroup:
        (typeof harvestMeta.narrativeGroup === 'string' && harvestMeta.narrativeGroup) ||
        topic.category,
      parentCategory:
        (typeof harvestMeta.parentCategory === 'string' && harvestMeta.parentCategory) ||
        topic.tags?.[1] ||
        topic.tags?.[0],
      sourceOrigin:
        harvestMeta.sourceOrigin === 'pre_narrated' ||
        harvestMeta.sourceOrigin === 'verbatim' ||
        harvestMeta.sourceOrigin === 'verbatim-expanded'
          ? harvestMeta.sourceOrigin
          : undefined,
      sourceName: sourceKey,
      disputeLabel: disputeLabel ?? undefined,
      contentNote,
      ...(params.chaptersRemaining ? { chaptersRemaining: params.chaptersRemaining } : {}),
    },
    facts,
    takeaways,
    estimatedReadSeconds,
    // Declared total = hook + facts + summary (the deck as it renders).
    declaredCardCount: 1 + facts.length + (takeaways.length > 0 ? 1 : 0),
    relatedTopics: extras?.relatedTopics,
    contentNote,
    // Top-level too: the client's kicker reads `card.disputeLabel` (F-02).
    disputeLabel: disputeLabel ?? undefined,
    ...(typeof topic.qualityScore === 'number' && topic.qualityScore > 0
      ? { topicQualityScore: topic.qualityScore }
      : {}),
    ...(typeof extras?.qualityVersion === 'number' ? { qualityVersion: extras.qualityVersion } : {}),
    ...(extras?.license ? { license: extras.license } : {}),
    ...(extras?.licenseUrl ? { licenseUrl: extras.licenseUrl } : {}),
    ...(typeof extras?.wordCount === 'number' ? { wordCount: extras.wordCount } : {}),
    ...(typeof extras?.sourcedAt === 'string' ? { sourcedAt: extras.sourcedAt } : {}),
  };
  return card;
}

function asDisputeLabel(value: unknown): DisputeLabel | null {
  return value === 'Legend' || value === 'Disputed' || value === 'Myth' ? value : null;
}
