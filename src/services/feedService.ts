import { FeedCard, FeedPoolType, TopicDirectoryItem } from '../types';
import { getDeviceId } from './telemetryService';
import { getFeedConfig } from '../config/feedConfig';
import {
  loadTopicFilter,
  getTopicFilterVersion,
  onTopicFilterChange,
  isTopicOverlayOpen,
} from './topicPrefs';
import type { TopicFilter } from './topicPrefs';
import { stripCitations, sanitizeHeadlineHook, verbatimExcerpt } from '../utils/textCleaner';
import { applyTextOnlyFallback } from '../utils/mediaCadence';
import { isClientVideosEnabled, normalizeMediaSlots, stripVideoToStill } from '../utils/mediaSlots';
import { modularizeTopicCards, hasContentOverlap } from '../utils/sentenceChunk';
import { cleanChapterTitle, type DeckCard } from '../utils/cardFlow';
import { assertDeckIntegrity, getDeckTakeaways, getDeckReadSeconds, meetsMinFactCards, MIN_FACT_CARDS, MAX_FACT_CARDS } from '../utils/topicDeck';
import { NARRATIVE_GROUPS } from '../data/curationConfig';
import type { NarrativeGroup } from '../data/curationConfig';
import { extractMediaKeys } from '../utils/mediaIdentity';

export interface RiffleHookSection {
  title: string;
  rawText: string;
}

export interface RiffleFact {
  id: string;
  title: string;
  text: string;
  focusTag?: string;
  score?: number;
  labelSource?: 'llm' | 'section' | 'content' | 'default';
  arcStage?: 'background' | 'event' | 'outcome';
  // Per-fact mixed media (docs/mixed-media.md §3.1) — mirrors server/types.ts
  mediaUrl?: string;
  mediaType?: 'video' | 'image' | 'text_dominant';
  mediaTier?: 1 | 2 | 3 | 4;
  mediaSource?: string;
  videoUrl?: string;
  videoThumbnailUrl?: string;
  youtubeVideoId?: string;
  youtubeStart?: number;
  aspectRatio?: string;
  mediaAttribution?: string;
  mediaCaption?: string;
  sourceSection?: string;
  videoTranscodes?: Array<{ url: string; width?: number; height?: number; mime?: string; label?: string }>;
  clipStartSec?: number;
  clipEndSec?: number;
  mediaWidth?: number;
  mediaHeight?: number;
  ambientVideoUrl?: string;
}

export interface RiffleCardMetadata {
  curationType: 'automatic' | 'user_theme';
  slotIndex: number;
  narrativeGroup?: string;
  parentCategory?: string;
  sourceOrigin?: 'pre_narrated' | 'verbatim' | 'verbatim-expanded';
  sourceName?: 'apod' | 'dpla' | 'wiki-dyk' | 'simple-wiki' | 'en-wiki' | 'cleveland';
  /** Mirrors server/types.ts: this card's deck was published by riffle-pipeline and is
   * rendered as published, without the app's own chunking or §C filtering (§8). */
  deckProvenance?: 'riffle-pipeline';
  /** ADR-0005: the source-article revision this deck was cut from (pipeline path only). */
  sourceRevisionId?: string;
  // Ranking transparency (docs/riffle-improvements.md §2): the blended
  // rank score and the honest selection reason from the feed engine.
  rankScore?: number;
  feedReason?: string | null;
  feedPool?: FeedPoolType;
  isResurfaced?: boolean;
  // V1 feed ordering flags (docs/v2/phase_3 task 2).
  isTodaysTopic?: boolean;
  isNewSinceLastVisit?: boolean;
  // V1 Related Topics rabbit hole (docs/v2/phase_5 task 1): 3–5 resolved,
  // valid, non-retired related topics stamped server-side at delivery.
  relatedResolved?: RelatedTopicRef[];
  contentNote?: string | null;
  /** Dispute kicker (V1 gap F-02): pool + archive cards carry it here. */
  disputeLabel?: 'Legend' | 'Disputed' | 'Myth';
}

/** V1 Related Topics rabbit hole (docs/v2/phase_5 task 1). */
export interface RelatedTopicRef {
  id: string;
  title: string;
  category: string | null;
  /** Estimated read time for the related story, when known. */
  readSeconds?: number;
}

/** Header source-link labels keyed by pre-narrated sourceName. */
const SOURCE_LABELS: Record<string, string> = {
  apod: 'NASA',
  dpla: 'DPLA',
  'wiki-dyk': 'Wiki',
  // Content Sourcing pipeline (docs/content_sourcing_prd.md)
  'simple-wiki': 'Wiki',
  'en-wiki': 'Wiki',
  cleveland: 'CMA',
};

/**
 * Derives the header source-link label from the card's provenance: prefers the
 * server's sourceName, falls back to the sourceUrl hostname, and finally to
 * 'Wiki' (the default Wikipedia-sourced pool).
 */
function deriveSourceLabel(card: RiffleCard): string {
  const name = card.metadata?.sourceName;
  if (name && SOURCE_LABELS[name]) return SOURCE_LABELS[name];
  try {
    const host = new URL(card.sourceUrl).hostname.replace(/^www\./, '');
    if (host.endsWith('nasa.gov')) return 'NASA';
    if (host.endsWith('dp.la')) return 'DPLA';
    if (host.endsWith('wikipedia.org')) return 'Wiki';
  } catch {
    // Malformed URL — fall through to default
  }
  return 'Wiki';
}

