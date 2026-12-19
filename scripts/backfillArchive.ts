/**
 * Archive backfill (docs/v2/phase_6 task 1, upgraded for 1,000+ ready topics).
 *
 * Drives the permanent archive toward 1,000+ balanced, servable articles.
 * Purely additive: every candidate runs the SAME acceptance pipeline as
 * live ingest (batched quality metadata → eligibility/safety gate → 5-fact
 * floor → media cascade → dispute label → strongly-related graph) and topics
 * are upserted with `preserveDeck: true`, so an already-decked article is
 * never rewritten.
 *
 * Key upgrades:
 *   1. Covers ALL 9 narrative groups and ALL 58 canonical `DISCOVERY_CATEGORIES`
 *      with paginated Wikipedia search (`sroffset`), stamping each candidate's
 *      exact canonical `Category:...` `parentCategory` so refined topic-picker
 *      filters match accurately.
 *   2. Balances quotas per group via water-filling against current archive depth
 *      so under-filled groups catch up first (overflows cleanly if a group runs
 *      short, unless `--strict-balance` is set).
 *   3. Reuses the article HTML already fetched by `fetchWikipediaCard` to store
 *      "Dive deeper" chapters right after `upsertCards` (zero duplicate HTML
 *      fetches and no foreign-key race), and checkpoints `archive-snapshot.json`
 *      every `--snapshot-every N` topics so large runs are safely resumable.
 *
 * Usage:
 *   npm run archive:backfill -- [--limit N] [--pages P] [--sroffset O]
 *                               [--srlimit S] [--random R] [--focus GROUP]
 *                               [--snapshot-every K] [--strict-balance] [--dry-run]
 *
 * Example for ~1,000 balanced topics in resumable chunks:
 *   npm run archive:backfill -- --limit 250 --pages 3 --sroffset 0
 *   npm run archive:backfill -- --limit 250 --pages 3 --sroffset 150
 *
 * Rate-limit etiquette (docs/v2/phase_6 guardrails):
 *   - one batched metadata call per 20 candidates (not per title),
 *   - 250ms between article fetches, 300ms between search pages,
 *   - a Wikimedia 403/429 aborts the run cleanly (no retry storm).
 */
import { config as loadEnv } from 'dotenv';
loadEnv({ quiet: true });

import type { BuiltChapter } from '../server/chapterExtraction.ts';
import {
  buildCategorySearchPlan,
  computeGroupTargets,
  interleaveCandidatesByGroup,
  parseIntFlag,
  resolveCanonicalParentCategory,
  type BackfillCandidate,
  type SearchThemeSpec,
} from '../server/backfillPlan.ts';
import { NARRATIVE_GROUPS, type NarrativeGroup } from '../src/data/curationConfig.ts';

const pool = await import('../server/contentPool.ts');
const { getArchiveStore, exportArchiveSnapshot } = await import('../server/archiveStore.ts');
const { dedupeActiveTopics } = await import('../server/archiveDedupe.ts');
const { normalizeTopicKey: normKey } = await import('../src/utils/textCleaner.ts');

const { fetchWikipediaCard, fetchBatchTopicMetadata, WIKIMEDIA_USER_AGENT } = pool;

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
const LIMIT = parseIntFlag(argv, '--limit', 50, 1);
const SR_LIMIT = Math.min(50, parseIntFlag(argv, '--srlimit', 50, 10));
const DEFAULT_PAGES = Math.min(6, Math.max(1, Math.ceil(LIMIT / 120)));
const PAGES_PER_QUERY = Math.min(10, parseIntFlag(argv, '--pages', DEFAULT_PAGES, 1));
const START_SROFFSET = parseIntFlag(argv, '--sroffset', 0, 0);
const RANDOM_PAGE_COUNT = parseIntFlag(argv, '--random', 0, 0);
const SNAPSHOT_EVERY = parseIntFlag(argv, '--snapshot-every', 50, 10);
const DRY_RUN = argv.includes('--dry-run');
const STRICT_BALANCE = argv.includes('--strict-balance');

