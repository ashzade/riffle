/**
 * Archive backfill (docs/v2/phase_6 task 1).
 *
 * Drives the permanent archive toward the "1000+ real articles" floor.
 * Purely additive: every candidate runs the SAME acceptance pipeline as
 * live ingest (batched quality metadata → eligibility → 5-fact floor →
 * media cascade → dispute label → strongly-related graph) and topics are
 * upserted with `preserveDeck: true`, so an already-decked article is
 * never rewritten.
 *
 * Candidate source: Wikipedia category pages (the archive's own editorial
 * set, extended with the archive's provenance categories), walked via the
 * Action API and deduped against the archive by normalized title.
 *
 * Usage:
 *   node --import tsx scripts/backfillArchive.ts [--limit N] [--dry-run]
 *
 * Rate-limit etiquette (docs/v2/phase_6 guardrails):
 *   - one batched metadata call per 20 candidates (not per title),
 *   - 250ms between article fetches, 300ms between category pages,
 *   - `--limit` (default 50) caps new cards per run,
 *   - a Wikimedia 403/429 aborts the run cleanly (no retry storm).
 *
 * Idempotent: safe to re-run — titles already in the archive are skipped
 * and card IDs are stable (SHA-256 of the canonical page title), so a
 * re-ingest lands on the same row with `preserveDeck`.
 */
import { config as loadEnv } from 'dotenv';
loadEnv({ quiet: true });

const pool = await import('../server/contentPool.ts');
const { getArchiveStore, exportArchiveSnapshot } = await import('../server/archiveStore.ts');
const { dedupeActiveTopics } = await import('../server/archiveDedupe.ts');
const { buildArticleChapters, deckTextsFromFacts } = await import('../server/chapterExtraction.ts');
const { normalizeTopicKey: normKey } = await import('../src/utils/textCleaner.ts');

const {
  fetchWikipediaCard,
  fetchBatchTopicMetadata,
  fetchArticleHtml,
  extractParagraphsFromMediaWikiHtml,
  WIKIMEDIA_USER_AGENT,
  DISCOVERY_CATEGORIES,
  NARRATIVE_GROUPS,
} = pool;

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
const limitIdx = argv.indexOf('--limit');
const LIMIT = limitIdx >= 0 ? Math.max(1, Math.floor(Number(argv[limitIdx + 1]) || 50)) : 50;
const DRY_RUN = argv.includes('--dry-run');
const focusIdx = argv.indexOf('--focus');
const FOCUS = focusIdx >= 0 ? (argv[focusIdx + 1] || '').toLowerCase() : '';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Existing archive (dedupe by normalized title)
// ---------------------------------------------------------------------------
const store = getArchiveStore();
if (!store.dbEnabled) {
  console.error('[Backfill] DB disabled (no SQL_HOST) — nothing to backfill into.');
  process.exit(1);
}
await store.hydrate();

// Durable dedupe (docs/v2/phase_7): the 6h refreshes may have raced a
// previous backfill run; retire any same-title twins before we add more.
await dedupeActiveTopics({ by: 'phase_7_backfill_pre' });

const allTopics = store.getActiveTopics();
const existingKeys = new Set(allTopics.map((t) => normKey(t.title)));
console.log(
  `[Backfill] Archive has ${allTopics.length} topics; targeting up to ${LIMIT} new (dryRun=${DRY_RUN}).`
);

// ---------------------------------------------------------------------------
// Candidate walk: the archive's own editorial discovery categories
// (docs/v2/phase_2 + contentPool discovery loop), rotated per run via
// --offset so repeated invocations cover the full set.
// ---------------------------------------------------------------------------
const CAT_PLAN: { cat: string; group: string }[] = [];
for (const group of NARRATIVE_GROUPS) {
  for (const cat of DISCOVERY_CATEGORIES[group as keyof typeof DISCOVERY_CATEGORIES]) {
    CAT_PLAN.push({ cat, group });
  }
}

