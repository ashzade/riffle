/**
 * Content Sourcing pipeline tests (docs/content_sourcing_prd.md §9):
 * filter logic, dedupe/registry, card construction, and the pipeline funnel
 * (with injected fetchers — no network).
 */
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';

import {
  countWords,
  isLengthOk,
  blocklistHit,
  hasNarrativeCue,
  isDisambiguationText,
  boringOpener,
  blockedCategory,
  runCheapFilters,
} from '../server/sourcing/filters.js';
import { loadSourcingConfig, DEFAULT_SOURCING_CONFIG, SourcingConfig } from '../server/sourcing/config.js';
import {
  isKnown,
  mark,
  retireCard,
  registryKey,
  _resetRegistryCache,
} from '../server/sourcing/registry.js';
import { buildSourcedCard, sourceCardId } from '../server/sourcing/cardBuilder.js';
import { runSourcingPipeline } from '../server/sourcing/pipeline.js';
import {
  enqueueItems,
  pendingItems,
  dequeueItem,
  _resetQueueCache,
} from '../server/sourcing/reviewQueue.js';
import { htmlToText } from '../server/sourcing/sources.js';
import { SourcedCandidate, SourcingSourceName } from '../server/sourcing/types.js';
import { DATA_DIR, LOG_DIR } from '../server/paths.js';
import { cleanCard } from '../server/contentPool.js';
import { transformCardToTopic } from '../src/services/feedService.js';
import { buildTopicDeck, isDeckComplete, meetsMinFactCards } from '../src/utils/topicDeck.js';
import { RiffleCard } from '../server/types.js';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const cfg: SourcingConfig = {
  ...DEFAULT_SOURCING_CONFIG,
  // Deterministic test window
  minWords: 40,
  maxWords: 70,
};

/** A 50-word passage that passes every cheap filter. */
const GOOD_TEXT =
  'The lighthouse was built in 1852 to guide ships through a dangerous stretch of ' +
  'coast where many vessels had been lost. Its original lamp burned whale oil, and ' +
  'the keeper recorded every arrival in a small leather log. Despite storms that ' +
  'damaged the tower twice, it remained in service until automated in 1974, when ' +
  'the last keeper finally retired after forty years of watching the sea.';

function makeCandidate(overrides: Partial<SourcedCandidate> & { itemId: string }): SourcedCandidate {
  return {
    source: 'simple-wiki',
    title: 'Test Page',
    url: 'https://simple.wikipedia.org/wiki/Test_Page',
    text: GOOD_TEXT,
    wordCount: countWords(GOOD_TEXT),
    license: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    attribution: 'Via Simple English Wikipedia (CC BY-SA 4.0)',
    ...overrides,
  };
}

// Isolate registry/queue/log state per test (the files persist in the temp
// DATA_DIR across runs, so remove them for idempotency).
beforeEach(() => {
  for (const file of [path.join(DATA_DIR, 'sourcedItems.json'), path.join(DATA_DIR, 'reviewQueue.json')]) {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // best-effort
    }
  }
  try {
    fs.rmSync(path.join(LOG_DIR, 'sourcing_rejections.jsonl'), { force: true });
  } catch {
    // best-effort
  }
  _resetRegistryCache();
  _resetQueueCache();
});

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

test('countWords counts whitespace-separated tokens', () => {
  assert.equal(countWords('one two  three'), 3);
  assert.equal(countWords('  '), 0);
});

test('length filter enforces the 40–70 window, never trimming', () => {
  const short = Array(39).fill('word').join(' ');
  const min = Array(40).fill('word').join(' ');
  const max = Array(70).fill('word').join(' ');
  const long = Array(71).fill('word').join(' ');
  assert.equal(isLengthOk(short, cfg), false);
  assert.equal(isLengthOk(min, cfg), true);
  assert.equal(isLengthOk(max, cfg), true);
  assert.equal(isLengthOk(long, cfg), false);
});

test('blocklist uses word stems: matches inflections, not substrings', () => {
  const list = ['torture', 'kill', 'bombing', 'war crime', 'self-harm'];
  assert.ok(blocklistHit('The prisoner was tortured for days', list), 'stem matches inflection');
  assert.ok(blocklistHit('The tortoise shell is hard', list) === null, 'no substring match');
  assert.ok(blocklistHit('He killed the dragon', list), 'kill → killed');
  assert.ok(blocklistHit('The bombing destroyed the city', list));
  assert.ok(blocklistHit('The war crime was never prosecuted', list), 'multi-word phrase');
  assert.ok(blocklistHit('A peaceful garden', list) === null);
});

