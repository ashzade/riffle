import test from 'node:test';
import assert from 'node:assert/strict';

import {
  cleanForChunking,
  segmentSentences,
  normalizeParentheticals,
  countWords,
  chunkIntoCards,
  validateCard,
} from '../src/utils/cardChunking.js';
import { splitIntoTargetBoundCards } from '../src/utils/sentenceChunk.js';

// A helper that builds a single, grammatically whole sentence of exactly `n`
// words, so we can reason about the 20–60 word card bound deterministically.
// Includes a finite verb ("showed") so the card passes the §C subject+verb
// check that chunkIntoCards now enforces by default.
function sentenceOf(n: number, tag: string): string {
  const filler = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet'];
  const words: string[] = [`The ${tag} study`, 'showed'];
  let i = 0;
  while (words.length < n) words.push(filler[i++ % filler.length]);
  return words.slice(0, n).join(' ') + '.';
}

// ============================================================================
// Rule 2 — a real sentence segmenter (not a split on ". ")
// ============================================================================

test('segmenter: abbreviations (Dr., St., No., c., ca., vs.) never split a sentence', () => {
  const s = segmentSentences('Dr. Smith visited St. Paul’s. He stayed for a week.');
  assert.deepEqual(s, ['Dr. Smith visited St. Paul’s.', 'He stayed for a week.']);

  const t = segmentSentences('See No. 5 for details. The case was vs. the state, c. 1900.');
  assert.equal(t.length, 2);
  assert.ok(t[0].startsWith('See No. 5'));
});

test('segmenter: decimals and version numbers are never split', () => {
  const s = segmentSentences('The value was 3.14 and 1.2.3 later. It held.');
  assert.deepEqual(s, ['The value was 3.14 and 1.2.3 later.', 'It held.']);
});

test('segmenter: ellipses are non-terminals and do not split', () => {
  const s = segmentSentences('He paused... then left.');
  assert.deepEqual(s, ['He paused… then left.']);
});

test('segmenter: a period inside parentheses is not a boundary', () => {
  const s = segmentSentences('He weighed 13.5 st. (86 kg.) and walked on.');
  assert.equal(s.length, 1);
  assert.ok(s[0].includes('(86 kg.)'));
});

test('segmenter: a period inside a quoted span is not a boundary', () => {
  const s = segmentSentences('She said "hi." and left the room.');
  assert.equal(s.length, 1);
  assert.ok(s[0].includes('"hi."'));
});

test('segmenter: initials (J. R. R.) are protected', () => {
  const s = segmentSentences('J. R. R. Tolkien wrote many books. He was English.');
  assert.equal(s.length, 2);
  assert.ok(s[0].startsWith('J. R. R. Tolkien'));
});

test('segmenter: a "?" in the article title does not split', () => {
  const title = 'Where in the World Is Carmen Sandiego?';
  const s = segmentSentences('Where in the World Is Carmen Sandiego? was a hit. It ran for years.', title);
  assert.equal(s.length, 2);
  assert.ok(s[0].startsWith('Where in the World Is Carmen Sandiego? was a hit.'));
});

// ============================================================================
// Rule 3 — parentheticals belong to their sentence; removable ones are stripped
// ============================================================================

test('normalizeParentheticals: removes a unit conversion (86 kg)', () => {
  assert.equal(normalizeParentheticals('He weighed 13.5 st. (86 kg) in 1900.'), 'He weighed 13.5 st. in 1900.');
});

test('normalizeParentheticals: removes a two-part unit conversion (13.5 st. 86 kg)', () => {
  const out = normalizeParentheticals('The claimant weighed (13.5 st. 86 kg) at trial.');
  assert.equal(out, 'The claimant weighed at trial.');
});

test('normalizeParentheticals: removes a qualified measurement (about 5 miles)', () => {
  assert.equal(normalizeParentheticals('The route ran (about 5 miles) through the hills.'), 'The route ran through the hills.');
});

test('normalizeParentheticals: removes a pronunciation / IPA parenthetical', () => {
  assert.equal(normalizeParentheticals("The word (pronounced 'soh-lee') is rare."), 'The word is rare.');
});

test('normalizeParentheticals: keeps a non-removable parenthetical in place', () => {
  assert.equal(normalizeParentheticals('He (a tall man) left the room.'), 'He (a tall man) left the room.');
});

test('normalizeParentheticals: keeps a plain year parenthetical', () => {
  assert.equal(normalizeParentheticals('The treaty (1919) ended the war.'), 'The treaty (1919) ended the war.');
});