const offsetIdx = argv.indexOf('--offset');
const OFFSET = offsetIdx >= 0 ? Math.max(0, Math.floor(Number(argv[offsetIdx + 1]) || 0)) : 0;
const CATS_PER_RUN = 4;
// Rotation wraps: --offset values beyond the plan length continue the
// rotation from offset % plan length instead of yielding zero themes
// (docs/v2/phase_7).
const planOffset = OFFSET % CAT_PLAN.length;
const catsThisRun = Array.from(
  { length: Math.min(CATS_PER_RUN, CAT_PLAN.length) },
  (_, i) => CAT_PLAN[(planOffset + i) % CAT_PLAN.length]
);

const candidates: { title: string; category: string; group: string }[] = [];
const seen = new Set<string>(existingKeys);
let walked = 0;

// Editorial topic walks. MediaWiki `list=categorymembers` is silently
// neutered in this deployment environment (returns empty for ANY category,
// even populated ones — verified 2026-07 across UAs and query shapes), so
// candidates come from two working API surfaces instead:
//   1. Wikidata SPARQL — label + English sitelink per subject class.
//   2. Wikipedia search — narrative-flavoured queries (search is served
//      normally).
// The DISCOVERY_CATEGORIES plan stays the editorial source of truth; the
// --offset rotation still decides which slice a run walks.
//
// NOTE: Wikidata SPARQL (query.wikidata.org) is rejected in this deployment
// environment — wikibase:label SERVICE bodies are returned as 400/502 even
// when the statement pattern is syntactically valid (verified 2026-07), and
// `wikibase:sitelink` is not served as a property. Candidate supply is
// therefore Wikipedia search alone.


const SEARCH_QUERIES: Record<string, string> = {
  'Lost cities and towns': 'lost city mystery',
  'Unexplained phenomena': 'unexplained mystery phenomenon',
  'People who disappeared mysteriously': 'mysterious disappearance',
  'Impostors': 'historical impostor identity',
  'Literary hoaxes': 'literary hoax',
  'Common misconceptions': 'common misconception history',
  'Anomalies': 'historical anomaly mystery',
  'Hermits': 'hermit historical figure',
};

// Two passively-served list surfaces, in order:
//   1. the Special:RandomFeed API (random content, one call per theme),
//   2. a broad Wikipedia search over the editorial themes.
// Every candidate is later filtered by fetchBatchTopicMetadata (size,
// langlinks) + fetchWikipediaCard (hook quality, facts, media) — over-supply
// is cheap.
const RANDOM_PAGE_COUNT = 40;

// Random-title long tail (action=random — passively served, no list index
// required). Gates (normKey + fetchWikipediaCard) drop disambiguations,
// lists and anything failing the editorial bar; over-supply is cheap.
const specialRandomTitles: string[] = [];
try {
  for (let i = 0; i < RANDOM_PAGE_COUNT; i++) {
    const res = await fetch(
      `https://en.wikipedia.org/w/api.php?action=query&list=random&rnnamespace=0&rnlimit=1&format=json&formatversion=2`,
      { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } }
    );
    if (!res.ok) {
      if (res.status === 403 || res.status === 429) throw new Error(`wikimedia rate-limit (${res.status})`);
      console.warn(`[Backfill] random feed: HTTP ${res.status} — stopping`);
      break;
    }
    const data = await res.json();
    const t = data?.query?.random?.[0]?.title;
    if (typeof t === 'string' && !t.startsWith('List of') && !/\(disambiguation\)/i.test(t)) specialRandomTitles.push(t);
    await sleep(150);
  }
  console.log(`[Backfill] random feed → ${specialRandomTitles.length} pages`);
} catch (err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  console.warn(`[Backfill] random feed failed after ${specialRandomTitles.length}: ${msg}`);
}

