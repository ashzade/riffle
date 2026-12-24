/**
 * ADR-0020 — LLM owns fact order on the AI-curated path.
 *
 * validateLlmFacts preserves the LLM's returned order (even when it differs
 * from both source order and chronological order), drops facts whose
 * sourceCandidateIndex anchor is non-integer / out of range / duplicate,
 * and stamps arcStage from LLM-order position without reordering. Dropping
 * below MIN_FACTS leaves the caller to take the deterministic fallback
 * (orderFactsChronologically), which the last test pins as still applied
 * to un-stamped fallback facts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { validateLlmFacts } from '../server/contentPool.js';
import { orderFactsChronologically } from '../server/chronology.js';
import type { RiffleFact } from '../server/types.js';

const TITLE = 'Test Topic';

function fact(text: string, sourceCandidateIndex: number) {
  return { text, label: 'FACT', labelSource: 'llm' as const, score: 1, sourceCandidateIndex };
}

test('validateLlmFacts preserves LLM order differing from source and chronological order', () => {
  // Source indices 4,2,0,3,1 — neither ascending source order nor the
  // chronological order of the embedded years (1900, 1950, 2000, 1800, 1850).
  const { facts, droppedCount } = validateLlmFacts(
    [
      fact('The outcome arrived in 1900 after decades of quiet work.', 4),
      fact('A key turning point unfolded in 1950 at the village hall.', 2),
      fact('The story began in 2000 with a letter from abroad.', 0),
      fact('An earlier chapter was set in 1800 near the river.', 3),
      fact('The roots lay in 1850 when the first workshop opened.', 1),
    ],
    5,
    TITLE
  );
  assert.equal(droppedCount, 0);
  assert.deepEqual(
    facts.map((f) => f.text),
    [
      'The outcome arrived in 1900 after decades of quiet work.',
      'A key turning point unfolded in 1950 at the village hall.',
      'The story began in 2000 with a letter from abroad.',
      'An earlier chapter was set in 1800 near the river.',
      'The roots lay in 1850 when the first workshop opened.',
    ]
  );
});

test('validateLlmFacts drops out-of-range, duplicate, and non-integer anchors', () => {
  const { facts, droppedCount } = validateLlmFacts(
    [
      fact('Kept fact one about the river valley.', 0),
      fact('Out of range anchor.', 5),
      fact('Duplicate anchor.', 0),
      fact('Non-integer anchor.', 1.5),
      fact('Negative anchor.', -1),
      fact('Kept fact two about the mountain pass.', 2),
    ],
    3,
    TITLE
  );
  assert.equal(droppedCount, 4);
  assert.deepEqual(
    facts.map((f) => f.text),
    ['Kept fact one about the river valley.', 'Kept fact two about the mountain pass.']
  );
});

test('validateLlmFacts dropping below MIN_FACTS leaves fewer than MIN_FACTS for the fallback', () => {
  const { facts, droppedCount } = validateLlmFacts(
    [
      fact('Kept one about the river.', 0),
      fact('Kept two about the hills.', 1),
      fact('Kept three about the sea.', 2),
      fact('Bad anchor one.', 99),
      fact('Bad anchor two.', 1), // duplicate
      fact('Bad anchor three.', NaN),
    ],
    4,
    TITLE
  );
  assert.equal(droppedCount, 3);
  assert.equal(facts.length, 3); // < MIN_FACTS (5): caller must take deterministic fallback
});

test('validateLlmFacts stamps arcStage from LLM-order position without reordering', () => {
  // Neutral texts (no arc keywords) so the positional prior decides:
  // first position background, last position outcome.
  const { facts } = validateLlmFacts(
    [
      fact('A quiet place by the river.', 2),
      fact('A narrow path through the woods.', 0),
      fact('A small house on the hill.', 4),
      fact('A stone bridge over the stream.', 1),
      fact('A wide field beyond the town.', 3),
    ],
    5,
    TITLE
  );
  assert.equal(facts[0].arcStage, 'background');
  assert.equal(facts[4].arcStage, 'outcome');
  assert.deepEqual(
    facts.map((f) => f.text),
    [
      'A quiet place by the river.',
      'A narrow path through the woods.',
      'A small house on the hill.',
      'A stone bridge over the stream.',
      'A wide field beyond the town.',
    ]
  );
});

test('deterministic fallback facts still go through orderFactsChronologically', () => {
  const fallback: RiffleFact[] = [
    { id: 'f0', title: 't', text: 'The outcome was sealed in 2000.', score: 1, labelSource: 'default' },
    { id: 'f1', title: 't', text: 'The roots were laid in 1800.', score: 1, labelSource: 'default' },
  ];
  const ordered = orderFactsChronologically(fallback);
  assert.equal(ordered[0].text, 'The roots were laid in 1800.');
  assert.equal(ordered[1].text, 'The outcome was sealed in 2000.');
  assert.ok(ordered.every((f) => f.arcStage !== undefined));
});