const focusIdx = argv.indexOf('--focus');
const rawFocus = focusIdx >= 0 ? (argv[focusIdx + 1] || '').trim().toUpperCase() : '';
const FOCUS_GROUP = NARRATIVE_GROUPS.includes(rawFocus as NarrativeGroup)
  ? (rawFocus as NarrativeGroup)
  : undefined;
if (rawFocus && !FOCUS_GROUP) {
  console.error(
    `[Backfill] Unknown --focus group "${rawFocus}". Valid groups: ${NARRATIVE_GROUPS.join(', ')}`
  );
  process.exit(1);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Existing archive (dedupe by normalized title + count per narrative group)
// ---------------------------------------------------------------------------
const store = getArchiveStore();
if (!store.dbEnabled) {
  console.error('[Backfill] DB disabled (no SQL_HOST) — nothing to backfill into.');
  process.exit(1);
}
await store.hydrate();

// Durable dedupe (docs/v2/phase_7): retire any same-title twins before adding more.
await dedupeActiveTopics({ by: 'phase_7_backfill_pre' });

const allTopics = store.getActiveTopics();
const existingKeys = new Set(allTopics.map((t) => normKey(t.title)));
const existingCounts: Partial<Record<NarrativeGroup, number>> = {};
for (const g of NARRATIVE_GROUPS) existingCounts[g] = 0;
for (const t of allTopics) {
  const g = t.category as NarrativeGroup;
  if (g && g in existingCounts) existingCounts[g] = (existingCounts[g] ?? 0) + 1;
}

const groupTargets = computeGroupTargets({
  totalLimit: LIMIT,
  existingCounts,
  focusGroup: FOCUS_GROUP,
});

console.log(
  `[Backfill] Archive has ${allTopics.length} active topics; targeting up to ${LIMIT} new ` +
    `(pages=${PAGES_PER_QUERY}, srlimit=${SR_LIMIT}, sroffset=${START_SROFFSET}, ` +
    `strictBalance=${STRICT_BALANCE}, dryRun=${DRY_RUN}${FOCUS_GROUP ? `, focus=${FOCUS_GROUP}` : ''}).`
);
console.log('[Backfill] Existing / target per group:', JSON.stringify(
  Object.fromEntries(NARRATIVE_GROUPS.map((g) => [g, `${existingCounts[g] ?? 0}+${groupTargets[g] ?? 0}`]))
));

// ---------------------------------------------------------------------------
// Candidate discovery: all 9 narrative groups & 58 canonical discovery
// categories via paginated Wikipedia search (`sroffset`), with explicit
// core theme coverage across every group (V1 audit Decision 5).
// ---------------------------------------------------------------------------
const CORE_THEMES: SearchThemeSpec[] = [
  { query: 'mystery historical unexplained', group: 'HISTORICAL_MYSTERY', parentCategory: 'Category:Historical mysteries' },
  { query: 'accidental discovery science', group: 'SCIENTIFIC_PHENOMENON', parentCategory: 'Category:Accidental discoveries' },
  { query: 'mysterious disappearance person', group: 'BIOGRAPHICAL_INTRIGUE', parentCategory: 'Category:People who disappeared mysteriously' },
  { query: 'legend folklore creature', group: 'CULTURAL_LORE', parentCategory: 'Category:Legendary creatures' },
  { query: 'famous heist robbery', group: 'CRIME_AND_DECEPTION', parentCategory: 'Category:Robberies' },
  { query: 'art forgery masterpiece', group: 'CRIME_AND_DECEPTION', parentCategory: 'Category:Art forgeries' },
  { query: 'con artist fraud scheme', group: 'CRIME_AND_DECEPTION', parentCategory: 'Category:Confidence tricks' },
  { query: 'engineering failure collapse', group: 'DISASTERS_AND_FAILURES', parentCategory: 'Category:Engineering failures' },
  { query: 'dam failure disaster', group: 'DISASTERS_AND_FAILURES', parentCategory: 'Category:Dam failures' },
  { query: 'industrial chemical disaster', group: 'DISASTERS_AND_FAILURES', parentCategory: 'Category:Chemical disasters' },
  { query: 'ancient Greek invention mechanism', group: 'LOST_INGENUITY', parentCategory: 'Category:Ancient Greek technology' },
  { query: 'solar storm comet impact', group: 'CELESTIAL_ODDITIES', parentCategory: 'Category:Solar phenomena' },
  { query: 'internet hoax viral phenomenon', group: 'INTERNET_FOLKLORE', parentCategory: 'Category:Internet hoaxes' },
];

const categoryPlan = buildCategorySearchPlan(
  FOCUS_GROUP ? [FOCUS_GROUP] : NARRATIVE_GROUPS
);
const activeCoreThemes = FOCUS_GROUP
  ? CORE_THEMES.filter((t) => t.group === FOCUS_GROUP)
  : CORE_THEMES;

// Combine canonical category queries with core themes (deduped by group+query).
const searchPlan: SearchThemeSpec[] = [];
const seenQueries = new Set<string>();
for (const spec of [...categoryPlan, ...activeCoreThemes]) {
  const qKey = `${spec.group}::${spec.query.toLowerCase()}`;
  if (seenQueries.has(qKey)) continue;
  seenQueries.add(qKey);
  searchPlan.push(spec);
}

const rawCandidates: BackfillCandidate[] = [];
const seen = new Set<string>(existingKeys);
const collectedPerGroup: Partial<Record<NarrativeGroup, number>> = {};
// Over-supply factor lets strict quality/safety gates reject weak candidates
// while still hitting per-group targets.
const PER_GROUP_RAW_CAP = (g: NarrativeGroup) => Math.max(40, (groupTargets[g] ?? 0) * 5);

let abortedSearch = false;
let searchCalls = 0;

for (let page = 0; page < PAGES_PER_QUERY && !abortedSearch; page++) {
  const srOffset = START_SROFFSET + page * SR_LIMIT;
  let pageAdded = 0;

  for (const spec of searchPlan) {
    if (abortedSearch) break;
    const targetForGroup = groupTargets[spec.group] ?? 0;
    if (STRICT_BALANCE && targetForGroup === 0) continue;
    if ((collectedPerGroup[spec.group] ?? 0) >= PER_GROUP_RAW_CAP(spec.group)) continue;

    try {
      const url =
        `https://en.wikipedia.org/w/api.php?action=query&list=search` +
        `&srsearch=${encodeURIComponent(spec.query)}` +
        `&srnamespace=0&srlimit=${SR_LIMIT}&sroffset=${srOffset}` +
        `&format=json&formatversion=2`;
      const res = await fetch(url, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } });
      searchCalls++;
      if (!res.ok) {
        if (res.status === 403 || res.status === 429) {
          console.warn(`[Backfill] Wikimedia rate-limited during search (${res.status}) — proceeding with ${rawCandidates.length} candidates.`);
          abortedSearch = true;
          break;
        }
        console.warn(`[Backfill] search "${spec.query}" (offset=${srOffset}): HTTP ${res.status} — skipping`);
        continue;
      }
      const data = await res.json();
      const hits: Array<{ title?: string }> = data?.query?.search || [];
      for (const m of hits) {
        const title = m?.title;
        if (typeof title !== 'string' || !title.trim()) continue;
        if (title.startsWith('List of') || /\(disambiguation\)/i.test(title)) continue;
        const key = normKey(title);
        if (seen.has(key)) continue;
        seen.add(key);
        rawCandidates.push({
          title,
          group: spec.group,
          parentCategory: resolveCanonicalParentCategory(spec.group, spec.parentCategory),
          query: spec.query,
        });
        collectedPerGroup[spec.group] = (collectedPerGroup[spec.group] ?? 0) + 1;
        pageAdded++;
      }
      await sleep(300);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/rate-limit|403|429/i.test(msg)) {
        console.warn(`[Backfill] Wikimedia rate-limited on "${spec.query}" — proceeding with ${rawCandidates.length} candidates.`);
        abortedSearch = true;
        break;
      }
      console.warn(`[Backfill] search "${spec.query}" failed: ${msg}`);
    }
  }

  console.log(
    `[Backfill] search page ${page + 1}/${PAGES_PER_QUERY} (sroffset=${srOffset}) → +${pageAdded} new candidates (total=${rawCandidates.length})`
  );
  if (pageAdded === 0) break;
}