test('narrative cue words include multi-word phrases', () => {
  const cues = ['led to', 'because', 'however'];
  assert.ok(hasNarrativeCue('This design led to a new industry', cues));
  assert.ok(hasNarrativeCue('It rained because of the storm front', cues));
  assert.ok(!hasNarrativeCue('The page lists several items in a table', cues));
});

test('disambiguation detection', () => {
  assert.ok(isDisambiguationText('Boston may refer to the city or the river.'));
  assert.ok(!isDisambiguationText('Boston is a city in Massachusetts.'));
});

test('boring openers catch generic encyclopedic filler', () => {
  const patterns = cfg.boringOpenerPatterns;
  assert.ok(boringOpener('Foo is a village in the Czech Republic. It has a church.', patterns));
  assert.ok(
    boringOpener('John Smith is a former professional footballer who played for ten clubs.', patterns)
  );
  assert.ok(!boringOpener('The lighthouse was built in 1852 to guide ships.', patterns));
});

test('category blocklist: substring match, year-of-death stays eligible', () => {
  const list = cfg.wikiCategoryBlocklist;
  assert.ok(blockedCategory(['Category:People', 'Category:Suicides in 1990'], list));
  assert.ok(blockedCategory(['Category:Living people'], list));
  // Historical figures must remain eligible (PRD §6).
  assert.equal(blockedCategory(['Category:People', 'Category:Deaths in 1543'], list), null);
  assert.equal(blockedCategory(['Category:Inventions'], list), null);
});

test('runCheapFilters returns first failure in priority order', () => {
  assert.deepEqual(runCheapFilters('', cfg, { source: 'wiki' }), { ok: false, reason: 'empty' });
  const short = Array(10).fill('x').join(' ');
  assert.deepEqual(runCheapFilters(short, cfg, { source: 'wiki' }), { ok: false, reason: 'length' });
  const blocked =
    'The account describes a massacre in detail, and the torture of prisoners is described at length. The text is graphic and disturbing, and most readers would find it deeply upsetting to encounter in a casual browsing session on a quiet afternoon.';
  // 41 words — inside the window, so the blocklist is what fires
  assert.deepEqual(runCheapFilters(blocked, cfg, { source: 'wiki' }), { ok: false, reason: 'blocklist' });
  const disambig =
    'Boston may refer to the city, the river, or the bridge. It is a name that appears in many ' +
    'different contexts across the country, and readers who arrive here were likely looking for ' +
    'one of several distinct subjects that share the same short title in everyday use today.';
  const disambigRes = runCheapFilters(disambig, cfg, { source: 'wiki' });
  assert.equal(disambigRes.ok ? null : disambigRes.reason, 'disambiguation');
  assert.deepEqual(runCheapFilters(GOOD_TEXT, cfg, { source: 'wiki' }), { ok: true });
});

test('museum blocklist applies to museum source only', () => {
  // 'skull' is museum-blocklisted but not in the general text blocklist, so
  // the museum filter is what fires.
  const text =
    'This painting depicts a skull on a shelf, painted with careful detail. The artist worked in oil on canvas, and the brushwork is remarkable for its period, revealing a careful hand that spent many quiet months completing the background alone.';
  assert.ok(countWords(text) >= cfg.minWords, 'test text is inside the word window');
  const museumRes = runCheapFilters(text, cfg, { source: 'museum' });
  assert.equal(museumRes.ok ? null : museumRes.reason, 'museum_blocklist');
  // Same text from a wiki source is not museum-blocklisted (its own filters apply).
  const wikiResult = runCheapFilters(text, cfg, { source: 'wiki' });
  assert.notEqual(wikiResult.ok ? null : wikiResult.reason, 'museum_blocklist');
});

test('htmlToText strips markup and decodes entities', () => {
  assert.equal(
    htmlToText('<p>The vase is <i>Attic</i> &amp; was found near &quot;the hill&quot;.</p>'),
    'The vase is Attic & was found near "the hill".'
  );
});

// ---------------------------------------------------------------------------
// Registry (dedupe)
// ---------------------------------------------------------------------------

