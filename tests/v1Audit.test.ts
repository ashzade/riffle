/**
 * Riffle V1 audit regression suite (/Users/ashzade/Downloads/implementation_plan.md).
 *
 * Decision 2 — validated feature flags are ON by default.
 * Decision 3 — no single-slide / verbatim-bypass topics anywhere; sub-5-fact
 *              topics are rejected at every gate (server pool, feed engine,
 *              client backstop) and retired topics serve informative previews.
 * Decision 4 — client live-discovery topics pass the SAME server safety gate
 *              and receive the same contentNote / dispute labels as
 *              server-side ingestion.
 * Decision 5 — archive growth tooling (balanced category supply + chapter
 *              hydration) and graceful bookmark degradation when the database
 *              is absent.
 */
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_FEED_CONFIG } from '../src/config/feedConfig.js';
import {
  evaluateTopicEligibility,
  detectDisputeLabel,
} from '../server/eligibility.js';
import { meetsMinFacts } from '../server/textUtils.js';
import { cleanCard } from '../server/contentPool.js';
import {
  checkTopicsEligibility,
  applyEligibilityLabels,
  ServerEligibilityOutcome,
} from '../src/services/eligibilityService.js';
import { fetchRecommendationFeed } from '../src/services/feedService.js';
import { RiffleCard } from '../server/types.js';
import { normalizeTopicKey } from '../src/utils/textCleaner.js';

// ---------------------------------------------------------------------------
// Decision 2 — validated flags are on by default
// ---------------------------------------------------------------------------

test('V1 flags: intro cadence + fresh feed cache ship enabled by default', () => {
  const { flags } = DEFAULT_FEED_CONFIG;
  assert.equal(flags.introCadenceAndHelpGesture, true, 'introCadenceAndHelpGesture must default to true');
  assert.equal(flags.freshFeedCache, true, 'freshFeedCache must default to true');
  assert.equal(flags.poolsVarietyAndResurfacing, true, 'poolsVarietyAndResurfacing must default to true');
  assert.equal(flags.newThumbsDownAlgorithm, true, 'newThumbsDownAlgorithm must default to true');
});

// ---------------------------------------------------------------------------
// Decision 4 — single server safety gate (evaluateTopicEligibility parity)
// ---------------------------------------------------------------------------

test('eligibility: living-person topics are hard-rejected (category + infobox)', () => {
  const byCategory = evaluateTopicEligibility({
    title: 'Some Contemporary Figure',
    text: 'A person of note.',
    categories: ['Category:Living people'],
  });
  assert.equal(byCategory.ok, false);
  assert.ok(byCategory.reasons.includes('living_person_category'));

  const byInfobox = evaluateTopicEligibility({
    title: 'Some Contemporary Figure',
    text: 'A person of note.',
    birthYear: 1995,
  });
  assert.equal(byInfobox.ok, false);
  assert.ok(byInfobox.reasons.includes('living_person_infobox'));

  // Death year present ⇒ historical subject ⇒ allowed.
  const historical = evaluateTopicEligibility({
    title: 'Historical Figure',
    text: 'A person of note, long dead.',
    birthYear: 1850,
    deathYear: 1920,
  });
  assert.equal(historical.ok, true, JSON.stringify(historical.reasons));
});

test('eligibility: extreme/explicit content is hard-rejected', () => {
  const text = evaluateTopicEligibility({
    title: 'Grim Article',
    text: 'The article describes the methods of serial killers in detail.',
  });
  assert.equal(text.ok, false);
  assert.ok(text.reasons.includes('extreme_text'));

  const cat = evaluateTopicEligibility({
    title: 'Grim Category',
    text: 'Neutral lead text with no explicit terms.',
    categories: ['Category:Mass shooting'],
  });
  assert.equal(cat.ok, false);
  assert.ok(cat.reasons.includes('extreme_category'));
});

test('eligibility: historical disaster/violence topics pass WITH a contentNote', () => {
  const disaster = evaluateTopicEligibility({
    title: 'Historical Dam Failure',
    text: 'The dam failed in 1941.',
    categories: ['Category:Disasters'],
  });
  assert.equal(disaster.ok, true, JSON.stringify(disaster.reasons));
  assert.equal(disaster.contentNote, 'Content note: Loss of life or disaster');

  const violence = evaluateTopicEligibility({
    title: 'Historical Execution Practice',
    text: 'Executions were common in the 18th century.',
    categories: ['Category:Executed people'],
  });
  assert.equal(violence.ok, true, JSON.stringify(violence.reasons));
  assert.equal(violence.contentNote, 'Content note: Historical violence or loss of life');

  // Ordinary factual topic: no advisory.
  const clean = evaluateTopicEligibility({
    title: 'A Lighthouse',
    text: 'The lighthouse was built in 1852 to guide ships.',
  });
  assert.equal(clean.ok, true);
  assert.equal(clean.contentNote, null);
});

