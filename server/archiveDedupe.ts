/**
 * Durable archive dedupe (docs/v2/phase_7).
 *
 * The archive is written by several concurrent harvesters (6h pool refresh,
 * 6h pre-narrated refresh, the backfill CLI), each snapshotting the
 * archive's title set at start. Two harvesters ingesting the same article
 * under different id schemes therefore race — each passes the title check
 * before the other commits. Phase 6's one-off cleanup removed the first
 * wave; this makes dedupe a STANDING process instead:
 *
 *   - runs after every ingestion path (refresh, pre-narrated, backfill),
 *   - can be run standalone (`node --import tsx scripts/dedupeArchive.ts`),
 *   - groups ACTIVE topics by `normalizeTopicKey(title)` (the same key the
 *     harvesters use, so "The X" / "x!" are one group),
 *   - keeps the richest row per group (deck slides → chapters → quality
 *     score → oldest → canonical id over slug alias → id), retires the rest
 *     with a provenance note in `metadata.retireReason = duplicate_of_<keptId>`
 *     — retired topics are data, not 404s. Shared links to a retired twin
 *     resolve to the kept topic: `ArchiveStore.getTopic` follows the stamp to
 *     the ACTIVE kept row (status 'active' + `redirectedFrom`) and both share
 *     paths load the deck payload under the resolved id. Non-duplicate
 *     retirements (safety sweep `retiredReason`) keep serving the retired
 *     payload — a retired row is never served as active content.
 *
 * The keep choice never retires a deck-bearing row in favour of a 0-card
 * same-key row: the richness ranking puts the max-`nCards` candidate first,
 * and {@link chooseDedupeKeep} enforces that as an explicit invariant.
 *
 * Postgres is the source of truth; the in-memory index is re-hydrated
 * afterwards so the running process never serves a retired twin.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { topics, topicCards, topicChapters, cards } from '../src/db/schema.ts';
import { normalizeTopicKey } from './textUtils.ts';
import { getArchiveStore } from './archiveStore.ts';
import { invalidateServingIndex } from './servingIndex.ts';

export interface DedupeRetiredRow {
  id: string;
  title: string;
  keptId: string;
}

export interface DedupeResult {
  groups: number;
  retired: DedupeRetiredRow[];
}

/** A candidate for the keep/retire decision (richness fields + identity). */
export interface DedupeCandidate {
  id: string;
  nCards: number;
  nChap: number;
  quality: number;
  publishedAt: number;
}

/**
 * Richest-first ordering for one same-key group: deck slides, then chapters,
 * then quality, then oldest. On a full tie the canonical row wins — ids
 * referenced in `cards.topic_id` are the deck-bearing canonical ids;
 * slug aliases never appear there — before the alphabetical fallback.
 */
export function dedupeRichnessComparator(
  canonicalIds: ReadonlySet<string>
): (a: DedupeCandidate, b: DedupeCandidate) => number {
  return (a, b) =>
    b.nCards - a.nCards ||
    b.nChap - a.nChap ||
    b.quality - a.quality ||
    a.publishedAt - b.publishedAt ||
    Number(canonicalIds.has(b.id)) - Number(canonicalIds.has(a.id)) ||
    a.id.localeCompare(b.id);
}

/**
 * Pick the kept candidate and the retirement list for one same-key group.
 * Pure seam (BUG-2026-12-10 fix C): exported so the ordering + invariant are
 * unit-testable without Postgres.
 */
export function chooseDedupeKeep<T extends DedupeCandidate>(
  candidates: T[],
  canonicalIds: ReadonlySet<string> = new Set()
): { keep: T; retired: T[] } {
  const ranked = [...candidates].sort(dedupeRichnessComparator(canonicalIds));
  let keep = ranked[0];
  // Invariant guard: never retire a deck-bearing row when a 0-card same-key
  // row would be kept. The nCards-desc ranking makes this structural; the
  // explicit re-pick below means a future comparator reorder cannot flip it
  // silently and retire the only row that has a deck.
  if (keep.nCards === 0) {
    const decked = ranked.find((c) => c.nCards > 0);
    if (decked) keep = decked;
  }
  return { keep, retired: ranked.filter((c) => c.id !== keep.id) };
}

