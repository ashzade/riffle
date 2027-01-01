/**
 * Coverage floor fix: behavioural pins for the chronology & logic engine
 * (server/chronology.ts) — positional arc prior, keyword classification,
 * temporal extraction, and the deterministic narrative ordering. The phase5
 * e2e suite that previously exercised this is env-gated (PHASE5_TEST_BASE),
 * so the pure modules had no headless coverage of their own.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyArcStage,
  extractTemporalMarkers,
  orderFactsChronologically,
} from '../server/chronology.js';
import type { RiffleFact } from '../server/types.js';

function fact(id: string, text: string): RiffleFact {
  return { id, title: text.slice(0, 20), text };
}

test('extractTemporalMarkers keeps plausible years and flags relative keywords', () => {
  const m = extractTemporalMarkers(
    'It was founded in 1215, and later the charter was confirmed in 1297.'
  );
  assert.deepEqual(m.years, [1215, 1297]);
  assert.ok(m.relative.includes('later'));
});

test('extractTemporalMarkers rejects implausible numbers as years', () => {
  const m = extractTemporalMarkers('Room 42 has 7 windows; the number 5 means little.');
  assert.deepEqual(m.years, []);
  assert.deepEqual(m.relative, []);
});

test('extractTemporalMarkers and orderFactsChronologically handle BC/BCE before AD/CE', () => {
  assert.deepEqual(extractTemporalMarkers('Built around 400 BC and altered in 150 BCE.').years, [-400, -150]);
  const ordered = orderFactsChronologically([
    fact('modern', 'In 1901 divers recovered the bronze gears.'),
    fact('later-bc', 'By 100 BCE artisans refined the dial.'),
    fact('early-bc', 'Around 300 BC scholars proposed the early model.'),
  ]);
  assert.deepEqual(
    ordered.map((f) => f.id),
    ['early-bc', 'later-bc', 'modern']
  );
});

test('classifyArcStage trusts keyword scores over the positional hint', () => {
  // Background wording wins even though the positional hint says outcome.
  assert.equal(
    classifyArcStage('The tower was built by ancient masons.', 'outcome'),
    'background'
  );
});

test('classifyArcStage falls back to the positional hint on keyword-free prose', () => {
  assert.equal(classifyArcStage('The tower has sixty metres of stone.', 'outcome'), 'outcome');
  assert.equal(classifyArcStage('Some plain descriptive sentence.', 'background'), 'background');
});

test('classifyArcStage breaks top-rank keyword ties with the positional hint', () => {
  // 'built' (background) and 'announced' (event) each score 1; the hint decides.
  // (No 'then/later/in <year>' wording — those would add a second event hit.)
  const tie = 'The ship was built, and the design announced.';
  assert.equal(classifyArcStage(tie, 'background'), 'background');
  assert.equal(classifyArcStage(tie, 'event'), 'event');
  // A hint that is NOT tied at the top rank is ignored; the top score wins.
  assert.equal(classifyArcStage('The reforms led to a transformed empire.', 'background'), 'outcome');
});

test('orderFactsChronologically orders by arc stage, then first year, and stamps arcStage', () => {
  const ordered = orderFactsChronologically([
    fact('o', 'Today the bridge remains a landmark of the modern city.'),
    fact('b', 'The bridge was built in 1883 by engineers of the era.'),
    fact('e', 'In 1880 the design was announced to great fanfare.'),
  ]);
  // b and e both classify as event ('built'/'announced' keyword hits);
  // the event pair orders by first year (1880 before 1883), and o is outcome.
  assert.deepEqual(
    ordered.map((f) => f.id),
    ['e', 'b', 'o']
  );
  assert.deepEqual(
    ordered.map((f) => f.arcStage),
    ['event', 'event', 'outcome']
  );
});

test('orderFactsChronologically keeps a stable order for temporally signal-free facts', () => {
  const ordered = orderFactsChronologically([
    fact('x', 'A neutral sentence about the town.'),
    fact('y', 'Another neutral sentence about the town.'),
  ]);
  assert.deepEqual(
    ordered.map((f) => f.id),
    ['x', 'y']
  );
});

test('orderFactsChronologically sorts same-stage facts by first year', () => {
  const res = orderFactsChronologically([
    fact('later', 'In 1904 the second phase finally concluded.'),
    fact('earlier', 'The initial phase ended in 1861.'),
  ]);
  assert.deepEqual(
    res.map((f) => f.id),
    ['earlier', 'later']
  );
});

test('orderFactsChronologically anchors background facts to earliest origin year over modern citation', () => {
  const ordered = orderFactsChronologically([
    fact('modern-book', 'In 1995 the idea gained wider attention after a popular paperback was released.'),
    fact('mayan-root', 'In 1995 scholars revisited the 1520 Mayan calendar tradition behind the ancient myth.'),
  ]);
  assert.equal(ordered[0].id, 'mayan-root');
  assert.equal(ordered[0].arcStage, 'background');
});