export interface RiffleCard {
  id: string;
  title: string;
  sourceUrl: string;
  /** Dispute kicker (V1, docs/v2/phase_4 task 3). */
  disputeLabel?: 'Legend' | 'Disputed' | 'Myth';
  contentNote?: string | null;
  imageUrl?: string;
  mediaType?: 'video' | 'image' | 'text_dominant';
  mediaTier?: 1 | 2 | 3 | 4;
  mediaSource?: string;
  videoUrl?: string;
  videoThumbnailUrl?: string;
  youtubeVideoId?: string;
  youtubeStart?: number;
  aspectRatio?: string;
  videoTranscodes?: Array<{ url: string; width?: number; height?: number; mime?: string; label?: string }>;
  clipStartSec?: number;
  clipEndSec?: number;
  mediaWidth?: number;
  mediaHeight?: number;
  ambientVideoUrl?: string;
  ambientVideoPoster?: string;
  pacingReason?: 'cadence' | 'no_media';
  hookSection: RiffleHookSection;
  metadata: RiffleCardMetadata;
  facts: RiffleFact[];
  // Flowing deck (docs/v2/chunking-rules.md §B): ordered 20–60-word cards that
  // read as a continuous narrative. Optional so older persisted cards work.
  deck?: DeckCard[];
  takeaways?: string[];
  estimatedReadSeconds?: number;
  // Standardized topic structure (docs/riffle-improvements.md §3)
  declaredCardCount?: number;
  relatedTopics?: string[];
  relatedResolved?: RelatedTopicRef[];
  leadAttribution?: string;
  focusTag?: string;
  citationsCount?: number;
  globalDailyReaders?: number;
  addedAt?: string;
  qualityVersion?: number;
  topicQualityScore?: number;
  // Content Sourcing provenance (docs/content_sourcing_prd.md §3.2)
  license?: string;
  licenseUrl?: string;
  wordCount?: number;
  sourcedAt?: string;
}

/** e12s05 (ADR-0013 §5.7): client-side mirror of server/types.ts FeedExhaustion
 * (keeps the src/server boundary clean — the client never imports server types).
 * Groups with ≥1 serving card right now: the data-driven quick-add chips (D11)
 * for an exhausted filtered feed. */
export interface FeedExhaustion {
  groupsWithCards: NarrativeGroup[];
}

const isServingNarrativeGroup = (value: unknown): value is NarrativeGroup =>
  (NARRATIVE_GROUPS as readonly string[]).includes(value as string);

/** Catalog order, deduped, unknown group names dropped (staleness rule —
 *  mirrors topicCatalog.fetchServingGroups). */
function normalizeGroupsWithCards(raw: unknown): NarrativeGroup[] {
  if (!Array.isArray(raw)) return [];
  const known = raw.filter(isServingNarrativeGroup);
  return NARRATIVE_GROUPS.filter((group) => known.includes(group));
}

export interface FeedResponse {
  cards: RiffleCard[];
  stats: {
    totalPoolSize: number;
    trendingCount: number;
    controlCount: number;
    returnedCount: number;
  };
  /** e12s05 (ADR-0013 §5.7): present only when an ACTIVE topic filter served
   *  nothing — the end-of-picks data. Absent on every unfiltered / flag-off
   *  response (byte-identical to pre-e12s05). */
  exhaustion?: FeedExhaustion;
}