// V1 audit (Decision 5): every narrative group gets its own themed supply
// line so CRIME_AND_DECEPTION and DISASTERS_AND_FAILURES populate evenly
// instead of inheriting whatever the offset rotation happened to walk.
const searchThemes: { query: string; group: string }[] = [
  { query: 'mystery historical unexplained', group: 'HISTORICAL_MYSTERY' },
  { query: 'conspiracy theory debunked', group: 'CULTURAL_LORE' },
  { query: 'legend folklore creature', group: 'CULTURAL_LORE' },
  { query: 'accidental discovery science', group: 'SCIENTIFIC_PHENOMENON' },
  { query: 'mysterious disappearance person', group: 'BIOGRAPHICAL_INTRIGUE' },
  { query: 'lost artifact archaeology', group: 'HISTORICAL_MYSTERY' },
  { query: 'unexplained mystery history', group: 'HISTORICAL_MYSTERY' },
  { query: 'legendary lost treasure', group: 'HISTORICAL_MYSTERY' },
  { query: 'cryptid folklore creature', group: 'CULTURAL_LORE' },
  { query: 'famous heist robbery', group: 'CRIME_AND_DECEPTION' },
  { query: 'art forgery masterpiece', group: 'CRIME_AND_DECEPTION' },
  { query: 'con artist fraud scheme', group: 'CRIME_AND_DECEPTION' },
  { query: 'impostor identity historical figure', group: 'CRIME_AND_DECEPTION' },
  { query: 'engineering failure collapse', group: 'DISASTERS_AND_FAILURES' },
  { query: 'dam failure disaster', group: 'DISASTERS_AND_FAILURES' },
  { query: 'industrial chemical disaster', group: 'DISASTERS_AND_FAILURES' },
  { query: 'building collapse structural failure', group: 'DISASTERS_AND_FAILURES' },
];
const searchTitles: { title: string; group: string }[] = [];
for (const { query: theme, group: themeGroup } of searchThemes) {
  try {
    const url =
      `https://en.wikipedia.org/w/api.php?action=query&list=search` +
      `&srsearch=${encodeURIComponent(theme)}&srnamespace=0&srlimit=30&format=json&formatversion=2`;
    const res = await fetch(url, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } });
    if (!res.ok) {
      if (res.status === 403 || res.status === 429) throw new Error(`wikimedia rate-limit (${res.status})`);
      console.warn(`[Backfill] search "${theme}": HTTP ${res.status} — skipping`);
      continue;
    }
    const data = await res.json();
    for (const m of data?.query?.search || []) {
      if (typeof m.title !== 'string') continue;
      searchTitles.push({ title: m.title, group: themeGroup });
    }
    await sleep(400);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/rate-limit/i.test(msg)) {
      console.warn(`[Backfill] rate-limited on search "${theme}" — continuing with remaining themes.`);
      continue;
    }
    console.warn(`[Backfill] search "${theme}" failed: ${msg}`);
  }
}
console.log(`[Backfill] search → ${searchTitles.length} titles (${searchThemes.length} themes)`);

// Assemble the candidate list: themed searches first (editorial relevance),
// then the random-feed long tail. Deterministic order within each source.
const GROUP_MATCH: Record<string, (c: { title: string; category: string; group: string }) => boolean> = {
  HISTORICAL_MYSTERY: () => true,
  SCIENTIFIC_PHENOMENON: () => true,
  BIOGRAPHICAL_INTRIGUE: (c) =>
    /disappear|impostor|hermit|double|identity|detective|murder|missing/i.test(c.title),
  CULTURAL_LORE: (c) =>
    /legend|myth|conspiracy|hoax|cryptid|folklore|curse|misconception|riddle|hoax|urban/i.test(c.title),
  // ADR-0010 groups: themed searches surface no people, so the --focus gate
  // stays open (same pattern as HISTORICAL_MYSTERY / SCIENTIFIC_PHENOMENON).
  LOST_INGENUITY: () => true,
  CELESTIAL_ODDITIES: () => true,
  INTERNET_FOLKLORE: () => true,
};

for (const entry of [
  ...searchTitles.map((s) => ({ title: s.title, group: s.group })),
  ...specialRandomTitles.map((t) => ({ title: t, group: catsThisRun[0].group })),
]) {
  const t = entry.title;
  if (candidates.length >= LIMIT * 4) break;
  if (t.startsWith('List of')) continue;
  const key = normKey(t);
  if (seen.has(key)) continue;
  seen.add(key);
  // Themed candidates carry their theme's narrative group (V1 audit,
  // Decision 5); the random-feed long tail falls back to the plan's first
  // active editorial category so the provenance column stays honest.
  const first = catsThisRun[0];
  const cand = { title: t, category: first.cat.replace(/^Category:/, ''), group: entry.group };
  // When a --focus slice is requested, keep only candidates whose title
  // plausibly fits that narrative group (the zero-fact 'Lake Superior'
  // ingest was the cost of an unfiltered supply line).
  const gate = FOCUS ? GROUP_MATCH[FOCUS] : undefined;
  if (gate && !gate(cand)) continue;
  candidates.push(cand);
}
walked = catsThisRun.length;
console.log(`[Backfill] ${candidates.length} candidate titles from ${walked} categories.`);

