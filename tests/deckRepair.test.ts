/**
 * Stored-deck repair: collapsing the repeated sentences that the pre-fix deck
 * input left in persisted cards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { dedupeSentences, repairRepeatedSentences } from '../server/deckRepair.ts';
import type { RiffleCard } from '../server/types.ts';

const A = 'The IRA has never admitted any role in the theft.';
const B = "The Aga Khan, Shergar's owner, sent the horse for training in Britain in 1979 and 1980.";

function deckCard(text: string) {
  return {
    text,
    sentences: text.split(/(?<=[.!?]) /).filter(Boolean),
    sourceStart: 0,
    sourceEnd: 0,
    passed: true,
    failReasons: [] as never[],
    repairs: [] as never[],
  };
}

function card(deckTexts: string[]): RiffleCard {
  return {
    id: 'x1',
    title: 'Shergar',
    sourceUrl: 'https://en.wikipedia.org/wiki/Shergar',
    imageUrl: '',
    mediaType: 'text_dominant',
    hookSection: { title: 'Shergar', rawText: A },
    metadata: {},
    facts: [{ id: 'f1', title: 'F', text: `${A} ${A}` }],
    deck: deckTexts.map(deckCard),
  } as unknown as RiffleCard;
}

test('dedupeSentences: collapses a repeated sentence, keeps first-appearance order', () => {
  assert.equal(dedupeSentences(`${A} ${B} ${B}`), `${A} ${B}`);
  assert.equal(dedupeSentences(`${B} ${A} ${B}`), `${B} ${A}`);
  assert.equal(dedupeSentences(`${A} ${B}`), `${A} ${B}`, 'clean text is untouched');
  assert.equal(dedupeSentences(`${A} ${B} ${A}`), `${A} ${B}`, 'a repeat later in the card also collapses');
});

test('repairRepeatedSentences: rewrites the damaged card and leaves clean cards alone', () => {
  const { cards, summary } = repairRepeatedSentences([card([`${A} ${B} ${B}`, `${A} ${B}`])]);
  assert.equal(summary.topicsTouched, 1);
  assert.equal(summary.cardsRepaired, 1);
  assert.equal(summary.cardsDropped, 0);
  assert.equal(cards[0].deck![0].text, `${A} ${B}`);
  assert.equal(cards[0].deck![1].text, `${A} ${B}`);
  assert.deepEqual(cards[0].deck![0].sentences, [A, B]);
  assert.equal(cards[0].facts![0].text, A, 'fact slides are cleaned too');
  assert.equal(summary.factsRepaired, 1);

  const again = repairRepeatedSentences(cards);
  assert.equal(again.summary.topicsTouched, 0, 'the pass is idempotent');
});

test('repairRepeatedSentences: rewrites a collapsed card and drops unacceptable ones', () => {
  const damaged = card([
    // §C rejection: the collapse leaves a verbless sentence on its own, which
    // §C refuses, so the card is dropped instead of served.
    'The old stone bridge. The old stone bridge.',
    // Nothing but a repeat: one copy survives, as its own valid card.
    `${A} ${A}`,
    // Cleanable: collapses to two whole, valid sentences.
    `${B} ${B} ${A}`,
  ]);
  const { cards, summary } = repairRepeatedSentences([damaged]);
  assert.equal(summary.cardsRepaired, 2);
  assert.equal(summary.cardsDropped, 1);
  assert.deepEqual(cards[0].deck!.map((d) => d.text), [A, `${B} ${A}`]);
});
