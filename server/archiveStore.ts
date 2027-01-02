/**
 * Permanent archive store (docs/v2/phase_1).
 *
 * Replaces the rotating ~150-topic pool with a non-evicting archive:
 * PostgreSQL is the source of truth and an in-memory index (hydrated at boot,
 * refreshed on every ingestion) serves the indexed read queries the feed,
 * share links, and Today's Topic need:
 *
 *   1. Active topics                    (retiredAt IS NULL)
 *   2. New topics since a timestamp     (retiredAt IS NULL AND publishedAt > since)
 *   3. Single topic lookup by ID        (active, or a structured `{ status: 'retired', topic }`
 *                                        payload — never a 404 for retired topics)
 *   4. Chapter pagination               (getTopicChapters(topicId, afterIndex, limit))
 *   5. Deterministic Today's Topic      (getOrAssignDailyFeature(utcDateStr), persisted
 *                                        in daily_features so a restart keeps the same pick)
 *
 * No eviction: nothing here ever deletes topics. Topics are only soft-
 * retired via `retireTopic(id)`, which keeps `/?t=<id>` shared links
 * resolving to a retired payload (global guardrail: shared URLs never 404).
 *
 * When SQL_HOST is not configured the store runs in-memory only (the JSON
 * content pool / snapshot remains the persistence fallback).
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  asc,
  count,
  eq,
  inArray,
  and,
  sql,
} from 'drizzle-orm';
import { db, pool } from '../src/db/index.ts';
import { detectDisputeLabel } from './eligibility.js';
import {
  topics,
  topicCards,
  topicChapters,
  dailyFeatures,
} from '../src/db/schema.ts';
import { DATA_DIR } from './paths.ts';
import { MIN_FACTS } from './textUtils.js';
import type { RiffleCard, RiffleFact } from './types.js';
import { deckExtrasFromCard, archiveDeckToCard, type ArchiveDeckExtras } from './archiveDeck.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type TopicStatus = 'active' | 'retired';
export type DisputeLabel = 'Legend' | 'Disputed' | 'Myth';

/** Resolved related-topic reference (docs/v2/phase_5 task 1). */
export interface ArchiveRelatedRef {
  id: string;
  title: string;
  category: string | null;
}

export interface ArchiveTopicRow {
  id: string;
  title: string;
  category: string;
  tags: string[];
  sourceName: string | null;
  sourceLabel: string | null;
  sourceUrl: string | null;
  disputeLabel: DisputeLabel | null;
  contentNote?: string | null;
  relatedTopicIds: string[];
  /** Lead extract (hook text) — used by the dispute-label backfill. */
  extract?: string;
  /** Epoch ms — when the topic entered the archive. */
  publishedAt: number;
  /** Epoch ms — null while the topic is active. */
  retiredAt: number | null;
  /** Topic Quality Score harvested at ingest (higher = better). */
  qualityScore: number;
  /** Whether the hook card carries verified media (image or video). */
  hasMedia: boolean;
  /**
   * Hook media identity as stored on the row: an image URL, a direct video
   * URL, or the `yt:<id>` YouTube identity (the same convention the deck
   * slides use). The compact serving index needs it to judge a topic's media
   * feel without loading its deck (V1 gap F-01).
   */
  mediaUrl?: string | null;
  /** Hook media kind ('image' | 'video' | 'text_dominant'), when known. */
  mediaType?: string | null;
  /** Hook media tier / source (credit line). */
  mediaTier?: 1 | 2 | 3 | 4 | null;
  mediaSource?: string | null;
  /** Hook slide headline (compact serving index, F-01). */
  hookTitle?: string | null;
  /** Raw harvest category, distinct from the narrative group (F-01). */
  parentCategory?: string | null;
  /**
   * Fact-slide count for this topic (F-01): the serving index only offers a
   * topic the feed can actually deck — an archive row with no `topic_cards`
   * rows, or fewer than the 5-fact floor, must never be served.
   */
  factCount?: number;
  /** Ingest-time fidelity fields (`topics.metadata.deckExtras`, F-02). */
  deckExtras?: ArchiveDeckExtras | null;
  /**
   * Complete category set the safety gate ran with (V1 gap F-03) — lets the
   * serving index re-apply the hard gate without a network round trip.
   */
  categories?: string[];
  /** Safety signals were verified at ingest (F-03); unknown is NOT verified. */
  safetyVerified?: boolean;
  /** Which gate produced those signals (SAFETY_SIGNALS_VERSION). */
  safetySignalsVersion?: number;
  /** Why an automated process retired this topic (audit + restore). */
  retiredReason?: string;
  /**
   * The dedupe twin stamp written by archiveDedupe
   * (`duplicate_of_<keptId>`) — lets {@link ArchiveStore.getTopic} resolve a
   * retired alias row to the kept topic instead of dead-ending on the
   * retired landing.
   */
  retireReason?: string;
  /** Wikidata vitality the gate ran with (person-shaped topics only). */
  personEntity?: boolean;
  /** A Wikidata entity answered the vitality question at all (F-03). */
  vitalityVerified?: boolean;
  birthYear?: number | null;
  deathYear?: number | null;
  /**
   * Card count for this topic (topic_cards rows, including the summary
   * slide). Filled lazily in DB mode by {@link ArchiveStore.cardCounts};
   * used by the Phase 6 backfill to target single-card/zero-card rows.
   */
  cardCount?: number;
}

export interface ArchiveTopicResult {
  status: TopicStatus;
  topic: ArchiveTopicRow;
  /**
   * Set when the requested id was a retired duplicate twin and `topic` is the
   * kept topic the `duplicate_of_` stamp resolves to — share paths load the
   * deck payload under `topic.id`, not the requested id.
   */
  redirectedFrom?: string;
}

export interface ArchiveDeckSlide {
  slideIndex: number;
  cardType: 'hook' | 'fact' | 'summary';
  headline: string | null;
  body: string | null;
  mediaType: 'image' | 'video' | 'none';
  mediaUrl: string | null;
  mediaAttribution: string | null;
  quote: string | null;
  sourceLabel: string | null;
  sourceUrl: string | null;
}

/**
 * Resolved media a maintenance pass writes onto a stored slide/chapter. The
 * optional fields are the ones a `topic_cards` row has no column for; they go
 * to `topics.metadata.deckExtras` so the rebuilt deck keeps tier, credit and
 * poster (V1 gap F-02).
 */
export interface SlideMediaWrite {
  mediaType: 'image' | 'video' | 'none';
  /** Image URL, direct video URL, or the `yt:<id>` identity for YouTube. */
  mediaUrl: string | null;
  mediaAttribution?: string | null;
  mediaSource?: string | null;
  mediaTier?: 1 | 2 | 3 | 4;
  videoThumbnailUrl?: string;
  youtubeVideoId?: string;
  youtubeStart?: number;
  aspectRatio?: string;
}

export interface ArchiveTopicChapter {
  topicId: string;
  chapterIndex: number;
  sectionTitle: string | null;
  passages: string[];
  mediaUrl: string | null;
  mediaType: string | null;
  mediaAttribution: string | null;
}

/** Human-readable source provenance (docs/v2/phase_1: sourceName/sourceLabel). */
const SOURCE_PROVENANCE: Record<string, { name: string; label: string }> = {
  apod: { name: 'NASA APOD', label: 'APOD' },
  'wiki-dyk': { name: 'Wikipedia (Did You Know)', label: 'Wiki' },
  'simple-wiki': { name: 'Simple Wikipedia', label: 'Wiki' },
  'en-wiki': { name: 'Wikipedia', label: 'Wiki' },
  dpla: { name: 'Digital Public Library of America', label: 'DPLA' },
  cleveland: { name: 'Cleveland Museum of Art', label: 'CMA' },
};
const DEFAULT_SOURCE = { name: 'Wikipedia', label: 'Wiki' };

// ---------------------------------------------------------------------------
// Pure mappings (RiffleCard -> archive rows) — exported for tests
// ---------------------------------------------------------------------------

function toDisputeLabel(value: unknown): DisputeLabel | null {
  return value === 'Legend' || value === 'Disputed' || value === 'Myth'
    ? value
    : null;
}

/** Maps an ingested RiffleCard onto a permanent archive topic row. */
export function cardToArchiveRow(card: RiffleCard): ArchiveTopicRow {
  const cardMeta = (card.metadata as unknown as Record<string, unknown> | undefined) ?? {};
  const sourceKey = card.metadata?.sourceName;
  const source = (sourceKey && SOURCE_PROVENANCE[sourceKey]) || DEFAULT_SOURCE;
  const publishedRaw =
    (card.addedAt as string | undefined) ||
    (card.sourcedAt as string | undefined) ||
    new Date().toISOString();
  const publishedAt = Date.parse(publishedRaw);

  const tags: string[] = [];
  for (const t of [
    card.metadata?.narrativeGroup,
    card.metadata?.parentCategory,
    card.focusTag,
  ]) {
    if (t && !tags.includes(t)) tags.push(t);
  }

  return {
    id: card.id,
    title: card.title,
    category: card.metadata?.narrativeGroup || 'HISTORICAL_MYSTERY',
    tags,
    sourceName: source.name,
    sourceLabel: source.label,
    sourceUrl: card.sourceUrl || null,
    disputeLabel: toDisputeLabel(
      ((card.metadata as unknown as Record<string, unknown> | undefined) ?? {})?.disputeLabel
    ),
    contentNote:
      card.contentNote ??
      ((card.metadata as unknown as Record<string, unknown> | undefined)?.contentNote as string | null | undefined) ??
      null,
    relatedTopicIds: [], // filled by the strongly-related graph step (IDs only, not titles)
    extract: card.hookSection?.rawText ?? '',
    publishedAt: Number.isFinite(publishedAt) ? publishedAt : Date.now(),
    retiredAt: null,
    qualityScore:
      typeof card.topicQualityScore === 'number'
        ? card.topicQualityScore
        : typeof (card.metadata as any)?.topicQualityScore === 'number'
          ? (card.metadata as any).topicQualityScore
          : 0,
    hasMedia: Boolean(card.imageUrl || card.videoUrl || card.youtubeVideoId),
    mediaUrl:
      card.imageUrl ||
      card.videoUrl ||
      (card.youtubeVideoId ? `yt:${card.youtubeVideoId}` : null),
    mediaType: card.mediaType || null,
    mediaTier: card.mediaTier ?? null,
    mediaSource: card.mediaSource ?? null,
    hookTitle: card.hookSection?.title || card.title,
    parentCategory: card.metadata?.parentCategory ?? null,
    factCount: (card.facts || []).length,
    deckExtras: deckExtrasFromCard(card),
    categories: card.metadata?.categories ?? [],
    safetyVerified: card.metadata?.safetyVerified === true,
    safetySignalsVersion: Number(card.metadata?.safetySignalsVersion ?? 0) || undefined,
    personEntity: card.metadata?.personEntity === true,
    vitalityVerified: card.metadata?.vitalityVerified === true,
    birthYear: card.metadata?.birthYear ?? null,
    deathYear: card.metadata?.deathYear ?? null,
    // Dedupe twin stamp — memory-mode rows mirror the `topics.metadata` key
    // (BUG-2026-12-10) so the twin redirect works without Postgres.
    retireReason: typeof cardMeta.retireReason === 'string' ? cardMeta.retireReason : undefined,
  };
}

