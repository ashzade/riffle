/**
 * Media gap engine (docs/media-fetching.md).
 *
 * WHY THIS EXISTS
 * ---------------
 * Media was fetched in exactly three places: at ingest (one cascade per card),
 * in the daily pool upgrade pass, and serve-time for one chapter of one batch.
 * All three walk `cardPool` — the ~100 in-memory hot cards. The feed, though,
 * serves from the SERVING set: pool + every decked archive topic (currently
 * ~390 topics, of which ~285 are archive-only). Those decks were written once,
 * by the deck backfill, and no media pass has ever revisited them. Result: a
 * topic whose harvest found nothing stays media-less for ever, and text_dominant
 * hooks cluster in exactly the long tail the feed keeps surfacing.
 *
 * WHAT THIS DOES
 * --------------
 *   1. Demand-driven queue — when a feed batch ships a card whose deck has
 *      empty media slots, the slots are queued (deduped, cooldown, budget) and
 *      filled in the background. Nothing is awaited by the response, so the
 *      reader never waits for a fetch; the deck is filled before the topic
 *      comes back around.
 *   2. Archive sweep — when the queue runs dry, the pass sweeps the permanent
 *      archive for the worst gaps (text-dominant hooks first, then decks whose
 *      fact slides are media-less), ordered by topic quality.
 *   3. One cascade per topic, many slots — `searchMediaCandidates()` returns
 *      the ranked candidate list, so a topic with 4 empty fact slides costs
 *      ONE fan-out instead of 4, and each slide gets a DISTINCT asset (the
 *      client suppresses a slide that repeats the hook's image).
 *
 * The pool's own passes (`upgradeWeakMedia`, `backfillFactMedia`,
 * `reresolveFailedMedia`) keep owning pool cards; this engine deliberately
 * skips ids the pool holds so a topic is never resolved twice on the same
 * clock.
 */
import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './paths.js';
import type { RiffleCard } from './types.js';
import { getArchiveStore, type SlideMediaWrite } from './archiveStore.js';
import { MIN_FACTS } from './textUtils.js';
import { extractMediaKeys } from '../src/utils/mediaIdentity.js';
import { singularize, tokenizeTopic } from './mediaQuery.js';
import type { MediaCandidate } from './types.js';
import {
  resolveMediaForCard,
  searchMediaCandidates,
  type ResolvedMedia,
} from './mediaResolver.js';
import type { GatedCandidate } from './mediaScoring.js';
import { cardFriendlyStartSec } from './mediaScoring.js';
import { invalidateServingIndex } from './servingIndex.js';
import {
  getMediaGapConcurrency,
  getMediaGapCooldownMs,
  getMediaGapFactSlots,
  getMediaGapChapterSlots,
  isMediaChapterMediaEnabled,
  isMediaGapPersistEnabled,
  getMediaDeckGapWeights,
  getMediaGapIntervalMs,
  getMediaGapQueueCap,
  getMediaTerminalRecheckMs,
  getMaxTopicsPerPass,
  getMediaSlotsPerTopic,
  isMediaGapPassEnabled,
} from './mediaConfig.js';

const QUEUE_FILE = path.resolve(DATA_DIR, 'mediaGapQueue.json');

/** How many times one slot may be attempted before it goes on the slow clock. */
const MAX_SLOT_ATTEMPTS = Number(process.env.MEDIA_GAP_MAX_ATTEMPTS || 4);

export type GapKind = 'hook' | 'fact' | 'chapter';

export interface MediaGapTarget {
  /** `${topicId}:${kind}:${index}` — the dedupe key. */
  key: string;
  topicId: string;
  kind: GapKind;
  /** Deck slide index (0 = hook, 1..N = facts). */
  slotIndex: number;
  title: string;
  category: string;
  /** Text the media should illustrate (hook extract / fact body / chapter). */
  context?: string;
  fallbackImageUrl?: string;
  sensitiveSubject?: boolean;
  qid?: string;
  instanceOf?: string[];
  commonsCategory?: string;
  /** Demand-driven slots (a reader was served this deck) outrank the sweep. */
  priority: number;
  attempts: number;
  lastAttemptAt?: number;
}

export interface MediaGapStats {
  queued: number;
  demandQueued: number;
  attempted: number;
  filled: number;
  empty: number;
  errored: number;
  lastPassAt: number | null;
  lastPass: {
    attempted: number;
    filledSlots: number;
    topics: number;
    ms: number;
    demand: number;
    sweep: number;
  } | null;
}

const stats: MediaGapStats = {
  queued: 0,
  demandQueued: 0,
  attempted: 0,
  filled: 0,
  empty: 0,
  errored: 0,
  lastPassAt: null,
  lastPass: null,
};

/** key -> target, in insertion order. */
const queue = new Map<string, MediaGapTarget>();
let running = false;
let persistTimer: NodeJS.Timeout | null = null;

let searchImpl = searchMediaCandidates;

/**
 * Test seam: replace the batch candidate search so the fan-out distribution can
 * be asserted offline (and a shadow run can be measured without upstream calls).
 * Pass `null` to restore the real resolver.
 */
export function __setSearchImplForTesting(fn: typeof searchMediaCandidates | null): void {
  searchImpl = fn || searchMediaCandidates;
}

/** A resolved asset for one chapter slot. */
export type ChapterFill = {
  mediaType: 'image' | 'video';
  mediaUrl: string;
  mediaAttribution: string | null;
};

// ---------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------

function slotKey(topicId: string, kind: GapKind, slotIndex: number): string {
  return `${topicId}:${kind}:${slotIndex}`;
}