/**
 * Retire same-title duplicates across the active archive. Idempotent: with
 * no duplicates it issues no writes and returns `{ groups: 0, retired: [] }`.
 */
export async function dedupeActiveTopics(opts: { by?: string } = {}): Promise<DedupeResult> {
  if (!db) return { groups: 0, retired: [] };
  const by = opts.by ?? 'phase_7_dedupe';

  const rows = await db
    .select({
      id: topics.id,
      title: topics.title,
      publishedAt: topics.publishedAt,
      quality: sql<number | null>`CASE WHEN jsonb_typeof(${topics.metadata}->'topicQualityScore') = 'number' THEN (${topics.metadata}->>'topicQualityScore')::double precision ELSE NULL END`,
    })
    .from(topics)
    .where(isNull(topics.retiredAt));

  const cardCountsRows = await db
    .select({ topicId: topicCards.topicId, n: sql<number>`COUNT(*)` })
    .from(topicCards)
    .groupBy(topicCards.topicId);
  const chap = await db
    .select({ topicId: topicChapters.topicId, n: sql<number>`COUNT(*)` })
    .from(topicChapters)
    .groupBy(topicChapters.topicId);
  const cardCount = new Map(cardCountsRows.map((r) => [r.topicId, r.n]));
  const chapCount = new Map(chap.map((r) => [r.topicId, r.n]));

  // Canonical marker for the tie-break: only canonical `card.id`s get `cards`
  // rows (syncCardsToDatabase inserts with topicId = card.id); slug aliases
  // never do — true even when both rows have 0 deck cards.
  const canonicalRows = await db.selectDistinct({ topicId: cards.topicId }).from(cards);
  const canonicalIds = new Set(canonicalRows.map((r) => r.topicId));

  const groups = new Map<string, Array<DedupeCandidate & { title: string }>>();
  for (const r of rows) {
    const key = normalizeTopicKey(r.title);
    if (!key) continue;
    const quality = typeof r.quality === 'number' && Number.isFinite(r.quality) ? r.quality : 0;
    const cand: DedupeCandidate & { title: string } = {
      id: r.id,
      title: r.title,
      nCards: cardCount.get(r.id) ?? 0,
      nChap: chapCount.get(r.id) ?? 0,
      quality,
      publishedAt: r.publishedAt ? new Date(r.publishedAt).getTime() : 0,
    };
    const list = groups.get(key) || [];
    list.push(cand);
    groups.set(key, list);
  }

  const retired: DedupeRetiredRow[] = [];
  let groupCount = 0;
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    groupCount++;
    // Richest first, canonical-preferred on ties, deck-retirement guarded.
    const { keep, retired: dups } = chooseDedupeKeep(list, canonicalIds);
    for (const dup of dups) {
      // jsonb || jsonb is Postgres 16+; Supabase serves 15. Bind the patch as a
      // parameter (drizzle serialises the JS value to a safe jsonb literal) so
      // nothing user-influenced is string-concatenated into SQL.
      const patch = JSON.stringify({
        retireReason: `duplicate_of_${keep.id}`,
        retiredBy: by,
      });
      await db
        .update(topics)
        .set({
          retiredAt: new Date(),
          metadata: sql`COALESCE(${topics.metadata}, '{}'::jsonb) || ${patch}::jsonb`,
        })
        .where(and(eq(topics.id, dup.id), isNull(topics.retiredAt)));
      retired.push({ id: dup.id, title: dup.title, keptId: keep.id });
    }
  }

  // Re-sync the in-memory index so this process stops seeing the twins
  // without re-downloading the entire archive from Postgres.
  const store = getArchiveStore();
  if (store.dbEnabled && retired.length > 0) {
    for (const r of retired) {
      store.markDedupeRetiredInMemory(r.id, r.keptId);
    }
    invalidateServingIndex();
  }

  if (groupCount > 0) {
    console.log(
      `[Dedupe] ${groupCount} duplicate group(s), ${retired.length} retired (by=${by}); kept: ` +
        retired.map((r) => `${r.title}→${r.keptId.slice(0, 12)}`).join(', ')
    );
  }
  return { groups: groupCount, retired };
}