/**
 * Strongly related active topic graph (docs/v2/phase_2 task 6): returns 3–5
 * archive topic IDs that are strongly related to `topic` — shared tags
 * (weight 4), same category (2), title-token overlap (2 each, capped 4), and
 * mutual links (2). Only topics that exist in the archive are returned; the
 * list is deterministically ordered by score so reloads are stable.
 */
export function computeRelatedTopicIds(
  topic: Pick<ArchiveTopicRow, 'id' | 'title' | 'category' | 'tags' | 'relatedTopicIds'>,
  all: Array<Pick<ArchiveTopicRow, 'id' | 'title' | 'category' | 'tags' | 'relatedTopicIds'>>,
  opts?: { minScore?: number; max?: number }
): string[] {
  const minScore = opts?.minScore ?? 3;
  const max = opts?.max ?? 5;
  if (all.length < 2) return [];

  const titleTokens = new Set(
    (topic.title || '').toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 3)
  );
  const myTags = new Set((topic.tags || []).map((t) => t.toLowerCase()));

  const scored: Array<{ id: string; score: number }> = [];
  for (const other of all) {
    if (other.id === topic.id) continue;
    let score = 0;
    const oTags = new Set((other.tags || []).map((t) => t.toLowerCase()));
    for (const t of myTags) if (oTags.has(t)) score += 4; // shared tags
    if (other.category && other.category === topic.category) score += 2; // same category
    const oTokens = (other.title || '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length > 3);
    let overlap = 0;
    for (const t of oTokens) if (titleTokens.has(t)) overlap++;
    score += Math.min(4, overlap * 2); // title token overlap
    if ((other.relatedTopicIds || []).includes(topic.id)) score += 2; // mutual link
    if (score >= minScore) scored.push({ id: other.id, score });
  }
  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return scored.slice(0, max).map((s) => s.id);
}

function slideMediaFor(
  imageUrl: string | undefined,
  videoUrl: string | undefined,
  youtubeVideoId: string | undefined
): { mediaType: 'image' | 'video' | 'none'; mediaUrl: string | null } {
  if (videoUrl || youtubeVideoId) {
    return { mediaType: 'video', mediaUrl: videoUrl || `yt:${youtubeVideoId}` };
  }
  if (imageUrl) return { mediaType: 'image', mediaUrl: imageUrl };
  return { mediaType: 'none', mediaUrl: null };
}

/** Retirement-provenance keys a re-sync must never erase (BUG-2026-12-10). */
const RETIREMENT_PROVENANCE_KEYS = ['retireReason', 'retiredBy', 'retiredReason'] as const;

/**
 * Merge retirement provenance across a re-upsert (pure — unit-testable
 * without Postgres): the incoming value wins when it carries the key, the
 * existing value is preserved when the incoming metadata lacks it. Used by
 * the memory index and mirrored by {@link retirementProvenanceMergeSql} in
 * the DB conflict sets.
 */
export function mergeRetirementProvenance(
  incoming: Record<string, unknown> | null | undefined,
  existing: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of RETIREMENT_PROVENANCE_KEYS) {
    const next = incoming?.[key];
    const prev = existing?.[key];
    if (next !== undefined) out[key] = next;
    else if (prev !== undefined) out[key] = prev;
  }
  return out;
}

/**
 * SQL form of {@link mergeRetirementProvenance} for `ON CONFLICT DO UPDATE`
 * sets: layer the merge on top of `excluded.metadata` so re-syncs keep the
 * existing `retireReason`/`retiredBy`/`retiredReason` stamps when the incoming
 * metadata lacks them (the COALESCE-merge pattern archiveDedupe already uses).
 */
export function retirementProvenanceMergeSql() {
  return sql`COALESCE(excluded.metadata, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
    'retireReason', COALESCE(excluded.metadata->'retireReason', ${topics}.metadata->'retireReason'),
    'retiredBy', COALESCE(excluded.metadata->'retiredBy', ${topics}.metadata->'retiredBy'),
    'retiredReason', COALESCE(excluded.metadata->'retiredReason', ${topics}.metadata->'retiredReason')
  ))`;
}

/** Splits a RiffleCard deck into ordered topic_cards slides (hook, facts, summary). */
export function cardToDeckSlides(card: RiffleCard): ArchiveDeckSlide[] {
  const sourceKey = card.metadata?.sourceName;
  const source = (sourceKey && SOURCE_PROVENANCE[sourceKey]) || DEFAULT_SOURCE;
  const slides: ArchiveDeckSlide[] = [];

  // Slide 0 — narrative hook.
  const hookMedia = slideMediaFor(card.imageUrl, card.videoUrl, card.youtubeVideoId);
  slides.push({
    slideIndex: 0,
    cardType: 'hook',
    headline: card.hookSection?.title || card.title,
    body: card.hookSection?.rawText || null,
    mediaType: hookMedia.mediaType,
    mediaUrl: hookMedia.mediaUrl,
    mediaAttribution: card.leadAttribution || null,
    quote: null,
    sourceLabel: source.label,
    sourceUrl: card.sourceUrl || null,
  });

  // Slides 1..N — fact cards.
  (card.facts || []).forEach((fact: RiffleFact, i: number) => {
    const factMedia = slideMediaFor(fact.mediaUrl, fact.videoUrl, fact.youtubeVideoId);
    slides.push({
      slideIndex: i + 1,
      cardType: 'fact',
      headline: fact.title || null,
      body: fact.text || null,
      mediaType: factMedia.mediaType,
      mediaUrl: factMedia.mediaUrl,
      mediaAttribution: fact.mediaAttribution || null,
      quote: null,
      sourceLabel: source.label,
      sourceUrl: card.sourceUrl || null,
    });
  });

  // Final slide — end-of-deck summary (Key Takeaways).
  if (Array.isArray(card.takeaways) && card.takeaways.length > 0) {
    slides.push({
      slideIndex: slides.length,
      cardType: 'summary',
      headline: 'Key Takeaways',
      body: card.takeaways.join('\n'),
      mediaType: 'none',
      mediaUrl: null,
      mediaAttribution: null,
      quote: null,
      sourceLabel: source.label,
      sourceUrl: card.sourceUrl || null,
    });
  }

  return slides;
}

/**
 * Re-sync replacement decision (BUG-2026-12-13T19-07-03Z): a re-sync must
 * leave the stored slide set exactly equal to the incoming deck's slide set.
 * Given the incoming deck's slide count and the topic's currently stored
 * slide count, returns the `topic_cards` slide indices a re-sync must
 * delete — the stale tail beyond the incoming deck (old facts + an old
 * summary left over when a shorter deck is re-synced over a longer one).
 *
 * `incomingSlideCount = null` models the preserveDeck skip (nothing is
 * written → nothing is deleted). Indices are contiguous integers because
 * `cardToDeckSlides` always emits 0..N-1.
 */
export function staleSlideTailIndices(
  incomingSlideCount: number | null,
  storedSlideCount: number
): number[] {
  if (incomingSlideCount === null) return [];
  const tail = Math.max(0, storedSlideCount - incomingSlideCount);
  return Array.from({ length: tail }, (_, i) => incomingSlideCount + i);
}

// ---------------------------------------------------------------------------
// Deterministic Today's Topic selection (pure — exported for tests)
// ---------------------------------------------------------------------------

/** How many of the top-quality candidates a given date may be drawn from. */
export const DAILY_FEATURE_CANDIDATE_POOL = 20;
/** A topic featured within this many UTC days is not featured again. */
export const DAILY_RECENT_FEATURED_DAYS = 7;

/**
 * Deterministically picks today's topic from `candidates` (assumed active +
 * illustrated + not recently featured): ranks by quality score, keeps the top
 * DAILY_FEATURE_CANDIDATE_POOL, then hashes (date + candidate id list) so the
 * same date + candidate set always yields the same pick.
 */
export function pickDeterministicTopic(
  candidates: ArchiveTopicRow[],
  dateStr: string
): ArchiveTopicRow | null {
  if (candidates.length === 0) return null;
  const byQuality = [...candidates].sort(
    (a, b) => b.qualityScore - a.qualityScore || a.id.localeCompare(b.id)
  );
  const pool = byQuality.slice(0, DAILY_FEATURE_CANDIDATE_POOL);
  const digest = crypto
    .createHash('sha256')
    .update(`${dateStr}::${pool.map((t) => t.id).join(',')}`)
    .digest();
  return pool[digest.readUInt32BE(0) % pool.length];
}