/** True while this slot is on cooldown (recently attempted or terminal). */
function onCooldown(target: Pick<MediaGapTarget, 'key'>): boolean {
  const prev = queue.get(target.key);
  if (!prev || prev.attempts === 0) return true; // already queued — no re-add
  const wait =
    prev.attempts >= MAX_SLOT_ATTEMPTS ? getMediaTerminalRecheckMs() : getMediaGapCooldownMs();
  return Date.now() - (prev.lastAttemptAt || 0) < wait;
}

function enqueue(target: MediaGapTarget): boolean {
  if (!isMediaGapPassEnabled()) return false;
  const existing = queue.get(target.key);
  if (existing) {
    // A slot already waiting is never re-queued; a slot that failed and whose
    // cooldown has expired is re-added with the higher priority.
    if (existing.attempts === 0) return false;
    if (onCooldown(target)) return false;
    existing.priority = Math.max(existing.priority, target.priority);
    Object.assign(existing, { ...target, attempts: existing.attempts, lastAttemptAt: existing.lastAttemptAt });
  } else {
    // GA: bound the queue. When full, evict the lowest-priority entry so a
    // reader-facing DEMAND slot always fits (demand outranks every sweep).
    if (queue.size >= MAX_QUEUE_SIZE) {
      const lowest = [...queue.entries()].sort((a, b) => a[1].priority - b[1].priority)[0];
      if (lowest && lowest[1].priority < target.priority) {
        queue.delete(lowest[0]);
      } else {
        return false;
      }
    }
    queue.set(target.key, target);
  }
  if (target.priority >= PRIORITY_DEMAND) stats.demandQueued++;
  stats.queued = queue.size;
  schedulePersist();
  return true;
}

/** Reader-facing slots outrank the background sweep. */
const PRIORITY_DEMAND = 100;
const PRIORITY_HOOK_SWEEP = 60;
const PRIORITY_FACT_SWEEP = 40;
/** Chapters are read on demand ("Dive deeper"), so they sit behind the deck. */
const PRIORITY_CHAPTER_SWEEP = 20;
/** Summary slides close a deck and carry the least text to illustrate. */
const PRIORITY_SUMMARY_SWEEP = 15;

/** GA: hard cap on the pending-gap queue so it can't grow without bound. */
const MAX_QUEUE_SIZE = 5_000;

/**
 * Demand signal: the feed just shipped these cards, so queue every empty media
 * slot in the decks the reader is actually looking at. Pool-held cards are
 * skipped — the pool passes already own them — and so are slots already
 * waiting or on cooldown. Fire-and-forget: never awaited by the response.
 */
export function noteServedCardsForMedia(cards: RiffleCard[]): number {
  if (!isMediaGapPassEnabled()) return 0;
  const store = getArchiveStore();
  let added = 0;
  for (const card of cards) {
    if (!card?.id) continue;
    const row = store.getTopic(card.id)?.topic;
    if (!row || row.retiredAt) continue;
    if (row.hasMedia) {
      // Hook is fine; still look for empty fact slots below.
    } else {
      if (
        enqueue({
          key: slotKey(card.id, 'hook', 0),
          topicId: card.id,
          kind: 'hook',
          slotIndex: 0,
          title: row.title,
          category: row.category,
          context: card.hookSection?.rawText || row.extract || '',
          fallbackImageUrl: row.mediaUrl && row.mediaType !== 'video' ? row.mediaUrl : undefined,
          sensitiveSubject: Boolean(card.contentNote ?? row.contentNote),
          qid: card.qid ?? undefined,
          instanceOf: card.instanceOf ?? undefined,
          commonsCategory: undefined,
          priority: PRIORITY_DEMAND,
          attempts: 0,
        })
      ) {
        added++;
      }
    }

    const facts = card.facts || [];
    const empty = facts
      .map((f, i) => ({ f, i }))
      .filter(({ f }) => !f.mediaUrl && !f.videoUrl && !f.youtubeVideoId)
      .slice(0, getMediaGapFactSlots());
    for (const { f, i } of empty) {
      if (
        enqueue({
          key: slotKey(card.id, 'fact', i + 1),
          topicId: card.id,
          kind: 'fact',
          slotIndex: i + 1,
          title: row.title,
          category: row.category,
          context: `${f.title || ''}. ${f.text || ''}`.trim(),
          fallbackImageUrl: undefined,
          sensitiveSubject: Boolean(card.contentNote ?? row.contentNote),
          qid: card.qid ?? undefined,
          instanceOf: card.instanceOf ?? undefined,
          priority: PRIORITY_DEMAND,
          attempts: 0,
        })
      ) {
        added++;
      }
    }
  }
  stats.queued = queue.size;
  return added;
}

/**
 * Demand signal for "Dive deeper" (docs/media-fetching.md): a chapter batch was
 * just served, so queue its media-less chapters. Chapters are the one surface
 * the reader actively asks for and the one with no media at all (0 of 2 648
 * stored rows had an asset), so this is the cheapest visible win per request.
 */
export function noteServedChapters(
  topicId: string,
  chapters: { chapterIndex: number; sectionTitle?: string | null; passages?: string[] }[]
): number {
  if (!isMediaGapPassEnabled() || !isMediaChapterMediaEnabled() || chapters.length === 0) return 0;
  const store = getArchiveStore();
  const row = store.getTopic(topicId)?.topic;
  if (!row || row.retiredAt) return 0;
  // Trust the stored rows, not the caller: a chapter that already has an asset
  // must not be re-queued by a stale client payload.
  const stored = new Map(
    store.getTopicChapters(topicId, -1, 200).map((c) => [c.chapterIndex, c.mediaUrl])
  );
  let added = 0;
  for (const ch of chapters) {
    if (ch.chapterIndex < 0 || stored.get(ch.chapterIndex)) continue;
    if (
      enqueue({
        key: slotKey(topicId, 'chapter', ch.chapterIndex),
        topicId,
        kind: 'chapter',
        slotIndex: ch.chapterIndex,
        title: row.title,
        category: row.category,
        context: `${ch.sectionTitle || ''}. ${(ch.passages || []).join(' ')}`.trim(),
        sensitiveSubject: Boolean(row.contentNote),
        priority: PRIORITY_DEMAND,
        attempts: 0,
      })
    ) {
      added++;
    }
  }
  stats.queued = queue.size;
  return added;
}

