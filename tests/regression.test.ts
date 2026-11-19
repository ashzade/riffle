import { test } from 'node:test';
import assert from 'node:assert/strict';

import { chunkIntoCards } from '../src/utils/cardChunking.js';
import { buildDeck } from '../src/utils/cardFlow.js';

/**
 * docs/v2/chunking-rules.md §D — the known failure modes. The new chunker +
 * flow must pass all of them. These are the exact inputs from the spec.
 */

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const startsWithHe = (s: string) => /^(he|she|it|they)\b/i.test(s.trim());

// ---------------------------------------------------------------------------
// 1. The Tichborne card — a unit-conversion parenthetical.
// ---------------------------------------------------------------------------
test('D1 Tichborne: the unit-conversion parenthetical is removed, sentence intact', () => {
  const cards = chunkIntoCards(
    'Roger Tichborne was a young English aristocrat who had disappeared in Buenos Aires in 1873. (13.5 st. 86 kg)'
  );
  const all = cards.join(' ');
  // The parenthetical (a unit conversion) is removed.
  assert.ok(!/13\.5/.test(all), `parenthetical should be removed: ${all}`);
  assert.ok(!/86 kg/i.test(all), `unit conversion should be removed: ${all}`);
  // The sentence is intact (never split inside the parenthetical).
  assert.ok(
    all.includes('Roger Tichborne was a young English aristocrat who had disappeared in Buenos Aires in 1873'),
    `sentence should be intact: ${all}`
  );
  // No card is a bare fragment of the parenthetical.
  for (const c of cards) {
    assert.ok(!/^\s*[\(\[]/.test(c), `no card may open with a bare parenthetical fragment: ${c}`);
  }
});

// ---------------------------------------------------------------------------
// 2. The Sheng Long card — stray ")" artifacts.
// ---------------------------------------------------------------------------
test('D2 Sheng Long: stray ")" characters are removed, sentences clean', () => {
  const cards = chunkIntoCards(
    'Chen Shenglong, born August 23, 1989, is a retired Chinese professional basketball player. ) He was drafted by the San Antonio Spurs in the 2010 NBA Draft. ) He played in the CBA for the Liaoning Flying Leopards.'
  );
  const all = cards.join(' ');
  assert.ok(!all.includes(')'), `no stray ")" should remain: ${all}`);
  // Each sentence is clean and present.
  assert.ok(all.includes('is a retired Chinese professional basketball player'), all);
  assert.ok(all.includes('He was drafted by the San Antonio Spurs'), all);
  assert.ok(all.includes('He played in the CBA for the Liaoning Flying Leopards'), all);
});

// ---------------------------------------------------------------------------
// 3. The "He was drafted" card — opens with "He", referent (Chen) on the
//    previous card. The deck must not open a card with an unresolvable "He".
// ---------------------------------------------------------------------------
test('D3 "He was drafted": no card opens with an unresolvable "He"', () => {
  const deck = buildDeck(
    'Chen Shenglong, born August 23, 1989, is a retired Chinese professional basketball player. He was drafted by the San Antonio Spurs in the 2010 NBA Draft. He played in the CBA for the Liaoning Flying Leopards.',
    'Chen Shenglong'
  );
  assert.ok(deck.cards.length > 0, 'deck should have cards');
  // The first card introduces the subject (Chen), and no card opens with "He".
  assert.ok(/Chen/.test(deck.cards[0].text), `first card should introduce Chen: ${deck.cards[0].text}`);
  for (const c of deck.cards) {
    const first = c.sentences[0] || '';
    assert.ok(!startsWithHe(first), `no card may open with an unresolvable "He": ${c.text}`);
  }
});

// ---------------------------------------------------------------------------
// 4. The "as a result" card — opens with a dangling connective.
// ---------------------------------------------------------------------------
test('D4 "as a result": a card must not open with a dangling connective', () => {
  // Standalone: no preceding sentence to respond to -> the card is dropped.
  const deck = buildDeck('As a result, the claimant was found guilty.', 'X');
  for (const c of deck.cards) {
    assert.ok(!/^(as a result|therefore|however|consequently)\b/i.test(c.text), `dangling connective: ${c.text}`);
  }
  // With a preceding sentence in the same card, the connective is mid-card (fine).
  const deck2 = buildDeck(
    'The court heard the evidence. As a result, the verdict was reached the next day.',
    'X'
  );
  for (const c of deck2.cards) {
    const first = c.sentences[0] || '';
    assert.ok(!/^(as a result|therefore|however|consequently)\b/i.test(first), `dangling connective at card start: ${c.text}`);
  }
});
