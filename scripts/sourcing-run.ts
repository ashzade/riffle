/**
 * CLI: run one Content Sourcing pipeline pass (docs/content_sourcing_prd.md §9).
 *
 *   npm run sourcing:run            # one pass with the configured target
 *   TARGET=20 npm run sourcing:run  # override the per-run target
 *   ROUND=3 npm run sourcing:run    # (reserved) start at a specific round
 *
 * Prints the funnel (fetched → filtered → accepted) and the routing outcome
 * (published vs queued for review). Useful for tuning blocklists against
 * logs/sourcing_rejections.jsonl without touching a live pool.
 */

import { loadSourcingConfig, runSourcingPipeline, refreshSourcedContent } from '../server/sourcing/index.js';

const target = process.env.TARGET ? Number(process.env.TARGET) : undefined;
const dryRun = process.argv.includes('--dry-run');

const cfg = loadSourcingConfig();
console.log(`[sourcing:run] config: target=${cfg.targetCardsPerRun} maxRounds=${cfg.maxRounds} window=${cfg.minWords}–${cfg.maxWords}w`);
for (const [name, s] of Object.entries(cfg.sources)) {
  console.log(`[sourcing:run]   ${name}: enabled=${s.enabled} mode=${s.mode}`);
}

if (dryRun) {
  // Filter-only pass: run the pipeline but do not publish/queue anything.
  const result = await runSourcingPipeline(cfg, { targetCardsPerRun: target });
  console.log('\n[sourcing:run] DRY RUN — funnel:');
  for (const s of result.stats) {
    const rejected = Object.entries(s.rejected)
      .map(([k, v]) => `${k}=${v}`)
      .join(' ');
    console.log(`  ${s.source}: fetched=${s.fetched} rounds=${s.rounds} duplicates=${s.duplicates} rejected{${rejected || '—'}} accepted=${s.accepted}`);
  }
  console.log(`[sourcing:run] accepted (not published): ${result.accepted.length}`);
  for (const item of result.accepted) {
    console.log(`  • [${item.source}] ${item.title} (${item.wordCount}w) — ${item.text.slice(0, 90)}…`);
  }
} else {
  const result = await refreshSourcedContent({ targetCardsPerRun: target });
  console.log(
    `[sourcing:run] done: ${result.accepted} accepted → ${result.published} published, ${result.queuedForReview} queued for review`
  );
}