function normalizeContentFingerprint(text: string): string {
  return stripCitations(text).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function overlapsOverview(factText: string, overviewText: string, subject?: string): boolean {
  return hasContentOverlap(factText, overviewText, subject);
}

/**
 * A deck published by the deck pipeline (docs/v2/riffle-deck-pipeline.md §8) is the artifact,
 * not raw material: its cards were planned, validated, judged and repaired upstream, so the
 * app renders them in order and verbatim.
 *
 * `flowingDeckToStatementCards` below walks the same list but filters it — dropping a card that
 * overlaps the hook, an exact repeat, or anything the app's §C checks reject. Those guards exist
 * because for an app-chunked deck the filter *is* the validator. Applied to a published deck
 * they silently remove content the pipeline approved and a reviewer signed off on: on a real
 * 28-card document, 15 of its cards disappear once the app's own chunker has had its way.
 * Media is still carried positionally from the fact list, as with any deck.
 */
export function publishedDeckToStatementCards(
  card: RiffleCard,
  factCards: FeedCard[],
  hookCard: FeedCard
): FeedCard[] | null {
  if (card.metadata?.deckProvenance !== 'riffle-pipeline') return null;
  const deck = card.deck;
  if (!deck || deck.length === 0) return null;

  let lastChapterKey: string | number | null = null;
  return deck.map((deckCard, deckIndex) => {
    const factCard = factCards[deckIndex];
    const chapterTitle =
      cleanChapterTitle(deckCard.chapterTitle, card.title) ??
      cleanChapterTitle(factCard?.chapterTitle, card.title) ??
      cleanChapterTitle(factCard?.title, card.title);
    const chapterIndex = deckCard.chapterIndex ?? factCard?.chapterIndex;
    const chapterKey = chapterIndex ?? chapterTitle ?? null;
    const isChapterStart = Boolean(
      chapterTitle &&
        (deckCard.isChapterStart === true ||
          (deckCard.isChapterStart === undefined && chapterKey !== null && chapterKey !== lastChapterKey))
    );
    if (chapterKey !== null) lastChapterKey = chapterKey;
    // The deck's own image wins; a deck without one falls back to the fact list's
    // positional carry-over, exactly as an app-chunked deck does.
    const media = deckCard.mediaUrl
      ? {
          mediaUrl: deckCard.mediaUrl,
          mediaType: deckCard.mediaType || 'image',
          mediaTier: 4 as const,
          mediaSource: deckCard.mediaAttribution || 'Wikimedia Commons',
          mediaAttribution: deckCard.mediaAttribution,
          mediaCaption: deckCard.mediaCaption,
        }
      : factCard
      ? {
          mediaType: factCard.mediaType,
          mediaHeight: factCard.mediaHeight,
          mediaWidth: factCard.mediaWidth,
          mediaUrl: factCard.mediaUrl,
          mediaTier: factCard.mediaTier,
          mediaSource: factCard.mediaSource,
          mediaAttribution: factCard.mediaAttribution,
          mediaCaption: factCard.mediaCaption,
          videoUrl: factCard.videoUrl,
          videoThumbnailUrl: factCard.videoThumbnailUrl,
          youtubeVideoId: factCard.youtubeVideoId,
          youtubeStart: factCard.youtubeStart,
          aspectRatio: factCard.aspectRatio,
        }
      : {};
    return {
      ...hookCard,
      ...media,
      id: `${card.id}_deck_${deckIndex}`,
      title: chapterTitle || factCard?.title || deckCard.sentences?.[0]?.slice(0, 80) || card.title,
      extractText: deckCard.text,
      cardType: 'statement',
      // The pipeline's card, at the pipeline's position: no resolveLeadingPronouns, no
      // boundCardText, no chunkIntoCards — rewriting it here would unpick what §5–§7 did.
      labelSource: factCard?.labelSource,
      arcStage: factCard?.arcStage,
      ...(chapterTitle ? { chapterTitle } : {}),
      ...(chapterIndex !== undefined ? { chapterIndex } : {}),
      ...(isChapterStart ? { isChapterStart: true } : {}),
      ...(deckCard.role ? { role: deckCard.role } : {}),
      ...(deckCard.sentenceIds ? { sentenceIds: deckCard.sentenceIds } : {}),
      ...(deckCard.paragraphId !== undefined ? { paragraphId: deckCard.paragraphId } : {}),
      ...(deckCard.sectionTitle ? { sectionTitle: deckCard.sectionTitle } : {}),
      sourceStart: deckCard.sourceStart ?? deckIndex,
      sourceEnd: deckCard.sourceEnd ?? deckIndex,
    };
  });
}

/**
 * Flowing-deck consumption (docs/v2/chunking-rules.md §B): when the harvest
 * attached a published flowing deck, the deck — not the fact list — is what
 * the reader sees: its cards are 1–3 consecutive sentences in source order
 * that passed the §B reader test and the §C automatic checks at build time.
 *
 * Returns null (the fact cards render instead) when:
 *  - the card carries no deck (older/live topics) — the fact path stays the
 *    documented fallback,
 *  - fewer than MIN_FACT_CARDS deck cards passed (the deck is not publishable
 *    on its own — §B rule 8),
 *  - hook-overlap / fingerprint dedupe would drop it below the 5-card floor.
 *
 * Media carries over positionally: deck card i wears the media of fact card i
 * (videos only where the fact had one); deck cards past the fact list are
 * text-dominant pacing cards.
 */
function flowingDeckToStatementCards(
  card: RiffleCard,
  factCards: FeedCard[],
  hookCard: FeedCard,
  hookText: string
): FeedCard[] | null {
  const deck = card.deck;
  if (!deck || deck.length === 0) return null;
  const passing = deck.filter((d) => d.passed && d.text.trim().length > 0);
  if (passing.length < MIN_FACT_CARDS) return null;

  const out: FeedCard[] = [];
  const seen = new Set<string>();
  let lastChapterKey: string | number | null = null;
  for (let i = 0; i < passing.length && out.length < MAX_FACT_CARDS; i++) {
    const deckItem = passing[i];
    const text = deckItem.text.trim();
    // The deck's first card is usually the article's opening sentence — the
    // very text the hook shows. A deck must never repeat the hook.
    if (overlapsOverview(text, hookText, card.title)) continue;
    const fingerprint = normalizeContentFingerprint(text).slice(0, 80);
    if (!fingerprint || seen.has(fingerprint)) continue;
    seen.add(fingerprint);

    const fact = factCards[i];
    const base = fact ?? hookCard;
    const chapterTitle =
      cleanChapterTitle(deckItem.chapterTitle, card.title) ??
      cleanChapterTitle(fact?.chapterTitle, card.title);
    const chapterIndex = deckItem.chapterIndex ?? fact?.chapterIndex;
    const chapterKey = chapterIndex ?? chapterTitle ?? null;
    const isChapterStart = Boolean(
      chapterTitle &&
        chapterKey !== null &&
        chapterKey !== lastChapterKey
    );
    if (chapterKey !== null) lastChapterKey = chapterKey;

    out.push({
      ...base,
      id: `${card.id}_deck_${out.length + 1}`,
      cardType: 'statement',
      title: chapterTitle || fact?.title || `${card.title}`,
      focusTag: fact?.focusTag || 'FACT',
      ...(chapterTitle ? { chapterTitle } : {}),
      ...(chapterIndex !== undefined ? { chapterIndex } : {}),
      ...(isChapterStart ? { isChapterStart: true } : {}),
      extractText: text,
      boldEmphasisPhrase: text.slice(0, 80),
      // Positional media carry-over; beyond the fact list cards are text-only.
      mediaUrl: fact ? fact.mediaUrl : undefined,
      mediaType: fact ? fact.mediaType : 'text_dominant',
      mediaCaption: fact ? fact.mediaCaption : undefined,
      videoUrl: fact ? fact.videoUrl : undefined,
      videoThumbnailUrl: fact ? fact.videoThumbnailUrl : undefined,
      youtubeVideoId: fact ? fact.youtubeVideoId : undefined,
    });
  }
  if (out.length < MIN_FACT_CARDS) return null;
  return out;
}

/**
 * Transforms a RiffleCard from the recommendation engine into a TopicDirectoryItem
 * with narrative hook card at index 0 and statement twist cards at index 1..N
 */
export function transformCardToTopic(card: RiffleCard): TopicDirectoryItem {
  const slug = card.title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  // Strip the raw Wikipedia "Category:" prefix so the header reads cleanly
  const narrativeCategory =
    card.metadata.parentCategory?.replace(/^Category:\s*/i, '') ||
    card.metadata.narrativeGroup?.replace(/_/g, ' ') ||
    'Historical Archive';

  // Sanitize headline hook to prevent naked generic section words ("Career", "Characteristics", etc.)
  const headlineHook = sanitizeHeadlineHook(card.hookSection.title, card.title);

  // Verbatim sourced cards (docs/content_sourcing_prd.md §3.2): the passage
  // is the source text byte-for-byte — no citation stripping, no modularization,
  // no takeaways. It is a single-slide topic.
  const isVerbatim = card.metadata?.sourceOrigin === 'verbatim';
  const cleanExtract = isVerbatim ? card.hookSection.rawText : stripCitations(card.hookSection.rawText);

  // Overview / narrative hook card (Slot Card 0). Like the fact cards below,
  // it runs through applyTextOnlyFallback: a hook typed text_dominant that
  // still holds a usable image is promoted back to an image card
  // (docs/mixed-media.md §3.3) — the first card shows the topic's image
  // instead of falling back to text-only.
  const hookCardBase: FeedCard = {
    id: card.id,
    topicId: `topic_${card.id}`,
    topicSlug: slug,
    topicDisplayName: card.title,
    cardType: 'narrative',
    title: card.title,
    headlineHook,
    focusTag: card.focusTag || (card.metadata.narrativeGroup ? card.metadata.narrativeGroup.replace('_', ' ') : 'NARRATIVE HOOK'),
    extractText: cleanExtract,
    mediaUrl: card.imageUrl || card.videoThumbnailUrl,
    mediaType: card.mediaType || (card.videoUrl || card.youtubeVideoId ? 'video' : 'image'),
    mediaTier: card.mediaTier,
    mediaSource: card.mediaSource,
    videoUrl: card.videoUrl,
    videoThumbnailUrl: card.videoThumbnailUrl,
    youtubeVideoId: card.youtubeVideoId,
    youtubeStart: card.youtubeStart,
    aspectRatio: card.aspectRatio,
    videoTranscodes: card.videoTranscodes,
    clipStartSec: card.clipStartSec,
    clipEndSec: card.clipEndSec,
    mediaWidth: card.mediaWidth,
    mediaHeight: card.mediaHeight,
    ambientVideoUrl: card.ambientVideoUrl,
    ambientVideoPoster: card.ambientVideoPoster,
    pacingReason: card.pacingReason,
    mediaAttribution: card.leadAttribution || 'Via Wikipedia',
    sourceUrl: card.sourceUrl,
    // ADR-0005: carry the stamped source revision onto the deck's cards
    // (published-deck statement cards spread `...hookCard`), so the hook
    // card can link the exact revision the deck was cut from.
    sourceRevisionId: card.metadata?.sourceRevisionId,
    // Verbatim passages carry no Wikipedia citation metadata — show none
    // rather than the harvested defaults (PRD §3.2: no invented metadata).
    citationsCount: isVerbatim ? 0 : card.citationsCount || 48,
    historicalRevisions: isVerbatim ? 0 : 1420,
    globalDailyReaders: isVerbatim ? 0 : card.globalDailyReaders || 65000,
    wikipediaClicks: isVerbatim ? 0 : 450,
    citationClicks: isVerbatim ? 0 : 210,
    dwellTimeSeconds: 1.8,
    attentionVelocity: 4.2,
    articleWordCount: isVerbatim ? (card.wordCount ?? cleanExtract.split(/\s+/).filter(Boolean).length) : 3400,
    internalLinksDegree: isVerbatim ? 0 : 42,
  };
  // Slot invariants first: a still in the video slot (a YouTube asset indexed
  // by its thumbnail) becomes the poster/embed it should have been, so the hook
  // never mounts a <video> that cannot play and then has no poster to fall back
  // to. See src/utils/mediaSlots.ts.
  const videosEnabled = isClientVideosEnabled();
  const hookNormalized = normalizeMediaSlots(hookCardBase);
  const hookCard: FeedCard = applyTextOnlyFallback([
    videosEnabled ? hookNormalized : stripVideoToStill(hookNormalized),
  ])[0];

  // Facts cards for horizontal swiping (Cards 1..N) with citations stripped.
  // Mixed media (docs/mixed-media.md §3.1/§3.2): each fact card uses its OWN
  // media payload. It never inherits the topic card's image — that inheritance
  // is what forced every fact card into duplicate-suppression (text-only).
  // Facts without their own media become text-dominant pacing cards.
  const seenFactFingerprints = new Set<string>();
  const keptFactTexts: string[] = [];
  const factCards: FeedCard[] = (card.facts || [])
    .map((fact, idx) => {
      const cleanFactText = stripCitations(fact.text);
      const hasFactMedia = Boolean(fact.mediaUrl || fact.videoUrl || fact.youtubeVideoId);
      const chapterTitle =
        cleanChapterTitle(fact.sourceSection, card.title) ??
        cleanChapterTitle(fact.title, card.title);
      const factNormalized = normalizeMediaSlots({
        id: fact.id || `${card.id}_fact_${idx + 1}`,
        topicId: `topic_${card.id}`,
        topicSlug: slug,
        topicDisplayName: card.title,
        cardType: 'statement' as const,
        title: fact.title || chapterTitle || card.title,
        focusTag: fact.focusTag || 'FACT',
        score: fact.score,
        labelSource: fact.labelSource,
        arcStage: fact.arcStage,
        ...(chapterTitle ? { chapterTitle } : {}),
        extractText: cleanFactText,
        boldEmphasisPhrase: cleanFactText.slice(0, 80),
        sourceUrl: card.sourceUrl,
        mediaUrl: fact.mediaUrl || fact.videoThumbnailUrl,
        mediaType: fact.mediaType || (hasFactMedia ? 'image' : 'text_dominant'),
        mediaTier: fact.mediaTier,
        mediaSource: fact.mediaSource,
        videoUrl: fact.videoUrl,
        videoThumbnailUrl: fact.videoThumbnailUrl,
        youtubeVideoId: fact.youtubeVideoId,
        youtubeStart: fact.youtubeStart,
        aspectRatio: fact.aspectRatio,
        videoTranscodes: fact.videoTranscodes,
        clipStartSec: fact.clipStartSec,
        clipEndSec: fact.clipEndSec,
        mediaWidth: fact.mediaWidth,
        mediaHeight: fact.mediaHeight,
        ambientVideoUrl: fact.ambientVideoUrl,
        mediaAttribution: fact.mediaAttribution,
        mediaCaption: fact.mediaCaption,
        citationsCount: hookCard.citationsCount,
        historicalRevisions: hookCard.historicalRevisions,
        globalDailyReaders: hookCard.globalDailyReaders,
        wikipediaClicks: hookCard.wikipediaClicks,
        citationClicks: hookCard.citationClicks,
        dwellTimeSeconds: 1.6,
        attentionVelocity: hookCard.attentionVelocity,
        articleWordCount: 3400,
        internalLinksDegree: 42,
      });
      return videosEnabled ? factNormalized : stripVideoToStill(factNormalized);
    })
    .filter((factCard) => {
      // No repetition within a topic: drop any fact that restates the hook
      // (robust phrase/similarity match, not just substring) or any fact
      // already kept — so the same idea never appears twice in the deck.
      if (overlapsOverview(factCard.extractText, cleanExtract, card.title)) return false;

      const fingerprint = normalizeContentFingerprint(factCard.extractText).slice(0, 80);
      if (!fingerprint || seenFactFingerprints.has(fingerprint)) return false;

      if (keptFactTexts.some((kept) => overlapsOverview(factCard.extractText, kept, card.title))) {
        return false;
      }

      seenFactFingerprints.add(fingerprint);
      keptFactTexts.push(factCard.extractText);
      return true;
    });

  // Text-only is a pure fallback (docs/mixed-media.md §3.3): facts with no
  // usable media are marked text_dominant, and any legacy fact that kept an
  // image while typed text_dominant is promoted back to an image card.
  // Always run — the map above assigns a mediaType to every fact, so gating
  // on a mediaType truthiness check would be a dead branch.
  const pacedFactCards = applyTextOnlyFallback(factCards);
  // Mark chapter transition starts on fallback fact cards when a real section heading changes.
  let lastFactChapter: string | null = null;
  for (const fc of pacedFactCards) {
    const ch = cleanChapterTitle(fc.chapterTitle, card.title);
    if (ch && ch !== lastFactChapter) {
      fc.chapterTitle = ch;
      fc.isChapterStart = true;
      lastFactChapter = ch;
    } else if (!ch) {
      delete fc.chapterTitle;
      delete fc.isChapterStart;
    } else {
      delete fc.isChapterStart;
    }
  }

  // Do not synthesize fact cards from the overview copy; that would reintroduce duplicate content.

  // v2 Single Pipeline: Python `riffle-pipeline` owns deck planning, judging, and repair.
  // The app renders published decks as-is and performs no runtime reader-test filtering.
  const publishedDeckCards = publishedDeckToStatementCards(card, pacedFactCards, hookCard);
  const deckStatementCards =
    publishedDeckCards ?? flowingDeckToStatementCards(card, pacedFactCards, hookCard, cleanExtract);
  const statementCards = deckStatementCards ?? pacedFactCards;

  // Verbatim sourced topics (docs/content_sourcing_prd.md §3.2): the single
  // hook card IS the deck — never modularized (the passage must not be
  // re-chunked or bounded) and never followed by a summary card.
  const cards = isVerbatim
    ? [hookCard]
    : // A deck published by the pipeline is chunked upstream; modularizing it here would
      // re-cut cards the pipeline already validated.
      publishedDeckCards
      ? [hookCard, ...publishedDeckCards]
      : modularizeTopicCards([hookCard, ...statementCards]);

  // If a caption exists for an image anywhere in the topic (e.g. on a fact or
  // deck slide sharing the lead image), propagate it to every card showing that
  // same image so captions never appear on one instance and vanish on another.
  const captionsByMediaKey = new Map<string, string>();
  for (const source of [...pacedFactCards, ...statementCards, ...cards]) {
    const caption = source.mediaCaption?.trim();
    const url = source.mediaUrl || source.videoThumbnailUrl;
    if (!caption || !url) continue;
    for (const key of extractMediaKeys(url)) {
      if (!captionsByMediaKey.has(key)) captionsByMediaKey.set(key, caption);
    }
  }
  if (captionsByMediaKey.size > 0) {
    for (const c of cards) {
      if (c.mediaCaption?.trim()) continue;
      const url = c.mediaUrl || c.videoThumbnailUrl;
      if (!url) continue;
      for (const key of extractMediaKeys(url)) {
        const found = captionsByMediaKey.get(key);
        if (found) {
          c.mediaCaption = found;
          break;
        }
      }
    }
  }

  const featuredQuote = isVerbatim ? '' : verbatimExcerpt(card.hookSection.rawText, 120);

  const topic: TopicDirectoryItem = {
    id: `topic_${card.id}`,
    cardId: card.id,
    slug,
    displayName: card.title,
    category: narrativeCategory,
    searchQueries: [card.title.toLowerCase()],
    articleWordCount: 3400,
    internalLinksDegree: 42,
    isBiography: card.metadata.narrativeGroup === 'BIOGRAPHICAL_INTRIGUE',
    rollingAttentionVelocity: 4.2,
    featuredQuote,
    // Verbatim topics have no takeaways (PRD §3.2) and open with 1 verbatim card + summary exit.
    takeaways: isVerbatim ? [] : getDeckTakeaways({ cards, featuredQuote }),
    estimatedReadSeconds: isVerbatim
      ? (card.estimatedReadSeconds ?? Math.max(15, Math.round(cleanExtract.split(/\s+/).filter(Boolean).length / 2.5)))
      : getDeckReadSeconds({ cards, featuredQuote }),
    declaredCardCount: isVerbatim
      ? Math.max(2, cards.length + 1)
      : deckStatementCards
        ? cards.length + 1 // hook + flowing-deck cards + the summary card
        : card.declaredCardCount,
    relatedTopics: card.relatedTopics,
    relatedResolved: card.relatedResolved ?? card.metadata.relatedResolved,
    // Ranking transparency (docs/riffle-improvements.md §2): surfaced for
    // the "why you're seeing this" UI (item 1) — data only, not rendered yet.
    feedReason: card.metadata.feedReason ?? null,
    rankScore: card.metadata.rankScore,
    feedPool: card.metadata.feedPool,
    isResurfaced: card.metadata.isResurfaced,
    isTodaysTopic: card.metadata.isTodaysTopic,
    isNewSinceLastVisit: card.metadata.isNewSinceLastVisit,
    // V1 (docs/v2/phase_4): dispute kicker.
    // Pool / archive cards carry the kicker in metadata; live cards carry it
    // top-level. Read both (V1 gap F-02: links showed no dispute label).
    disputeLabel: card.disputeLabel ?? card.metadata?.disputeLabel,
    contentNote: card.contentNote ?? card.metadata?.contentNote ?? null,
    leadImage: card.imageUrl || card.videoThumbnailUrl || '',
    leadAttribution: card.leadAttribution || 'Via Wikipedia',
    videoUrl: card.videoUrl,
    mediaType: card.mediaType,
    youtubeVideoId: card.youtubeVideoId,
    youtubeStart: card.youtubeStart,
    wikipediaSlug: card.title,
    sourceLabel: deriveSourceLabel(card),
    qualityVersion: card.qualityVersion,
    sourceOrigin: card.metadata?.sourceOrigin,
    cards,
  };

  // Dev-time guardrail (docs/riffle-improvements.md §3): the built deck
  // must match the harvest's declared total.
  assertDeckIntegrity(topic);

  return topic;
}

export interface FetchFeedOptions {
  skippedIds?: string[];
  skippedTitles?: string[];
  lastVisitAt?: number | null;
  batchSeed?: string | number;
  // V1 shared-link landing (docs/v2/phase_3 task 2): pin the shared topic
  // at slot 0 and Today's Topic at slot 1.
  sharedTopicId?: string;
  // Section 5 category cadence: display categories of the last few topics
  // already in the feed (oldest → newest). The server's variety guard uses
  // them as a virtual prefix so the new batch never opens with the same
  // category as the feed's current tail.
  tailCategories?: string[];
}

/** Outcome of one `fetchRecommendationFeed` call. Beyond topics/rawCards it
 * carries the two ADR-0013 §5.4 markers:
 * - `stale`: the request was aborted by a topic-prefs change (or arrived with a
 *   stale store version) — callers must treat it as "superseded, refetch", never
 *   as offline (`networkError` stays reserved for transport failures).
 * - `suppressed`: a topic overlay is open (D10) — no network call was made.
 */
export interface FetchFeedResult {
  topics: TopicDirectoryItem[];
  rawCards: RiffleCard[];
  networkError?: boolean;
  stale?: boolean;
  suppressed?: boolean;
  /** e12s05 (ADR-0013 §5.7): end-of-picks data, present only when the server
   *  reported an exhausted ACTIVE filter. Undefined on stale/suppressed/network
   *  outcomes and on every unfiltered / flag-off response. */
  exhaustion?: FeedExhaustion;
}

/**
 * GA: in-flight request dedup. App startup, a StrictMode double-mount, or a
 * fast re-render can all fire the same feed request at once. We share one
 * promise per identical request key so the network is hit once.
 */
const inFlightFeedRequests = new Map<string, Promise<FetchFeedResult>>();
const FEED_TIMEOUT_MS = 15_000;

/**
 * ADR-0013 §5.4 race rules: module-level registry of in-flight request
 * AbortControllers so a topic-prefs change can abort every stale-selection
 * request at once. Each request removes its controller in its `finally`.
 */
const inFlightFeedAbortControllers = new Set<AbortController>();

/**
 * Subset of `inFlightFeedAbortControllers` aborted because of a topic-prefs
 * change (NOT the 15s timeout). The request closure checks this in its `catch`
 * so a prefs-change abort resolves as `stale: true` instead of `networkError`.
 */
const prefsAbortedControllers = new WeakSet<AbortController>();

/**
 * Abort every in-flight `/api/feed` request (ADR-0013 §5.4: a prefs change must
 * cancel the stale-selection request immediately). Aborted requests resolve as
 * `{ topics: [], rawCards: [], stale: true }` — never as `networkError`.
 */
export function abortInFlightFeedRequests(): void {
  for (const controller of inFlightFeedAbortControllers) {
    prefsAbortedControllers.add(controller);
    controller.abort();
  }
}

function feedRequestKey(
  seenIds: string[],
  limit: number,
  curationType: string,
  seenTitles: string[],
  options: FetchFeedOptions,
  // ADR-0013 race rule: `undefined` = FF_TOPIC_ONBOARDING off → the key shape
  // is exactly the pre-e12s03 one. When the flag is ON the key carries the
  // client's topic filter (explicit `null` when no prefs exist yet) so dedup
  // never conflates different selections — the client-side analogue of the
  // server's `topicFilterFingerprint` (server/feedEngine.ts).
  topicFilter: TopicFilter | null | undefined
): string {
  const keyParts: Record<string, unknown> = {
    curationType,
    seenIds: seenIds.slice().sort(),
    seenTitles: seenTitles.slice().sort(),
    skippedIds: (options.skippedIds ?? []).slice().sort(),
    skippedTitles: (options.skippedTitles ?? []).slice().sort(),
    sharedTopicId: options.sharedTopicId ?? null,
    batchSeed: options.batchSeed ?? null,
    limit,
  };
  if (topicFilter !== undefined) {
    keyParts.topicFilter = topicFilter ?? null;
  }
  return JSON.stringify(keyParts);
}

const STARTER_CLIENT_TTL_MS = 5 * 60 * 1000;
const STARTER_CLIENT_MAX_ENTRIES = 16;
const starterClientCache = new Map<string, { expiresAt: number; topics: TopicDirectoryItem[] }>();
const inFlightStarterRequests = new Map<string, Promise<TopicDirectoryItem[]>>();

function starterCacheKey(groups?: readonly NarrativeGroup[]): string {
  if (!groups || groups.length === 0) return 'all';
  return Array.from(new Set(groups)).sort().join(',');
}

/**
 * Synchronously read cached starter topics for a group selection (null if
 * missing or expired). Safe to call while the topic overlay is open because
 * starter fetches are stateless and never log impressions.
 */
export function getCachedStarterTopics(
  groups?: readonly NarrativeGroup[]
): TopicDirectoryItem[] | null {
  const key = starterCacheKey(groups);
  const entry = starterClientCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    starterClientCache.delete(key);
    return null;
  }
  return entry.topics;
}

