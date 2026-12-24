import test from 'node:test';
import assert from 'node:assert/strict';
import {
  curateArticleWithAi,
  validateArcOrder,
  CURATION_RESPONSE_SCHEMA,
  type AiGenerateAdapter,
  type ScoredCandidate,
} from '../server/aiCurator.js';
import { validateLlmFacts } from '../server/contentPool.js';

const FEATURES: ScoredCandidate['features'] = {
  meaningfulSpecific: 1, causalContrast: 0, anomalyDiscovery: 1, hookSection: 1,
  curatedSource: 0, noveltyVsLead: 0.5, definitionalOpener: 0, dateOnlyOrBirthDeath: 0,
  broadcastProduction: 0, leadRestatement: 0, nameListPenalty: 0, dryKeywordDampener: 0,
};

const TEXTS = [
  'The lighthouse was built in 1950 on the rocky coast of the northern harbor.',
  'The harbor town grew around the lighthouse in 1960 with a small fishing fleet.',
  'The lighthouse keeper discovered a strange signal in 1969 during a storm.',
  'Rescuers reached the lighthouse in 1970 and found the signal source at last.',
  'The signal became a famous maritime mystery in 1980 and was written into textbooks.',
  'Today the lighthouse still guides ships and preserves the story in 1990 tours.',
];
const CANDIDATES: ScoredCandidate[] = TEXTS.map((text, i) => ({
  text, score: 5 + i, label: 'FACT', labelSource: 'default',
  sectionTitle: 'History', sourceKind: 'wikipedia_html', features: FEATURES,
}));
const INPUT = { articleTitle: 'Test Lighthouse', leadSummary: 'A lighthouse story.', candidates: CANDIDATES };

function payload(stages: unknown[]) {
  return JSON.stringify({
    skip: false,
    facts: TEXTS.map((text, i) => ({
      sourceCandidateIndex: i, text, label: 'FACT', arcStage: stages[i],
    })),
  });
}
const VALID = ['background', 'background', 'event', 'event', 'outcome', 'outcome'];
const INVALID = ['outcome', 'background', 'event', 'event', 'outcome', 'outcome'];

function sequenceAdapter(responses: string[], calls: { n: number; schemas: unknown[] }): AiGenerateAdapter {
  return {
    async generateJson(args) {
      calls.n += 1;
      calls.schemas.push(args.responseSchema);
      return responses[Math.min(calls.n - 1, responses.length - 1)];
    },
  };
}
async function run(responses: string[]) {
  const calls = { n: 0, schemas: [] as unknown[] };
  const res = await curateArticleWithAi(INPUT, {
    forceEnable: true, maxRetries: 0, adapter: sequenceAdapter(responses, calls),
  });
  return { res, calls };
}

test('validateArcOrder accepts a valid non-decreasing arc', () => {
  assert.equal(validateArcOrder(TEXTS.map((text, i) => ({ text, arcStage: VALID[i] }))), null);
});
test('validateArcOrder rejects outcome before event (rank decrease)', () => {
  assert.match(validateArcOrder([{ text: 'x', arcStage: 'background' }, { text: 'y', arcStage: 'outcome' }, { text: 'z', arcStage: 'event' }])!, /decreases/);
});
test('validateArcOrder rejects an arc with no event', () => {
  assert.match(validateArcOrder([{ text: 'x', arcStage: 'background' }, { text: 'y', arcStage: 'outcome' }])!, /no event/);
});
test('validateArcOrder rejects first fact outcome', () => {
  assert.match(validateArcOrder([{ text: 'x', arcStage: 'outcome' }, { text: 'y', arcStage: 'event' }])!, /first fact/);
});
test('validateArcOrder rejects explicit year regression', () => {
  assert.match(validateArcOrder([
    { text: 'It happened in 1969 during the crisis.', arcStage: 'event' },
    { text: 'It followed in 1955 with a letter.', arcStage: 'event' },
  ])!, /year/);
});
test('validateArcOrder allows undated facts interleaved between dated facts', () => {
  assert.equal(validateArcOrder([
    { text: 'The village began on a quiet riverbank.', arcStage: 'background' },
    { text: 'It happened in 1969 during the crisis.', arcStage: 'event' },
    { text: 'Word spread through the valley slowly.', arcStage: 'event' },
    { text: 'It followed in 1975 with a celebration.', arcStage: 'outcome' },
  ]), null);
});
test('validateArcOrder rejects missing and invalid arcStage', () => {
  assert.match(validateArcOrder([{ text: 'x' }])!, /missing or invalid/);
  assert.match(validateArcOrder([{ text: 'x', arcStage: 'climax' }])!, /missing or invalid/);
});

test('schema requires arcStage with the three enum values', () => {
  const items = (CURATION_RESPONSE_SCHEMA as any).properties.facts.items;
  assert.deepEqual(items.properties.arcStage.enum, ['background', 'event', 'outcome']);
  assert.ok(items.required.includes('arcStage'));
});

test('invalid then valid arc retries exactly once and publishes', async () => {
  const { res, calls } = await run([payload(INVALID), payload(VALID)]);
  assert.equal(res.usedLlm, true);
  assert.equal(calls.n, 2);
  assert.equal(res.facts.length, 6);
  assert.equal(res.facts[0].arcStage, 'background');
});

test('both attempts invalid falls back with arc_order_invalid and no throw', async () => {
  const { res, calls } = await run([payload(INVALID), payload(INVALID)]);
  assert.equal(res.usedLlm, false);
  assert.equal(res.skippedByLlm, false);
  assert.equal(res.fallbackReason, 'arc_order_invalid');
  assert.deepEqual(res.facts, []);
  assert.equal(calls.n, 2);
});

test('validateLlmFacts preserves a valid declared arcStage, else positional fallback', () => {
  const { facts } = validateLlmFacts(
    TEXTS.map((text, i) => ({
      text, label: 'FACT', labelSource: 'llm' as const, score: 1,
      sourceCandidateIndex: i, arcStage: VALID[i],
    })),
    6, 'Test Lighthouse',
  );
  assert.deepEqual(facts.map((f) => f.arcStage), VALID);
  const fallback = validateLlmFacts(
    TEXTS.map((text, i) => ({ text, label: 'FACT', labelSource: 'llm' as const, score: 1, sourceCandidateIndex: i })),
    6, 'Test Lighthouse',
  );
  assert.equal(fallback.facts[0].arcStage, 'background');
});
