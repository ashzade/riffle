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
import type { RiffleCard, RiffleFact } from './types.js';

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
   * Card count for this topic (topic_cards rows, including the summary
   * slide). Filled lazily in DB mode by {@link ArchiveStore.cardCounts};
   * used by the Phase 6 backfill to target single-card/zero-card rows.
   */
  cardCount?: number;
}

export interface ArchiveTopicResult {
  status: TopicStatus;
  topic: ArchiveTopicRow;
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
    qualityScore: typeof card.topicQualityScore === 'number' ? card.topicQualityScore : 0,
    hasMedia: Boolean(card.imageUrl || card.videoUrl || card.youtubeVideoId),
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
  /** topicId -> ordered chapters. */
  private chaptersByTopic = new Map<string, ArchiveTopicChapter[]>();
  /** 'YYYY-MM-DD' (UTC) -> featured topicId. */
  private dailyByDate = new Map<string, string>();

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
    const rows = await db.select().from(topics);
    for (const r of rows) this.byId.set(r.id, dbRowToArchive(r));

    // Card counts for the backfill's targeting (docs/v2/phase_6 task 1).
    const countRows = await db
      .select({ topicId: topicCards.topicId, n: count() })
      .from(topicCards)
      .groupBy(topicCards.topicId);
    this.cardCountsById = new Map(countRows.map((r) => [r.topicId, r.n]));

    const chapters = await db
      .select()
      .from(topicChapters)
      .orderBy(asc(topicChapters.topicId), asc(topicChapters.chapterIndex));
    for (const c of chapters) {
      const list = this.chaptersByTopic.get(c.topicId) || [];
      list.push({
        topicId: c.topicId,
        chapterIndex: c.chapterIndex,
        sectionTitle: c.sectionTitle,
        passages: Array.isArray(c.passages) ? (c.passages as string[]) : [],
        mediaUrl: c.mediaUrl,
        mediaType: c.mediaType,
        mediaAttribution: c.mediaAttribution,
      });
      this.chaptersByTopic.set(c.topicId, list);
    }

    const features = await db.select().from(dailyFeatures);
    for (const f of features) this.dailyByDate.set(f.featureDate, f.topicId);

    // Ensure the unique (topic_id, chapter_index) index exists on pre-migration DBs
    // so chapter upserts never fail with PG 42P10.
    if (pool) {
      pool
        .query(
          `CREATE UNIQUE INDEX IF NOT EXISTS "uq_topic_chapters_topic_chapter" ON "topic_chapters" USING btree ("topic_id", "chapter_index")`
        )
        .catch(() => {});
    }