// ============================================================================
// Rule 4 — clean text before chunking
// ============================================================================

test('cleanForChunking: removes a stray leading quote', () => {
  assert.equal(cleanForChunking('"Hello there.'), 'Hello there.');
});

test('cleanForChunking: removes an orphan leading ) ] and comma', () => {
  assert.equal(cleanForChunking(') Hello there.'), 'Hello there.');
  assert.equal(cleanForChunking('], and it went on.'), 'and it went on.');
});

test('cleanForChunking: keeps a balanced quoted span', () => {
  assert.equal(cleanForChunking('"Hello there." he said.'), '"Hello there." he said.');
});

test('cleanForChunking: fixes "Ken \'s" spacing left by a removed link', () => {
  assert.equal(cleanForChunking("Ken 's dog ran away."), "Ken's dog ran away.");
});

test('cleanForChunking: removes citation markers, empty parens, and double spaces', () => {
  assert.equal(cleanForChunking('He left.[1]'), 'He left.');
  assert.equal(cleanForChunking('He ( ) left.'), 'He left.');
  assert.equal(cleanForChunking('He  left.'), 'He left.');
});

// ============================================================================
// Rule 1 — cards are whole sentences, 20–60 words, too-long sentences skipped
// ============================================================================

test('chunkIntoCards: groups consecutive whole sentences up to the word bound', () => {
  // Three ~25-word sentences: two merge (<=60), the third starts a new card.
  const text = `${sentenceOf(25, 'first')} ${sentenceOf(25, 'second')} ${sentenceOf(25, 'third')}`;
  const cards = chunkIntoCards(text, { maxWords: 60 });
  assert.equal(cards.length, 2);
  for (const c of cards) {
    assert.ok(countWords(c) <= 60, `card over bound: ${countWords(c)} words`);
    // Every card is made of whole sentences (ends with terminal punctuation).
    assert.match(c, /[.!?]["'”)\]]*$/);
  }
});

test('chunkIntoCards: a single over-long sentence is skipped, never cut', () => {
  const long = sentenceOf(80, 'long'); // 80 words > 60
  const cards = chunkIntoCards(long, { maxWords: 60 });
  assert.equal(cards.length, 0, 'an 80-word sentence must be skipped, not truncated');
});

test('chunkIntoCards: a too-long sentence is dropped and its neighbours are kept whole', () => {
  const text = `${sentenceOf(20, 'a')} ${sentenceOf(90, 'long')} ${sentenceOf(20, 'b')}`;
  const cards = chunkIntoCards(text, { maxWords: 60 });
  // The 90-word sentence is skipped. "a" and "b" are not consecutive (the long
  // sentence sat between them), so they become two separate whole-sentence cards.
  assert.equal(cards.length, 2);
  assert.ok(cards.some((c) => c.includes('The a study')));
  assert.ok(cards.some((c) => c.includes('The b study')));
  assert.ok(!cards.some((c) => c.includes('The long study')));
});

test('chunkIntoCards: never emits a mid-sentence fragment', () => {
  const text = `${sentenceOf(30, 'one')} ${sentenceOf(28, 'two')} ${sentenceOf(31, 'three')}`;
  const cards = chunkIntoCards(text, { maxWords: 60 });
  for (const c of cards) {
    // Each card must be a concatenation of whole source sentences — no card may
    // begin or end in the middle of a sentence.
    assert.match(c, /^[A-Z]/);
    assert.match(c, /[.!?]["'”)\]]*$/);
  }
});

// ---------------------------------------------------------------------------
// §B rule 6 (1–3 sentences) + §C automatic checks — enforced by the chunker
// itself, so EVERY caller (server standardizeFacts, client modularizeTopicCards,
// the deck builder) gets acceptable cards, not just the flowing deck.
// ---------------------------------------------------------------------------

test('chunkIntoCards: caps a card at 3 sentences (§B rule 6)', () => {
  // Eight short sentences: with no word pressure, the sentence cap alone
  // decides the grouping — 3 + 3 + 2, never a 4-sentence card.
  const text = Array.from({ length: 8 }, (_, i) => `Sentence number ${i + 1} remained clear.`).join(' ');
  const cards = chunkIntoCards(text);
  assert.equal(cards.length, 3);
  for (const c of cards) {
    const n = (c.match(/\./g) || []).length;
    assert.ok(n <= 3, `card has ${n} sentences: ${c}`);
  }
});

test('chunkIntoCards: rejects a verb-opener fragment card (§C: subject + main verb)', () => {
  // The Wearside-Jack-style fragment must never come out of the chunker.
  const cards = chunkIntoCards('Was angry that the verdict was delayed in Manchester.');
  assert.deepEqual(cards, []);
});

test('chunkIntoCards: rejects cards failing any §C check', () => {
  // validateCard is the gate the chunker applies — spot-check it rejects what
  // §C lists and accepts clean prose.
  assert.ok(validateCard({ text: 'roger left.', sentences: ['roger left.'] }).includes('bad_start'));
  assert.ok(validateCard({ text: 'Roger left (in 1989.', sentences: ['Roger left (in 1989.'] }).includes('unbalanced'));
  assert.deepEqual(validateCard({ text: 'Roger left in 1989.', sentences: ['Roger left in 1989.'] }), []);
});

test('chunkIntoCards: validate:false keeps raw grouping for callers that gate elsewhere', () => {
  const cards = chunkIntoCards('Was angry that the verdict was delayed.', { validate: false });
  assert.equal(cards.length, 1);
});

// ============================================================================
// Regression cases from the acceptance list (docs/v2/chunking-rules.md §D)
// that are fundamentally about Section A behaviour.
// ============================================================================

test('Tichborne: "(13.5 st. 86 kg)" is never split and the unit conversion is removed', () => {
  const text = 'The claimant weighed 13.5 st. (86 kg) when he was examined in 1875.';
  const cards = chunkIntoCards(text);
  assert.equal(cards.length, 1, 'must stay one card, not split inside the parenthetical');
  assert.ok(cards[0].includes('13.5 st.'), 'the "st." abbreviation must not split the sentence');
  assert.ok(!cards[0].includes('86 kg'), 'the unit conversion parenthetical must be removed');
});

test('Sheng Long: a card beginning with a stray quote is cleaned', () => {
  const cards = chunkIntoCards('"Sheng Long was a Chinese diplomat who served abroad.');
  assert.equal(cards.length, 1);
  assert.ok(!cards[0].startsWith('"'), 'must not begin with a stray quote');
  assert.ok(cards[0].startsWith('Sheng Long'));
});

test('Firmament: a scripture-citation list in parentheses is never split (Isa. 42.5; Ps.136.6)', () => {
  const text =
    'The meaning of the verb rqʿ concerns the hammering of the vault of heaven into firmness (Isa. 42.5; Ps.136.6). The Vulgate translates rāqīaʿ with firmamentum, and that remains the best rendering.';
  const sentences = segmentSentences(cleanForChunking(text));
  assert.equal(sentences.length, 2, JSON.stringify(sentences));
  assert.ok(sentences[0].endsWith('(Isa. 42.5; Ps.136.6).'), 'citation list must stay inside its sentence');
  for (const c of chunkIntoCards(text)) {
    assert.ok(!c.startsWith('42.5; Ps.136.6).'), 'no card may open with the orphan citation tail');
    assert.match(c, /^[A-Z]/);
    assert.match(c, /[.!?]["'”)\]]*$/);
  }
});

test('segmenter: scripture book abbreviations (Isa., Ps.) never split a sentence', () => {
  const s = segmentSentences('See Isa. 42.5 and Ps.136.6 for the hammering motif. The Vulgate agrees.');
  assert.equal(s.length, 2, JSON.stringify(s));
  assert.ok(s[0].startsWith('See Isa. 42.5'));
  assert.ok(s[1].startsWith('The Vulgate'));
});

test('Sheng Long: a card beginning with a stray ")" is cleaned', () => {
  const cards = chunkIntoCards(') Sheng Long served in the capital for many years.');
  assert.equal(cards.length, 1);
  assert.ok(!cards[0].startsWith(')'), 'must not begin with an orphan bracket');
  assert.ok(cards[0].startsWith('Sheng Long'));
});

// ============================================================================
// Integration — the replaced entry point (splitIntoTargetBoundCards) uses the
// new word-based, whole-sentence rules.
// ============================================================================

test('splitIntoTargetBoundCards delegates to the word-based chunker', () => {
  const text = `${sentenceOf(25, 'first')} ${sentenceOf(25, 'second')} ${sentenceOf(25, 'third')}`;
  const cards = splitIntoTargetBoundCards(text, 160, 220);
  assert.equal(cards.length, 2);
  for (const c of cards) assert.ok(countWords(c) <= 60);
});