/**
 * Archive sweep: worst gaps first. Text-dominant hooks (the serving index can
 * see those without loading a deck) come before fact slots, and inside each
 * group the highest-quality topics go first, so the gaps we close are the gaps
 * the most readers will see.
 */
/** Exported for tests + the coverage report: the sweep's view of the archive. */
export async function peekArchiveGaps(limit = 25, skipIds = new Set<string>()): Promise<MediaGapTarget[]> {
  return collectArchiveGaps(limit, skipIds);
}

async function collectArchiveGaps(limit: number, skipIds: Set<string>): Promise<MediaGapTarget[]> {
  const store = getArchiveStore();
  const rows = store
    .getActiveTopics()
    .filter((t) => (t.factCount ?? 0) >= MIN_FACTS && !skipIds.has(t.id))
    .sort((a, b) => b.qualityScore - a.qualityScore || a.id.localeCompare(b.id));

  const out: MediaGapTarget[] = [];
  const hookGaps = rows.filter((t) => !t.hasMedia);
  for (const row of hookGaps.slice(0, limit)) {
    out.push({
      key: slotKey(row.id, 'hook', 0),
      topicId: row.id,
      kind: 'hook',
      slotIndex: 0,
      title: row.title,
      category: row.category,
      context: row.extract || row.hookTitle || '',
      sensitiveSubject: Boolean(row.contentNote),
      priority: PRIORITY_HOOK_SWEEP,
      attempts: 0,
    });
  }
  if (out.length >= limit) return out;

  // Fact slots: a deck must be loaded to see them, so only the top-quality
  // topics are examined per pass (bounded by the remaining budget), and those
  // are then ranked by how bare the deck is - the emptiest decks are the ones
  // a reader notices, so they are filled first.
  const remaining = limit - out.length;
  const factRows = rows.filter((t) => t.hasMedia).slice(0, Math.max(6, remaining * 4));
  const slidesById = await store.getTopicSlidesBatch(factRows.map((r) => r.id));
  const rankedRows = factRows
    .map((row) => ({ row, slides: slidesById.get(row.id) || [] }))
    .sort((a, b) => {
      const gap = rankDeckMediaGap(b.slides) - rankDeckMediaGap(a.slides);
      if (gap !== 0) return gap;
      return b.row.qualityScore - a.row.qualityScore || a.row.id.localeCompare(b.row.id);
    });
  for (const { row, slides: deckSlides } of rankedRows) {
    if (out.length >= limit) break;
    const factHoles = deckSlides
      .filter((sl) => sl.cardType === 'fact' && !sl.mediaUrl)
      .slice(0, getMediaGapFactSlots());
    // Summary slides had no fill path at all (the coverage gauge showed 504 of
    // them with zero media, while `rankDeckMediaGap` already counted them as a
    // gap). They are queued only once a deck's fact holes are covered, so the
    // body of the deck is filled before its closer.
    const summaryHoles =
      factHoles.length === 0
        ? deckSlides.filter((sl) => sl.cardType === 'summary' && !sl.mediaUrl).slice(0, 1)
        : [];
    for (const slide of [...factHoles, ...summaryHoles]) {
      out.push({
        key: slotKey(row.id, 'fact', slide.slideIndex),
        topicId: row.id,
        kind: 'fact',
        slotIndex: slide.slideIndex,
        title: row.title,
        category: row.category,
        context: `${slide.headline || ''}. ${slide.body || ''}`.trim(),
        sensitiveSubject: Boolean(row.contentNote),
        priority: slide.cardType === 'summary' ? PRIORITY_SUMMARY_SWEEP : PRIORITY_FACT_SWEEP,
        attempts: 0,
      });
    }
  }
  // Chapters ("Dive deeper") are the archive's biggest media desert: they were
  // only ever enriched inside a read request and never written back.
  if (out.length < limit && isMediaChapterMediaEnabled() && getMediaGapChapterSlots() > 0) {
    for (const row of rows.filter((t) => t.hasMedia).slice(0, Math.max(4, limit))) {
      if (out.length >= limit) break;
      for (const ch of (await store.loadTopicChapters(row.id, -1, 40))
        .filter((c) => !c.mediaUrl)
        .slice(0, getMediaGapChapterSlots())) {
        out.push({
          key: slotKey(row.id, 'chapter', ch.chapterIndex),
          topicId: row.id,
          kind: 'chapter',
          slotIndex: ch.chapterIndex,
          title: row.title,
          category: row.category,
          context: `${ch.sectionTitle || ''}. ${(ch.passages || []).join(' ')}`.trim(),
          sensitiveSubject: Boolean(row.contentNote),
          priority: PRIORITY_CHAPTER_SWEEP,
          attempts: 0,
        });
      }
    }
  }
  return out;
}

/**
 * How much media a deck is missing (docs/media-fetching.md). Weights are
 * configurable (MEDIA_DECK_GAP_WEIGHTS="fact:3,summary:1,hook:4") because the
 * right emphasis shifts with the UI: a hookless lead card hurts more than one
 * bare fact slide.
 */
export function rankDeckMediaGap(slides: { cardType: string; mediaUrl?: string | null }[]): number {
  const weights = getMediaDeckGapWeights();
  let score = 0;
  for (const slide of slides) {
    if (slide.mediaUrl) continue;
    score += weights[slide.cardType] ?? weights.fact ?? 1;
  }
  return score;
}

// ---------------------------------------------------------------------------
// Filling
// ---------------------------------------------------------------------------