/**
 * Fetch the shared, CDN-cacheable GET /api/feed/starter snapshot.
 * Deliberately bypasses POST /api/feed and impression tracking so it can warm
 * localStorage on cold boot and prefetch filtered topics during onboarding
 * without violating the D10 overlay suppression rule.
 */
export async function fetchStarterFeed(
  options: { limit?: number; groups?: readonly NarrativeGroup[] } = {}
): Promise<TopicDirectoryItem[]> {
  const limit = Math.min(20, Math.max(1, Math.floor(options.limit ?? 12)));
  const groups = options.groups && options.groups.length > 0 ? options.groups : undefined;
  const key = starterCacheKey(groups);

  const cached = getCachedStarterTopics(groups);
  if (cached && cached.length > 0) return cached;

  const existing = inFlightStarterRequests.get(key);
  if (existing) return existing;

  const params = new URLSearchParams({ limit: String(limit) });
  if (groups) {
    params.set('groups', Array.from(new Set(groups)).sort().join(','));
  }

  const request = (async () => {
    try {
      const res = await fetch(`/api/feed/starter?${params.toString()}`);
      if (!res.ok) return [];
      const data = (await res.json()) as { cards?: RiffleCard[] };
      const rawCards = Array.isArray(data?.cards) ? data.cards : [];
      const topics = rawCards
        .map(transformCardToTopic)
        .filter((t) => meetsMinFactCards(t));
      if (topics.length > 0) {
        if (starterClientCache.size >= STARTER_CLIENT_MAX_ENTRIES) {
          const oldest = starterClientCache.keys().next().value;
          if (oldest !== undefined) starterClientCache.delete(oldest);
        }
        starterClientCache.set(key, {
          expiresAt: Date.now() + STARTER_CLIENT_TTL_MS,
          topics,
        });
      }
      return topics;
    } catch {
      return [];
    }
  })();

  inFlightStarterRequests.set(key, request);
  try {
    return await request;
  } finally {
    inFlightStarterRequests.delete(key);
  }
}

