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
 *     score → oldest), retires the rest with a provenance note in
 *     `metadata.retireReason` — retired topics are data, not 404s
 *     (shared links to a retired twin still resolve to the kept topic via
 *     the next dedupe pass or stay valid on their own row).
 *
 * Postgres is the source of truth; the in-memory index is re-hydrated
 * afterwards so the running process never serves a retired twin.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { topics, topicCards, topicChapters } from '../src/db/schema.ts';
import { normalizeTopicKey } from './textUtils.ts';
import { getArchiveStore } from './archiveStore.ts';

export interface DedupeRetiredRow {
  id: string;
  title: string;
  keptId: string;
}

export interface DedupeResult {
  groups: number;
  retired: DedupeRetiredRow[];
}

interface Candidate {
  id: string;
  title: string;
  key: string;
  nCards: number;
  nChap: number;
  quality: number;
  publishedAt: number;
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
      quality: topics.metadata,
    })
    .from(topics)
    .where(isNull(topics.retiredAt));

  const cards = await db
    .select({ topicId: topicCards.topicId, n: sql<number>`COUNT(*)` })
    .from(topicCards)
    .groupBy(topicCards.topicId);
  const chap = await db
    .select({ topicId: topicChapters.topicId, n: sql<number>`COUNT(*)` })
    .from(topicChapters)
    .groupBy(topicChapters.topicId);
  const cardCount = new Map(cards.map((r) => [r.topicId, r.n]));
  const chapCount = new Map(chap.map((r) => [r.topicId, r.n]));

  const groups = new Map<string, Candidate[]>();
  for (const r of rows) {
    const key = normalizeTopicKey(r.title);
    if (!key) continue;
    const quality =
      typeof (r.quality as Record<string, unknown> | null)?.topicQualityScore === 'number'
        ? (r.quality as Record<string, unknown>).topicQualityScore as number
        : 0;
    const cand: Candidate = {
      id: r.id,
      title: r.title,
      key,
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
    // Richest first: deck slides, then chapters, then quality, then oldest.
    list.sort(
      (a, b) =>
        b.nCards - a.nCards ||
        b.nChap - a.nChap ||
        b.quality - a.quality ||
        a.publishedAt - b.publishedAt ||
        a.id.localeCompare(b.id)
    );
    const keep = list[0];
    for (const dup of list.slice(1)) {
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

  // Re-sync the in-memory index so this process stops seeing the twins.
  const store = getArchiveStore();
  if (store.dbEnabled && retired.length > 0) {
    await store.hydrate();
  }

  if (groupCount > 0) {
    console.log(
      `[Dedupe] ${groupCount} duplicate group(s), ${retired.length} retired (by=${by}); kept: ` +
        retired.map((r) => `${r.title}→${r.keptId.slice(0, 12)}`).join(', ')
    );
  }
  return { groups: groupCount, retired };
}