// Optional random long-tail (disabled by default so parentCategory stays exact).
if (RANDOM_PAGE_COUNT > 0 && !abortedSearch) {
  let randomAdded = 0;
  for (let i = 0; i < RANDOM_PAGE_COUNT; i++) {
    try {
      const res = await fetch(
        `https://en.wikipedia.org/w/api.php?action=query&list=random&rnnamespace=0&rnlimit=1&format=json&formatversion=2`,
        { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } }
      );
      if (!res.ok) {
        if (res.status === 403 || res.status === 429) break;
        continue;
      }
      const data = await res.json();
      const title = data?.query?.random?.[0]?.title;
      if (
        typeof title === 'string' &&
        !title.startsWith('List of') &&
        !/\(disambiguation\)/i.test(title) &&
        !seen.has(normKey(title))
      ) {
        seen.add(normKey(title));
        const g = FOCUS_GROUP ?? NARRATIVE_GROUPS[i % NARRATIVE_GROUPS.length];
        rawCandidates.push({
          title,
          group: g,
          parentCategory: resolveCanonicalParentCategory(g),
          query: 'random',
        });
        randomAdded++;
      }
      await sleep(150);
    } catch {
      break;
    }
  }
  console.log(`[Backfill] random feed → +${randomAdded} candidates`);
}

