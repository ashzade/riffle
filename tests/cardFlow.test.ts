/**
 * Tests for Section B of docs/v2/chunking-rules.md — "Making cards flow":
 *   5. first card introduces the subject
 *   6. 1–3 consecutive sentences per card, source order, no skipped references
 *   7. reader test (pronouns, definite refs, connectives, subjects)
 *   8. repair order + the 5-card floor
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildDeck,
  readerTest,
  type DeckCard,
} from '../src/utils/cardFlow.js';

/** Build a DeckCard for use as a "previous card" in readerTest cases. */
function card(sentences: string[], sourceStart = 0): DeckCard {
  const text = sentences.join(' ');
  return {
    text,
    sentences,
    sourceStart,
    sourceEnd: sourceStart + sentences.length - 1,
    passed: true,
    failReasons: [],
    repairs: [],
  };
}

// ---------------------------------------------------------------------------
// Rule 7 — the reader test (deterministic checks)
// ---------------------------------------------------------------------------

test('readerTest: card-initial pronoun with no name in same/prev card fails', () => {
  const fails = readerTest({ sentences: ['He left the building that morning.'] }, []);
  assert.ok(fails.includes('dangling_pronoun'), `expected dangling_pronoun, got ${fails}`);
});

test('readerTest: pronoun resolved by a name later in the same card passes', () => {
  const fails = readerTest({ sentences: ['He was a detective. His name was Bogle.'] }, []);
  assert.ok(!fails.includes('dangling_pronoun'), `should be resolved by "Bogle": ${fails}`);
});

test('readerTest: pronoun resolved by a name in the previous card passes', () => {
  const prev = card(['Edward Bogle arrived at the station.']);
  const fails = readerTest({ sentences: ['He left the next day.'] }, [prev]);
  assert.ok(!fails.includes('dangling_pronoun'), `should be resolved by prior "Bogle": ${fails}`);
});

test('readerTest: unintroduced definite reference fails', () => {
  const fails = readerTest({ sentences: ['The claimant was heard in court on Monday.'] }, []);
  assert.ok(fails.includes('unintroduced_reference'), `expected unintroduced_reference, got ${fails}`);
});

test('readerTest: definite reference introduced earlier passes', () => {
  const prev = card(['John Marsh was the claimant in the dispute.']);
  const fails = readerTest({ sentences: ['The claimant ultimately won the case.'] }, [prev]);
  assert.ok(!fails.includes('unintroduced_reference'), `claimant was introduced: ${fails}`);
});

test('readerTest: opening connective on the first card fails', () => {
  const fails = readerTest({ sentences: ['However, the case was dropped in spring.'] }, []);
  assert.ok(fails.includes('dangling_connective'), `expected dangling_connective, got ${fails}`);
});

test('readerTest: connective on a non-first card passes', () => {
  const prev = card(['The investigation continued through the winter.']);
  const fails = readerTest({ sentences: ['However, it was dropped in spring.'] }, [prev]);
  assert.ok(!fails.includes('dangling_connective'), `a previous card exists: ${fails}`);
});

test('readerTest: a fragment (verb opener, no subject) fails', () => {
  const fails = readerTest({ sentences: ['Was angry that the verdict was delayed.'] }, []);
  assert.ok(fails.includes('no_subject'), `expected no_subject, got ${fails}`);
});

test('readerTest: a clean self-contained sentence passes', () => {
  const fails = readerTest({ sentences: ['The lighthouse was built in 1892 and still stands.'] }, []);
  assert.deepEqual(fails, []);
});

// ---------------------------------------------------------------------------
// Rules 5, 6, 8 — the full deck builder
// ---------------------------------------------------------------------------

const ARTICLE = [
  'Margaret Chen was a marine biologist based in Honolulu.',
  'She studied coral reefs for thirty years.',
  'Her work focused on reef recovery after bleaching.',
  'The reefs she studied were among the most damaged in the Pacific.',
  'Chen published her findings in 2010.',
  'The findings changed how agencies manage reef reserves.',
  'She received a national science award in 2012.',
  'Chen retired from the university in 2015.',
  'She now runs a small conservation nonprofit.',
  'The nonprofit trains the next generation of reef scientists.',
  'Chen still dives the reefs every month.',
  'She says the reefs are slowly recovering.',
  'Her students often join her on those dives.',
  'The work continues long after her formal career ended.',
].join(' ');

test('buildDeck: the first card introduces the subject (rule 5)', () => {
  const deck = buildDeck(ARTICLE, 'Margaret Chen');
  assert.ok(deck.cards.length > 0, 'deck should have cards');
  assert.match(deck.cards[0].text, /Margaret Chen/, 'first card should name the subject');
});

test('buildDeck: each card is 1–3 consecutive sentences in source order (rule 6)', () => {
  const deck = buildDeck(ARTICLE, 'Margaret Chen');
  let lastEnd = -1;
  for (const c of deck.cards) {
    assert.ok(c.sentences.length >= 1 && c.sentences.length <= 3, `card has ${c.sentences.length} sentences`);
    assert.ok(c.sourceStart > lastEnd, `cards out of source order: ${c.sourceStart} <= ${lastEnd}`);
    lastEnd = c.sourceEnd;
  }
});

test('buildDeck: every card passes the reader test (rule 7)', () => {
  const deck = buildDeck(ARTICLE, 'Margaret Chen');
  for (const c of deck.cards) {
    assert.ok(c.passed, `card should pass: "${c.text}" (${c.failReasons})`);
  }
});

test('buildDeck: publishes with 5+ passing cards (rule 8)', () => {
  const deck = buildDeck(ARTICLE, 'Margaret Chen');
  const passing = deck.cards.filter((c) => c.passed);
  assert.ok(passing.length >= 5, `expected >=5 passing cards, got ${passing.length}`);
  assert.equal(deck.published, true);
});

test('buildDeck: does not publish with fewer than 5 passing cards (rule 8)', () => {
  const short =
    'Margaret Chen was a marine biologist. She studied reefs for years. She retired in 2015.';
  const deck = buildDeck(short, 'Margaret Chen');
  assert.ok(deck.cards.filter((c) => c.passed).length < 5);
  assert.equal(deck.published, false);
});

test('buildDeck: drops a card that opens with a connective and cannot be repaired', () => {
  // First sentence opens with a connective (bad intro) → dropped; the next
  // good sentence becomes the first card (rule 5 "or its equivalent").
  const text = [
    'However, the project began in 1998.',
    'The lighthouse was built by the harbor authority.',
    'It served ships for a century.',
    'The authority funded its repair in 2004.',
    'Volunteers restored the lantern room.',
    'The lighthouse was automated in 1998.',
    'It now runs on solar power.',
    'Visitors can climb the tower.',
    'The view spans the whole harbor.',
    'The authority hosts open days each spring.',
    'The lighthouse remains a landmark.',
    'Its keeper was honored in 2010.',
    'The harbor celebrated its centenary.',
    'The authority plans new exhibits.',
  ].join(' ');
  const deck = buildDeck(text, 'The Lighthouse');
  // The connective opener should not be the first card.
  assert.ok(!/^however/i.test(deck.cards[0].text), `first card should not open with a connective: "${deck.cards[0].text}"`);
});