test('dispute labels: Myth > Legend > Disputed priority', () => {
  assert.equal(detectDisputeLabel('The Minotaur', '', ['Category:Mythology']), 'Myth');
  assert.equal(detectDisputeLabel('The Jersey Devil', '', ['Category:Urban legends']), 'Legend');
  assert.equal(detectDisputeLabel('The Antikythera Forgery', '', ['Category:Hoaxes']), 'Disputed');
  // A mythological legend is still a myth.
  assert.equal(detectDisputeLabel('Sirens', '', ['Category:Urban legends', 'Category:Mythology']), 'Myth');
  assert.equal(detectDisputeLabel('The Pyramids', 'Standard history.', []), null);
});

// ---------------------------------------------------------------------------
// Decision 4 — client eligibility service (fail-open + label application)
// ---------------------------------------------------------------------------

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubEligibilityResponse(results: ServerEligibilityOutcome[]) {
  globalThis.fetch = (async (_url: unknown, _init: unknown) =>
    new Response(JSON.stringify({ results }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
}

test('eligibility service: maps server outcomes by normalized title', async () => {
  stubEligibilityResponse([
    { title: 'The Mary Celeste', ok: true, reasons: [], contentNote: null, disputeLabel: null },
    { title: 'Some Disaster', ok: true, reasons: [], contentNote: 'Content note: Loss of life or disaster', disputeLabel: 'Legend' },
  ]);
  const gate = await checkTopicsEligibility([
    { title: 'the mary celeste ', text: 'x' },
    { title: 'Some Disaster', text: 'y' },
  ]);
  assert.equal(gate.verified, true, 'a server answer means the gate ran');
  const map = gate.outcomes;
  const mary = map.get(normalizeTopicKey('The Mary Celeste'));
  assert.ok(mary, 'case/whitespace-normalized lookup must hit');
  assert.equal(mary.ok, true);
  const disaster = map.get(normalizeTopicKey('Some Disaster'));
  assert.equal(disaster?.contentNote, 'Content note: Loss of life or disaster');
  assert.equal(disaster?.disputeLabel, 'Legend');
});

test('eligibility service: FAILS CLOSED when the server is unreachable (V1 gap F-03)', async () => {
  globalThis.fetch = (async () => {
    throw new Error('network down');
  }) as typeof fetch;
  const gate = await checkTopicsEligibility([{ title: 'Anything', text: 'x' }]);
  assert.equal(gate.verified, false, 'the caller must know the gate did not run');
  const verdict = gate.outcomes.get(normalizeTopicKey('Anything'));
  assert.ok(verdict, 'every requested title still gets a verdict');
  assert.equal(verdict!.ok, false, 'no verdict from the server means not publishable');
  assert.deepEqual(verdict!.reasons, ['eligibility_unreachable']);
});

test('eligibility service: a non-2xx gate answer fails closed, not open', async () => {
  globalThis.fetch = (async () => new Response('boom', { status: 500 })) as unknown as typeof fetch;
  const gate = await checkTopicsEligibility([{ title: 'Anything', text: 'x' }]);
  assert.equal(gate.verified, false);
  assert.equal(gate.outcomes.size, 0, 'nothing is approved on an error response');
});

test('eligibility service: a title the server skipped is rejected, not waved through', async () => {
  stubEligibilityResponse([
    { title: 'Answered Topic', ok: true, reasons: [], contentNote: null, disputeLabel: null },
  ]);
  const gate = await checkTopicsEligibility([
    { title: 'Answered Topic', text: 'x' },
    { title: 'Unanswered Topic', text: 'y' },
  ]);
  assert.equal(gate.verified, true);
  assert.equal(gate.outcomes.get(normalizeTopicKey('Answered Topic'))?.ok, true);
  const missing = gate.outcomes.get(normalizeTopicKey('Unanswered Topic'));
  assert.ok(missing, 'a synthesized verdict exists for the unanswered title');
  assert.equal(missing!.ok, false);
  assert.deepEqual(missing!.reasons, ['eligibility_unverified']);
});

test('eligibility service: applyEligibilityLabels stamps contentNote + disputeLabel', () => {
  const topic: { contentNote?: string | null; disputeLabel?: 'Legend' | 'Disputed' | 'Myth' } = {};
  applyEligibilityLabels(topic, undefined);
  assert.equal(topic.contentNote, undefined);
  applyEligibilityLabels(topic, {
    title: 't',
    ok: true,
    reasons: [],
    contentNote: 'Content note: Loss of life or disaster',
    disputeLabel: 'Myth',
  });
  assert.equal(topic.contentNote, 'Content note: Loss of life or disaster');
  assert.equal(topic.disputeLabel, 'Myth');
});

// ---------------------------------------------------------------------------
// Decision 3 — 5–10 fact deck floor: no single-slide / verbatim bypass
// ---------------------------------------------------------------------------

function makeCard(overrides: Partial<RiffleCard>, factCount: number): RiffleCard {
  return {
    id: overrides.id ?? 'card_test',
    title: 'Test Topic',
    sourceUrl: 'https://en.wikipedia.org/wiki/Test_Topic',
    hookSection: {
      title: 'Test Topic',
      rawText:
        'The lighthouse was built in 1852 to guide ships through a dangerous stretch of coast ' +
        'where many vessels had been lost. Its keeper recorded every arrival in a small leather log.',
    },
    facts: Array.from({ length: factCount }, (_, i) => ({
      text: [
        'The first keeper of the lighthouse was a retired naval officer who arrived in the spring of eighteen fifty two.',
        'During the great storm of eighteen sixty one the tower lost its upper gallery entirely to the sea.',
        'A brass bell salvaged from a wreck in 1863 hung in the watch room for the next forty years.',
        'The lens was polished twice daily by hand using a cloth soaked in rendered tallow.',
        'Fog signals at this station used a double blast pattern unique along the entire coastline.',
        'The station passed to automatic operation in 1974 after its last keeper signed the log book.',
        'Visitors today can climb the original one hundred and twelve spiral steps of the watchtower.',
      ][i % 7],
    })),
    mediaType: 'text_dominant',
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      ...(overrides.metadata ?? {}),
    },
    ...overrides,
  } as RiffleCard;
}

test('5-fact floor: a single-slide verbatim card fails the gate even with its provenance flag', () => {
  const verbatim = makeCard({ metadata: { curationType: 'automatic', slotIndex: 0, sourceOrigin: 'verbatim' } as never }, 0);
  assert.equal(meetsMinFacts(verbatim), false, 'sourceOrigin=verbatim must not bypass the 5-fact floor');
});

test('pool cleanup: a sub-5-fact card does not survive cleanCard', () => {
  const thin = makeCard({}, 3);
  assert.equal(cleanCard(thin), null, '3-fact cards must be rejected by pool cleanup');
});

test('client feed backstop: sub-5-fact topics are filtered even if the server sent them', async () => {
  const good = makeCard({ id: 'card_good' }, 6);
  const thin = makeCard({ id: 'card_thin' }, 2);
  globalThis.fetch = (async (_url: unknown, _init: unknown) =>
    new Response(JSON.stringify({ cards: [good, thin] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;

  const { topics } = await fetchRecommendationFeed([], 10);
  assert.equal(topics.length, 1, 'only the 6-fact topic may render');
  assert.ok(!topics.some((t) => t.cards.some((c) => c.id === 'card_thin')));
});

// ---------------------------------------------------------------------------
// Decision 5 — archive growth: balanced category supply in the backfill
// ---------------------------------------------------------------------------

test('backfill plan: every narrative group has themed discovery supply', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../scripts/backfillArchive.ts', import.meta.url), 'utf8');
  const crimeThemes = (src.match(/group: 'CRIME_AND_DECEPTION'/g) || []).length;
  const disasterThemes = (src.match(/group: 'DISASTERS_AND_FAILURES'/g) || []).length;
  assert.ok(crimeThemes >= 3, `CRIME_AND_DECEPTION needs ≥3 themed supply lines (got ${crimeThemes})`);
  assert.ok(disasterThemes >= 3, `DISASTERS_AND_FAILURES needs ≥3 themed supply lines (got ${disasterThemes})`);
});