// Interleave round-robin across groups so bounded runs stay evenly balanced.
const candidates = interleaveCandidatesByGroup(rawCandidates, groupTargets);
console.log(
  `[Backfill] ${candidates.length} unique candidate titles across ${searchPlan.length} canonical queries (${searchCalls} search calls).`
);

// ---------------------------------------------------------------------------
// Checkpoint helper: export JSON backup snapshot so interrupted runs persist
// immediately and fresh environments hydrate from disk without API delays.
// ---------------------------------------------------------------------------
async function saveSnapshot(label: string): Promise<void> {
  if (DRY_RUN) return;
  try {
    const payload = await store.exportSnapshot();
    const file = await exportArchiveSnapshot(payload);
    console.log(`[Backfill] Snapshot exported (${label}): ${file} (${store.size} topics)`);
  } catch (err: unknown) {
    console.warn('[Backfill] snapshot export failed:', err instanceof Error ? err.message : err);
  }
}

// ---------------------------------------------------------------------------
// Ingest: batched metadata → fetchWikipediaCard (reuses HTML for chapters) →
// upsert (preserveDeck) → insert deferred chapters → periodic snapshot.
// ---------------------------------------------------------------------------
let ingested = 0;
let skippedDup = 0;
let rejected = 0;
let errors = 0;
let aborted = false;
let chaptersSaved = 0;
let lastSnapshotAt = 0;
const ingestedByGroup: Partial<Record<NarrativeGroup, number>> = {};
for (const g of NARRATIVE_GROUPS) ingestedByGroup[g] = 0;

