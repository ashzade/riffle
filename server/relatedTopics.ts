import { RiffleCard } from './types';
import { ArchiveStore, ArchiveTopicRow, getArchiveStore } from './archiveStore';
import { MIN_FACTS } from './textUtils.js';

/**
 * V1 Related Topics rabbit hole (docs/v2/phase_5 task 1): a resolved related
 * topic reference — id + editorial title + category — for the end-of-deck
 * row list.
 */
export interface RelatedTopicRef {
  id: string;
  title: string;
  /** NarrativeGroup (topic.category in the archive). */
  category: string;
  /** Raw harvest category, when known (live cards / shared payloads). */
  parentCategory?: string;
}

const MIN_RELATED = 3;
const MAX_RELATED = 5;

/**
 * A canonical slug for deduping: normalizeTopicKey-style (lowercase, non-alnum
 * stripped). The live archive holds both content-pool cards (sha256 id) and
 * App-harvested topics (slug id) for the same Wikipedia article — a related
 * list must reference each article exactly once. Prefers the pool sha id when
 * both exist (it is what the client's seen-set keys on).
 */
const slugCache = new Map<string, string>();
function slugOf(title: string): string {
  let s = slugCache.get(title);
  if (!s) {
    s = title.toLowerCase().replace(/[^a-z0-9]+/g, '');
    slugCache.set(title, s);
  }
  return s;
}

/**
 * Pick one row per article across a ranked row list; when a slug-id row and a
 * sha-id row cover the same title, the sha-id (content-pool) row wins.
 */
function dedupeBySlug<T extends { id: string; title: string }>(rows: T[]): T[] {
  const best = new Map<string, T>();
  for (const row of rows) {
    const key = slugOf(row.title);
    const cur = best.get(key);
    if (!cur) {
      best.set(key, row);
      continue;
    }
    const rowIsSha = /^[a-f0-9]{32,}$/.test(row.id);
    const curIsSha = /^[a-f0-9]{32,}$/.test(cur.id);
    if (rowIsSha && !curIsSha) best.set(key, row);
  }
  return [...best.values()];
}

/**
 * Resolves 3–5 valid, non-retired related topics for a card, or the largest
 * available set when the archive holds fewer distinct topics:
 *  1. score-ranked `computeRelatedTopicIds` (shared tags / category / title
 *     overlap / mutual links) against the ACTIVE archive rows — retired rows
 *     are never related links;
 *  2. automatic fallback top-up: same-category archive matches first, then
 *     any remaining active topics (deterministic title order), so every deck
 *     shows 3–5 rows once the archive holds ≥ 3 other topics.
 * Cards that are not themselves archived (fresh live cards) are scored
 * ad-hoc against the archive with their own title/category/tags.
 * Deterministic: stable across reloads for the same archive state.
 */
interface RelatedSourceCard {
  id: string;
  title: string;
  /** Best-effort category: `metadata.parentCategory` (the harvest category). */
  category?: string | null;
  tags?: string[];
}

export interface ResolveRelatedOptions {
  /** When set, skip archive rows with fewer than `minFacts` stored facts (unservable via /api/share/topic). */
  minFacts?: number;
}

export function resolveRelatedTopics(
  card: RelatedSourceCard,
  archive: ArchiveStore,
  opts: ResolveRelatedOptions = {}
): RelatedTopicRef[] {
  const minFacts = opts.minFacts ?? 0;
  const active = archive
    .getActiveTopics()
    .filter((r) => r.id !== card.id && (minFacts <= 0 || (r.factCount ?? 0) >= minFacts));
  const selfSlug = slugOf(card.title);
  // A fresh content-pool card (sha id) may share its article with an
  // App-harvested slug row — that twin must never become its own "related" link.
  const candidates = dedupeBySlug(active).filter((r) => slugOf(r.title) !== selfSlug);
  if (candidates.length === 0) return [];

  const me = {
    id: card.id,
    title: card.title,
    category: card.category || '',
    tags: card.tags || [],
    relatedTopicIds: [] as string[],
  };

  const myTagSet = new Set(me.tags.map((t) => t.toLowerCase()));
  const titleTokenSet = new Set(
    (me.title || '').toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 3)
  );

  // Rank on the DEDUPED article set — without this, a dual-id topic (pool
  // sha card + slug-harvested row) occupies 2–4 of the 5 slots and the related
  // list collapses to 1–2 distinct stories.
  const scoredEntries: Array<{ row: ArchiveTopicRow; score: number }> = [];
  for (const row of candidates) {
    // Per-row scoring mirrors computeRelatedTopicIds' formula — kept local so
    // we can order rows, not just ids.
    let score = 0;
    const oTags = new Set((row.tags || []).map((t) => t.toLowerCase()));
    for (const t of myTagSet) if (oTags.has(t)) score += 4;
    if (row.category && row.category === me.category) score += 2;
    let overlap = 0;
    const oTokens = (row.title || '').toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 3);
    for (const t of oTokens) if (titleTokenSet.has(t)) overlap++;
    score += Math.min(4, overlap * 2);
    if ((row.relatedTopicIds || []).includes(me.id)) score += 2;
    if (score >= 3) scoredEntries.push({ row, score });
  }
  scoredEntries.sort((a, b) => b.score - a.score || a.row.title.localeCompare(b.row.title));
  const picked: RelatedTopicRef[] = [];
  const seen = new Set<string>();
  const seenSlugs = new Set<string>();
  const push = (row: ArchiveTopicRow) => {
    if (picked.length >= MAX_RELATED) return;
    if (seen.has(row.id) || seenSlugs.has(slugOf(row.title))) return;
    seen.add(row.id);
    seenSlugs.add(slugOf(row.title));
    picked.push({ id: row.id, title: row.title, category: row.category });
  };

  for (const { row } of scoredEntries) {
    push(row);
    if (picked.length >= MAX_RELATED) break;
  }

  // Fallback top-up so every deck shows 3–5 rows (docs/v2/phase_5 task 1):
  // same-category matches first, then everything else — title order for
  // stability.
  const myCategory = (card.category || '').toLowerCase();
  const fallbacks = [...candidates].sort((a, b) => a.title.localeCompare(b.title));
  const sameCategory = fallbacks.filter((r) => myCategory && r.category?.toLowerCase() === myCategory);
  const rest = fallbacks.filter((r) => !sameCategory.includes(r));
  for (const row of [...sameCategory, ...rest]) {
    if (picked.length < MIN_RELATED) push(row);
    else break;
  }

  return picked;
}

/**
 * Stamps `metadata.relatedResolved` (3–5 valid non-retired related topics)
 * onto a card at delivery time. No-op outside a running archive (shared pool,
 * tests) — the client then falls back to its legacy title chips.
 */
export function withRelatedTopics(card: RiffleCard): RiffleCard {
  if (!card?.id) return card;
  try {
    const archive = getArchiveStore();
    if (archive.size === 0) return card;
    const related = resolveRelatedTopics(
      {
        id: card.id,
        title: card.title,
        // Archive rows key their category on the narrative group (see
        // archiveStore.hydrateFromCards), so same-category scoring and the
        // fallback top-up must compare against `narrativeGroup`, not the raw
        // harvest category in `parentCategory`.
        category: card.metadata?.narrativeGroup ?? card.metadata?.parentCategory ?? null,
        tags: [],
      },
      archive,
      { minFacts: MIN_FACTS }
    );
    if (related.length === 0) return card;
    const metadata = { ...(card.metadata || {}), relatedResolved: related };
    return { ...card, metadata };
  } catch {
    return card;
  }
}
