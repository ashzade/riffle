/**
 * CLI: import published deck-pipeline documents (docs/v2/riffle-deck-pipeline.md §8) into
 * the app's pool, so a deck the pipeline produced can be read in the app.
 *
 *   npm run deck:import -- riffle-pipeline/out/golden/<stamp>     # a golden run directory
 *   npm run deck:import -- riffle-pipeline/out/published          # the standing published dir
 *   npm run deck:import -- riffle-pipeline/out/golden/<stamp> --dry-run
 *   npm run deck:import -- some/deck.json --add-only              # do not supersede live cards
 *
 * Point it at a run directory and it finds `<run>/published/*.json`; the per-deck working
 * files beside it (`deck.repaired.json`, `review-queue.json`) are pipeline internals with a
 * different shape and are never read. `--dry-run` runs every check, including the safety
 * gate, and publishes nothing — which is how to see what would be refused and why. (It still
 * initialises the pool, which writes the pool file; aim `DATA_DIR` at a scratch directory to
 * keep a look at the output off live content.)
 *
 * A deck replaces the card of the same title, because that is the point of the bridge: the
 * curated deck is the better version of the topic the category harvest reached first. Use
 * `--add-only` to publish only topics the app has never served.
 *
 * `DATA_DIR` is respected, so a spot check can be aimed at a scratch pool:
 *   DATA_DIR=/tmp/riffle-check npm run deck:import -- riffle-pipeline/out/golden/<stamp>
 */

import { discoverDeckDocuments, importDeckDocuments } from '../server/deckPipeline/index.js';

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((arg) => arg.startsWith('--')));
const targets = argv.filter((arg) => !arg.startsWith('--'));

if (targets.length === 0) {
  console.error(
    'usage: npm run deck:import -- <published-dir | deck.json> [...] [--dry-run] [--add-only] [--force]'
  );
  process.exit(2);
}

if (flags.has('--replace')) {
  console.log('--replace is now the default behaviour (a deck supersedes the card of its title); nothing to do.');
}

const dryRun = flags.has('--dry-run');
const APP_ORIGIN = process.env.APP_ORIGIN || 'http://localhost:3000';

// The pool is a file-backed in-memory array; without this the merge would persist a pool
// containing only the imported cards and drop everything else (see initContentPool).
const { initContentPool } = await import('../server/contentPool.ts');
await initContentPool();

const paths = targets.flatMap((target) => discoverDeckDocuments(target));
if (paths.length === 0) {
  console.error(
    `no published deck documents under ${targets.join(', ')}\n` +
      'expected <run>/published/<slug>.json — a run whose every article failed publishes nothing.'
  );
  process.exit(1);
}

console.log(`${paths.length} document(s) under ${targets.join(', ')}${dryRun ? ' (dry run)' : ''}\n`);

const report = await importDeckDocuments(paths, {
  dryRun,
  addOnly: flags.has('--add-only'),
  force: flags.has('--force'),
});

const width = Math.max(0, ...report.imported.map((entry) => entry.title.length));
for (const entry of report.imported) {
  console.log(`  ${dryRun ? 'would import' : 'imported'}  ${entry.title.padEnd(width)}  ${entry.cards} cards`);
  console.log(`  ${' '.repeat(13)}  ${APP_ORIGIN}/?t=${entry.cardId}`);
}

// What `--force` overrode. A forced import that printed no warning would be indistinguishable
// from a published deck, and the whole point of the flag is to look at something unpublished.
for (const warning of report.warnings) {
  console.log(`\n  ! ${warning}`);
}

if (report.added || report.replaced) {
  console.log(`\npool: +${report.added} new, ${report.replaced} replaced. A running dev server picks them up on its own; restart it to see them immediately.`);
}
if (report.unchanged > 0) {
  console.log(`\n${report.unchanged} already in the pool, unchanged — not re-checked, not rewritten.`);
}

if (report.skipped.length > 0) {
  for (const entry of report.skipped) console.log(`\nskipped ${entry.path}: ${entry.reason}`);
}

if (report.refused.length > 0) {
  console.log(`\nrefused ${report.refused.length} of ${paths.length}:`);
  for (const entry of report.refused) {
    console.log(`  ${(entry.title || entry.path).trim()}`);
    for (const reason of entry.reasons) console.log(`      · ${reason}`);
  }
  console.log('\nA refusal is the pipeline telling you something about its own output, or the app');
  console.log('telling you the deck is too short to render as a deck. `--force` publishes anyway,');
  console.log('for a local look only; it does not make the deck publishable.');
}

process.exit(report.imported.length === 0 && report.refused.length === 0 ? 1 : 0);
