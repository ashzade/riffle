/**
 * CLI: check pool cards against Wikipedia's latest revision IDs and queue stale decks for rebuild.
 *
 *   npm run deck:revisions
 *   npm run deck:revisions -- --dry-run
 *   npm run deck:revisions -- --limit 100
 *   npm run deck:revisions -- --print-urls
 *
 * Reads `DATA_DIR` just like `scripts/deck-import.ts`, so a spot check can target a scratch pool.
 */

import { checkDeckRevisions } from '../server/deckPipeline/revisionWatcher.js';

const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const printUrls = argv.includes('--print-urls');

let limit = 500;
const limitIdx = argv.indexOf('--limit');
if (limitIdx !== -1 && argv[limitIdx + 1]) {
  const parsed = Number(argv[limitIdx + 1]);
  if (!Number.isFinite(parsed) || parsed < 1) {
    console.error('--limit must be a positive number');
    process.exit(2);
  }
  limit = Math.floor(parsed);
}

const { initContentPool } = await import('../server/contentPool.ts');
await initContentPool();

const report = await checkDeckRevisions({ dryRun, limit });

if (printUrls) {
  for (const item of report.stale) {
    console.log(item.sourceUrl);
  }
  process.exit(report.errors.length > 0 && report.checked === 0 ? 1 : 0);
}

console.log(
  `checked ${report.checked} stamped deck(s)${dryRun ? ' (dry run)' : ''}: ` +
    `${report.upToDate} up to date, ${report.staleFound} stale ` +
    `(${report.newlyQueued} newly queued), ${report.resolved} resolved, ${report.skipped} skipped`
);

for (const item of report.stale) {
  console.log(
    `  stale  ${item.title}  ${item.currentRevisionId} -> ${item.latestRevisionId}  [${item.status}]`
  );
  console.log(`         ${item.sourceUrl}`);
}

for (const err of report.errors) {
  console.error(`  error  ${err}`);
}

if (!dryRun) {
  console.log(`\nqueue: ${report.queuePath}`);
}

process.exit(report.errors.length > 0 && report.checked === 0 ? 1 : 0);
