/**
 * Repair stored decks that repeat the same sentence on a card.
 *
 *   npm run deck:repair            # dry run — report only
 *   npm run deck:repair -- --write # rewrite data/contentPool.json (backup first)
 *
 * Root cause (fixed in src/utils/cardFlow.ts `reassembleProse`): the deck input
 * concatenated every extraction candidate, and the extractor emits overlapping
 * variants of a paragraph (each sentence alone + each adjacent pair), so
 * sentences landed on a card twice. Already-harvested topics keep the damage in
 * their stored deck, so this pass collapses repeated sentences in place.
 *
 * Archive rows are rebuilt from the same card content by the normal ingest path
 * (`syncCardsToDatabase` / archive backfill) — run that after --write if the
 * database is enabled.
 */
import { config as loadEnv } from 'dotenv';
loadEnv({ quiet: true });

import fs from 'fs';
import path from 'path';

import { repairRepeatedSentences } from '../server/deckRepair.ts';
import type { RiffleCard } from '../server/types.ts';

const DATA_DIR = process.env.DATA_DIR || path.resolve(process.cwd(), 'data');
const POOL_FILE = path.resolve(DATA_DIR, 'contentPool.json');

const write = process.argv.includes('--write');

if (!fs.existsSync(POOL_FILE)) {
  console.error(`[DeckRepair] no pool file at ${POOL_FILE}`);
  process.exit(1);
}

const pool = JSON.parse(fs.readFileSync(POOL_FILE, 'utf-8')) as RiffleCard[];
const { cards, summary } = repairRepeatedSentences(pool);
console.log(
  `[DeckRepair] ${summary.topicsTouched}/${pool.length} topic(s): ` +
    `${summary.cardsRepaired} deck card(s) rewritten, ${summary.cardsDropped} dropped, ` +
    `${summary.factsRepaired} fact slide(s) and ${summary.takeawaysRepaired} takeaway(s) cleaned.`
);
if (summary.titles.length) {
  console.log(`[DeckRepair] topics: ${summary.titles.slice(0, 25).join(', ')}${summary.titles.length > 25 ? ' …' : ''}`);
}

if (!write) {
  console.log('[DeckRepair] dry run (pass --write to apply).');
  process.exit(0);
}

if (!summary.topicsTouched) {
  console.log('[DeckRepair] nothing to change.');
  process.exit(0);
}

const backup = `${POOL_FILE}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
fs.copyFileSync(POOL_FILE, backup);
fs.writeFileSync(POOL_FILE, JSON.stringify(cards, null, 2), 'utf-8');
console.log(`[DeckRepair] wrote ${POOL_FILE} (backup: ${backup})`);
process.exit(0);
