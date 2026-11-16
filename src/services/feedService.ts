import { FeedCard, FeedPoolType, TopicDirectoryItem } from '../types';
import { getDeviceId } from './telemetryService';
import { stripCitations, sanitizeHeadlineHook, verbatimExcerpt } from '../utils/textCleaner';
import { applyTextOnlyFallback } from '../utils/mediaCadence';
import { modularizeTopicCards, hasContentOverlap } from '../utils/sentenceChunk';
import { assertDeckIntegrity, getDeckTakeaways, getDeckReadSeconds, meetsMinFactCards } from '../utils/topicDeck';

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
  sourceName?: 'apod' | 'dpla' | 'wiki-dyk';
  // Ranking transparency (docs/riffle-improvements.md §2): the blended
  // rank score and the honest selection reason from the feed engine.
  rankScore?: number;
  feedReason?: string | null;
  feedPool?: FeedPoolType;
  isResurfaced?: boolean;
}

/** Header source-link labels keyed by pre-narrated sourceName. */
const SOURCE_LABELS: Record<string, string> = {
  apod: 'NASA',
  dpla: 'DPLA',
  'wiki-dyk': 'Wiki',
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
  imageUrl?: string;
  mediaType?: 'video' | 'image' | 'text_dominant';
  mediaTier?: 1 | 2 | 3 | 4;
  mediaSource?: string;
  videoUrl?: string;
  videoThumbnailUrl?: string;
  youtubeVideoId?: string;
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
  takeaways?: string[];
  estimatedReadSeconds?: number;
  // Standardized topic structure (docs/riffle-improvements.md §3)
  declaredCardCount?: number;
  relatedTopics?: string[];
  leadAttribution?: string;
  focusTag?: string;
  citationsCount?: number;
  globalDailyReaders?: number;
  addedAt?: string;
  qualityVersion?: number;
  topicQualityScore?: number;
}

export interface FeedResponse {
  cards: RiffleCard[];
  stats: {
    totalPoolSize: number;
    trendingCount: number;
    controlCount: number;
    returnedCount: number;
  };
}

function normalizeContentFingerprint(text: string): string {
  return stripCitations(text).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function overlapsOverview(factText: string, overviewText: string, subject?: string): boolean {
  return hasContentOverlap(factText, overviewText, subject);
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
  const cleanExtract = stripCitations(card.hookSection.rawText);

  // Overview / narrative hook card (Slot Card 0)
  const hookCard: FeedCard = {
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
    citationsCount: card.citationsCount || 48,
    historicalRevisions: 1420,
    globalDailyReaders: card.globalDailyReaders || 65000,
    wikipediaClicks: 450,
    citationClicks: 210,
    dwellTimeSeconds: 1.8,
    attentionVelocity: 4.2,
    articleWordCount: 3400,
    internalLinksDegree: 42,
  };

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
      return {
        id: fact.id || `${card.id}_fact_${idx + 1}`,
        topicId: `topic_${card.id}`,
        topicSlug: slug,
        topicDisplayName: card.title,
        cardType: 'statement' as const,
        title: fact.title || `${card.title} — Detail ${idx + 1}`,
        focusTag: fact.focusTag || 'FACT',
        score: fact.score,
        labelSource: fact.labelSource,
        arcStage: fact.arcStage,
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
      };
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

  // Do not synthesize fact cards from the overview copy; that would reintroduce duplicate content.

  const cards = modularizeTopicCards([hookCard, ...pacedFactCards]);
  const featuredQuote = verbatimExcerpt(card.hookSection.rawText, 120);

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
    takeaways: getDeckTakeaways({ cards, featuredQuote }),
    estimatedReadSeconds: getDeckReadSeconds({ cards, featuredQuote }),
    declaredCardCount: card.declaredCardCount,
    relatedTopics: card.relatedTopics,
    // Ranking transparency (docs/riffle-improvements.md §2): surfaced for
    // the "why you're seeing this" UI (item 1) — data only, not rendered yet.
    feedReason: card.metadata.feedReason ?? null,
    rankScore: card.metadata.rankScore,
    feedPool: card.metadata.feedPool,
    isResurfaced: card.metadata.isResurfaced,
    leadImage: card.imageUrl || card.videoThumbnailUrl || '',
    leadAttribution: card.leadAttribution || 'Via Wikipedia',
    videoUrl: card.videoUrl,
    mediaType: card.mediaType,
    youtubeVideoId: card.youtubeVideoId,
    wikipediaSlug: card.title,
    sourceLabel: deriveSourceLabel(card),
    qualityVersion: card.qualityVersion,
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
): Promise<{ topics: TopicDirectoryItem[]; rawCards: RiffleCard[] }> {
  try {
    const res = await fetch('/api/feed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        curationType,
        seenIds,
        seenTitles,
        skippedIds: options.skippedIds ?? [],
        skippedTitles: options.skippedTitles ?? [],
        lastVisitAt: typeof options.lastVisitAt === 'number' ? options.lastVisitAt : undefined,
        batchSeed: options.batchSeed,
        limit,
        // Device identity for personalization (docs/riffle-improvements.md §2).
        deviceId: getDeviceId(),
      }),
    });

    if (!res.ok) {
      throw new Error(`Feed fetch error: ${res.status}`);
    }

    const data: FeedResponse = await res.json();
    const rawCards = data.cards || [];
    // 5-fact floor (docs/riffle-improvements.md §3): the server gates the feed
    // and share endpoints; this client-side filter is the final backstop so a
    // sub-5 topic can never render from any source.
    const topics = rawCards.map(transformCardToTopic).filter((t) => meetsMinFactCards(t));

    return { topics, rawCards };
  } catch (err) {
    console.error('Failed to fetch recommendation feed from server:', err);
    return { topics: [], rawCards: [] };
  }
}

/**
 * Resolve a shared deep-link back to a topic (docs/riffle-improvements.md §4).
 * Fetches a single card by its canonical id and transforms it into a topic.
 * Returns `null` if the card cannot be resolved (e.g. evicted from the pool) so
 * the caller can fall back to the normal feed.
 */
export async function fetchSharedTopic(cardId: string): Promise<TopicDirectoryItem | null> {
  if (!cardId) return null;
  try {
    const res = await fetch(`/api/share/topic?cardId=${encodeURIComponent(cardId)}`);
    if (!res.ok) return null;
    const data: { card?: RiffleCard } = await res.json();
    if (!data.card) return null;
    const topic = transformCardToTopic(data.card);
    return meetsMinFactCards(topic) ? topic : null;
  } catch (err) {
    console.warn('Failed to resolve shared topic:', err);
    return null;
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