test('registry: permanent rejections are never re-processed', () => {
  mark('simple-wiki', '111', 'rejected', { reason: 'blocklist', title: 'T' });
  assert.ok(isKnown('simple-wiki', '111'));
  mark('simple-wiki', '222', 'published', { title: 'T', cardId: 'abc' });
  assert.ok(isKnown('simple-wiki', '222'));
  mark('simple-wiki', '333', 'retired', { title: 'T', cardId: 'def' });
  assert.ok(isKnown('simple-wiki', '333'));
  assert.ok(!isKnown('simple-wiki', '999'));
});

test('registry: length rejections expire after the TTL', () => {
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const past = new Date(Date.now() - 86_400_000).toISOString();
  mark('simple-wiki', '444', 'rejected', { reason: 'length', expiresAt: future });
  mark('simple-wiki', '555', 'rejected', { reason: 'length', expiresAt: past });
  assert.ok(isKnown('simple-wiki', '444'), 'unexpired length rejection blocks re-sampling');
  assert.ok(!isKnown('simple-wiki', '555'), 'expired length rejection allows re-sampling');
});

test('registry: retireCard retires published entries by card id', () => {
  mark('cleveland', '777', 'published', { title: 'Vase', cardId: 'card-777' });
  assert.ok(retireCard('card-777'));
  assert.ok(isKnown('cleveland', '777'));
});

test('registry: keys are source-scoped', () => {
  assert.notEqual(registryKey('simple-wiki', '123'), registryKey('en-wiki', '123'));
  mark('simple-wiki', '123', 'rejected', { reason: 'blocklist' });
  assert.ok(!isKnown('en-wiki', '123'), 'same pageid on another wiki is a different item');
});

// ---------------------------------------------------------------------------
// Card construction
// ---------------------------------------------------------------------------

test('buildSourcedCard: verbatim text, zero facts, single declared slide', () => {
  const item = makeCandidate({ itemId: '12345' });
  const card = buildSourcedCard(item);

  assert.equal(card.hookSection.rawText, item.text, 'text is byte-for-byte');
  assert.equal(card.facts.length, 0);
  assert.equal(card.declaredCardCount, 1);
  assert.equal(card.metadata.sourceOrigin, 'verbatim');
  assert.equal(card.metadata.sourceName, 'simple-wiki');
  assert.equal(card.license, 'CC BY-SA 4.0');
  assert.ok(card.leadAttribution, 'attribution present');
  assert.ok(card.id.length === 64, 'sha-256 id');
  assert.equal(card.id, sourceCardId(item), 'stable id');
});

test('buildSourcedCard: stable id across builds (dedupe is exact)', () => {
  const a = buildSourcedCard(makeCandidate({ itemId: '1' }));
  const b = buildSourcedCard(makeCandidate({ itemId: '1' }));
  const c = buildSourcedCard(makeCandidate({ itemId: '2' }));
  assert.equal(a.id, b.id);
  assert.notEqual(a.id, c.id);
});

test('cleanCard rejects single-card verbatim stubs via the 5-fact floor (V1 Decision 3)', () => {
  // The verbatim bypass is retired: a factless single-slide stub runs the
  // standard pipeline and is rejected instead of surviving pool cleanup on
  // its sourceOrigin flag.
  const longText =
    Array.from({ length: 120 }, (_, i) => `Sentence number ${i} carries a [1] citation marker and plain words.`).join(' ');
  const item = makeCandidate({ itemId: '999', text: longText, wordCount: countWords(longText) });
  const card = buildSourcedCard(item);
  const cleaned = cleanCard(card);
  assert.equal(cleaned, null, 'factless verbatim stub is rejected by the 5-fact floor');
});

// ---------------------------------------------------------------------------
// Pipeline funnel (injected fetchers — no network)
// ---------------------------------------------------------------------------

function wikiCfgForTest(): SourcingConfig {
  return {
    ...loadSourcingConfig(),
    minWords: 40,
    maxWords: 70,
    maxRounds: 2,
    batchSize: 50,
    sources: {
      'simple-wiki': { enabled: true, mode: 'review', useRandom: true, categories: [] },
      'en-wiki': { enabled: false, mode: 'publish' },
      cleveland: { enabled: true, mode: 'review', fields: ['didYouKnow'] },
    },
  };
}