/**
 * Calls POST /api/feed to get recommended cards
 */
export async function fetchRecommendationFeed(
  seenIds: string[],
  limit = 10,
  curationType: 'automatic' | 'user_theme' = 'automatic',
  seenTitles: string[] = [],
  options: FetchFeedOptions = {}
): Promise<FetchFeedResult> {
  // ADR-0013 D10 / plan §5.4: while a topic overlay (picker/editor/end-of-picks)
  // is open, no `/api/feed` request may fire and no dedup slot may be consumed.
  // The flag is checked at CALL time — flags sync from the server after boot.
  // Flag OFF never suppresses, never gates on the prefs version, and changes
  // nothing else about the request (zero behavior change).
  const topicOnboardingEnabled = getFeedConfig().flags.topicOnboarding;
  if (topicOnboardingEnabled && isTopicOverlayOpen()) {
    return { topics: [], rawCards: [], suppressed: true };
  }

  // ADR-0013 plan §5.2: send the reader's topic selection on every batch request
  // when the flag is ON. `undefined` = flag OFF (body + key unchanged).
  const topicFilter = topicOnboardingEnabled ? loadTopicFilter() : undefined;
  const key = feedRequestKey(seenIds, limit, curationType, seenTitles, options, topicFilter);
  const existing = inFlightFeedRequests.get(key);
  if (existing) return existing;

  const request = (async () => {
    // GA: abort a hung request after 15s so the UI can fall back to cache
    // instead of spinning forever on a stalled network.
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    if (controller) inFlightFeedAbortControllers.add(controller);
    const timeoutId = controller
      ? setTimeout(() => controller.abort(), FEED_TIMEOUT_MS)
      : null;
    // ADR-0013 §5.4: capture the store version at request start; a response
    // that arrives after a prefs bump is stale and gets discarded.
    const versionAtStart = getTopicFilterVersion();

    try {
      const res = await fetch('/api/feed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        ...(controller ? { signal: controller.signal } : {}),
        body: JSON.stringify({
          curationType,
          seenIds,
          seenTitles,
          skippedIds: options.skippedIds ?? [],
          skippedTitles: options.skippedTitles ?? [],
          lastVisitAt: typeof options.lastVisitAt === 'number' ? options.lastVisitAt : undefined,
          batchSeed: options.batchSeed,
          sharedTopicId: options.sharedTopicId,
          tailCategories: options.tailCategories ?? [],
          limit,
          // Device identity for personalization (docs/riffle-improvements.md §2).
          deviceId: getDeviceId(),
          // ADR-0013 (plan §5.2): the reader's topic selection. Present only
          // when the flag is ON and prefs exist; absent (or `groups: []`) leaves
          // the server feed byte-identical to unfiltered.
          ...(topicFilter ? { topicFilter } : {}),
        }),
      });

      if (!res.ok) {
        throw new Error(`Feed fetch error: ${res.status}`);
      }

      const data: FeedResponse = await res.json();
      // ADR-0013 §5.4 stale-response rule: prefs saved while this request was
      // in flight bumped the store version — discard this response. Gated on
      // the flag captured at request start so flag-OFF requests can never be
      // discarded (zero behavior change).
      if (topicOnboardingEnabled && getTopicFilterVersion() > versionAtStart) {
        return { topics: [], rawCards: [], stale: true };
      }
      const rawCards = data.cards || [];
      // 5-fact floor (docs/riffle-improvements.md §3): the server gates the feed
      // and share endpoints; this client-side filter is the final backstop so a
      // sub-5 topic can never render from any source. V1 audit (Decision 3):
      // the verbatim single-card bypass is retired — no single-slide exceptions.
      const topics = rawCards
        .map(transformCardToTopic)
        .filter((t) => meetsMinFactCards(t));

      // e12s05 (ADR-0013 §5.7): forward the server's exhaustion fact (present
      // only when an active filter served nothing). Normalized to catalog order
      // with unknown groups dropped. Flag-off / unfiltered responses lack the
      // field → `exhaustion` stays undefined (zero behavior change).
      const exhaustion: FeedExhaustion | undefined = data.exhaustion
        ? { groupsWithCards: normalizeGroupsWithCards(data.exhaustion.groupsWithCards) }
        : undefined;

      return { topics, rawCards, ...(exhaustion ? { exhaustion } : {}) };
    } catch (err) {
      // ADR-0013 §5.4: an abort caused by a topic-prefs change is a refetch
      // signal, NOT a transport failure — never surface it as `networkError`
      // (callers must not mistake a prefs-change abort for offline). The 15s
      // timeout abort is not in the prefs-abort set and keeps the existing
      // networkError path below.
      if (controller && prefsAbortedControllers.has(controller)) {
        return { topics: [], rawCards: [], stale: true };
      }
      // GA: surface that this was a network/transport failure (not an empty
      // feed) so callers (e.g. the offline bookmark rehydration) don't mistake
      // "offline" for "no saved items" and wipe local state.
      console.error('Failed to fetch recommendation feed from server:', err);
      return { topics: [], rawCards: [], networkError: true };
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (controller) inFlightFeedAbortControllers.delete(controller);
    }
  })();

  inFlightFeedRequests.set(key, request);
  try {
    return await request;
  } finally {
    inFlightFeedRequests.delete(key);
  }
}

