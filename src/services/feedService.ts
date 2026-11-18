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
  sourceOrigin?: 'pre_narrated' | 'verbatim';
  sourceName?: 'apod' | 'dpla' | 'wiki-dyk' | 'simple-wiki' | 'en-wiki' | 'cleveland';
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
  disputeLabel?: 'Legend' | 'Disputed' | 'Myth' | null;
  isTodayFeature?: boolean;
  isTodaysTopic?: boolean;
  isNewSinceLastVisit?: boolean;
  hasMoreChapters?: boolean;
  // Content Sourcing provenance (no sourceRevisionId)
  license?: string;
  licenseUrl?: string;
  wordCount?: number;
  sourcedAt?: string;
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
    citationsCount: card.citationsCount || 0,
    historicalRevisions: 0,
    globalDailyReaders: card.globalDailyReaders || 0,
    wikipediaClicks: 0,
    citationClicks: 0,
    dwellTimeSeconds: 1.8,
    attentionVelocity: 2.7,
    articleWordCount: isVerbatim ? (card.wordCount ?? cleanExtract.split(/\s+/).filter(Boolean).length) : (card.wordCount || 1800),
    internalLinksDegree: 0,
  };
  const hookCard: FeedCard = applyTextOnlyFallback([hookCardBase])[0];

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

  // Verbatim sourced topics (docs/content_sourcing_prd.md §3.2): the single
  // hook card IS the deck — never modularized (the passage must not be
  // re-chunked or bounded) and never followed by a summary card.
  const cards = isVerbatim ? [hookCard] : modularizeTopicCards([hookCard, ...pacedFactCards]);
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
    // Verbatim topics have no takeaways (PRD §3.2) and a single declared slide.
    takeaways: isVerbatim ? [] : getDeckTakeaways({ cards, featuredQuote }),
    estimatedReadSeconds: isVerbatim
      ? (card.estimatedReadSeconds ?? Math.max(15, Math.round(cleanExtract.split(/\s+/).filter(Boolean).length / 2.5)))
      : getDeckReadSeconds({ cards, featuredQuote }),
    declaredCardCount: isVerbatim ? 1 : card.declaredCardCount,
    relatedTopics: card.relatedTopics,
    // Ranking transparency (docs/riffle-improvements.md §2): surfaced for
    // the "why you're seeing this" UI (item 1) — data only, not rendered yet.
    feedReason: card.metadata.feedReason ?? null,
    rankScore: card.metadata.rankScore,
    feedPool: card.metadata.feedPool,
    isResurfaced: card.metadata.isResurfaced,
    isTodayFeature: Boolean(card.isTodayFeature || card.isTodaysTopic || card.metadata.feedPool === 'today_feature'),
    isTodaysTopic: Boolean(card.isTodaysTopic || card.isTodayFeature || card.metadata.feedPool === 'today_feature'),
    isNewSinceLastVisit: Boolean(card.isNewSinceLastVisit),
    disputeLabel: card.disputeLabel ?? null,
    hasMoreChapters:
      typeof card.hasMoreChapters === 'boolean'
        ? card.hasMoreChapters
        : card.metadata?.sourceName !== 'apod' && card.metadata?.sourceName !== 'cleveland',
    leadImage: card.imageUrl || card.videoThumbnailUrl || '',
    leadAttribution: card.leadAttribution || 'Via Wikipedia',
    videoUrl: card.videoUrl,
    mediaType: card.mediaType,
    youtubeVideoId: card.youtubeVideoId,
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
  since?: string | null;
  sharedTopicId?: string | null;
  batchSeed?: string | number;
  includeTodayFeature?: boolean;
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
    const sinceIso =
      options.since ??
      (typeof options.lastVisitAt === 'number' && Number.isFinite(options.lastVisitAt)
        ? new Date(options.lastVisitAt).toISOString()
        : undefined);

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
        since: sinceIso,
        sharedTopicId: options.sharedTopicId ?? undefined,
        includeTodayFeature: options.includeTodayFeature !== false,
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
    const topics = rawCards
      .map(transformCardToTopic)
      .filter((t) => meetsMinFactCards(t) || t.sourceOrigin === 'verbatim');

    return { topics, rawCards };
  } catch (err) {
    console.error('Failed to fetch recommendation feed from server:', err);
    return { topics: [], rawCards: [] };
  }
}

export type SharedTopicResolution =
  | { status: 'found'; topic: TopicDirectoryItem }
  | {
      status: 'retired';
      cardId: string;
      title?: string | null;
      retiredAt?: string | null;
      todayTopic?: TopicDirectoryItem | null;
    }
  | { status: 'missing' };