/** Media identity already shown in a deck, so a fill never repeats it. */
async function usedDeckKeys(topicId: string): Promise<Set<string>> {
  const store = getArchiveStore();
  const used = new Set<string>();
  const row = store.getTopic(topicId)?.topic;
  if (row?.mediaUrl) for (const k of extractMediaKeys(row.mediaUrl)) used.add(k);
  for (const slide of await store.getTopicSlides(topicId)) {
    if (slide.mediaUrl) for (const k of extractMediaKeys(slide.mediaUrl)) used.add(k);
  }
  return used;
}

function resolvedToWrite(r: ResolvedMedia): SlideMediaWrite | null {
  if (r.mediaType === 'video') {
    const url = r.videoUrl || (r.youtubeVideoId ? `yt:${r.youtubeVideoId}` : '');
    if (!url) return null;
    return {
      mediaType: 'video',
      mediaUrl: url,
      mediaAttribution: r.attribution ?? null,
      mediaSource: r.mediaSource,
      mediaTier: r.mediaTier,
      videoThumbnailUrl: r.videoThumbnailUrl || r.mediaUrl,
      youtubeVideoId: r.youtubeVideoId,
      youtubeStart: r.youtubeStart,
    };
  }
  if (r.mediaType === 'image' && r.mediaUrl) {
    return {
      mediaType: 'image',
      mediaUrl: r.mediaUrl,
      mediaAttribution: r.attribution ?? null,
      mediaSource: r.mediaSource,
      mediaTier: r.mediaTier,
    };
  }
  return null;
}

function candidateToWrite(c: GatedCandidate): SlideMediaWrite | null {
  if (c.kind === 'video') {
    const url = c.youtubeVideoId ? `yt:${c.youtubeVideoId}` : c.url;
    if (!url) return null;
    return {
      mediaType: 'video',
      mediaUrl: url,
      mediaAttribution: c.attribution ?? null,
      mediaSource: c.source,
      mediaTier: c.tier,
      videoThumbnailUrl: c.thumbnailUrl,
      youtubeVideoId: c.youtubeVideoId,
      youtubeStart: cardFriendlyStartSec(c.durationSec),
      aspectRatio: c.width && c.height ? `${c.width}:${c.height}` : undefined,
    };
  }
  if (!c.url) return null;
  return {
    mediaType: 'image',
    mediaUrl: c.thumbnailUrl || c.url,
    mediaAttribution: c.attribution ?? null,
    mediaSource: c.source,
    mediaTier: c.tier,
    aspectRatio: c.width && c.height ? `${c.width}:${c.height}` : undefined,
  };
}

interface TopicFillResult {
  filled: number;
  attempted: number;
  failed: number;
}

/**
 * Fill every queued slot of ONE topic with a single cascade. The hook needs the
 * full resolver (video-first, asset index, YouTube budget); fact slots are
 * filled from the ranked candidate list, distinct from each other and from
 * whatever the deck already shows.
 */
async function fillTopic(topicId: string, targets: MediaGapTarget[]): Promise<TopicFillResult> {
  const store = getArchiveStore();
  const result: TopicFillResult = { filled: 0, attempted: 0, failed: 0 };
  const hooks = targets.filter((t) => t.kind === 'hook');
  const facts = targets.filter((t) => t.kind === 'fact');
  const chapters = targets.filter((t) => t.kind === 'chapter');
  const head = targets[0];
  const sensitive = targets.some((t) => t.sensitiveSubject);

  // Media-less hook: run the real cascade (it may need YouTube for footage).
  if (hooks.length > 0) {
    const t = hooks[0];
    result.attempted++;
    try {
      const resolved = await resolveMediaForCard(
        t.title,
        t.category,
        false,
        t.fallbackImageUrl,
        t.context,
        {
          mode: 'ingest',
          qid: t.qid,
          instanceOf: t.instanceOf,
          sensitiveSubject: sensitive || t.sensitiveSubject,
        }
      );
      const write = resolvedToWrite(resolved);
      if (write && (await store.setSlideMedia(topicId, 0, write))) {
        result.filled++;
        invalidateServingIndex();
        queue.delete(t.key);
      } else {
        result.failed++;
        markAttempt(t);
      }
    } catch (err) {
      result.failed++;
      markAttempt(t);
      console.warn(`[MediaGaps] hook fill failed for "${t.title}":`, (err as Error)?.message);
    }
  }

  if (facts.length === 0 && chapters.length === 0) return result;

  // Fact + chapter slots: ONE candidate search for the whole topic, then the
  // highest-ranked unused candidate goes to each empty slide. This is what
  // makes a multi-slot topic cheap: 4 gaps, one fan-out.
  result.attempted += facts.length + chapters.length;
  try {
    const used = await usedDeckKeys(topicId);
    const { candidates } = await searchMediaCandidates(
      head.title,
      head.category,
      {
        mode: 'ingest',
        qid: head.qid,
        instanceOf: head.instanceOf,
        commonsCategory: head.commonsCategory,
        sensitiveSubject: sensitive,
        excludeKeys: [...used],
        // The slides we need art for, so topical relevance is judged against
        // the actual sentences rather than just the article title.
        contextText: facts.map((f) => f.context || '').join(' ').slice(0, 2000),
      },
      // A little more than the slots we need, so the adjacency rule (never the
      // same asset as the previous slide) can always fall through to another.
      facts.length + chapters.length + 3
    );

    const remaining = [...candidates];
    for (const t of facts) {
      const pickedIdx = pickBestCandidateForContext(remaining, t.context || '');
      const pick = pickedIdx >= 0 ? remaining[pickedIdx] : undefined;
      const write = pick ? candidateToWrite(pick) : null;
      if (!write) {
        result.failed++;
        markAttempt(t);
        continue;
      }
      remaining.splice(pickedIdx, 1);
      if (await writeSlide(store, topicId, t.slotIndex, write)) {
        result.filled++;
        used.add(write.mediaUrl || '');
        queue.delete(t.key);
      } else {
        // No such slide (topic retired / deck rewritten) — drop the target.
        result.failed++;
        queue.delete(t.key);
      }
    }

    // Chapters: the tail of the same ranked list, written to `topic_chapters`
    // (docs/media-fetching.md — 0 of 2 648 stored chapters had an asset).
    for (const t of chapters) {
      const pick = remaining.shift();
      const write = pick ? candidateToWrite(pick) : null;
      if (!write) {
        result.failed++;
        markAttempt(t);
        continue;
      }
      if (await writeChapter(store, topicId, t.slotIndex, write)) {
        result.filled++;
        queue.delete(t.key);
      } else {
        // No such chapter row — stop retrying a slot that can never land.
        result.failed++;
        queue.delete(t.key);
      }
    }
  } catch (err) {
    for (const t of [...facts, ...chapters]) {
      result.failed++;
      markAttempt(t);
    }
    console.warn(`[MediaGaps] fact fill failed for "${head.title}":`, (err as Error)?.message);
  }
  return result;
}