// ADR-0013 §5.4 race rules: a topic-prefs save aborts any in-flight feed
// request so the stale-selection response can never land. The flag is checked
// at call time (flags sync from the server after boot); flag OFF never aborts.
// Import direction is feedService → topicPrefs only (no cycle).
onTopicFilterChange(() => {
  if (getFeedConfig().flags.topicOnboarding) {
    abortInFlightFeedRequests();
  }
});

/** Outcome of resolving a shared `/?t=<cardId>` deep link. */
export type SharedTopicResult =
  | { kind: 'topic'; topic: TopicDirectoryItem }
  | { kind: 'retired'; title: string | null }
  | { kind: 'unknown' };

/**
 * Resolve a shared deep-link back to a topic (docs/riffle-improvements.md §4).
 * Fetches a single card by its canonical id and transforms it into a topic.
 * V1 (docs/v2/phase_4 task 2): archived/retired or unknown ids resolve to
 * the retired landing (the title is returned best-effort from the archive so
 * the landing card can name the topic); the archived card is NEVER returned
 * for re-injection into the feed from the retired path.
 */
export async function fetchSharedTopic(cardId: string): Promise<SharedTopicResult> {
  if (!cardId) return { kind: 'unknown' };
  try {
    const res = await fetch(`/api/share/topic?cardId=${encodeURIComponent(cardId)}`);
    if (!res.ok) return { kind: 'unknown' };
    const data: {
      card?: RiffleCard;
      status?: string;
      topic?: { title?: string; displayName?: string };
    } = await res.json();
    if (data.status === 'retired') {
      return {
        kind: 'retired',
        title: data.topic?.displayName || data.topic?.title || null,
      };
    }
    if (!data.card) return { kind: 'unknown' };
    const topic = transformCardToTopic(data.card);
    // V1 audit (Decision 3): the 5-fact floor applies to share resolution
    // too — sub-5-fact payloads resolve to the retired/unknown landing.
    return meetsMinFactCards(topic) ? { kind: 'topic', topic } : { kind: 'unknown' };
  } catch (err) {
    console.warn('Failed to resolve shared topic:', err);
    return { kind: 'unknown' };
  }
}