test('pipeline: accepts good items, rejects bad ones, logs reasons, dedupes', async () => {
  const good = makeCandidate({ itemId: 'g1' });
  const tooShort = makeCandidate({ itemId: 's1', text: 'Too short. ' .repeat(5).trim(), wordCount: 10 });
  const blocked = makeCandidate({
    itemId: 'b1',
    // 42 words: inside the window, so it reaches the blocklist filter.
    text: 'During the siege, the garrison held the fortress for nine months before surrendering. The final days were terrible, and the massacre that followed killed most of the surviving soldiers, who had been promised safe passage home by the victorious army commanders.',
    wordCount: 42,
  });
  const noCue = makeCandidate({
    itemId: 'n1',
    text: 'The page lists items in a table. It contains rows and columns of data entries. ' +
      'Each row holds a value. The table is sorted alphabetically by the leading column. ' +
      'Values are numeric. The table ends with a total row that sums the numbers. ' +
      'Nothing else appears on the page besides the table and its caption text here.',
    wordCount: 57,
  });

  const fetcher = async (_cfg: SourcingConfig, round: number) => {
    if (round === 0) return [good, tooShort, blocked, noCue];
    return []; // round 1: nothing new
  };
  const categoryFetcher = async () => new Map<string, string[]>();

  const result = await runSourcingPipeline(wikiCfgForTest(), {
    fetchers: { 'simple-wiki': fetcher, cleveland: async () => [] },
    categoryFetcher,
    targetCardsPerRun: 12,
  });

  const stats = result.stats.find((s) => s.source === 'simple-wiki')!;
  assert.equal(stats.fetched, 4);
  assert.equal(stats.accepted, 1);
  assert.equal(result.accepted.map((a) => a.itemId).join(','), 'g1');
  assert.equal(stats.rejected['length'], 1);
  assert.equal(stats.rejected['blocklist'], 1);
  assert.equal(stats.rejected['narrative'], 1);

  // Rejected items are registered; the good one is not (it was accepted).
  assert.ok(isKnown('simple-wiki', 's1'));
  assert.ok(isKnown('simple-wiki', 'b1'));
  assert.ok(isKnown('simple-wiki', 'n1'));
  assert.ok(!isKnown('simple-wiki', 'g1'));

  // The rejection log was written.
  const logPath = path.join(LOG_DIR, 'sourcing_rejections.jsonl');
  assert.ok(fs.existsSync(logPath), 'rejection log file exists');
  const lines = fs.readFileSync(logPath, 'utf-8').trim().split('\n');
  assert.ok(lines.some((l) => l.includes('"reason":"length"')));
  assert.ok(lines.some((l) => l.includes('"reason":"blocklist"')));
  assert.ok(lines.some((l) => l.includes('"reason":"narrative"')));
});

test('pipeline: wiki category blocklist rejects via the expensive filter', async () => {
  const good = makeCandidate({ itemId: 'c1', title: 'Some Page' });
  const inBadCategory = makeCandidate({ itemId: 'c2', title: 'Other Page' });
  const fetcher = async () => [good, inBadCategory];
  const categoryFetcher = async (_source: SourcingSourceName, cs: SourcedCandidate[]) => {
    const map = new Map<string, string[]>();
    for (const c of cs) {
      map.set(c.itemId, c.itemId === 'c2' ? ['Category:Suicides in 1990'] : ['Category:Inventions']);
    }
    return map;
  };

  const result = await runSourcingPipeline(wikiCfgForTest(), {
    fetchers: { 'simple-wiki': fetcher, cleveland: async () => [] },
    categoryFetcher,
    targetCardsPerRun: 12,
  });

  const stats = result.stats.find((s) => s.source === 'simple-wiki')!;
  assert.equal(stats.accepted, 1);
  assert.equal(stats.rejected['category'], 1);
  assert.equal(result.accepted[0].itemId, 'c1');
  assert.ok(isKnown('simple-wiki', 'c2'));
});

test('pipeline: duplicate items are skipped on later rounds', async () => {
  // Pre-register the item as previously published.
  mark('simple-wiki', 'dup1', 'published', { title: 'Old', cardId: 'x' });
  const fetcher = async (_c: SourcingConfig, round: number) =>
    round === 0 ? [makeCandidate({ itemId: 'dup1' })] : [];
  const result = await runSourcingPipeline(wikiCfgForTest(), {
    fetchers: { 'simple-wiki': fetcher, cleveland: async () => [] },
    categoryFetcher: async () => new Map(),
    targetCardsPerRun: 5,
  });
  const stats = result.stats.find((s) => s.source === 'simple-wiki')!;
  assert.equal(stats.duplicates, 1);
  assert.equal(stats.accepted, 0);
});