// ---------------------------------------------------------------------------
// Ingest: batched metadata → fetchWikipediaCard (full acceptance) → upsert
// (preserveDeck) → chapters (fire-and-forget style, best effort).
// ---------------------------------------------------------------------------
let ingested = 0;
let skippedDup = 0;
let rejected = 0;
let errors = 0;
let aborted = false;

for (let i = 0; i < candidates.length && ingested < LIMIT; i += 20) {
  if (aborted) break;
  const batch = candidates.slice(i, i + 20);
  let metaMap: Awaited<ReturnType<typeof fetchBatchTopicMetadata>>;
  try {
    metaMap = await fetchBatchTopicMetadata(batch.map((c) => c.title));
  } catch {
    metaMap = new Map(); // metadata is best-effort
  }
  for (const { title, category, group } of batch) {
    if (ingested >= LIMIT || aborted) break;
    try {
      const card = await fetchWikipediaCard(title, group as never, category, metaMap.get(title));
      if (!card) {
        rejected++;
        continue;
      }
      if (existingKeys.has(normKey(card.title))) {
        // Canonical-title redirect landed on an already-archived article.
        skippedDup++;
        continue;
      }
      if (!DRY_RUN) {
        await store.upsertCards([card], { preserveDeck: true });
        // Keep-reading chapters: same packaging as live ingest.
        // NOTE: the REST html endpoint resolves redirects, so canonicalise
        // via action=parse (already run inside fetchWikipediaCard) — use the
        // card's canonical title for the chapter article label.
        try {
          const { html } = await fetchArticleHtml(card.title);
          if (html) {
            const htmlCandidates = extractParagraphsFromMediaWikiHtml(html, card.title, 'wikipedia_html');
            const built = buildArticleChapters(htmlCandidates, deckTextsFromFacts(card.facts ?? []), {
              articleTitle: card.title,
            });
            if (built.length > 0) {
              await store.insertChapters(
                built.map((ch) => ({
                  topicId: card.id,
                  chapterIndex: ch.chapterIndex,
                  sectionTitle: ch.sectionTitle,
                  passages: ch.passages,
                  mediaUrl: null,
                  mediaType: null,
                  mediaAttribution: null,
                }))
              );
            }
          }
        } catch {
          // Chapters are best-effort — the deck is already in.
        }
      }
      existingKeys.add(normKey(card.title));
      ingested++;
      console.log(`  + (${ingested}/${LIMIT}) ${card.title} [${category}]${DRY_RUN ? ' (dry-run)' : ''}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/rate-limit|403|429/i.test(msg)) {
        console.warn(`[Backfill] Wikimedia rate-limited — aborting run cleanly (ingested=${ingested}).`);
        aborted = true;
        break;
      }
      errors++;
      console.warn(`  ! ${title}: ${msg}`);
    }
    await sleep(250);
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
  // Post-run dedupe: a 6h refresh may have committed the same titles while
  // this run was in flight (docs/v2/phase_7).
  const dedupe = await dedupeActiveTopics({ by: 'phase_7_backfill_post' });
  if (dedupe.retired.length > 0) console.log(`[Backfill] post-run dedupe retired ${dedupe.retired.length}`);
}

// JSON backup snapshot (docs/v2/phase_6 task 1.3): the permanent archive is
// always recoverable without Postgres — the server's daily timer covers
// steady state; a backfill run re-exports immediately so a fresh environment
// hydrates from disk without external API delays.
if (!DRY_RUN) {
  try {
    const payload = await store.exportSnapshot();
    const file = await exportArchiveSnapshot(payload);
    console.log(`[Backfill] JSON snapshot exported: ${file} (${store.size} topics)`);
  } catch (err: unknown) {
    console.warn('[Backfill] snapshot export failed:', err instanceof Error ? err.message : err);
  }
}

console.log(
  `[Backfill] done: ingested=${ingested} dupSkipped=${skippedDup} rejected=${rejected} errors=${errors}` +
    (aborted ? ' (aborted: rate-limit)' : '')
);
process.exit(0);