async function ingestBatchList(list: BackfillCandidate[], respectGroupCap: boolean): Promise<void> {
  for (let i = 0; i < list.length && ingested < LIMIT && !aborted; i += 20) {
    const batch = list
      .slice(i, i + 20)
      .filter((c) => !respectGroupCap || (ingestedByGroup[c.group] ?? 0) < (groupTargets[c.group] ?? 0));
    if (batch.length === 0) continue;

    let metaMap: Awaited<ReturnType<typeof fetchBatchTopicMetadata>>;
    try {
      metaMap = await fetchBatchTopicMetadata(batch.map((c) => c.title));
    } catch {
      metaMap = new Map();
    }

    for (const cand of batch) {
      if (ingested >= LIMIT || aborted) break;
      if (respectGroupCap && (ingestedByGroup[cand.group] ?? 0) >= (groupTargets[cand.group] ?? 0)) {
        continue;
      }
      if (existingKeys.has(normKey(cand.title))) {
        skippedDup++;
        continue;
      }

      try {
        let builtChapters: BuiltChapter[] = [];
        const card = await fetchWikipediaCard(
          cand.title,
          cand.group,
          cand.parentCategory,
          metaMap.get(cand.title),
          {
            deferChapterStore: true,
            onChaptersBuilt: (chs) => {
              builtChapters = chs;
            },
          }
        );
        if (!card) {
          rejected++;
          continue;
        }
        if (existingKeys.has(normKey(card.title))) {
          skippedDup++;
          continue;
        }

        if (!DRY_RUN) {
          await store.upsertCards([card], { preserveDeck: true });
          if (builtChapters.length > 0) {
            try {
              await store.insertChapters(
                builtChapters.map((ch) => ({
                  topicId: card.id,
                  chapterIndex: ch.chapterIndex,
                  sectionTitle: ch.sectionTitle,
                  passages: ch.passages,
                  mediaUrl: null,
                  mediaType: null,
                  mediaAttribution: null,
                }))
              );
              chaptersSaved += builtChapters.length;
            } catch {
              // Chapters are best-effort — the deck is already persisted.
            }
          }
        }

        existingKeys.add(normKey(card.title));
        ingested++;
        ingestedByGroup[cand.group] = (ingestedByGroup[cand.group] ?? 0) + 1;
        console.log(
          `  + (${ingested}/${LIMIT}) [${cand.group}] ${card.title} (${cand.parentCategory})` +
            `${builtChapters.length ? ` · ${builtChapters.length}ch` : ''}${DRY_RUN ? ' (dry-run)' : ''}`
        );

        if (!DRY_RUN && ingested - lastSnapshotAt >= SNAPSHOT_EVERY) {
          lastSnapshotAt = ingested;
          await saveSnapshot(`checkpoint ${ingested}`);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/rate-limit|403|429/i.test(msg)) {
          console.warn(`[Backfill] Wikimedia rate-limited — aborting run cleanly (ingested=${ingested}).`);
          aborted = true;
          break;
        }
        errors++;
        console.warn(`  ! ${cand.title}: ${msg}`);
      }
      await sleep(250);
    }
  }
}

// Pass 1: honor per-group water-filling caps for even balance.
await ingestBatchList(candidates, true);

// Pass 2: if some groups ran short and --strict-balance wasn't requested,
// overflow remaining candidates so we still work toward --limit.
if (!aborted && !STRICT_BALANCE && ingested < LIMIT) {
  const overflow = candidates.filter((c) => !existingKeys.has(normKey(c.title)));
  if (overflow.length > 0) {
    console.log(`[Backfill] Group-capped pass hit ${ingested}/${LIMIT}; overflowing into ${overflow.length} remaining candidates.`);
    await ingestBatchList(overflow, false);
  }
}

// New rows join the related-topics graph + dispute labels with one refresh.
if (!DRY_RUN && ingested > 0) {
  try {
    const refreshed = await store.recomputeGraphAndLabels();
    console.log(`[Backfill] graph refresh: ${JSON.stringify(refreshed)}`);
  } catch (err: unknown) {
    console.warn('[Backfill] graph refresh failed:', err instanceof Error ? err.message : err);
  }
  const dedupe = await dedupeActiveTopics({ by: 'phase_7_backfill_post' });
  if (dedupe.retired.length > 0) {
    console.log(`[Backfill] post-run dedupe retired ${dedupe.retired.length}`);
  }
}

if (!DRY_RUN && (ingested > lastSnapshotAt || ingested === 0)) {
  await saveSnapshot('final');
}

const nextOffset = START_SROFFSET + PAGES_PER_QUERY * SR_LIMIT;
console.log(
  `[Backfill] done: ingested=${ingested} chapters=${chaptersSaved} dupSkipped=${skippedDup} rejected=${rejected} errors=${errors}` +
    (aborted ? ' (aborted: rate-limit)' : '')
);
console.log(
  '[Backfill] added per group:',
  JSON.stringify(Object.fromEntries(NARRATIVE_GROUPS.map((g) => [g, ingestedByGroup[g] ?? 0])))
);
console.log(
  `[Backfill] next resumable chunk: npm run archive:backfill -- --limit ${LIMIT} --pages ${PAGES_PER_QUERY} --sroffset ${nextOffset}`
);
console.log(
  '[Backfill] readiness checks: npm run archive:stats && npm run archive:safety:apply && npm run archive:chapters'
);
process.exit(0);