test('pipeline: stops at the run target', async () => {
  const fetcher = async (_c: SourcingConfig, round: number) =>
    [makeCandidate({ itemId: `a${round}x` }), makeCandidate({ itemId: `a${round}y` })];
  const result = await runSourcingPipeline(wikiCfgForTest(), {
    fetchers: { 'simple-wiki': fetcher, cleveland: async () => [] },
    categoryFetcher: async () => new Map(),
    targetCardsPerRun: 3,
  });
  assert.equal(result.accepted.length, 3, 'never exceeds the target');
});

// ---------------------------------------------------------------------------
// Review queue
// ---------------------------------------------------------------------------

test('review queue: enqueue dedupes, dequeue resolves', () => {
  const item = makeCandidate({ itemId: 'q1' });
  assert.equal(enqueueItems([item]), 1);
  assert.equal(enqueueItems([item]), 0, 'no double-queue');
  assert.equal(pendingItems().length, 1);
  const out = dequeueItem('simple-wiki', 'q1');
  assert.ok(out);
  assert.equal(pendingItems().length, 0);
});

// ---------------------------------------------------------------------------
// Client: verbatim topic transform + deck
// ---------------------------------------------------------------------------

function verbatimCard(): RiffleCard {
  const item = makeCandidate({
    itemId: '42',
    title: 'Lighthouse',
    // Citation markers that stripCitations would remove — proving the bypass.
    text: `${GOOD_TEXT} [1] [2]`,
    wordCount: countWords(`${GOOD_TEXT} [1] [2]`),
  });
  return buildSourcedCard(item);
}

test('transformCardToTopic: verbatim text is never citation-stripped', () => {
  const card = verbatimCard();
  const topic = transformCardToTopic(card);
  assert.equal(topic.sourceOrigin, 'verbatim');
  assert.equal(topic.cards.length, 1, 'single content slide, no modularization');
  assert.ok(topic.cards[0].extractText.includes('[1]'), 'citation markers preserved byte-for-byte');
  assert.equal(topic.cards[0].extractText, card.hookSection.rawText);
  assert.deepEqual(topic.takeaways, [], 'no takeaways');
  assert.equal(topic.declaredCardCount, 2, 'content slide + summary exit card');
});

test('buildTopicDeck: verbatim deck appends summary exit card', () => {
  const topic = transformCardToTopic(verbatimCard());
  const deck = buildTopicDeck(topic);
  assert.equal(deck.length, 2);
  assert.equal(deck[0].cardType, 'narrative');
  assert.equal(deck[1].cardType, 'summary');
});

test('deck completion + feed gate: verbatim topics are complete and admissible', () => {
  const topic = transformCardToTopic(verbatimCard());
  assert.ok(!meetsMinFactCards(topic), 'fact floor does not apply');
  assert.ok(topic.sourceOrigin === 'verbatim', 'gate admits via sourceOrigin');
  assert.ok(isDeckComplete(topic), '2 declared, 2 built → complete (no placeholder slots)');
});

test('non-verbatim topics are unaffected', () => {
  const card = verbatimCard();
  card.metadata = { ...card.metadata, sourceOrigin: 'pre_narrated' };
  // Five clearly distinct facts (near-identical facts would dedupe against
  // each other in the transform, which is not what this test exercises).
  card.facts = [
    'The tower was designed by a young engineer who had never built anything so tall before.',
    'Whale oil lamps gave the beacon a warm glow that sailors could see from far out at sea.',
    'Keepers lived alone in the small cottage at the base and wrote letters home every week.',
    'A great storm in the winter of 1889 cracked the western wall and broke three panes of glass.',
    'The final keeper kept a pet cat that reportedly warned of fog by meowing at the gallery door.',
  ].map((text, i) => ({ id: `f${i}`, title: `Fact ${i}`, text }));
  const topic = transformCardToTopic(card);
  assert.equal(topic.sourceOrigin, 'pre_narrated');
  assert.ok(meetsMinFactCards(topic), '5 facts pass the floor');
  assert.ok(buildTopicDeck(topic).some((c) => c.cardType === 'summary'), 'summary card present');
});
