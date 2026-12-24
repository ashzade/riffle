import test from 'node:test';
import assert from 'node:assert/strict';
import {
  curateArticleWithAi,
  type AiGenerateAdapter,
  type ScoredCandidate,
} from '../server/aiCurator.js';

const FEATURES: ScoredCandidate['features'] = {
  meaningfulSpecific: 1, causalContrast: 0, anomalyDiscovery: 1, hookSection: 1,
  curatedSource: 0, noveltyVsLead: 0.5, definitionalOpener: 0, dateOnlyOrBirthDeath: 0,
  broadcastProduction: 0, leadRestatement: 0, nameListPenalty: 0, dryKeywordDampener: 0,
};

// Indexed by sourceOrder (article order).
const BY_SOURCE_ORDER = [
  'The fictional Greyrock lighthouse was built in 1950 on the harbor cliffs above the town.',
  'The town fishing fleet grew around the lighthouse in 1960 with small wooden boats.',
  'The keeper saw a green signal blink from the water in 1969 during a violent storm.',
  'Rescuers reached the lighthouse in 1970 and found the signal source at last.',
  'The signal became a famous harbor mystery in 1980 and entered local textbooks.',
  'Visitors toured the lighthouse in 1990 to hear the story of the green signal.',
];
const STAGES = ['background', 'background', 'event', 'event', 'outcome', 'outcome'];

// Score/input order deliberately shuffled relative to sourceOrder.
const INPUT_ORDER = [3, 5, 0, 4, 1, 2];
const CANDIDATES: ScoredCandidate[] = INPUT_ORDER.map((sourceOrder, i) => ({
  text: BY_SOURCE_ORDER[sourceOrder], score: 100 - i, label: 'FACT', labelSource: 'default',
  sectionTitle: 'History', sourceKind: 'wikipedia_html', features: FEATURES, sourceOrder,
}));
const INPUT = { articleTitle: 'Greyrock Lighthouse', leadSummary: 'A maritime beacon documented in coastal archives.', candidates: CANDIDATES };

test('curator sees candidates in sourceOrder and grounds indices against presented order', async () => {
  let capturedPrompt = '';
  let capturedSystem = '';
  const adapter: AiGenerateAdapter = {
    async generateJson(args) {
      capturedPrompt = args.prompt;
      capturedSystem = args.systemInstruction;
      return JSON.stringify({
        skip: false,
        facts: BY_SOURCE_ORDER.map((_text, i) => ({
          sourceCandidateIndex: i, label: 'FACT', arcStage: STAGES[i],
        })),
      });
    },
  };
  const res = await curateArticleWithAi(INPUT, {
    forceEnable: true, maxRetries: 0, adapter,
  });

  // Prompt presents candidates in sourceOrder order.
  const positions = BY_SOURCE_ORDER.map((t) => capturedPrompt.indexOf(t));
  assert.ok(positions.every((p) => p >= 0), 'all candidates present in prompt');
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b));

  // Returned facts (presented indices) ground to the sourceOrder candidate,
  // whose score differs from the input-order candidate at that position.
  assert.equal(res.usedLlm, true);
  assert.equal(res.facts.length, 6);
  res.facts.forEach((fact, i) => {
    const expectedScore = CANDIDATES.find((c) => c.sourceOrder === i)!.score;
    assert.equal(fact.sourceCandidateIndex, i);
    assert.equal(fact.text, BY_SOURCE_ORDER[i]);
    assert.equal(fact.score, expectedScore);
  });

  assert.match(capturedSystem, /Greyrock/);
  assert.match(capturedSystem, /"arcStage": "background"/);
  assert.match(capturedSystem, /"arcStage": "event"/);
  assert.match(capturedSystem, /"arcStage": "outcome"/);
  assert.match(capturedSystem, /Before responding/);
  assert.match(capturedSystem, /never move backward/);
});