/**
 * Picks the candidate index whose title, description, and categories share the
 * most tokens with a specific slide's context sentence. Falls back to index 0
 * (highest-ranked unused candidate) when no candidate overlaps, preserving media
 * density while eliminating avoidable contextual mismatches.
 */
export function pickBestCandidateForContext(
  candidates: ReadonlyArray<Pick<MediaCandidate, 'title' | 'description' | 'categories'>>,
  context: string
): number {
  if (candidates.length === 0) return -1;
  const ctxTokens = tokenizeTopic(context || '');
  if (ctxTokens.length === 0) return 0;
  const ctxSet = new Set([...ctxTokens, ...ctxTokens.map(singularize)]);

  let bestIdx = 0;
  let bestOverlap = 0;
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const candTokens = tokenizeTopic(`${c.title} ${c.description || ''} ${(c.categories || []).join(' ')}`);
    if (candTokens.length === 0) continue;
    const seen = new Set<string>();
    let overlap = 0;
    for (const tok of candTokens) {
      const stem = singularize(tok);
      if (seen.has(stem)) continue;
      if (ctxSet.has(tok) || ctxSet.has(stem)) {
        seen.add(stem);
        overlap++;
      }
    }
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Write a resolved asset to a slide, honouring the shadow-run switch
 * (`MEDIA_FLAG_MEDIA_GAPS_PERSIST=0`): the fill is computed and logged, and the
 * slot is then dropped so a shadow pass does not re-resolve it every cycle.
 */
async function writeSlide(
  store: ReturnType<typeof getArchiveStore>,
  topicId: string,
  slideIndex: number,
  write: SlideMediaWrite
): Promise<boolean> {
  if (!isMediaGapPersistEnabled()) {
    console.log(`[MediaGaps] shadow: ${topicId} slide ${slideIndex} <- ${write.mediaSource || write.mediaType} ${String(write.mediaUrl).slice(0, 60)}`);
    return true;
  }
  return store.setSlideMedia(topicId, slideIndex, write);
}

async function writeChapter(
  store: ReturnType<typeof getArchiveStore>,
  topicId: string,
  chapterIndex: number,
  write: SlideMediaWrite
): Promise<boolean> {
  if (!isMediaGapPersistEnabled()) {
    console.log(`[MediaGaps] shadow: ${topicId} chapter ${chapterIndex} <- ${String(write.mediaUrl).slice(0, 60)}`);
    return true;
  }
  return store.setChapterMedia(topicId, chapterIndex, write);
}

function markAttempt(t: MediaGapTarget): void {
  t.attempts += 1;
  t.lastAttemptAt = Date.now();
  stats.attempted++;
  // Keep the slot with its attempt history: `runMediaGapPass` re-opens it on
  // the short cooldown, then on the slow terminal clock, instead of dropping
  // it for ever (which froze coverage once the budget ran out).
  queue.set(t.key, t);
  schedulePersist();
}

/**
 * Fill a whole batch of media-less chapters with ONE candidate search.
 *
 * The chapters route used to run a full resolution cascade per chapter, so a
 * 6-chapter batch cost up to 6 cascades inside one response. Here the ranked
 * pool is fetched once and distinct assets are handed out in order, which keeps
 * the rule the reader actually sees (no two consecutive chapters with the same
 * asset) at a fraction of the upstream cost.
 *
 * Returns hits keyed by chapter index; a chapter with no distinct asset left in
 * the pool is omitted (it renders as text and stays queued for the pass).
 */
export async function applyChapterMediaEnrichment(
  topicTitle: string,
  category: string,
  chapters: { chapterIndex: number; sectionTitle?: string | null; passages?: string[] }[],
  opts: { sensitiveSubject?: boolean; maxHoles?: number; contextText?: string } = {}
): Promise<Map<number, ChapterFill>> {
  const out = new Map<number, ChapterFill>();
  const holes = chapters.slice(0, Math.max(1, opts.maxHoles ?? getMediaGapChapterSlots() * 4));
  if (holes.length === 0) return out;
  const query = topicTitle || category;
  if (!query) return out;

  const context = [
    opts.contextText,
    ...holes.map((c) => `${c.sectionTitle || ''}\n${(c.passages || []).join(' ')}`),
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 4000);

  const search = await searchImpl(
    query,
    category,
    { mode: 'interactive', contextText: context, sensitiveSubject: opts.sensitiveSubject },
    holes.length + 2
  ).catch(() => null);
  if (!search || search.candidates.length === 0) return out;

  let i = 0;
  let prevUrl: string | null = null;
  for (const ch of holes) {
    while (i < search.candidates.length && search.candidates[i].url === prevUrl) i++;
    if (i >= search.candidates.length) break;
    const c = search.candidates[i++];
    out.set(ch.chapterIndex, {
      mediaType: c.kind === 'video' ? 'video' : 'image',
      mediaUrl: c.url,
      mediaAttribution: c.attribution ?? null,
    });
    prevUrl = c.url;
  }
  return out;
}

// ---------------------------------------------------------------------------
// The pass
// ---------------------------------------------------------------------------

/**
 * Run one gap pass: drain demand-queued slots, top the budget up with archive
 * sweep targets, and fill them with bounded concurrency. Returns immediately
 * (nothing awaited by a request path) when another pass is in flight.
 */
/**
 * Run one gap pass: drain demand-queued slots, top the budget up with archive
 * sweep targets, and fill them with bounded concurrency. Returns immediately
 * (nothing awaited by a request path) when another pass is in flight.
 *
 * Fairness matters more than throughput: a pass that spends its whole budget on
 * one topic moves no visible metric. Slots are taken a few topics at a time,
 * each capped at `slotsPerTopic`, until `topics` topics are loaded.
 */
export async function runMediaGapPass(
  opts: {
    topics?: number;
    slotsPerTopic?: number;
    budget?: number;
    skipIds?: Set<string>;
    poolCards?: RiffleCard[];
    minIntervalMs?: number;
    force?: boolean;
  } = {}
): Promise<NonNullable<MediaGapStats['lastPass']>> {
  const started = Date.now();
  const empty = { attempted: 0, filledSlots: 0, topics: 0, ms: 0, demand: 0, sweep: 0 };
  if (running || !isMediaGapPassEnabled()) return empty;

  const minIntervalMs = opts.minIntervalMs ?? getMediaGapIntervalMs();
  if (!opts.force && stats.lastPassAt && started - stats.lastPassAt < minIntervalMs) {
    return empty;
  }

  running = true;
  try {
    const maxTopics = Math.max(1, Math.round(opts.topics ?? getMaxTopicsPerPass()));
    const slotsPerTopic = Math.max(1, Math.round(opts.slotsPerTopic ?? getMediaSlotsPerTopic()));
    const skipIds =
      opts.skipIds ??
      new Set((opts.poolCards ?? []).map((c) => c.id).filter(Boolean) as string[]);

    // Sweep only when the queue is short — demand always outranks it.
    const need = Math.max(0, maxTopics * slotsPerTopic - queue.size);
    let sweeped = 0;
    if (need > 0) {
      for (const t of await collectArchiveGaps(need, skipIds)) {
        if (enqueue(t)) sweeped++;
      }
    }

    stats.attempted = 0;
    const slots = pickReadySlots(maxTopics, slotsPerTopic, skipIds);
    if (slots.length === 0) {
      stats.lastPassAt = started;
      return empty;
    }

    const byTopic = new Map<string, MediaGapTarget[]>();
    for (const t of slots) {
      const list = byTopic.get(t.topicId) || [];
      list.push(t);
      byTopic.set(t.topicId, list);
    }

    let filled = 0;
    let attempted = 0;
    let failed = 0;
    const concurrency = getMediaGapConcurrency();
    const groups = [...byTopic.entries()];
    for (let i = 0; i < groups.length; i += concurrency) {
      const chunk = groups.slice(i, i + concurrency);
      const results = await Promise.all(
        chunk.map(async ([topicId, targets]) => {
          const r = await fillTopic(topicId, targets);
          return r;
        })
      );
      for (const r of results) {
        filled += r.filled;
        attempted += r.attempted;
        failed += r.failed;
      }
    }

    stats.filled += filled;
    stats.empty += failed;
    stats.lastPassAt = Date.now();
    stats.lastPass = {
      attempted,
      filledSlots: filled,
      topics: groups.length,
      ms: Date.now() - started,
      demand: slots.filter((t) => t.priority >= PRIORITY_DEMAND).length,
      sweep: sweeped,
    };
    stats.queued = queue.size;
    persist();

    if (attempted > 0) {
      console.log(
        `[MediaGaps] ${filled}/${attempted} slot(s) filled across ${groups.length} topic(s) ` +
          `(${stats.lastPass.demand} demand / ${stats.lastPass.sweep} sweep), ` +
          `${queue.size} still queued, ${Date.now() - started}ms`
      );
    }
    return stats.lastPass;
  } catch (err) {
    console.error('[MediaGaps] pass failed:', err);
    return empty;
  } finally {
    running = false;
  }
}

/** Live queue + counters for /api/stats and the coverage report. */
export function getMediaGapStats(): MediaGapStats {
  stats.queued = queue.size;
  // Derived, not counted: the queue survives restarts, a since-boot counter
  // would read 0 while demand-queued slots are still sitting there.
  stats.demandQueued = [...queue.values()].filter((t) => t.priority >= PRIORITY_DEMAND).length;
  return { ...stats };
}

/**
 * Ready slots in fill order (priority, then fewest attempts, then key), capped
 * per topic so one topic cannot starve the rest of the archive.
 */
function pickReadySlots(
  maxTopics: number,
  slotsPerTopic: number,
  skipIds: Set<string>
): MediaGapTarget[] {
  const now = Date.now();
  const byTopic = new Map<string, MediaGapTarget[]>();
  for (const t of [...queue.values()]) {
    if (skipIds.has(t.topicId)) continue; // pool passes own these topics
    const wait =
      t.attempts >= MAX_SLOT_ATTEMPTS ? getMediaTerminalRecheckMs() : getMediaGapCooldownMs();
    if (t.attempts > 0 && now - (t.lastAttemptAt || 0) < wait) continue;
    const list = byTopic.get(t.topicId) || [];
    list.push(t);
    byTopic.set(t.topicId, list);
  }

  const ranked = [...byTopic.values()].sort((a, b) => {
    const pa = a[0].priority;
    const pb = b[0].priority;
    if (pa !== pb) return pb - pa;
    const ra = Math.min(...a.map((t) => t.attempts));
    const rb = Math.min(...b.map((t) => t.attempts));
    if (ra !== rb) return ra - rb;
    return a[0].key.localeCompare(b[0].key);
  });

  const out: MediaGapTarget[] = [];
  for (const group of ranked.slice(0, maxTopics)) {
    // Hook first within a topic: it is the one asset every view of the deck
    // needs, and the lead image on the list card.
    const ordered = [...group].sort(
      (x, y) => rankKind(x.kind) - rankKind(y.kind) || x.slotIndex - y.slotIndex
    );
    out.push(...ordered.slice(0, slotsPerTopic));
  }
  return out;
}

function rankKind(kind: GapKind): number {
  return kind === 'hook' ? 0 : kind === 'fact' ? 1 : 2;
}

/** Test / ops helper: the current queue contents, worst-gap-first order. */
export function getQueuedGaps(): MediaGapTarget[] {
  return [...queue.values()];
}

/**
 * Test seam: put one target straight into the queue, bypassing the demand and
 * sweep derivations (used to test pass fairness).
 */
export function __testEnqueueGap(partial: {
  topicId: string;
  kind: GapKind;
  slotIndex: number;
  title?: string;
  priority?: number;
  attempts?: number;
}): void {
  const key = slotKey(partial.topicId, partial.kind, partial.slotIndex);
  queue.set(key, {
    key,
    topicId: partial.topicId,
    kind: partial.kind,
    slotIndex: partial.slotIndex,
    title: partial.title || '',
    category: 'Test',
    priority: partial.priority ?? PRIORITY_DEMAND,
    attempts: partial.attempts ?? 0,
  });
  stats.queued = queue.size;
}

export function clearMediaGapQueueForTesting(): void {
  queue.clear();
  stats.queued = 0;
  stats.demandQueued = 0;
}

/**
 * One-shot backfill of stored chapters that have no media (docs/media-gap-engine.md).
 *
 * The 2.6k chapter rows pre-date chapter media entirely, and the normal sweep
 * only reaches the top-quality topics it happens to load per pass. This walks the
 * archive chapter-first (no cadence gate, one fan-out per topic) so an operator
 * can drain the desert after enabling the surface, then the queue keeps it full.
 */
export async function hydrateMissingChapterMedia(
  opts: { limit?: number; topicLimit?: number } = {}
): Promise<{ topics: number; chapters: number; filled: number }> {
  const store = getArchiveStore();
  const topicCap = Math.max(1, opts.topicLimit ?? 40);
  const chapterCap = Math.max(1, opts.limit ?? 200);
  let topics = 0;
  let chapters = 0;
  let filled = 0;
  for (const row of [...store.getActiveTopics()].sort(
    (a, b) => b.qualityScore - a.qualityScore || a.id.localeCompare(b.id)
  )) {
    if (topics >= topicCap || chapters >= chapterCap) break;
    const missing = (await store.loadTopicChapters(row.id, -1, 60))
      .filter((c) => !c.mediaUrl)
      .slice(0, Math.max(1, chapterCap - chapters));
    if (missing.length === 0) continue;
    topics++;
    chapters += missing.length;
    const holes = missing.map((c) => ({
      chapterIndex: c.chapterIndex,
      sectionTitle: c.sectionTitle,
      passages: c.passages,
    }));
    const fills = await applyChapterMediaEnrichment(row.title, row.category, holes, {
      sensitiveSubject: Boolean(row.contentNote),
      maxHoles: holes.length,
    }).catch(() => new Map<number, ChapterFill>());
    for (const [idx, fill] of fills) {
      const key = slotKey(row.id, 'chapter', idx);
      const ok = await writeChapter(store, row.id, idx, {
        mediaType: fill.mediaType,
        mediaUrl: fill.mediaUrl,
        mediaAttribution: fill.mediaAttribution,
        mediaSource: 'gap_engine',
        mediaTier: 3,
      });
      if (ok) filled++;
      // Track it in the queue either way, so the normal cooldown/attempt rules
      // apply to a chapter this hydration just worked on.
      enqueue({
        key,
        topicId: row.id,
        kind: 'chapter',
        slotIndex: idx,
        title: row.title,
        category: row.category,
        context: holes.find((h) => h.chapterIndex === idx)?.sectionTitle || row.title,
        sensitiveSubject: Boolean(row.contentNote),
        priority: PRIORITY_CHAPTER_SWEEP,
        attempts: ok ? 1 : 0,
        lastAttemptAt: ok ? Date.now() : undefined,
      });
    }
  }
  flushMediaGapQueue();
  console.log(
    `[MediaGaps] chapter hydration: ${topics} topics, ${chapters} holes, ${filled} filled`
  );
  return { topics, chapters, filled };
}

// ---------------------------------------------------------------------------
// Coverage gauge
// ---------------------------------------------------------------------------

export interface MediaCoverage {
  pool: {
    topics: number;
    hooks: { total: number; withMedia: number };
    videos: number;
    facts: { total: number; withMedia: number };
  };
  archive: {
    hooks: { total: number; withMedia: number };
    slides: { total: number; withMedia: number; byType: Record<string, { total: number; withMedia: number }> };
    chapters: { total: number; withMedia: number };
  };
  gaps: MediaGapStats;
}
function pct(part: number, whole: number): number {
  return whole === 0 ? 0 : Number(((100 * part) / whole).toFixed(1));
}

/**
 * The number the whole pipeline is trying to move: how many hook cards, fact
 * slides and chapters actually carry media, over the pool AND the permanent
 * archive decks the feed serves. Exposed at `/api/media/coverage`.
 */
export async function getMediaCoverageStats(poolCards: RiffleCard[]): Promise<MediaCoverage & {
  pct: Record<string, number>;
}> {
  let factTotal = 0;
  let factMedia = 0;
  let videos = 0;
  for (const card of poolCards) {
    if (card.videoUrl || card.youtubeVideoId || card.mediaType === 'video') videos++;
    for (const f of card.facts || []) {
      factTotal += 1;
      if (f.mediaUrl || f.videoUrl || f.youtubeVideoId) factMedia += 1;
    }
  }
  const store = getArchiveStore();
  const archive = await store.deckMediaCoverage();
  const active = store.getActiveTopics();
  return {
    pool: {
      topics: poolCards.length,
      hooks: {
        total: poolCards.length,
        withMedia: poolCards.filter((c) => c.imageUrl || c.videoUrl || c.youtubeVideoId).length,
      },
      videos,
      facts: { total: factTotal, withMedia: factMedia },
    },
    archive: {
      hooks: {
        total: active.length,
        withMedia: active.filter((t) => t.hasMedia).length,
      },
      slides: archive.slides,
      chapters: archive.chapters,
    },
    gaps: getMediaGapStats(),
    pct: {
      poolHooks: pct(poolCards.filter((c) => c.imageUrl || c.videoUrl || c.youtubeVideoId).length, poolCards.length),
      poolFacts: pct(factMedia, factTotal),
      archiveHooks: pct(active.filter((t) => t.hasMedia).length, active.length),
      archiveFactSlides: pct(
        archive.slides.byType.fact?.withMedia || 0,
        archive.slides.byType.fact?.total || 0
      ),
      archiveChapters: pct(archive.chapters.withMedia, archive.chapters.total),
      archiveSlides: pct(archive.slides.withMedia, archive.slides.total),
    },
  };
}

// ---------------------------------------------------------------------------
// Persistence (the queue survives a restart; a re-boot does not re-derive the
// whole archive, and attempt history is what keeps a hopeless slot quiet).
// ---------------------------------------------------------------------------

/** Write the queue to disk now (the debounced persist is for the hot path). */
export function flushMediaGapQueue(): void {
  persist();
}

function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persist();
  }, 2000);
  persistTimer.unref?.();
}

