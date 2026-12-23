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
  buildDeckFromStructured,
  cleanChapterTitle,
  filterCardsForFlow,
  reassembleStructuredProse,
  readerTest,
  resolveChapterLabel,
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

test('readerTest: non-adjacent connective fails when source sentences were skipped', () => {
  const prev = card(['The investigation continued through the winter.'], 0);
  const fails = readerTest(
    { sentences: ['However, it was dropped in spring.'], sourceStart: 3 },
    [prev]
  );
  assert.ok(fails.includes('non_adjacent_connective'), `expected non_adjacent_connective, got ${fails}`);
});

test('readerTest: bare Fountain of Youth Utnapishtim jump fails with inner_pronoun', () => {
  const hook = card([
    'The Fountain of Youth is a mythical spring that supposedly restores the youth of anyone who drinks or bathes in its waters.',
  ]);
  const fails = readerTest(
    {
      sentences: [
        'Utnapishtim can only tell him the secret of a plant called The-Old-Man-Will-Be-Made-Young that grows beneath the sea.',
      ],
      sourceStart: 5,
    },
    [hook],
    { articleTitle: 'Fountain of Youth' }
  );
  assert.ok(fails.includes('inner_pronoun'), `expected inner_pronoun, got ${fails}`);
});

test('readerTest: Utnapishtim sentence passes when preceded by Gilgamesh setup sentence', () => {
  const fails = readerTest(
    {
      sentences: [
        'In the Epic of Gilgamesh, the hero Gilgamesh seeks immortality after the death of his friend Enkidu.',
        'Utnapishtim can only tell him the secret of a plant called The-Old-Man-Will-Be-Made-Young that grows beneath the sea.',
      ],
    },
    [],
    { articleTitle: 'Fountain of Youth' }
  );
  assert.ok(!fails.includes('inner_pronoun'), `setup sentence resolves "him": ${fails}`);
});

