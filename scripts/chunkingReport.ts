/**
 * Chunking acceptance report (docs/v2/chunking-rules.md §D):
 *
 *   "Run the new chunker on 200 random topics, report the failure rate before
 *    and after, and show me 20 decks end to end."
 *
 * BEFORE = the legacy behaviour the PRD replaces: a naive split on terminal
 * punctuation + space, no abbreviation/paren/quote protection, no cleaning, no
 * word/sentence bound, no §C checks.
 * AFTER  = chunkIntoCards (whole sentences, ≤60 words, ≤3 sentences, §C gate).
 *
 * Every card either pipeline produces is scored against the PRD's own rules:
 *   §A1  card over 60 words                        (length bound)
 *   §B6  card over 3 sentences                     (consecutive-sentence cap)
 *   §C   validateCard failures (start/end/balance/leading punct/" 's"/
 *        double space/empty brackets/subject+verb) — the deterministic gate
 *   §B7  card opens with a pronoun / an opening connective with nothing to
 *        respond to — the deterministic reader-test triggers
 *
 * Failure rate = cards failing at least one check / cards emitted. A card the
 * AFTER pipeline REJECTS before emission is counted as a drop, not a failure —
 * the reader never sees it.
 *
 * Deck publishing (§B rule 8) is measured with buildDeck: a topic publishes
 * only when ≥5 cards pass the reader test after repair.
 *
 * Corpus: the local archive snapshot + JSON content pool (offline; no DB).
 * Topics are sampled with a seeded shuffle so the report is reproducible.
 *
 * Usage:
 *   npm run chunking:report
 *   npm run chunking:report -- --limit 200 --show 20 --seed 42
 *   npm run chunking:report -- --titles "Tichborne case,Firmament"  # exact topics
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chunkIntoCards, validateCard, countWords, segmentSentences } from '../src/utils/cardChunking.js';
import { buildDeck, OPENING_PRONOUN_RE, OPENING_CONNECTIVE_RE } from '../src/utils/cardFlow.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const argv = process.argv.slice(2);
const flagValue = (flag: string, fallback: number): number => {
  const i = argv.indexOf(flag);
  return i >= 0 ? Math.max(0, Number(argv[i + 1]) || 0) : fallback;
};
const LIMIT = flagValue('--limit', 200) || 200;
const SHOW = flagValue('--show', 20) || 20;
const SEED = flagValue('--seed', 42);
const TITLES = (argv[argv.indexOf('--titles') + 1] || '')
  .split(',')
  .map((t) => t.trim().toLowerCase())
  .filter(Boolean);

// ---------------------------------------------------------------------------
// Corpus
// ---------------------------------------------------------------------------

interface Sample {
  title: string;
  text: string;
  hasFlowingDeck: boolean;
}

function readJson(path: string): unknown {
  try {
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
  } catch {
    return null;
  }
}

/** Deck/article body available for a stored card: hook + facts in order. */
function cardText(c: any): string {
  const parts: string[] = [];
  if (c?.hookSection?.rawText) parts.push(String(c.hookSection.rawText));
  for (const f of c?.facts || []) if (f?.text) parts.push(String(f.text));
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function loadCorpus(): Sample[] {
  const byTitle = new Map<string, Sample>();
  const add = (c: any) => {
    if (!c?.title) return;
    const key = String(c.title).toLowerCase();
    if (byTitle.has(key)) return;
    const text = cardText(c);
    if (text.split(/\s+/).length < 40) return; // too short to chunk meaningfully
    byTitle.set(key, {
      title: String(c.title),
      text,
      hasFlowingDeck: Array.isArray(c.deck) && c.deck.length > 0,
    });
  };

  const snapshot = readJson(resolve(ROOT, 'data/archive-snapshot.json')) as any;
  for (const c of snapshot?.cards || []) add(c);
  const pool = readJson(resolve(ROOT, 'data/contentPool.json')) as any;
  for (const c of Array.isArray(pool) ? pool : []) add(c);

  return [...byTitle.values()];
}

/** Deterministic shuffle so the same --seed replays the same sample. */
function seededShuffle<T>(items: T[], seed: number): T[] {
  let s = seed >>> 0 || 1;
  const rand = () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5; s >>>= 0;
    return s / 0xffffffff;
  };
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ---------------------------------------------------------------------------
// BEFORE: the legacy naive chunker the PRD replaces (split on ". ", no rules)
// ---------------------------------------------------------------------------

function legacyChunk(text: string): string[] {
  // A naive split on terminal punctuation followed by whitespace — exactly the
  // "split on '. '" behaviour chunking-rules.md replaces. No abbreviation,
  // decimal, paren, or quote protection; no length or sentence bounds; no
  // checks; nothing is skipped or rejected.
  return text
    .split(/(?<=[.!?]["'’”\])\]]*)\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

interface CardFailure {
  over60Words: boolean;
  over3Sentences: boolean;
  openingPronoun: boolean;
  openingConnective: boolean;
  automaticChecks: string[]; // §C validateCard failures
}

function scoreCard(cardText: string): CardFailure {
  // Sentence counting uses the REAL segmenter (rule 2): a card's sentence
  // structure is defined by abbreviations/quotes/parens-aware segmentation,
  // not by naive ". " splits that would miscount quoted speech.
  const sentences = segmentSentences(cardText);
  const fails = validateCard({ text: cardText, sentences: sentences.length ? sentences : [cardText] });
  const first = sentences[0] || cardText;
  return {
    over60Words: countWords(cardText) > 60,
    over3Sentences: sentences.length > 3,
    openingPronoun: OPENING_PRONOUN_RE.test(first.trim()),
    openingConnective: OPENING_CONNECTIVE_RE.test(first.trim()),
    automaticChecks: fails,
  };
}

const failing = (f: CardFailure) =>
  f.over60Words || f.over3Sentences || f.openingPronoun || f.openingConnective || f.automaticChecks.length > 0;

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const corpus = loadCorpus();
if (corpus.length === 0) {
  console.error('[chunkingReport] no corpus — data/archive-snapshot.json / data/contentPool.json missing.');
  process.exit(1);
}

const sampled = (
  TITLES.length > 0
    ? corpus.filter((c) => TITLES.some((t) => c.title.toLowerCase().includes(t)))
    : seededShuffle(corpus, SEED)
).slice(0, LIMIT);

console.log(`[chunkingReport] corpus=${corpus.length} sampled=${sampled.length} seed=${SEED}\n`);

let beforeCards = 0;
let beforeFails = 0;
let afterCards = 0;
let afterFails = 0;
let afterDropped = 0;
const beforeReasons = new Map<string, number>();
const afterReasons = new Map<string, number>();
let publishable = 0;
let deckBacked = 0;

const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) || 0) + 1);

const deckResults: { title: string; cards: string[]; published: boolean }[] = [];

for (const sample of sampled) {
  // ---- BEFORE (legacy naive splitting) ----
  for (const card of legacyChunk(sample.text)) {
    beforeCards++;
    const f = scoreCard(card);
    if (failing(f)) {
      beforeFails++;
      if (f.over60Words) bump(beforeReasons, 'over 60 words (§A1)');
      if (f.over3Sentences) bump(beforeReasons, 'over 3 sentences (§B6)');
      if (f.openingPronoun) bump(beforeReasons, 'opens with a pronoun (§B7)');
      if (f.openingConnective) bump(beforeReasons, 'opens with a connective (§B7)');
      for (const c of f.automaticChecks) bump(beforeReasons, `§C: ${c}`);
    }
  }

  // ---- AFTER (the new chunker: skip too-long, ≤3 sentences, §C gate) ----
  const newCards = chunkIntoCards(sample.text, { articleTitle: sample.title });
  const rawCards = chunkIntoCards(sample.text, { validate: false, articleTitle: sample.title });
  afterDropped += rawCards.length - newCards.length; // §C rejections (reader never sees them)
  for (const card of newCards) {
    afterCards++;
    const f = scoreCard(card);
    if (failing(f)) {
      afterFails++;
      if (f.over60Words) bump(afterReasons, 'over 60 words (§A1)');
      if (f.over3Sentences) bump(afterReasons, 'over 3 sentences (§B6)');
      if (f.openingPronoun) bump(afterReasons, 'opens with a pronoun (§B7)');
      if (f.openingConnective) bump(afterReasons, 'opens with a connective (§B7)');
      for (const c of f.automaticChecks) bump(afterReasons, `§C: ${c}`);
    }
  }

  // ---- Deck publishing (§B rule 8: ≥5 passing cards) ----
  const deck = buildDeck(sample.text, sample.title);
  if (deck.published) publishable++;
  if (sample.hasFlowingDeck) deckBacked++;
  deckResults.push({ title: sample.title, cards: deck.cards.map((c) => c.text), published: deck.published });
}

const pct = (n: number, d: number) => (d === 0 ? '—' : `${((100 * n) / d).toFixed(1)}%`);

console.log('=== FAILURE RATE — BEFORE vs AFTER (chunking-rules.md §D) ===\n');
console.log(`BEFORE (naive split):  ${beforeFails}/${beforeCards} cards fail a PRD check  (${pct(beforeFails, beforeCards)})`);
console.log(`AFTER  (new chunker):  ${afterFails}/${afterCards} cards fail a PRD check  (${pct(afterFails, afterCards)})`);
console.log(`AFTER  rejected at the §C gate before emission: ${afterDropped} cards (dropped, never shown)\n`);

console.log('BEFORE failure breakdown:');
for (const [k, v] of [...beforeReasons].sort((a, b) => b[1] - a[1])) console.log(`  ${String(v).padStart(5)}  ${k}`);
console.log('AFTER failure breakdown:');
if (afterReasons.size === 0) console.log('      (none — every emitted card passes the deterministic checks)');
for (const [k, v] of [...afterReasons].sort((a, b) => b[1] - a[1])) console.log(`  ${String(v).padStart(5)}  ${k}`);

console.log(`\nDeck publishing (buildDeck, ≥5 passing cards): ${publishable}/${sampled.length} topics publishable (${pct(publishable, sampled.length)})`);
console.log(`Topics already carrying a published flowing deck in the store: ${deckBacked}/${sampled.length}`);

console.log(`\n=== ${Math.min(SHOW, deckResults.length)} DECKS END TO END ===`);
for (const d of deckResults.slice(0, SHOW)) {
  console.log(`\n--- ${d.title}  [${d.published ? 'PUBLISH' : 'NOT PUBLISHED'} — ${d.cards.length} card(s)] ---`);
  d.cards.forEach((c, i) => console.log(`  ${i + 1}. ${c}`));
}