function persist(): void {
  try {
    // Read-modify-write first: this instance's in-memory queue can be staler
    // than the file. When several dev instances share `data/`, a plain
    // last-writer-wins persist rolled back (or erased) another writer's
    // attempt history, so MAX_SLOT_ATTEMPTS never engaged
    // (BUG-2026-12-11T12-56-00Z / BUG-2026-12-11T15-00-00Z).
    mergePersistedGaps();
    // Slots whose slow re-check window has long passed are dropped — the sweep
    // re-derives them from the archive anyway. NEVER-attempted slots are kept:
    // they are the ones a restart most needs.
    const cutoff = Date.now() - getMediaTerminalRecheckMs() * 2;
    for (const [key, t] of queue) {
      if (t.lastAttemptAt && t.lastAttemptAt < cutoff) queue.delete(key);
    }
    const kept = [...queue.values()]
      .sort((a, b) => b.priority - a.priority)
      .slice(0, getMediaGapQueueCap());
    fs.mkdirSync(path.dirname(QUEUE_FILE), { recursive: true });
    fs.writeFileSync(QUEUE_FILE, JSON.stringify({ savedAt: new Date().toISOString(), gaps: kept }, null, 2));
  } catch {
    // Best-effort: the queue is rebuildable from the archive.
  }
}