/** Current UTC date as 'YYYY-MM-DD' (the daily_features key format). */
export function currentUtcDateStr(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function shiftUtcDate(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

function isDbEnabled(): boolean {
  return Boolean(pool);
}

function dbRowToArchive(r: typeof topics.$inferSelect): ArchiveTopicRow {
  const meta = (r.metadata ?? {}) as Record<string, unknown>;
  return {
    id: r.id,
    title: r.title,
    category: r.category,
    tags: r.tags ?? [],
    sourceName: r.sourceName ?? null,
    sourceLabel: r.sourceLabel ?? null,
    sourceUrl: r.sourceUrl ?? null,
    disputeLabel: toDisputeLabel(r.disputeLabel),
    contentNote: r.contentNote ?? null,
    relatedTopicIds: r.relatedTopicIds ?? [],
    extract: r.extract ?? '',
    publishedAt: r.publishedAt ? r.publishedAt.getTime() : Date.now(),
    retiredAt: r.retiredAt ? r.retiredAt.getTime() : null,
    qualityScore: typeof meta.topicQualityScore === 'number' ? meta.topicQualityScore : 0,
    hasMedia: Boolean(r.mediaUrl),
    mediaUrl: r.mediaUrl ?? null,
    mediaType: r.mediaType ?? null,
    mediaTier: typeof meta.mediaTier === 'number' ? (meta.mediaTier as 1 | 2 | 3 | 4) : null,
    mediaSource: r.mediaSource ?? null,
    hookTitle: r.sectionTitle ?? null,
    parentCategory: typeof meta.parentCategory === 'string' ? meta.parentCategory : null,
    deckExtras: (meta.deckExtras as ArchiveDeckExtras | undefined) ?? null,
    categories: Array.isArray(meta.categories) ? (meta.categories as unknown[]).map((c) => String(c).toLowerCase()) : [],
    safetyVerified: meta.safetyVerified === true,
    safetySignalsVersion: Number(meta.safetySignalsVersion ?? 0) || undefined,
    retiredReason: typeof meta.retiredReason === 'string' ? meta.retiredReason : undefined,
    retireReason: typeof meta.retireReason === 'string' ? meta.retireReason : undefined,
    personEntity: meta.personEntity === true,
    vitalityVerified: meta.vitalityVerified === true,
    birthYear: typeof meta.birthYear === 'number' ? meta.birthYear : null,
    deathYear: typeof meta.deathYear === 'number' ? meta.deathYear : null,
  };
}

export class ArchiveStore {
  readonly dbEnabled: boolean;

  /** id -> archive topic row (the in-memory index; Postgres is source of truth). */
  private byId = new Map<string, ArchiveTopicRow>();

  /**
   * Hydrated card counts (topicId -> topic_cards row count). Filled lazily
   * by {@link cardCounts} (docs/v2/phase_6 task 1); read by the backfill to
   * target single-card / zero-card rows.
   */
  private cardCountsById = new Map<string, number>();
  /**
   * Deck slides kept in memory when the database layer is disabled (JSON pool
   * mode) — the archive payload path must work there too, or a dev/test run
   * cannot exercise shared-link / snapshot fidelity (V1 gap F-02).
   */
  private memorySlides = new Map<string, ArchiveDeckSlide[]>();
  /** Raw metadata jsonb equivalent, memory mode (deckExtras + harvest meta). */
  private metadataById = new Map<string, Record<string, unknown>>();
  /** topicId -> ordered chapters (loaded lazily in DB mode; full set in memory mode). */
  private chaptersByTopic = new Map<string, ArchiveTopicChapter[]>();
  /** topicId -> total chapter count (populated cheaply during DB hydrate). */
  private chapterCountsByTopic = new Map<string, number>();
  /** Bounded LRU/TTL cache for topic_cards slides fetched from Postgres. */
  private slideCache = new Map<string, { at: number; slides: ArchiveDeckSlide[] }>();
  /** Bounded LRU/TTL cache for topics.metadata fetched from Postgres. */
  private metadataCache = new Map<string, { at: number; metadata: Record<string, unknown> | null }>();
  /** 'YYYY-MM-DD' (UTC) -> featured topicId. */
  private dailyByDate = new Map<string, string>();

  private cacheTtlMs(): number {
    const raw = Number(process.env.ARCHIVE_CACHE_TTL_MS);
    return Number.isFinite(raw) && raw >= 0 ? raw : 10 * 60_000;
  }

  private cacheMaxEntries(): number {
    const raw = Number(process.env.ARCHIVE_CACHE_MAX);
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 1000;
  }

  private readSlideCache(topicId: string): ArchiveDeckSlide[] | undefined {
    const ttl = this.cacheTtlMs();
    if (ttl <= 0) return undefined;
    const hit = this.slideCache.get(topicId);
    if (!hit) return undefined;
    if (Date.now() - hit.at >= ttl) {
      this.slideCache.delete(topicId);
      return undefined;
    }
    this.slideCache.delete(topicId);
    this.slideCache.set(topicId, hit);
    return hit.slides;
  }

  private writeSlideCache(topicId: string, slides: ArchiveDeckSlide[]): void {
    const ttl = this.cacheTtlMs();
    if (ttl <= 0) return;
    const max = this.cacheMaxEntries();
    if (this.slideCache.has(topicId)) this.slideCache.delete(topicId);
    this.slideCache.set(topicId, { at: Date.now(), slides });
    while (this.slideCache.size > max) {
      const oldest = this.slideCache.keys().next().value;
      if (oldest === undefined) break;
      this.slideCache.delete(oldest);
    }
  }

  private readMetadataCache(topicId: string): { hit: true; value: Record<string, unknown> | null } | { hit: false } {
    const ttl = this.cacheTtlMs();
    if (ttl <= 0) return { hit: false };
    const hit = this.metadataCache.get(topicId);
    if (!hit) return { hit: false };
    if (Date.now() - hit.at >= ttl) {
      this.metadataCache.delete(topicId);
      return { hit: false };
    }
    this.metadataCache.delete(topicId);
    this.metadataCache.set(topicId, hit);
    return { hit: true, value: hit.metadata };
  }

  private writeMetadataCache(topicId: string, metadata: Record<string, unknown> | null): void {
    const ttl = this.cacheTtlMs();
    if (ttl <= 0) return;
    const max = Math.max(this.cacheMaxEntries(), this.byId.size);
    if (this.metadataCache.has(topicId)) this.metadataCache.delete(topicId);
    this.metadataCache.set(topicId, { at: Date.now(), metadata });
    while (this.metadataCache.size > max) {
      const oldest = this.metadataCache.keys().next().value;
      if (oldest === undefined) break;
      this.metadataCache.delete(oldest);
    }
  }

  private invalidateTopicCache(topicId: string): void {
    this.slideCache.delete(topicId);
    this.metadataCache.delete(topicId);
  }

  constructor(dbEnabled: boolean = isDbEnabled()) {
    this.dbEnabled = dbEnabled;
  }

  /**
   * Per-topic deck-slide counts from `topic_cards` (docs/v2/phase_6 task 1):
   * the backfill uses this to find single-card / zero-card rows that need a
   * real 5+ fact deck. In-memory rows (DB disabled) always report 0 — the
   * backfill is DB-only either way.
   */
  async cardCounts(ids: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!this.dbEnabled || ids.length === 0) return out;
    const rows = await db
      .select({ topicId: topicCards.topicId, n: count() })
      .from(topicCards)
      .where(inArray(topicCards.topicId, ids))
      .groupBy(topicCards.topicId);
    for (const r of rows) out.set(r.topicId, r.n);
    this.cardCountsById = out;
    return out;
  }

  /** Cached card count for a topic (0 when unknown / DB disabled). */
  cardCount(id: string): number {
    return this.cardCountsById.get(id) ?? 0;
  }

  /** Number of topics in the in-memory index. */
  get size(): number {
    return this.byId.size;
  }

  /**
   * Per-topic `topic_cards` slide counts (docs/v2/phase_6 task 1) — the
   * backfill targets rows with fewer than 5 facts (card count < 7).
   */
  async slideCountsFor(ids: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!this.dbEnabled || ids.length === 0) return out;
    const rows = await db
      .select({ topicId: topicCards.topicId, n: count() })
      .from(topicCards)
      .where(inArray(topicCards.topicId, ids))
      .groupBy(topicCards.topicId);
    for (const r of rows) out.set(r.topicId, r.n);
    return out;
  }

  /**
   * Hydrate the in-memory index from PostgreSQL at server boot. No-op when
   * the database layer is disabled.
   */
  async hydrate(): Promise<number> {
    if (!this.dbEnabled) return 0;
    const rows = await db
      .select({
        id: topics.id,
        title: topics.title,
        category: topics.category,
        extract: topics.extract,
        sectionTitle: topics.sectionTitle,
        wordCount: topics.wordCount,
        sectionCount: topics.sectionCount,
        mediaUrl: topics.mediaUrl,
        mediaType: topics.mediaType,
        mediaSource: topics.mediaSource,
        relatedTopicIds: topics.relatedTopicIds,
        sourceName: topics.sourceName,
        sourceLabel: topics.sourceLabel,
        sourceUrl: topics.sourceUrl,
        disputeLabel: topics.disputeLabel,
        contentNote: topics.contentNote,
        tags: topics.tags,
        metadata: topics.metadata,
        publishedAt: topics.publishedAt,
        retiredAt: topics.retiredAt,
        createdAt: topics.createdAt,
      })
      .from(topics);
    this.slideCache.clear();
    this.metadataCache.clear();
    this.chaptersByTopic.clear();
    for (const r of rows) {
      this.byId.set(r.id, dbRowToArchive(r));
      const meta = r.metadata && typeof r.metadata === 'object' ? (r.metadata as Record<string, unknown>) : null;
      this.writeMetadataCache(r.id, meta);
    }

    // Single aggregate scan for both total slide counts and fact-slide counts
    // (halves topic_cards scan work compared to two separate GROUP BY queries).
    const countRows = await db
      .select({
        topicId: topicCards.topicId,
        n: count(),
        factN: sql<number>`count(*) filter (where ${topicCards.cardType} = 'fact')::int`,
      })
      .from(topicCards)
      .groupBy(topicCards.topicId);
    this.cardCountsById = new Map(countRows.map((r) => [r.topicId, Number(r.n) || 0]));
    const factCounts = new Map(countRows.map((r) => [r.topicId, Number(r.factN) || 0]));
    for (const row of this.byId.values()) {
      row.factCount = factCounts.get(row.id) ?? 0;
    }

    // Load only chapter counts at boot (not all passages JSONB) — full chapter
    // content is fetched lazily per topic via `loadTopicChapters`.
    const chapterCountRows = await db
      .select({ topicId: topicChapters.topicId, n: count() })
      .from(topicChapters)
      .groupBy(topicChapters.topicId);
    this.chapterCountsByTopic = new Map(chapterCountRows.map((r) => [r.topicId, Number(r.n) || 0]));

    const features = await db.select().from(dailyFeatures);
    for (const f of features) this.dailyByDate.set(f.featureDate, f.topicId);

    // GA: the unique (topic_id, chapter_index) index is created by the Drizzle
    // migration (`drizzle/`), not by a runtime CREATE INDEX. Schema changes are
    // applied once at deploy time via `npm run db:migrate`.

    return this.byId.size;
  }

  /**
   * Index + persist ingested cards into the permanent archive. Idempotent
   * (upserts by topic id and by (topicId, slideIndex)); never evicts anything.
   */
  async upsertCards(list: RiffleCard[], opts: { preserveDeck?: boolean } = {}): Promise<number> {
    if (list.length === 0) return 0;

    // LLM-only gate (t_49c5b236): direct callers (e.g. SafetySweep) bypass
    // persistCardsToArchive, so enforce the flag here too. Only LLM-curated
    // cards may be archived; seed and pipeline-deck cards are held back.
    // Flag off → input untouched.
    if (isLlmOnlyPersistenceEnabled()) {
      const allowed = list.filter(
        (card) =>
          card.metadata?.deckProvenance !== 'riffle-pipeline' &&
          (card.metadata?.curationProvider === 'local' ||
            card.metadata?.curationProvider === 'gemini'),
      );
      if (allowed.length < list.length) {
        console.log(
          `[Archive] LLM-only mode: held back ${list.length - allowed.length} non-LLM card(s) in upsertCards (${allowed.length} of ${list.length} kept).`
        );
      }
      list = allowed;
      if (list.length === 0) return 0;
    }

    for (const card of list) {
      const row = cardToArchiveRow(card);
      // A re-sync must not resurrect or strip retirement state
      // (BUG-2026-12-10): the fresh row starts un-retired, so carry the
      // existing row's retirement stamp across when the id is retired.
      const existing = this.byId.get(row.id);
      if (existing && existing.retiredAt !== null) {
        row.retiredAt = existing.retiredAt;
        row.retiredReason = existing.retiredReason;
        row.retireReason = existing.retireReason;
      }
      this.byId.set(row.id, row);
    }

    // Strongly related active topic graph (docs/v2/phase_2 task 6): 3–5 topic
    // IDs that exist in the archive and are strongly related (shared tags,
    // same category, title overlap, mutual links).
    const archiveTopics = [...this.byId.values()];
    for (const card of list) {
      const row = this.byId.get(card.id)!;
      const related = computeRelatedTopicIds(row, archiveTopics);
      if (related.length > 0) row.relatedTopicIds = related;
      // Keep the deck gate honest for the newly ingested card (F-01).
      row.factCount = (card.facts || []).length;
      this.memorySlides.set(card.id, cardToDeckSlides(card));
      // Merge, don't overwrite: the dedupe stamp lives in the metadata blob
      // and must survive a re-sync (BUG-2026-12-10).
      const mergedMeta = {
        ...(((card.metadata as unknown) as Record<string, unknown>) ?? {}),
        ...mergeRetirementProvenance(
          (card.metadata as unknown) as Record<string, unknown> | undefined,
          this.metadataById.get(card.id)
        ),
        topicQualityScore: row.qualityScore,
        deckExtras: row.deckExtras ?? deckExtrasFromCard(card),
      };
      this.metadataById.set(card.id, mergedMeta);
      this.invalidateTopicCache(card.id);
    }

    if (this.dbEnabled) {
      // GA: batch the whole card set into two bulk upserts (topics, then deck
      // slides) instead of 1 + N per-card round-trips. Drizzle multi-row
      // .values([...]) with onConflictDoUpdate maps the per-row `excluded`
      // columns correctly.
      const topicValues: any[] = [];
      const slideValues: any[] = [];
      // Stored slide counts are needed unconditionally now: preserveDeck
      // uses them for its skip decision, and the stale-tail prune (below)
      // needs them for every topic this call writes (BUG-2026-12-13).
      const preserveCounts = await this.slideCountsFor(list.map((c) => c.id));
      const pruneTails = new Map<string, number[]>();

      for (const card of list) {
        const row = this.byId.get(card.id)!;
        const meta = this.metadataById.get(card.id)!;
        topicValues.push({
          id: row.id,
          title: row.title,
          category: row.category,
          extract: card.hookSection?.rawText ?? null,
          sectionTitle: card.hookSection?.title ?? null,
          wordCount: card.hookSection?.rawText
            ? card.hookSection.rawText.split(/\s+/).length
            : 0,
          sectionCount: (card.facts?.length || 0) + 1,
          mediaUrl: row.mediaUrl ?? null,
          mediaType: card.mediaType || 'image',
          mediaSource: card.mediaSource || null,
          relatedTopicIds: row.relatedTopicIds.length ? row.relatedTopicIds : null,
          sourceName: row.sourceName,
          sourceLabel: row.sourceLabel,
          sourceUrl: row.sourceUrl,
          disputeLabel: row.disputeLabel,
          contentNote: row.contentNote ?? null,
          tags: row.tags.length ? row.tags : null,
          metadata: meta,
          publishedAt: new Date(row.publishedAt),
        });

        const slides =
          opts.preserveDeck && (preserveCounts.get(row.id) ?? 0) > 0
            ? []
            : cardToDeckSlides(card);
        // Re-sync must not leave a stale tail (BUG-2026-12-13): rows beyond
        // the incoming deck's length are old facts + an old summary. An
        // empty `slides` is the preserveDeck skip — nothing written, so
        // nothing is marked for deletion either.
        const stale = staleSlideTailIndices(
          slides.length > 0 ? slides.length : null,
          preserveCounts.get(row.id) ?? 0
        );
        if (stale.length > 0) pruneTails.set(row.id, stale);
        for (const slide of slides) {
          slideValues.push({
            topicId: row.id,
            slideIndex: slide.slideIndex,
            cardType: slide.cardType,
            headline: slide.headline,
            body: slide.body,
            mediaType: slide.mediaType,
            mediaUrl: slide.mediaUrl,
            mediaAttribution: slide.mediaAttribution,
            quote: slide.quote,
            sourceLabel: slide.sourceLabel,
            sourceUrl: slide.sourceUrl,
          });
        }
      }

      if (topicValues.length > 0) {
        await db
          .insert(topics)
          .values(topicValues)
          .onConflictDoUpdate({
            target: topics.id,
            set: {
              title: sql`excluded.title`,
              category: sql`excluded.category`,
              extract: sql`excluded.extract`,
              sectionTitle: sql`excluded.section_title`,
              mediaUrl: sql`excluded.media_url`,
              mediaType: sql`excluded.media_type`,
              mediaSource: sql`excluded.media_source`,
              // Preserve the backfilled graph / dispute label when the
              // re-ingested card doesn't carry one (docs/v2/phase_2).
              relatedTopicIds: sql`COALESCE(excluded.related_topic_ids, ${topics}.related_topic_ids)`,
              disputeLabel: sql`COALESCE(excluded.dispute_label, ${topics}.dispute_label)`,
              contentNote: sql`COALESCE(excluded.content_note, ${topics}.content_note)`,
              // Legacy rows carry no provenance; keep the harvested value on
              // idempotent re-runs (docs/v2/phase_6 task 1).
              sourceName: sql`COALESCE(excluded.source_name, ${topics}.source_name)`,
              sourceLabel: sql`COALESCE(excluded.source_label, ${topics}.source_label)`,
              sourceUrl: sql`excluded.source_url`,
              tags: sql`excluded.tags`,
              // Wholesale overwrite used to erase the dedupe / sweep stamps
              // on every re-sync; merge instead (BUG-2026-12-10).
              metadata: retirementProvenanceMergeSql(),
            },
          });
      }

      if (slideValues.length > 0) {
        await db
          .insert(topicCards)
          .values(slideValues)
          .onConflictDoUpdate({
            target: [topicCards.topicId, topicCards.slideIndex],
            set: {
              cardType: sql`excluded.card_type`,
              headline: sql`excluded.headline`,
              body: sql`excluded.body`,
              mediaType: sql`excluded.media_type`,
              mediaUrl: sql`excluded.media_url`,
              mediaAttribution: sql`excluded.media_attribution`,
              quote: sql`excluded.quote`,
              sourceLabel: sql`excluded.source_label`,
              sourceUrl: sql`excluded.source_url`,
            },
          });
      }

      // Remove the stale slide tails (BUG-2026-12-13). Topics skipped by
      // preserveDeck never enter `pruneTails` (their `slides` is empty), so
      // their stored slides stay untouched.
      for (const [topicId, stale] of pruneTails) {
        await db
          .delete(topicCards)
          .where(
            and(
              eq(topicCards.topicId, topicId),
              inArray(topicCards.slideIndex, stale)
            )
          );
      }
    }

    return list.length;
  }

  /**
   * Index cards in memory only (no Postgres) — used at boot when the database
   * layer is disabled so the archive queries still work off the JSON pool.
   */
  hydrateFromCards(list: RiffleCard[]): number {
    if (list.length === 0) return 0;
    for (const card of list) {
      this.byId.set(card.id, cardToArchiveRow(card));
      // Memory mode still needs the deck itself for payload rebuilds (F-02).
      this.memorySlides.set(card.id, cardToDeckSlides(card));
      const row = this.byId.get(card.id)!;
      this.metadataById.set(card.id, {
        ...(((card.metadata as unknown) as Record<string, unknown>) ?? {}),
        topicQualityScore: row.qualityScore,
        deckExtras: row.deckExtras ?? deckExtrasFromCard(card),
      });
    }
    // Full related-topic graph pass over the hydrated set (boot, memory mode).
    const rows = [...this.byId.values()];
    for (const row of rows) {
      const related = computeRelatedTopicIds(row, rows);
      if (related.length > 0) row.relatedTopicIds = related;
    }
    return this.byId.size;
  }

  /**
   * One-shot backfill (docs/v2/phase_2 tasks 5 + 6): recompute the strongly
   * related topic graph for every ACTIVE topic (the column must contain
   * archive topic IDs — early rows held related-title strings), and fill
   * missing dispute labels from the stored title + lead extract. Idempotent:
   * only rows that actually change are written.
   */
  async recomputeGraphAndLabels(): Promise<{ graph: number; labels: number }> {
    const active = this.getActiveTopics();
    if (active.length === 0) return { graph: 0, labels: 0 };
    const rows = active.map((t) => ({
      id: t.id,
      title: t.title,
      category: t.category,
      tags: t.tags,
      relatedTopicIds: t.relatedTopicIds,
    }));

    let graph = 0;
    let labels = 0;
    for (const t of active) {
      const related = computeRelatedTopicIds(t, rows);
      const label = detectDisputeLabel(t.title, t.extract || '', t.tags);
      const set: {
        relatedTopicIds?: string[] | null;
        disputeLabel?: import('./eligibility.js').DisputeLabel | null;
      } = {};
      // Always normalize to the computed graph (even to null) — early rows
      // held related-TITLE strings, which must not survive in an ID column.
      const currentRel = t.relatedTopicIds.length ? t.relatedTopicIds : null;
      const nextRel = related.length > 0 ? related : null;
      if (JSON.stringify(nextRel) !== JSON.stringify(currentRel)) {
        set.relatedTopicIds = nextRel;
      }
      if (label && t.disputeLabel === null) set.disputeLabel = label;
      if (Object.keys(set).length === 0) continue;

      if (this.dbEnabled) {
        await db.update(topics).set(set).where(eq(topics.id, t.id));
      }
      if (set.relatedTopicIds !== undefined) t.relatedTopicIds = set.relatedTopicIds ?? [];
      if (set.disputeLabel) t.disputeLabel = set.disputeLabel;
      if (set.relatedTopicIds) graph++;
      if (set.disputeLabel) labels++;
    }
    return { graph, labels };
  }

  /** Query 1: active topics (retiredAt IS NULL). Never evicts — read-only. */
  getActiveTopics(): ArchiveTopicRow[] {
    return [...this.byId.values()].filter((t) => t.retiredAt === null);
  }

  /** Query 2: active topics published after `sinceMs` (new-since-last-visit). */
  getTopicsPublishedAfter(sinceMs: number): ArchiveTopicRow[] {
    return [...this.byId.values()]
      .filter((t) => t.retiredAt === null && t.publishedAt > sinceMs)
      .sort((a, b) => a.publishedAt - b.publishedAt);
  }

  /**
   * Query 3: single topic lookup by ID. Returns `{ status: 'active', topic }`
   * or `{ status: 'retired', topic }` — a retired topic is data, not a 404 —
   * or `undefined` when the id was never in the archive.
   */
  getTopic(id: string): ArchiveTopicResult | undefined {
    const topic = this.byId.get(id);
    if (!topic) return undefined;
    if (!topic.retiredAt) return { status: 'active', topic };
    // Twin redirect (BUG-2026-12-10): a dedupe-retired duplicate resolves to
    // the kept topic instead of dead-ending on the retired landing. Only an
    // ACTIVE target redirects — a retired or unknown target keeps the retired
    // payload, which also makes chains cycle-safe in a single hop.
    const reason = topic.retireReason;
    if (reason && reason.startsWith('duplicate_of_')) {
      const target = this.byId.get(reason.slice('duplicate_of_'.length));
      if (target && !target.retiredAt) {
        return { status: 'active', topic: target, redirectedFrom: id };
      }
    }
    return { status: 'retired', topic };
  }

  /**
   * Query 4: chapter pagination. Returns chapters with
   * chapterIndex > afterIndex, ascending, up to `limit`.
   */
  getTopicChapters(topicId: string, afterIndex = -1, limit = 10): ArchiveTopicChapter[] {
    const list = this.chaptersByTopic.get(topicId) || [];
    return list
      .filter((c) => c.chapterIndex > afterIndex)
      .sort((a, b) => a.chapterIndex - b.chapterIndex)
      .slice(0, limit);
  }

  /**
   * Lazy chapter loader (avoids downloading all chapter passages at boot):
   * returns cached/in-memory chapters if available, otherwise fetches one
   * topic's chapters from Postgres and caches them.
   */
  async loadTopicChapters(topicId: string, afterIndex = -1, limit = 10): Promise<ArchiveTopicChapter[]> {
    if (!this.chaptersByTopic.has(topicId) && this.dbEnabled) {
      const knownCount = this.chapterCountsByTopic.get(topicId);
      if (knownCount === 0) {
        this.chaptersByTopic.set(topicId, []);
      } else {
        const rows = await db
          .select()
          .from(topicChapters)
          .where(eq(topicChapters.topicId, topicId))
          .orderBy(asc(topicChapters.chapterIndex));
        const loaded: ArchiveTopicChapter[] = rows.map((c) => ({
          topicId: c.topicId,
          chapterIndex: c.chapterIndex,
          sectionTitle: c.sectionTitle,
          passages: Array.isArray(c.passages) ? (c.passages as string[]) : [],
          mediaUrl: c.mediaUrl,
          mediaType: c.mediaType,
          mediaAttribution: c.mediaAttribution,
        }));
        this.chaptersByTopic.set(topicId, loaded);
        this.chapterCountsByTopic.set(topicId, loaded.length);
      }
    }
    return this.getTopicChapters(topicId, afterIndex, limit);
  }

  /**
   * Query 4b: how many chapters remain after `afterIndex` (Phase 4 "Keep
   * reading" availability — the feed/share payloads expose this so the
   * client knows the article continues past the initial deck).
   */
  getTopicChapterCount(topicId: string, afterIndex = -1): number {
    if (this.chaptersByTopic.has(topicId)) {
      const list = this.chaptersByTopic.get(topicId) || [];
      let n = 0;
      for (const c of list) if (c.chapterIndex > afterIndex) n += 1;
      return n;
    }
    if (afterIndex < 0) return this.chapterCountsByTopic.get(topicId) ?? 0;
    return 0;
  }

  /**
   * Idempotently store post-deck chapters for a topic (Phase 2 ingestion
   * calls this). Existing chapters at the same index are replaced.
   */
  async insertChapters(chapters: ArchiveTopicChapter[]): Promise<number> {
    if (chapters.length === 0) return 0;
    for (const ch of chapters) {
      const list = this.chaptersByTopic.get(ch.topicId) || [];
      const idx = list.findIndex((c) => c.chapterIndex === ch.chapterIndex);
      if (idx >= 0) list[idx] = ch;
      else list.push(ch);
      list.sort((a, b) => a.chapterIndex - b.chapterIndex);
      this.chaptersByTopic.set(ch.topicId, list);
      this.chapterCountsByTopic.set(ch.topicId, Math.max(this.chapterCountsByTopic.get(ch.topicId) ?? 0, list.length));
    }

    if (this.dbEnabled) {
      for (const ch of chapters) {
        // Idempotent upsert + one retry: the backfill's 50-topic bursts hit
        // transient pooler failures on chapter writes while deck writes land
        // (docs/v2/phase_7). Retrying a conflict-upsert is safe.
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            // id is a serial PK; idempotency rides the existing unique
            // (topic_id, chapter_index) index (uq_topic_chapters_topic_chapter).
            await db
              .insert(topicChapters)
              .values({
                topicId: ch.topicId,
                chapterIndex: ch.chapterIndex,
                sectionTitle: ch.sectionTitle,
                passages: ch.passages,
                mediaUrl: ch.mediaUrl,
                mediaType: ch.mediaType,
                mediaAttribution: ch.mediaAttribution,
              })
              .onConflictDoUpdate({
                target: [topicChapters.topicId, topicChapters.chapterIndex],
                set: {
                  sectionTitle: ch.sectionTitle,
                  passages: ch.passages,
                  mediaUrl: ch.mediaUrl,
                  mediaType: ch.mediaType,
                  mediaAttribution: ch.mediaAttribution,
                },
              });
            break;
          } catch (err: any) {
            const msg = String(err?.message || '');
            const code = err?.code || err?.cause?.code;
            const causeMsg = String(err?.cause?.message || '');
            const isSchemaMismatch =
              code === '42P10' ||
              code === '23502' ||
              /no unique or exclusion constraint matching the ON CONFLICT/i.test(msg + ' ' + causeMsg) ||
              /null value in column "id"/i.test(msg + ' ' + causeMsg);
            if (isSchemaMismatch && pool) {
              const rowId = `${ch.topicId}_ch_${ch.chapterIndex}`;
              await pool.query(
                `DELETE FROM topic_chapters WHERE topic_id = $1 AND chapter_index = $2 AND id <> $3`,
                [ch.topicId, ch.chapterIndex, rowId]
              );
              await pool.query(
                `INSERT INTO topic_chapters (id, topic_id, chapter_index, section_title, passages, media_url, media_type, media_attribution)
                 VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
                 ON CONFLICT (id) DO UPDATE SET
                   section_title = EXCLUDED.section_title,
                   passages = EXCLUDED.passages,
                   media_url = EXCLUDED.media_url,
                   media_type = EXCLUDED.media_type,
                   media_attribution = EXCLUDED.media_attribution`,
                [
                  rowId,
                  ch.topicId,
                  ch.chapterIndex,
                  ch.sectionTitle,
                  JSON.stringify(ch.passages),
                  ch.mediaUrl,
                  ch.mediaType,
                  ch.mediaAttribution,
                ]
              );
              break;
            }
            if (attempt === 1) throw err;
            await new Promise((r) => setTimeout(r, 500));
          }
        }
      }
    }
    return chapters.length;
  }

  /**
   * Query 5: deterministic Today's Topic. If `dailyFeatures` has an entry for
   * the UTC date, it wins (stable across restarts). Otherwise pick
   * deterministically from high-quality, non-retired, illustrated topics not
   * featured within the last DAILY_RECENT_FEATURED_DAYS, and persist the pick.
   */
  async getOrAssignDailyFeature(
    utcDate: string,
    poolIds?: Set<string>
  ): Promise<ArchiveTopicRow | null> {
    const assignedId = this.dailyByDate.get(utcDate);
    if (assignedId) {
      const assigned = this.byId.get(assignedId);
      if (assigned && assigned.retiredAt === null && (!poolIds || poolIds.has(assigned.id))) {
        return assigned;
      }
      // Assigned topic vanished, was retired, or fell out of the current feed
      // pool — fall through to re-pick, but keep the date claimed so a later
      // re-pick stays deterministic.
    }

    const cutoff = shiftUtcDate(utcDate, -DAILY_RECENT_FEATURED_DAYS);
    const recentlyFeatured = new Set<string>();
    for (const [date, id] of this.dailyByDate) {
      if (date > cutoff && date < utcDate) recentlyFeatured.add(id);
    }

    let candidates = this.getActiveTopics().filter(
      (t) => t.hasMedia && !recentlyFeatured.has(t.id)
    );
    // Prefer topics the feed can actually serve right now (current pool);
    // fall back to the whole archive when the pool has no candidate.
    if (poolIds && poolIds.size > 0) {
      const inPool = candidates.filter((t) => poolIds.has(t.id));
      if (inPool.length > 0) candidates = inPool;
    }

    const pick = pickDeterministicTopic(candidates, utcDate);
    if (!pick) return null;

    this.dailyByDate.set(utcDate, pick.id);
    if (this.dbEnabled) {
      // Upsert: a stale assignment (topic retired / fell out of the pool) is
      // replaced by the fresh deterministic pick for this date.
      await db
        .insert(dailyFeatures)
        .values({ featureDate: utcDate, topicId: pick.id })
        .onConflictDoUpdate({
          target: dailyFeatures.featureDate,
          set: { topicId: pick.id },
        });
    }
    return pick;
  }

  /** Today's Topic already assigned for `utcDate`, if any (no assignment). */
  getDailyFeature(utcDate: string): ArchiveTopicRow | null {
    const id = this.dailyByDate.get(utcDate);
    if (!id) return null;
    const topic = this.byId.get(id);
    return topic && topic.retiredAt === null ? topic : null;
  }

  /** Test hook: force-assign Today's Topic for a date (no candidate filter). */
  setDailyFeatureForTesting(utcDate: string, topicId: string): void {
    this.dailyByDate.set(utcDate, topicId);
  }

  /**
   * Test hook: seed the in-memory archive index from cards WITHOUT any DB
   * writes (unit tests must not touch Postgres).
   */
  seedArchiveForTesting(cards: RiffleCard[]): void {
    // Memory mode keeps its whole deck in `memorySlides`; in DB mode the deck
    // lives in `topic_cards` rows, so a seeded row's slide map stays empty and
    // hydration would drop it. Mirror the deck into a slide cache either way so
    // the serving path behaves identically in tests and in production.
    const slideStandin = new Map<string, ArchiveDeckSlide[]>();
    for (const card of cards) {
      this.byId.set(card.id, cardToArchiveRow(card));
      const row = this.byId.get(card.id)!;
      const slides = cardToDeckSlides(card);
      this.memorySlides.set(card.id, slides);
      slideStandin.set(card.id, slides);
      this.metadataById.set(card.id, {
        ...(((card.metadata as unknown) as Record<string, unknown>) ?? {}),
        topicQualityScore: row.qualityScore,
        deckExtras: row.deckExtras ?? deckExtrasFromCard(card),
      });
      row.factCount = (card.facts || []).length;
    }
    if (this.dbEnabled) this.testDeckOverrides = slideStandin;
  }

  /** Deck slides supplied by {@link seedArchiveForTesting} (DB mode only). */
  private testDeckOverrides?: Map<string, ArchiveDeckSlide[]>;

  /** Test hook: seed stored deck slides for a topic (memory-mode payloads). */
  seedSlidesForTesting(topicId: string, slides: ArchiveDeckSlide[]): void {
    this.memorySlides.set(topicId, slides);
  }

  /**
   * Test hook: seed the in-memory chapter index WITHOUT any DB writes (the
   * topics FK would reject synthetic topic ids in the shared test DB).
   */
  seedChaptersForTesting(chapters: ArchiveTopicChapter[]): void {
    for (const ch of chapters) {
      const list = this.chaptersByTopic.get(ch.topicId) || [];
      const idx = list.findIndex((c) => c.chapterIndex === ch.chapterIndex);
      if (idx >= 0) list[idx] = ch;
      else list.push(ch);
      list.sort((a, b) => a.chapterIndex - b.chapterIndex);
      this.chaptersByTopic.set(ch.topicId, list);
      this.chapterCountsByTopic.set(ch.topicId, list.length);
    }
  }

  /**
   * Persist the safety signals a topic was verified with (V1 gap F-03):
   * complete categories, the `Category:Living people` verdict, and Wikidata
   * vitality. Written as a jsonb MERGE into `topics.metadata` so harvest
   * metadata survives, and mirrored onto the in-memory index so the serving
   * index sees it immediately.
   */
  async stampSafetySignals(
    id: string,
    patch: {
      categories?: string[];
      safetyVerified?: boolean;
      safetySignalsVersion?: number;
      vitalityVerified?: boolean;
      birthYear?: number | null;
      deathYear?: number | null;
      personEntity?: boolean;
      safetyVerdict?: { ok: boolean; reasons: string[]; checkedAt: string };
    }
  ): Promise<void> {
    const row = this.byId.get(id);
    if (row) {
      if (patch.categories) row.categories = patch.categories;
      if (patch.safetyVerified !== undefined) row.safetyVerified = patch.safetyVerified;
      if (patch.safetySignalsVersion !== undefined) row.safetySignalsVersion = patch.safetySignalsVersion;
      if (patch.vitalityVerified !== undefined) row.vitalityVerified = patch.vitalityVerified;
      if (patch.birthYear !== undefined) row.birthYear = patch.birthYear;
      if (patch.deathYear !== undefined) row.deathYear = patch.deathYear;
      if (patch.personEntity !== undefined) row.personEntity = patch.personEntity;
    }
    if (!this.dbEnabled) return;
    const json = JSON.stringify({
      ...(patch.categories ? { categories: patch.categories } : {}),
      ...(patch.safetyVerified !== undefined ? { safetyVerified: patch.safetyVerified } : {}),
      ...(patch.safetySignalsVersion !== undefined ? { safetySignalsVersion: patch.safetySignalsVersion } : {}),
      ...(patch.vitalityVerified !== undefined ? { vitalityVerified: patch.vitalityVerified } : {}),
      ...(patch.birthYear !== undefined ? { birthYear: patch.birthYear } : {}),
      ...(patch.deathYear !== undefined ? { deathYear: patch.deathYear } : {}),
      ...(patch.personEntity !== undefined ? { personEntity: patch.personEntity } : {}),
      ...(patch.safetyVerdict ? { safety: patch.safetyVerdict } : {}),
    });
    this.invalidateTopicCache(id);
    await pool!.query(
      `UPDATE topics SET metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb WHERE id = $1`,
      [id, json]
    );
  }

  /**
   * Soft-retire a topic (docs/v2/phase_1): shared links keep resolving to a
   * structured retired payload instead of 404ing, and the topic is excluded
   * from active feeds. Returns false when the id is unknown or already retired.
   */
  async retireTopic(id: string, reason?: string): Promise<boolean> {
    const row = this.byId.get(id);
    if (!row || row.retiredAt !== null) return false;
    row.retiredAt = Date.now();
    row.retiredReason = reason;
    if (this.dbEnabled) {
      await db
        .update(topics)
        .set({
          retiredAt: new Date(),
          // Record WHY, so an automated sweep's decisions are auditable and
          // reversible (`restoreSweepRetirements`).
          metadata: sql`COALESCE(${topics.metadata}, '{}'::jsonb) || ${JSON.stringify(
            reason ? { retiredReason: reason } : {}
          )}::jsonb`,
        })
        .where(eq(topics.id, id));
    }
    this.invalidateTopicCache(id);
    return true;
  }

  /** Mirror a duplicate retirement into the in-memory index without re-hydrating the whole DB. */
  markDedupeRetiredInMemory(id: string, keptId: string, retiredAtMs = Date.now()): void {
    const row = this.byId.get(id);
    if (!row) return;
    row.retiredAt = retiredAtMs;
    row.retireReason = `duplicate_of_${keptId}`;
    this.invalidateTopicCache(id);
  }

  /**
   * Undo a soft retirement (V1 gap F-03): the safety sweep re-verifies retired
   * topics and restores the ones the CURRENT gate admits — a gate tightened
   * after a false-positive retirement must not keep a good topic hidden.
   */
  async restoreTopic(id: string): Promise<boolean> {
    const rec = this.byId.get(id);
    if (!rec || rec.retiredAt === null) return false;
    rec.retiredAt = null;
    rec.retiredReason = undefined;
    if (this.dbEnabled) {
      await pool!
        .query(
          `UPDATE topics SET retired_at = NULL,
             metadata = COALESCE(metadata, '{}'::jsonb) - 'retiredReason'
           WHERE id = $1`,
          [id]
        )
        .catch(() => {});
    }
    this.invalidateTopicCache(id);
    return true;
  }

  /** Topics retired by an automated process, newest first. */
  getRetiredTopics(reason?: string): ArchiveTopicRow[] {
    return [...this.byId.values()]
      .filter((t) => t.retiredAt !== null && (!reason || t.retiredReason === reason))
      .sort((a, b) => (b.retiredAt || 0) - (a.retiredAt || 0));
  }

  /**
   * Ordered stored deck slides for a topic (hook, facts, summary) — the whole
   * deck, never a truncated prefix (V1 gap F-02: the old 20-slide cap cut
   * long decks off mid-narrative).
   */
  async getTopicSlides(topicId: string): Promise<ArchiveDeckSlide[]> {
    if (this.memorySlides.has(topicId)) return this.memorySlides.get(topicId)!;
    if (!this.dbEnabled) return [];
    const cached = this.readSlideCache(topicId);
    if (cached) return cached;
    const rows = await db
      .select()
      .from(topicCards)
      .where(eq(topicCards.topicId, topicId))
      .orderBy(topicCards.slideIndex);
    const slides: ArchiveDeckSlide[] = rows.map((r) => ({
      slideIndex: r.slideIndex,
      cardType: (r.cardType || 'fact') as ArchiveDeckSlide['cardType'],
      headline: r.headline,
      body: r.body,
      mediaType: (r.mediaType || 'none') as ArchiveDeckSlide['mediaType'],
      mediaUrl: r.mediaUrl,
      mediaAttribution: r.mediaAttribution,
      quote: r.quote,
      sourceLabel: r.sourceLabel,
      sourceUrl: r.sourceUrl,
    }));
    this.writeSlideCache(topicId, slides);
    return slides;
  }

  /**
   * Batch deck-slide loader (V1 gap F-01): hydrating a whole feed batch must
   * be ONE query, not N — the feed route awaits this on every request.
   */
  async getTopicSlidesBatch(inputIds: string[]): Promise<Map<string, ArchiveDeckSlide[]>> {
    let topicIds = inputIds;
    const out = new Map<string, ArchiveDeckSlide[]>();
    if (topicIds.length === 0) return out;
    // The in-memory deck wins when we hold one (memory mode, or a topic this
    // process just harvested/seeded) — same answer, no round trip.
    const memHits = topicIds.filter((id) => this.memorySlides.has(id));
    for (const id of memHits) out.set(id, this.memorySlides.get(id)!);
    topicIds = topicIds.filter((id) => !this.memorySlides.has(id));
    if (!this.dbEnabled) {
      for (const id of topicIds) out.set(id, []);
      return out;
    }
    if (topicIds.length === 0) return out;
    // Seeded test decks (DB mode): the rows were never written to `topic_cards`.
    if (this.testDeckOverrides) {
      const missing = topicIds.filter((id) => this.testDeckOverrides?.has(id));
      for (const id of missing) out.set(id, this.testDeckOverrides.get(id)!);
      topicIds = topicIds.filter((id) => !this.testDeckOverrides?.has(id));
      if (topicIds.length === 0) return out;
    }
    const stillMissing: string[] = [];
    for (const id of topicIds) {
      const cached = this.readSlideCache(id);
      if (cached) out.set(id, cached);
      else stillMissing.push(id);
    }
    topicIds = stillMissing;
    if (topicIds.length === 0) return out;
    const rows = await db
      .select()
      .from(topicCards)
      .where(inArray(topicCards.topicId, topicIds))
      .orderBy(asc(topicCards.topicId), asc(topicCards.slideIndex));
    const fetched = new Map<string, ArchiveDeckSlide[]>();
    for (const id of topicIds) fetched.set(id, []);
    for (const r of rows) {
      const list = fetched.get(r.topicId) || [];
      list.push({
        slideIndex: r.slideIndex,
        cardType: (r.cardType || 'fact') as ArchiveDeckSlide['cardType'],
        headline: r.headline,
        body: r.body,
        mediaType: (r.mediaType || 'none') as ArchiveDeckSlide['mediaType'],
        mediaUrl: r.mediaUrl,
        mediaAttribution: r.mediaAttribution,
        quote: r.quote,
        sourceLabel: r.sourceLabel,
        sourceUrl: r.sourceUrl,
      });
      fetched.set(r.topicId, list);
    }
    for (const [id, slides] of fetched) {
      this.writeSlideCache(id, slides);
      out.set(id, slides);
    }
    return out;
  }

  /** Raw `topics.metadata` jsonb for a topic (deck fidelity + harvest meta). */
  async getTopicMetadata(topicId: string): Promise<Record<string, unknown> | null> {
    if (this.metadataById.has(topicId)) return this.metadataById.get(topicId) ?? null;
    if (!this.dbEnabled) return null;
    const cached = this.readMetadataCache(topicId);
    if (cached.hit) return cached.value;
    const rows = await db
      .select({ metadata: topics.metadata })
      .from(topics)
      .where(eq(topics.id, topicId))
      .limit(1);
    const meta = (rows[0]?.metadata as Record<string, unknown> | null) ?? null;
    this.writeMetadataCache(topicId, meta);
    return meta;
  }

  /** Batch `topics.metadata` loader (see {@link getTopicSlidesBatch}). */
  async getTopicMetadataBatch(
    inputIds: string[]
  ): Promise<Map<string, Record<string, unknown>>> {
    let topicIds = inputIds;
    const out = new Map<string, Record<string, unknown>>();
    if (topicIds.length === 0) return out;
    const memHits = topicIds.filter((id) => this.metadataById.has(id));
    for (const id of memHits) out.set(id, this.metadataById.get(id)!);
    topicIds = topicIds.filter((id) => !this.metadataById.has(id));
    if (!this.dbEnabled) return out;
    if (topicIds.length === 0) return out;
    if (this.testDeckOverrides) {
      const missing = topicIds.filter((id) => this.metadataById.has(id));
      for (const id of missing) out.set(id, this.metadataById.get(id)!);
      topicIds = topicIds.filter((id) => !this.metadataById.has(id));
      if (topicIds.length === 0) return out;
    }
    const stillMissing: string[] = [];
    for (const id of topicIds) {
      const cached = this.readMetadataCache(id);
      if (cached.hit) {
        if (cached.value) out.set(id, cached.value);
      } else {
        stillMissing.push(id);
      }
    }
    topicIds = stillMissing;
    if (topicIds.length === 0) return out;
    const rows = await db
      .select({ id: topics.id, metadata: topics.metadata })
      .from(topics)
      .where(inArray(topics.id, topicIds));
    const foundIds = new Set<string>();
    for (const r of rows) {
      foundIds.add(r.id);
      const meta = r.metadata && typeof r.metadata === 'object' ? (r.metadata as Record<string, unknown>) : null;
      this.writeMetadataCache(r.id, meta);
      if (meta) out.set(r.id, meta);
    }
    for (const id of topicIds) {
      if (!foundIds.has(id)) this.writeMetadataCache(id, null);
    }
    return out;
  }

  /**
   * Full RiffleCard payload for an archived topic, rebuilt faithfully from the
   * stored deck slides + the archive row (per-slide media, video slides,
   * dispute label, source credit, takeaways, read time — V1 gap F-02). Shared
   * deep links, the retired-landing path and the JSON snapshot all run through
   * here, and `null` (never a degraded stub) is returned for a topic whose
   * stored deck cannot meet the 5-fact floor.
   */
  async getTopicCardPayload(id: string): Promise<RiffleCard | null> {
    if (!this.dbEnabled && this.memorySlides.size === 0) return null;
    const [slides, metadata] = await Promise.all([
      this.getTopicSlides(id),
      this.getTopicMetadata(id),
    ]);
    if (slides.length === 0) return null;
    const archivedRow = this.byId.get(id);
    if (!archivedRow) return null;
    return archiveDeckToCard({
      topic: {
        ...archivedRow,
        // The hook headline lives on the hook slide; the row's sectionTitle
        // mirrors it for rows written before that.
        extract: archivedRow.extract ?? '',
      },
      slides,
      metadata,
      chaptersRemaining: this.getTopicChapterCount(id),
    });
  }

  /**
   * Write resolved media onto a stored deck slide (docs/media-fetching.md).
   *
   * Deck slides used to be frozen at ingest time: every media maintenance pass
   * walked the hot content pool, so an archive-only topic whose harvest found
   * no image kept a media-less slide forever, no matter how many sources came
   * online later. Hook slides additionally update the `topics` row + the
   * deckExtras fidelity blob, because the compact serving index judges a
   * topic's media feel from `topics.media_url` without loading the deck
   * (V1 gap F-01) and the deep-link path rebuilds media from `deckExtras`.
   *
   * Returns false when the topic/slide does not exist.
   */
  async setSlideMedia(
    topicId: string,
    slideIndex: number,
    media: SlideMediaWrite
  ): Promise<boolean> {
    const row = this.byId.get(topicId);
    if (!row) return false;

    if (this.dbEnabled) {
      const updated = await db
        .update(topicCards)
        .set({
          mediaType: media.mediaType,
          mediaUrl: media.mediaUrl,
          mediaAttribution: media.mediaAttribution ?? null,
        })
        .where(
          and(eq(topicCards.topicId, topicId), eq(topicCards.slideIndex, slideIndex))
        )
        .returning({ id: topicCards.topicId });
      if (updated.length === 0) return false;
    }

    // In-memory deck copy (memory mode, or a deck this process just built).
    const slides = this.memorySlides.get(topicId);
    const slide = slides?.find((s) => s.slideIndex === slideIndex);
    // No such slide (topic retired, deck rewritten under us) is a FAILED fill:
    // the caller drops the target instead of retrying a slot that never lands.
    if (!slide && !this.dbEnabled) return false;
    if (slide) {
      slide.mediaType = media.mediaType;
      slide.mediaUrl = media.mediaUrl;
      slide.mediaAttribution = media.mediaAttribution ?? null;
    }

    const metadata = (await this.getTopicMetadata(topicId)) || {};
    const extras: ArchiveDeckExtras = { ...((metadata.deckExtras as ArchiveDeckExtras) || {}) };

    if (slide?.cardType === 'hook' || slideIndex === 0) {
      // The topics row + index entry are the serving-index view of the hook.
      row.hasMedia = Boolean(media.mediaUrl);
      row.mediaUrl = media.mediaUrl;
      row.mediaType = media.mediaType === 'none' ? 'text_dominant' : media.mediaType;
      if (media.mediaTier) row.mediaTier = media.mediaTier;
      if (media.mediaSource) row.mediaSource = media.mediaSource;
      extras.hook = {
        ...(extras.hook || {}),
        mediaTier: media.mediaTier,
        mediaSource: media.mediaSource ?? undefined,
        videoThumbnailUrl: media.videoThumbnailUrl,
        youtubeVideoId: media.youtubeVideoId,
        youtubeStart: media.youtubeStart,
        aspectRatio: media.aspectRatio,
        mediaAttribution: media.mediaAttribution ?? undefined,
      };
      // Keep top-level + hook in sync: the card builder reads both.
      extras.mediaTier = media.mediaTier ?? extras.mediaTier;
      extras.mediaSource = media.mediaSource ?? extras.mediaSource;
      extras.videoThumbnailUrl = media.videoThumbnailUrl ?? extras.videoThumbnailUrl;
      extras.youtubeVideoId = media.youtubeVideoId ?? extras.youtubeVideoId;
      extras.youtubeStart = media.youtubeStart ?? extras.youtubeStart;
      extras.aspectRatio = media.aspectRatio ?? extras.aspectRatio;
      if (media.mediaAttribution) extras.leadAttribution = media.mediaAttribution;
      if (this.dbEnabled) {
        await db
          .update(topics)
          .set({
            mediaUrl: media.mediaUrl,
            mediaType: media.mediaType === 'none' ? 'text_dominant' : media.mediaType,
            mediaSource: media.mediaSource ?? null,
            metadata: { ...metadata, deckExtras: extras, mediaTier: media.mediaTier ?? null },
          })
          .where(eq(topics.id, topicId));
      }
    } else {
      const factIdx = slideIndex - 1; // slide 0 is the hook
      const facts = [...(extras.facts || [])];
      facts[factIdx] = {
        ...(facts[factIdx] || {}),
        mediaTier: media.mediaTier,
        mediaSource: media.mediaSource ?? undefined,
        videoThumbnailUrl: media.videoThumbnailUrl,
        youtubeVideoId: media.youtubeVideoId,
        youtubeStart: media.youtubeStart,
        aspectRatio: media.aspectRatio,
        mediaAttribution: media.mediaAttribution ?? undefined,
      };
      extras.facts = facts;
      if (this.dbEnabled) {
        await db
          .update(topics)
          .set({ metadata: { ...metadata, deckExtras: extras } })
          .where(eq(topics.id, topicId));
      }
    }
    const nextMeta = { ...metadata, deckExtras: extras };
    this.metadataById.set(topicId, nextMeta);
    this.writeMetadataCache(topicId, nextMeta);
    this.slideCache.delete(topicId);
    return true;
  }

  /**
   * Write resolved media onto a stored "Dive deeper" chapter (docs/v2/phase_4
   * task 4). Chapters were only ever enriched by the reader who happened to
   * request that batch; a serve-time miss was cached permanently, so a chapter
   * stayed text-only for every later reader.
   */
  async setChapterMedia(
    topicId: string,
    chapterIndex: number,
    media: SlideMediaWrite
  ): Promise<boolean> {
    const list = this.chaptersByTopic.get(topicId) || [];
    const chapter = list.find((c) => c.chapterIndex === chapterIndex);
    if (!chapter && !this.dbEnabled) return false;
    if (chapter) {
      chapter.mediaUrl = media.mediaUrl;
      chapter.mediaType = media.mediaType === 'none' ? null : media.mediaType;
      chapter.mediaAttribution = media.mediaAttribution ?? null;
    }
    if (this.dbEnabled) {
      const updated = await db
        .update(topicChapters)
        .set({
          mediaUrl: media.mediaUrl,
          mediaType: media.mediaType === 'none' ? null : media.mediaType,
          mediaAttribution: media.mediaAttribution ?? null,
        })
        .where(
          and(
            eq(topicChapters.topicId, topicId),
            eq(topicChapters.chapterIndex, chapterIndex)
          )
        )
        .returning({ id: topicChapters.topicId });
      return updated.length > 0 || Boolean(chapter);
    }
    return true;
  }

  /**
   * Media coverage gauge over the stored decks + chapters (docs/media-
   * fetching.md): one aggregate query each, so `/api/stats` and the coverage
   * report can watch the number the gap engine moves without loading decks.
   */
  async deckMediaCoverage(): Promise<{
    slides: { total: number; withMedia: number; byType: Record<string, { total: number; withMedia: number }> };
    chapters: { total: number; withMedia: number };
    hooks: { total: number; withMedia: number };
  }> {
    const byType: Record<string, { total: number; withMedia: number }> = {};
    const slides = { total: 0, withMedia: 0, byType };
    let chapters = { total: 0, withMedia: 0 };

    if (this.dbEnabled) {
      const rows = await db
        .select({
          cardType: topicCards.cardType,
          total: count(),
          withMedia: sql<number>`count(*) filter (where ${topicCards.mediaUrl} is not null)`,
        })
        .from(topicCards)
        .groupBy(topicCards.cardType);
      for (const r of rows) {
        const t = r.cardType || 'fact';
        const total = Number(r.total) || 0;
        const withMedia = Number(r.withMedia) || 0;
        byType[t] = { total, withMedia };
        slides.total += total;
        slides.withMedia += withMedia;
      }
      const ch = await db
        .select({
          total: count(),
          withMedia: sql<number>`count(*) filter (where ${topicChapters.mediaUrl} is not null)`,
        })
        .from(topicChapters);
      chapters = { total: Number(ch[0]?.total) || 0, withMedia: Number(ch[0]?.withMedia) || 0 };
    } else {
      for (const list of this.memorySlides.values()) {
        for (const s of list) {
          const t = s.cardType || 'fact';
          byType[t] = byType[t] || { total: 0, withMedia: 0 };
          byType[t].total += 1;
          slides.total += 1;
          if (s.mediaUrl) {
            byType[t].withMedia += 1;
            slides.withMedia += 1;
          }
        }
      }
      for (const list of this.chaptersByTopic.values()) {
        for (const c of list) {
          chapters.total += 1;
          if (c.mediaUrl) chapters.withMedia += 1;
        }
      }
    }

    const active = this.getActiveTopics();
    return {
      slides,
      chapters,
      hooks: {
        total: active.length,
        withMedia: active.filter((t) => t.hasMedia).length,
      },
    };
  }

  /**
   * Full archive as RiffleCards for the JSON backup snapshot (one card per
   * ACTIVE topic that actually has a servable deck; the stored slides are the
   * payload, rebuilt through the faithful F-02 mapping).
   */
  async exportSnapshot(): Promise<RiffleCard[]> {
    const active = this.getActiveTopics().filter((t) => (t.factCount ?? 0) >= MIN_FACTS);
    const ids = active.map((t) => t.id);
    const out: RiffleCard[] = [];
    // One slides query + one metadata query per chunk instead of N+1 per topic.
    const CHUNK = 50;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      const [slidesById, metaById] = await Promise.all([
        this.getTopicSlidesBatch(chunk),
        this.getTopicMetadataBatch(chunk),
      ]);
      for (const id of chunk) {
        const row = this.byId.get(id);
        const slides = slidesById.get(id) || [];
        if (!row || slides.length === 0) continue;
        const card = archiveDeckToCard({ topic: row, slides, metadata: metaById.get(id) ?? null });
        if (card) out.push(card);
      }
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// JSON snapshot fallback (data/archive-snapshot.json)
// ---------------------------------------------------------------------------

const ARCHIVE_SNAPSHOT_FILE = path.resolve(DATA_DIR, 'archive-snapshot.json');

/**
 * Export the current archive (as RiffleCards) to the JSON backup file so the
 * permanent archive is always recoverable without Postgres.
 */
export async function exportArchiveSnapshot(list: RiffleCard[]): Promise<string> {
  const payload = {
    schema: 'riffle-archive-snapshot/v1',
    exportedAt: new Date().toISOString(),
    count: list.length,
    cards: list,
  };
  await fs.promises.mkdir(path.dirname(ARCHIVE_SNAPSHOT_FILE), { recursive: true });
  await fs.promises.writeFile(
    ARCHIVE_SNAPSHOT_FILE,
    JSON.stringify(payload, null, 2),
    'utf-8'
  );
  return ARCHIVE_SNAPSHOT_FILE;
}

/**
 * Load the JSON seed/snapshot: archive-snapshot.json when present, otherwise
 * the legacy contentPool.json seed. Returns [] when neither exists.
 */
export async function loadArchiveSnapshot(): Promise<RiffleCard[]> {
  const candidates = [
    ARCHIVE_SNAPSHOT_FILE,
    path.resolve(DATA_DIR, 'contentPool.json'),
  ];
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const raw = await fs.promises.readFile(file, 'utf-8');
      const parsed = JSON.parse(raw);
      const arr = Array.isArray(parsed) ? parsed : parsed?.cards;
      if (Array.isArray(arr) && arr.length > 0) return arr as RiffleCard[];
    } catch {
      // Corrupt snapshot — try the next source.
    }
  }
  return [];
}