test('readerTest: pronoun-free Utnapishtim rewrite fails without setup context', () => {
  const hook = card([
    'The Fountain of Youth is a mythical spring that supposedly restores the youth of anyone who drinks or bathes in its waters.',
  ]);
  const rewritten =
    'Utnapishtim could only reveal the secret of a plant called The-Old-Man-Will-Be-Made-Young, which grows beneath the sea and supposedly restores youth.';

  const afterHook = readerTest(
    { sentences: [rewritten], sourceStart: 5 },
    [hook],
    { articleTitle: 'Fountain of Youth' }
  );
  assert.ok(
    afterHook.includes('unintroduced_reference'),
    `expected unintroduced_reference for bare pronoun-free Utnapishtim card, got ${afterHook}`
  );

  // Even after a card naming a DIFFERENT person, Utnapishtim is still unintroduced.
  const unrelatedPrev = card(['Ponce de León searched Florida for the spring in 1513.']);
  const afterUnrelated = readerTest(
    { sentences: [rewritten], sourceStart: 5 },
    [hook, unrelatedPrev],
    { articleTitle: 'Fountain of Youth' }
  );
  assert.ok(
    afterUnrelated.includes('unintroduced_reference'),
    `expected unintroduced_reference when prior card names only Ponce de León, got ${afterUnrelated}`
  );

  // With the Gilgamesh framing sentence in the same card, it passes.
  const withSetup = readerTest(
    {
      sentences: [
        'In the Epic of Gilgamesh, Gilgamesh seeks immortality after the death of his friend Enkidu.',
        rewritten,
      ],
    },
    [hook],
    { articleTitle: 'Fountain of Youth' }
  );
  assert.ok(!withSetup.includes('unintroduced_reference'), `setup sentence should clear mid-scene jump: ${withSetup}`);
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

test('cleanChapterTitle: drops generic headings and preserves real sub-story titles', () => {
  assert.equal(cleanChapterTitle('Lead', 'Fountain of Youth'), undefined);
  assert.equal(cleanChapterTitle('Detail 2', 'Fountain of Youth'), undefined);
  assert.equal(cleanChapterTitle('Fountain of Youth — Detail 3', 'Fountain of Youth'), undefined);
  assert.equal(cleanChapterTitle('Fountain of Youth', 'Fountain of Youth'), undefined);
  assert.equal(cleanChapterTitle('Epic of Gilgamesh', 'Fountain of Youth'), 'Epic of Gilgamesh');
});

test('buildDeckFromStructured: keeps paragraphs separate and marks chapter starts cleanly', () => {
  const structured = reassembleStructuredProse(
    [
      {
        text: 'The Fountain of Youth is a mythical spring that supposedly restores the youth of anyone who drinks or bathes in its waters.',
        sectionTitle: 'Lead',
        paragraphIndex: 0,
        sourceKind: 'wikipedia_html',
        sourceOrder: 0,
      },
      {
        text: 'In the Epic of Gilgamesh, Gilgamesh searches for immortality after Enkidu dies. Utnapishtim can only tell him the secret of a plant called The-Old-Man-Will-Be-Made-Young that grows beneath the sea.',
        sectionTitle: 'Epic of Gilgamesh',
        paragraphIndex: 0,
        sourceKind: 'wikipedia_html',
        sourceOrder: 1,
      },
      {
        text: 'Scholars note that the plant motif echoed across ancient Mesopotamia. Tales of sacred springs later spread westward across trade routes.',
        sectionTitle: 'Epic of Gilgamesh',
        paragraphIndex: 1,
        sourceKind: 'wikipedia_html',
        sourceOrder: 2,
      },
      {
        text: "An account related to the story of Alexander and the water of life occurs in chapter 18 of the Qu'ran, though here Moses is the seeker. Commentators linked the motif to older Middle Eastern legends.",
        sectionTitle: 'Alexander Romance',
        paragraphIndex: 0,
        sourceKind: 'wikipedia_html',
        sourceOrder: 3,
      },
    ],
    'Fountain of Youth'
  );

  const deck = buildDeckFromStructured(structured, 'Fountain of Youth', { minCards: 3 });
  assert.ok(deck.cards.length >= 3, `expected >=3 cards, got ${deck.cards.length}`);

  const gilgameshCards = deck.cards.filter((c) => c.chapterTitle === 'Epic of Gilgamesh');
  assert.ok(gilgameshCards.length >= 2, 'should keep two paragraphs under Epic of Gilgamesh separate');
  assert.equal(gilgameshCards[0].isChapterStart, true);
  assert.equal(gilgameshCards[1].isChapterStart, undefined);
  assert.match(gilgameshCards[0].text, /Gilgamesh/, 'first Gilgamesh card must include setup context');

  const alexCard = deck.cards.find((c) => c.chapterTitle === 'Alexander Romance');
  assert.ok(alexCard, 'should emit Alexander Romance chapter card');
  assert.equal(alexCard?.isChapterStart, true);
  assert.equal(deck.cards[0].chapterTitle, undefined, 'Lead heading must not leak onto Card 0');
});

test('readerTest: Ulysses S. Grant cold "Although... the battle, the situation" jump fails', () => {
  const dykHook = card([
    'Did you know — General Ulysses Grant\'s horse slipped and fell while descending the treacherous "W" Road (pictured) in 1863?',
  ]);
  const badSlide =
    'Although Grant had won the battle, the situation was little changed. Grant, now realizing that the South was determined to fight, would later write, "Then, indeed, I gave up all idea of saving the Union except by complete conquest."';
  const fails = readerTest(
    {
      sentences: [
        'Although Grant had won the battle, the situation was little changed.',
        'Grant, now realizing that the South was determined to fight, would later write, "Then, indeed, I gave up all idea of saving the Union except by complete conquest."',
      ],
      sourceStart: 8,
    },
    [dykHook],
    { articleTitle: 'Ulysses S. Grant' }
  );
  assert.ok(
    fails.includes('unintroduced_reference'),
    `expected unintroduced_reference for "the battle"/"the situation", got ${fails}`
  );
  assert.ok(
    fails.includes('non_adjacent_connective'),
    `expected non_adjacent_connective for skipped "Although", got ${fails}`
  );

  // filterCardsForFlow pushes that broken opener out of slot 1 when serving legacy facts.
  const filtered = filterCardsForFlow(
    [
      { extractText: badSlide },
      { extractText: 'Ulysses S. Grant served as the 18th president of the United States from 1869 to 1877.' },
      { extractText: 'Before the Civil War, Grant graduated from West Point and fought in the Mexican-American War.' },
      { extractText: 'In April 1862, Grant led Union forces at the Battle of Shiloh in Tennessee.' },
      { extractText: 'The battle ended with heavy casualties on both sides and cemented Grant as a central Union commander.' },
      { extractText: 'In 1865, Grant accepted General Robert E. Lee\'s surrender at Appomattox Court House.' },
    ],
    dykHook.text,
    'Ulysses S. Grant',
    5
  );
  assert.ok(
    !filtered[0].extractText.startsWith('Although Grant had won the battle'),
    `Card 1 should not be the cold battle aftermath jump: "${filtered[0].extractText}"`
  );
});

test('resolveChapterLabel: v2 Stage 6 source-grounded label rules', () => {
  assert.equal(
    resolveChapterLabel({
      sectionTitle: 'Precursors',
      previousSectionTitle: '(lead)',
      proposedTitle: 'Anything else',
      sourceText: 'In the Epic of Gilgamesh, Gilgamesh seeks immortality.',
      articleTitle: 'Fountain of Youth',
    }),
    'Precursors'
  );
  assert.equal(
    resolveChapterLabel({
      sectionTitle: 'Precursors',
      previousSectionTitle: 'Precursors',
      proposedTitle: 'Epic of Gilgamesh',
      sourceText: 'In the epic of Gilgamesh, Gilgamesh seeks immortality.',
      articleTitle: 'Fountain of Youth',
    }),
    'Epic of Gilgamesh'
  );
  assert.equal(
    resolveChapterLabel({
      sectionTitle: 'Precursors',
      previousSectionTitle: 'Precursors',
      proposedTitle: "Alexander Romance & Qur'an",
      sourceText: "An account related to Alexander occurs in chapter 18 of the Qur'an.",
      articleTitle: 'Fountain of Youth',
    }),
    undefined
  );
  for (const bad of ['Detail 2', 'Legacy', 'In popular culture', 'Overview', 'Lead', '(lead)', 'Fountain of Youth']) {
    assert.equal(cleanChapterTitle(bad, 'Fountain of Youth'), undefined, `expected ${bad} suppressed`);
  }
});