/**
 * Fold the on-disk queue into the in-memory one before writing (the persist
 * hot path calls this): per slot, keep the HIGHER attempt count and the NEWER
 * timestamp, so a stale snapshot cannot reset history a concurrent writer
 * persisted. Slots only this instance has never seen are re-added — a slot
 * another instance just FILLED may come back for one wasted attempt cycle
 * before it is deleted again; that is cheaper than a file lock.
 */
function mergePersistedGaps(): void {
  let raw: { gaps?: MediaGapTarget[] };
  try {
    raw = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf-8'));
  } catch {
    return; // first run or unreadable file: nothing to merge.
  }
  if (!Array.isArray(raw?.gaps)) return;
  for (const g of raw.gaps) {
    if (!g?.key || !g.topicId) continue;
    const cur = queue.get(g.key);
    if (!cur) {
      queue.set(g.key, g);
      continue;
    }
    if ((g.attempts ?? 0) > cur.attempts) {
      cur.attempts = g.attempts;
      cur.lastAttemptAt = g.lastAttemptAt;
    } else if (
      (g.attempts ?? 0) === cur.attempts &&
      (g.lastAttemptAt ?? 0) > (cur.lastAttemptAt ?? 0)
    ) {
      cur.lastAttemptAt = g.lastAttemptAt;
    }
    cur.priority = Math.max(cur.priority, g.priority ?? cur.priority);
  }
}

/** Load a persisted queue at boot (no-op for a fresh install). */
export function restoreMediaGapQueue(): number {
  try {
    const raw = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf-8')) as {
      gaps?: MediaGapTarget[];
    };
    if (!Array.isArray(raw.gaps)) return 0;
    let n = 0;
    for (const t of raw.gaps) {
      if (!t?.topicId || !t.key || queue.has(t.key)) continue;
      // Restore EVERY persisted slot, cooling-down ones included: the attempt
      // history is what keeps a hopeless slot quiet, and dropping the cooling
      // entries handed them back to the archive sweep with attempts=0 — one
      // of the two paths by which MAX_SLOT_ATTEMPTS never engaged
      // (BUG-2026-12-11T15-00-00Z). Cooldown is enforced at pick time
      // (pickReadySlots), not at load time.
      queue.set(t.key, t);
      n++;
    }
    stats.queued = queue.size;
    if (n > 0) console.log(`[MediaGaps] restored ${n} queued slot(s) from disk.`);
    return n;
  } catch {
    return 0;
  }
}