// In-memory set to deduplicate rapid duplicate telemetry events
const reportedEvents = new Set<string>();

/**
 * Reports impression or swipe to POST /api/metrics/event
 */
export async function sendMetricEvent(
  cardId: string,
  event: 'impression' | 'swipe',
  visibleMs?: number
): Promise<void> {
  if (!cardId) return;

  // ADR-0013 D10 / plan §5.4: while a topic overlay is open, no impressions may
  // enter the DCR stream for cards the user never saw. Skip BEFORE the dedup
  // enqueue so a later legitimate impression in the same 3s bucket is not
  // swallowed. Swipes are structurally impossible while an overlay is open
  // (nothing interactive renders — e12s04 owns that rule), so only impressions
  // need the guard. Flag OFF never skips.
  if (event === 'impression' && getFeedConfig().flags.topicOnboarding && isTopicOverlayOpen()) {
    return;
  }

  const eventKey = `${cardId}_${event}_${Math.floor(Date.now() / 3000)}`;
  if (reportedEvents.has(eventKey)) return;
  reportedEvents.add(eventKey);

  // Clean old event keys periodically
  if (reportedEvents.size > 200) {
    reportedEvents.clear();
  }

  try {
    await fetch('/api/metrics/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cardId,
        event,
        deviceId: getDeviceId(),
        ...(typeof visibleMs === 'number' ? { visibleMs } : {}),
      }),
    });
  } catch (err) {
    // Non-blocking telemetry
    console.warn(`Metric event dispatch failed for ${cardId} (${event}):`, err);
  }
}