// ---------------------------------------------------------------------------
// Singleton + boot
// ---------------------------------------------------------------------------

let _store: ArchiveStore | undefined;

/**
 * Cap on how long archive work may block boot. Past this the server starts
 * from the JSON snapshot so Render sees an open port.
 */
const ARCHIVE_BOOT_TIMEOUT_MS = Math.max(
  1000,
  Number(process.env.ARCHIVE_BOOT_TIMEOUT_MS) || 30_000
);

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${ms}ms`)),
      ms
    );
    timer.unref?.();
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    );
  });
}

/**
 * Background retry after a failed boot hydrate: once the pooler has free
 * clients again, replace the JSON fallback index with the real archive.
 */
function scheduleArchiveRehydrate(store: ArchiveStore): void {
  const ATTEMPTS = [30_000, 120_000, 600_000];
  ATTEMPTS.forEach((delay, i) => {
    const timer = setTimeout(() => {
      store
        .hydrate()
        .then((size) => {
          console.log(`[Archive] re-hydrated from Postgres on attempt ${i + 1}: ${size} topics.`);
        })
        .catch((err) =>
          console.warn(
            `[Archive] re-hydrate attempt ${i + 1} failed:`,
            (err as Error)?.message || err
          )
        );
    }, delay);
    timer.unref?.();
  });
}

export function getArchiveStore(): ArchiveStore {
  if (!_store) _store = new ArchiveStore();
  return _store;
}

/**
 * Test seam: install an explicit store (usually `new ArchiveStore(false)`) so a
 * test never opens the real Postgres pool. Pass `undefined` to reset.
 */
export function setArchiveStoreForTesting(store: ArchiveStore | undefined): void {
  _store = store;
}

/**
 * Boot the archive (called from server.ts after initContentPool):
 *  - Postgres enabled: hydrate the in-memory index; when the topics table is
 *    empty, auto-hydrate from the local JSON seed/snapshot and persist it
 *    (except in LLM-only mode, where the seed hydrate is skipped).
 *  - Postgres disabled: index the in-memory pool (JSON stays the fallback).
 *  - Postgres unreachable/at its connection limit: fall back to the JSON
 *    snapshot and retry the hydrate in the background. Boot must never fail
 *    because of the database — an unbound port fails the whole deploy.
 */
/**
 * LLM-only persistence gate (t_77add89b), local copy: AI_CURATION_SKIP_ON_FAILURE=true
 * means only LLM-curated cards may be persisted. Kept local to archiveStore.ts —
 * importing isLlmOnlyPersistenceEnabled from contentPool.ts here would be a
 * circular import (contentPool imports getArchiveStore from this module).
 * Callers only invoke this on the SQL-backed (dbEnabled) path.
 */
function isLlmOnlyPersistenceEnabled(): boolean {
  return /^(1|true|yes)$/i.test((process.env.AI_CURATION_SKIP_ON_FAILURE || '').trim());
}

export async function initArchiveStore(poolCards: RiffleCard[]): Promise<number> {
  const store = getArchiveStore();
  if (store.dbEnabled) {
    try {
      await withTimeout(store.hydrate(), ARCHIVE_BOOT_TIMEOUT_MS, 'archive hydrate');
      if (store.size === 0 && poolCards.length > 0 && isLlmOnlyPersistenceEnabled()) {
        // LLM-only mode: seed topics are hand-written, not LLM-curated, so
        // persisting them would defeat the gate. Leave the index empty
        // until the harvester populates it with curated cards.
        console.log(
          '[Archive] Postgres topics empty — Skipping JSON seed hydrate (AI_CURATION_SKIP_ON_FAILURE=true); archive stays empty until harvester populates it.'
        );
      } else if (store.size === 0 && poolCards.length > 0) {
        const seeded = await loadArchiveSnapshot();
        const source = seeded.length > 0 ? seeded : poolCards;
        await withTimeout(store.upsertCards(source), ARCHIVE_BOOT_TIMEOUT_MS, 'archive seed');
        console.log(
          `[Archive] Postgres topics empty — hydrated permanent archive from JSON seed (${store.size} topics).`
        );
      } else {
        console.log(`[Archive] hydrated in-memory index: ${store.size} topics (Postgres).`);
      }
    } catch (err) {
      // The pooler can be saturated (deploy overlap) or briefly unreachable.
      // Serve from the committed JSON snapshot instead of dying, and re-hydrate
      // from Postgres once connections free up.
      console.warn('[Archive] Postgres hydrate failed — using JSON fallback index:', (err as Error)?.message || err);
      const seeded = await loadArchiveSnapshot();
      const source = seeded.length > 0 ? seeded : poolCards;
      store.hydrateFromCards(source);
      console.warn(`[Archive] fallback index: ${store.size} topics (in-memory, Postgres not authoritative yet).`);
      scheduleArchiveRehydrate(store);
    }
  } else {
    store.hydrateFromCards(poolCards);
    console.log(`[Archive] in-memory mode (no SQL_HOST): ${store.size} topics indexed.`);
  }
  // Phase 2: normalize the related-topic graph (IDs, not titles) and fill
  // dispute labels for pre-existing rows. Fire-and-forget — a slow DB must
  // not block boot.
  store
    .recomputeGraphAndLabels()
    .then(({ graph, labels }) => {
      if (graph || labels) console.log(`[Archive] graph/label backfill: ${graph} topics relinked, ${labels} labeled.`);
    })
    .catch((err) => console.warn('[Archive] graph/label backfill failed:', err?.message || err));
  return store.size;
}
