/**
 * CLI: inspect and resolve the Content Sourcing human review queue
 * (docs/content_sourcing_prd.md §5).
 *
 *   npm run sourcing:review                 # list the queue
 *   npm run sourcing:review -- approve 3    # approve item #3
 *   npm run sourcing:review -- reject 2     # reject item #2
 *
 * Approving builds the card and publishes it into the pool; rejecting records
 * a permanent registry entry so the item is never re-sampled.
 */

import { getSourcingReviewQueue, decideSourcingReview } from '../server/sourcing/index.js';

// Approving persists through mergeCardsIntoPool, which writes the whole in-memory pool to
// disk. Without loading it first, approving one item replaces data/contentPool.json with a
// pool of one. (Same reason safetySweep.ts calls this.)
const { initContentPool } = await import('../server/contentPool.ts');

const [command, arg] = process.argv.slice(2);
if (command === 'approve') await initContentPool();
const queue = getSourcingReviewQueue();

if (!command) {
  if (queue.length === 0) {
    console.log('Review queue is empty. Run `npm run sourcing:run` first.');
    process.exit(0);
  }
  console.log(`Review queue (${queue.length} pending):\n`);
  queue.forEach((item, i) => {
    console.log(`${String(i + 1).padStart(2)}. [${item.source}] ${item.title} (${item.wordCount}w, ${item.license})`);
    console.log(`    ${item.text.slice(0, 140)}${item.text.length > 140 ? '…' : ''}`);
    console.log(`    ${item.url}\n`);
  });
  console.log('Commands: approve <n> | reject <n>');
  process.exit(0);
}

const index = Number(arg) - 1;
if (!Number.isInteger(index) || index < 0 || index >= queue.length) {
  console.error(`Invalid item number: ${arg} (queue has ${queue.length} items)`);
  process.exit(1);
}

const item = queue[index];
const decision = command === 'approve' || command === 'reject' ? command : null;
if (!decision) {
  console.error(`Unknown command: ${command} (use approve|reject)`);
  process.exit(1);
}

const result = await decideSourcingReview(item.source, item.itemId, decision);
if (!result.ok) {
  console.error(`Failed: ${result.error}`);
  process.exit(1);
}
console.log(
  decision === 'approve'
    ? `Approved "${item.title}" → published as card ${result.card?.id.slice(0, 12)}…`
    : `Rejected "${item.title}" — will never be re-sampled.`
);