export async function fetchSharedTopicStatus(cardId: string): Promise<SharedTopicResolution> {
  if (!cardId) return { status: 'missing' };
  try {
    const res = await fetch(`/api/share/topic?cardId=${encodeURIComponent(cardId)}`);
    if (!res.ok) return { status: 'missing' };
    const data: {
      card?: RiffleCard;
      retired?: boolean;
      cardId?: string;
      title?: string | null;
      retiredAt?: string | null;
      todayTopic?: RiffleCard | null;
    } = await res.json();

    if (data.card) {
      const topic = transformCardToTopic(data.card);
      if (meetsMinFactCards(topic) || topic.sourceOrigin === 'verbatim') {
        return { status: 'found', topic };
      }
    }

    if (data.retired) {
      const todayTopic = data.todayTopic ? transformCardToTopic(data.todayTopic) : null;
      return {
        status: 'retired',
        cardId: data.cardId || cardId,
        title: data.title ?? null,
        retiredAt: data.retiredAt ?? null,
        todayTopic:
          todayTopic && (meetsMinFactCards(todayTopic) || todayTopic.sourceOrigin === 'verbatim')
            ? todayTopic
            : null,
      };
    }

    return { status: 'missing' };
  } catch (err) {
    console.warn('Failed to resolve shared topic:', err);
    return { status: 'missing' };
  }
}

/**
 * Resolve a shared deep-link back to a topic (docs/riffle-improvements.md §4).
 */
export async function fetchSharedTopic(cardId: string): Promise<TopicDirectoryItem | null> {
  const result = await fetchSharedTopicStatus(cardId);
  return result.status === 'found' ? result.topic : null;
}

export async function fetchTopicChapters(
  cardIdOrTopicId: string,
  afterSection = 0,
  limit = 3
): Promise<{
  chapters: Array<{
    sectionIndex: number;
    sectionTitle: string;
    passages: string[];
    mediaUrl?: string;
    mediaType?: 'video' | 'image' | 'text_dominant';
    mediaAttribution?: string;
  }>;
  hasMore: boolean;
  nextAfterSection: number;
}> {
  const cleanId = cardIdOrTopicId.replace(/^topic_/, '');
  if (!cleanId) return { chapters: [], hasMore: false, nextAfterSection: afterSection };
  try {
    const res = await fetch(
      `/api/topics/${encodeURIComponent(cleanId)}/chapters?afterIndex=${encodeURIComponent(
        String(afterSection)
      )}&limit=${encodeURIComponent(String(limit))}`
    );
    if (!res.ok) return { chapters: [], hasMore: false, nextAfterSection: afterSection };
    const data = await res.json();
    const rawChapters = Array.isArray(data?.chapters) ? data.chapters : [];
    const chapters = rawChapters
      .map((ch: any) => ({
        sectionIndex: typeof ch?.sectionIndex === 'number' ? ch.sectionIndex : afterSection + 1,
        sectionTitle: typeof ch?.sectionTitle === 'string' && ch.sectionTitle ? ch.sectionTitle : 'Further Reading',
        passages: Array.isArray(ch?.passages)
          ? ch.passages.filter((p: unknown): p is string => typeof p === 'string' && p.trim().length > 0)
          : Array.isArray(ch?.facts)
            ? ch.facts
                .map((f: any) => (typeof f?.text === 'string' ? f.text : ''))
                .filter((p: string) => p.trim().length > 0)
            : [],
        mediaUrl: typeof ch?.mediaUrl === 'string' && ch.mediaUrl.trim() ? ch.mediaUrl : undefined,
        mediaType:
          ch?.mediaType === 'image' || ch?.mediaType === 'video' || ch?.mediaType === 'text_dominant'
            ? ch.mediaType
            : undefined,
        mediaAttribution:
          typeof ch?.mediaAttribution === 'string' && ch.mediaAttribution.trim()
            ? ch.mediaAttribution
            : undefined,
      }))
      .filter((ch: { passages: string[] }) => ch.passages.length > 0);

    const lastSectionFromPayload =
      typeof data?.nextSectionIndex === 'number'
        ? data.nextSectionIndex
        : typeof data?.nextAfterSection === 'number'
          ? data.nextAfterSection
          : chapters.length > 0
            ? chapters[chapters.length - 1].sectionIndex
            : afterSection;

    return {
      chapters,
      hasMore: Boolean(data?.hasMore),
      nextAfterSection: lastSectionFromPayload,
    };
  } catch {
    return { chapters: [], hasMore: false, nextAfterSection: afterSection };
  }
}

const SAVED_TOPICS_CACHE_KEY = 'riffle:saved_topics_cache';

export function loadSavedTopicsCache(): TopicDirectoryItem[] {
  try {
    const raw = localStorage.getItem(SAVED_TOPICS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((t): t is TopicDirectoryItem => Boolean(t && typeof t.id === 'string'))
      : [];
  } catch {
    return [];
  }
}

export function saveSavedTopicsCache(items: TopicDirectoryItem[]): void {
  try {
    localStorage.setItem(SAVED_TOPICS_CACHE_KEY, JSON.stringify(items.slice(0, 100)));
  } catch {
    // Storage unavailable
  }
}

export async function deleteServerBookmark(deviceId: string, topicId: string): Promise<void> {
  if (!deviceId || !topicId) return;
  try {
    await fetch(
      `/api/bookmarks?deviceId=${encodeURIComponent(deviceId)}&topicId=${encodeURIComponent(topicId)}`,
      {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId, topicId }),
      }
    );
  } catch {
    // Non-blocking device cleanup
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
