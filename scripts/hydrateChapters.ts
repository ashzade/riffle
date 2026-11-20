/**
 * Full-catalog chapter hydration (Riffle V1 audit, Decision 5).
 *
 * Walks the permanent archive's ACTIVE English-Wikipedia topics that have
 * no `topic_chapters` rows yet, re-fetches the article HTML, and stores the
 * post-deck "Dive deeper" chapters (same extraction + exclusion pipeline as
 * live ingest: buildArticleChapters against the archived deck's fact texts).
 *
 * Usage:
 *   node --import tsx scripts/hydrateChapters.ts [--limit N]
 *
 * Idempotent: topics with existing chapters are skipped; chapter upserts
 * ride the (topic_id, chapter_index) unique index.
 */
import { config as loadEnv } from 'dotenv';
loadEnv({ quiet: true });

const pool = await import('../server/contentPool.ts');
const { getArchiveStore } = await import('../server/archiveStore.ts');
const { buildArticleChapters, deckTextsFromFacts } = await import('../server/chapterExtraction.ts');

const { fetchArticleHtml, extractParagraphsFromMediaWikiHtml } = pool;

const argv = process.argv.slice(2);
const limitIdx = argv.indexOf('--limit');
const LIMIT = limitIdx >= 0 ? Math.max(1, Math.floor(Number(argv[limitIdx + 1]) || 200)) : 200;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const store = getArchiveStore();
if (!store.dbEnabled) {
  console.error('[HydrateChapters] DB disabled (no SQL_HOST) — nothing to hydrate into.');
  process.exit(1);
}
await store.hydrate();

const active = store.getActiveTopics();
const targets = active.filter(
  (t) =>
    t.sourceUrl?.toLowerCase().includes('en.wikipedia.org/wiki/') &&
    store.getTopicChapterCount(t.id) === 0
);
console.log(
  `[HydrateChapters] ${active.length} active topics; ${targets.length} missing chapters; targeting up to ${LIMIT}.`
);

let hydrated = 0;
let empty = 0;
let failed = 0;
let aborted = false;

for (const topic of targets) {
  if (hydrated >= LIMIT || aborted) break;
  try {
    const { html } = await fetchArticleHtml(topic.title);
    if (!html) {
      empty++;
      continue;
    }
    const htmlCandidates = extractParagraphsFromMediaWikiHtml(html, topic.title, 'wikipedia_html');
    // Exclude passages the archived deck already told (fact texts come from
    // the stored card payload).
    const payload = await store.getTopicCardPayload(topic.id);
    const deckTexts = deckTextsFromFacts(payload?.facts ?? []);
    const built = buildArticleChapters(htmlCandidates, deckTexts, { articleTitle: topic.title });
    if (built.length === 0) {
      empty++;
      continue;
    }
    await store.insertChapters(
      built.map((ch) => ({
        topicId: topic.id,
        chapterIndex: ch.chapterIndex,
        sectionTitle: ch.sectionTitle,
        passages: ch.passages,
        mediaUrl: null,
        mediaType: null,
        mediaAttribution: null,
      }))
    );
    hydrated++;
    if (hydrated % 10 === 0) {
      console.log(`[HydrateChapters] ${hydrated}/${LIMIT} topics hydrated (${empty} empty, ${failed} failed).`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/403|429|rate.?limit/i.test(msg)) {
      console.warn(`[HydrateChapters] Wikimedia rate-limit — aborting cleanly: ${msg}`);
      aborted = true;
      break;
    }
    failed++;
  }
  await sleep(250);
}

console.log(
  `[HydrateChapters] done: ${hydrated} hydrated, ${empty} empty (no post-deck sections), ${failed} failed${aborted ? ' (aborted)' : ''}.`
);