    return this.byId.size;
  }

  /**
   * Index + persist ingested cards into the permanent archive. Idempotent
   * (upserts by topic id and by (topicId, slideIndex)); never evicts anything.
   */
  async upsertCards(list: RiffleCard[], opts: { preserveDeck?: boolean } = {}): Promise<number> {
    if (list.length === 0) return 0;

    for (const card of list) {
      const row = cardToArchiveRow(card);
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
    }

    if (this.dbEnabled) {
      for (const card of list) {
        const row = this.byId.get(card.id)!;
        const meta = {
          ...(((card.metadata as unknown) as Record<string, unknown>) ?? {}),
          topicQualityScore: row.qualityScore,
        };
        await db
          .insert(topics)
          .values({
            id: row.id,
            title: row.title,
            category: row.category,
            extract: card.hookSection?.rawText ?? null,
            sectionTitle: card.hookSection?.title ?? null,
            wordCount: card.hookSection?.rawText
              ? card.hookSection.rawText.split(/\s+/).length
              : 0,
            sectionCount: (card.facts?.length || 0) + 1,
            mediaUrl: card.imageUrl || card.videoUrl || null,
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
          })
          .onConflictDoUpdate({
            target: topics.id,
            set: {
              title: row.title,
              category: row.category,
              extract: card.hookSection?.rawText ?? null,
              sectionTitle: card.hookSection?.title ?? null,
              mediaUrl: card.imageUrl || card.videoUrl || null,
              mediaType: card.mediaType || 'image',
              mediaSource: card.mediaSource || null,
              // Preserve the backfilled graph / dispute label when the
              // re-ingested card doesn't carry one (docs/v2/phase_2).
              relatedTopicIds: sql`COALESCE(excluded.related_topic_ids, ${topics}.related_topic_ids)`,
              disputeLabel: sql`COALESCE(excluded.dispute_label, ${topics}.dispute_label)`,
              contentNote: sql`COALESCE(excluded.content_note, ${topics}.content_note)`,
              // Legacy rows carry no provenance; keep the harvested value on
              // idempotent re-runs (docs/v2/phase_6 task 1).
              sourceName: row.sourceName ? row.sourceName : sql`${topics}.source_name`,
              sourceLabel: row.sourceLabel ? row.sourceLabel : sql`${topics}.source_label`,
              sourceUrl: row.sourceUrl,
              tags: row.tags.length ? row.tags : null,
              metadata: meta,
            },
          });

        // Deck slides (initial deck: hook, facts, summary).
        // Idempotent re-ingest of an already-decked topic (docs/v2/phase_6
        // task 1) preserves the existing slides — slides are NOT deleted on
        // conflict, so skipping the re-insert avoids duplicates.
        const slides =
          opts.preserveDeck && (await this.slideCountsFor([row.id])).get(row.id)! > 0
            ? []
            : cardToDeckSlides(card);
        for (const slide of slides) {
          await db
            .insert(topicCards)
            .values({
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
            })
            .onConflictDoUpdate({
              target: [topicCards.topicId, topicCards.slideIndex],
              set: {
                cardType: slide.cardType,
                headline: slide.headline,
                body: slide.body,
                mediaType: slide.mediaType,
                mediaUrl: slide.mediaUrl,
                mediaAttribution: slide.mediaAttribution,
                quote: slide.quote,
                sourceLabel: slide.sourceLabel,
                sourceUrl: slide.sourceUrl,
              },
            });
        }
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
    for (const card of list) this.byId.set(card.id, cardToArchiveRow(card));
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
    return { status: topic.retiredAt ? 'retired' : 'active', topic };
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
   * Query 4b: how many chapters remain after `afterIndex` (Phase 4 "Keep
   * reading" availability — the feed/share payloads expose this so the
   * client knows the article continues past the initial deck).
   */
  getTopicChapterCount(topicId: string, afterIndex = -1): number {
    const list = this.chaptersByTopic.get(topicId) || [];
    let n = 0;
    for (const c of list) if (c.chapterIndex > afterIndex) n += 1;
    return n;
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
    for (const card of cards) {
      this.byId.set(card.id, cardToArchiveRow(card));
    }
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
    }
  }

  /**
   * Soft-retire a topic (docs/v2/phase_1): shared links keep resolving to a
   * structured retired payload instead of 404ing, and the topic is excluded
   * from active feeds. Returns false when the id is unknown or already retired.
   */
  async retireTopic(id: string): Promise<boolean> {
    const row = this.byId.get(id);
    if (!row || row.retiredAt !== null) return false;
    row.retiredAt = Date.now();
    if (this.dbEnabled) {
      await db.update(topics).set({ retiredAt: new Date() }).where(eq(topics.id, id));
    }
    return true;
  }

  /**
   * Full RiffleCard payload for an archived topic (from the `cards` content
   * blob) — lets shared deep-links reconstruct a deck even when the live pool
   * no longer holds it.
   */
  async getTopicCardPayload(id: string): Promise<RiffleCard | null> {
    if (!this.dbEnabled) return null;
    // The initial deck is the stored card payload: slide 0 = hook, the rest
    // are fact/summary slides. Rebuild the minimum RiffleCard shape the
    // share/deep-link path needs. (No separate content blob column exists —
    // the slide rows ARE the stored deck, docs/v2/phase_1.)
    const rows = await db
      .select()
      .from(topicCards)
      .where(eq(topicCards.topicId, id))
      .orderBy(topicCards.slideIndex)
      .limit(20);
    if (rows.length === 0) return null;
    const hook = rows.find((r) => r.cardType === 'hook') || rows[0];
    const archivedRow = this.byId.get(id);
    return {
      id,
      title: hook.headline || id,
      hookSection: { title: hook.headline || id, rawText: hook.body || '' },
      facts: rows
        .filter((r) => r.cardType === 'fact')
        .map((r, i) => ({
          id: `${id}_fact_${i + 1}`,
          title: r.headline || '',
          text: r.body || '',
          focusTag: null,
          score: 0,
          labelSource: null,
          mediaType: 'text_dominant',
          mediaUrl: r.mediaUrl,
          mediaAttribution: r.mediaAttribution,
          sourceUrl: r.sourceUrl,
        })),
      imageUrl: rows.find((r) => r.mediaType === 'image')?.mediaUrl || undefined,
      sourceUrl: hook.sourceUrl || undefined,
      contentNote: archivedRow?.contentNote ?? null,
      metadata: {
        ...(archivedRow?.contentNote ? { contentNote: archivedRow.contentNote } : {}),
      },
    } as unknown as RiffleCard;
  }

  /**
   * Full archive as RiffleCards for the JSON backup snapshot (one card per
   * active topic; the stored deck — slide 0 hook, facts, summary — is the
   * payload).
   */
  async exportSnapshot(): Promise<RiffleCard[]> {
    const out: RiffleCard[] = [];
    for (const row of this.byId.values()) {
      if (row.retiredAt) continue;
      const payload = await this.getTopicCardPayload(row.id);
      if (payload) out.push(payload);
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

export function getArchiveStore(): ArchiveStore {
  if (!_store) _store = new ArchiveStore();
  return _store;
}

/**
 * Boot the archive (called from server.ts after initContentPool):
 *  - Postgres enabled: hydrate the in-memory index; when the topics table is
 *    empty, auto-hydrate from the local JSON seed/snapshot and persist it.
 *  - Postgres disabled: index the in-memory pool (JSON stays the fallback).
 */
export async function initArchiveStore(poolCards: RiffleCard[]): Promise<number> {
  const store = getArchiveStore();
  if (store.dbEnabled) {
    await store.hydrate();
    if (store.size === 0 && poolCards.length > 0) {
      const seeded = await loadArchiveSnapshot();
      const source = seeded.length > 0 ? seeded : poolCards;
      await store.upsertCards(source);
      console.log(
        `[Archive] Postgres topics empty — hydrated permanent archive from JSON seed (${store.size} topics).`
      );
    } else {
      console.log(`[Archive] hydrated in-memory index: ${store.size} topics (Postgres).`);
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
