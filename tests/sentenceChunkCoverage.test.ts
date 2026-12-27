import test from 'node:test';
import assert from 'node:assert/strict';

import {
  splitSentences,
  endsWithTerminalPunctuation,
  ensureTerminalPunctuation,
  rewriteLongSentence,
  countWords,
  boundByWordCap,
  boundHookText,
  assertCardBounds,
  splitIntoTargetBoundCards,
  hasContentOverlap,
  getFontBracket,
  modularizeTopicCards,
} from '../src/utils/sentenceChunk.js';
import type { FeedCard } from '../src/types/index.js';

// Whole, finite-verb sentence of exactly `n` words ("The <tag> study showed … .").
function sentenceOf(n: number, tag: string): string {
  const filler = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet'];
  const words: string[] = [`The ${tag} study`, 'showed'];
  let i = 0;
  while (words.length < n) words.push(filler[i++ % filler.length]);
  return words.slice(0, n).join(' ') + '.';
}

function makeCard(overrides: Partial<FeedCard> = {}): FeedCard {
  // FeedCard carries many required metadata fields irrelevant to chunking;
  // build a minimal shape and assert the type.
  const base = {
    id: 'c1',
    topicId: 't1',
    topicSlug: 'slug',
    topicDisplayName: 'Test Subject',
    cardType: 'statement',
    title: 'Test Subject',
    focusTag: 'general',
    sourceUrl: 'https://example.com/wiki/Test',
    extractText: '',
  };
  return { ...base, ...overrides } as FeedCard;
}

function longWords(n: number, word = 'word'): string {
  return Array.from({ length: n }, () => word).join(' ');
}

// ---------------------------------------------------------------------------
// splitSentences (delegates to splitSentencesSafe)
// ---------------------------------------------------------------------------

test('splitSentences: empty and whitespace-only input', () => {
  assert.deepEqual(splitSentences(''), []);
  assert.deepEqual(splitSentences('   \n\t '), []);
});

test('splitSentences: splits on . ? ! and protects abbreviations', () => {
  assert.deepEqual(splitSentences('Dr. Smith arrived. He stayed! Really? Yes.'), [
    'Dr. Smith arrived.',
    'He stayed!',
    'Really?',
    'Yes.',
  ]);
  assert.deepEqual(splitSentences('The U.S. team won. It was close.'), [
    'The U.S. team won.',
    'It was close.',
  ]);
  assert.deepEqual(splitSentences('See e.g. the chart. Then decide.'), [
    'See e.g. the chart.',
    'Then decide.',
  ]);
});

test('splitSentences: single sentence without terminal punctuation is kept', () => {
  assert.deepEqual(splitSentences('A lone fragment'), ['A lone fragment']);
});

test('splitSentences: articleTitle protects a ? in the title', () => {
  const title = 'Where in the World Is Carmen Sandiego?';
  const out = splitSentences('Where in the World Is Carmen Sandiego? was a hit. It ran for years.', title);
  assert.equal(out.length, 2);
  assert.ok(out[0].startsWith('Where in the World Is Carmen Sandiego? was a hit.'));
});

// ---------------------------------------------------------------------------
// endsWithTerminalPunctuation
// ---------------------------------------------------------------------------

test('endsWithTerminalPunctuation: terminal marks, with and without closers', () => {
  for (const t of ['Done.', 'Done!', 'Done?', '  Done.  ', 'She said "Go."', "It ended.'", 'Result.)', 'Result.]', 'Done.”']) {
    assert.equal(endsWithTerminalPunctuation(t), true, t);
  }
});

test('endsWithTerminalPunctuation: rejects non-terminal endings', () => {
  // Note: 'Done...' still matches — the regex only requires a terminal mark at the end.
  for (const t of ['', '   ', 'Done', 'Done;', 'Done:', 'Done—', 'Done…']) {
    assert.equal(endsWithTerminalPunctuation(t), false, t);
  }
});

// ---------------------------------------------------------------------------
// ensureTerminalPunctuation
// ---------------------------------------------------------------------------

test('ensureTerminalPunctuation: empty/whitespace returns empty string', () => {
  assert.equal(ensureTerminalPunctuation(''), '');
  assert.equal(ensureTerminalPunctuation('   '), '');
});

test('ensureTerminalPunctuation: keeps existing terminal punctuation (incl. closers)', () => {
  assert.equal(ensureTerminalPunctuation('Done.'), 'Done.');
  assert.equal(ensureTerminalPunctuation('  Done!  '), 'Done!');
  assert.equal(ensureTerminalPunctuation('She said "Go."'), 'She said "Go."');
});

test('ensureTerminalPunctuation: converts trailing semicolon/colon/dash to a period', () => {
  assert.equal(ensureTerminalPunctuation('First part;'), 'First part.');
  assert.equal(ensureTerminalPunctuation('First part:'), 'First part.');
  assert.equal(ensureTerminalPunctuation('First part—'), 'First part.');
  assert.equal(ensureTerminalPunctuation('First part–'), 'First part.');
  assert.equal(ensureTerminalPunctuation('First part;"'), 'First part.');
  // A space between the mark and the closing quote is not a recognised closer run.
  assert.equal(ensureTerminalPunctuation('First part; "'), 'First part; ".');
});

test('ensureTerminalPunctuation: appends a period otherwise', () => {
  assert.equal(ensureTerminalPunctuation('No ending'), 'No ending.');
  assert.equal(ensureTerminalPunctuation('Ellipsis…'), 'Ellipsis….');
});

// ---------------------------------------------------------------------------
// rewriteLongSentence
// ---------------------------------------------------------------------------

test('rewriteLongSentence: short sentence is returned with punctuation ensured', () => {
  assert.deepEqual(rewriteLongSentence('Short sentence'), ['Short sentence.']);
  assert.deepEqual(rewriteLongSentence('  Short sentence!  '), ['Short sentence!']);
  assert.deepEqual(rewriteLongSentence('A ' + longWords(10) + ' ended;'), ['A ' + longWords(10) + ' ended.']);
});

test('rewriteLongSentence: custom maxChars keeps a sentence at/below the cap whole', () => {
  const s = 'The river was wide and deep.';
  assert.deepEqual(rewriteLongSentence(s, 30), [s]);
});

const SEMICOLON_SENTENCE =
  'The ancient lighthouse showed a steady beam across the harbour each night and guided the fishing boats safely home through every storm and heavy rain; ' +
  'the keeper lit the lamp before sunset, rang the harbour bell for the returning boats, and recorded each ship\'s arrival in the weather log.';

test('rewriteLongSentence: splits at a semicolon when both halves are finite clauses', () => {
  const s = SEMICOLON_SENTENCE;
  assert.ok(s.length > 220);
  const out = rewriteLongSentence(s);
  assert.equal(out.length, 2);
  assert.ok(out[0].endsWith('.') && out[1].endsWith('.'));
  assert.ok(out[0].startsWith('The ancient lighthouse'));
  assert.ok(out[1].startsWith('The keeper'));
});

test('rewriteLongSentence: splits at an em-dash / colon when both halves are finite', () => {
  const colon =
    'The treaty, signed in the capital after months of negotiation and debate between the rival kingdoms and their envoys, ' +
    ': the council agreed to fund the new railway and the harbour works and to settle the disputed border lands and to rebuild the ruined bridges across the valley.';
  assert.ok(colon.length > 220);
  assert.equal(rewriteLongSentence(colon).length, 2);

  const dash =
    'The expedition carried supplies for the long winter ahead, including food and medicine for the whole company of travellers ' +
    '— the guides knew the passes and led the caravan safely through the mountains and across the frozen rivers.';
  assert.ok(dash.length > 220);
  assert.equal(rewriteLongSentence(dash).length, 2);
});

test('rewriteLongSentence: skips a strong boundary whose second half has no finite verb', () => {
  const s =
    'The harbour signal showed a bright light each evening; ' +
    'the tall iron tower beside the river near the busy harbour during the long winter nights and the cold spring mornings and the quiet autumn evenings and the bright summer afternoons along the winding shore.';
  assert.ok(s.length > 220);
  const out = rewriteLongSentence(s);
  assert.equal(out.length, 1);
  assert.equal(out[0], s);
});

test('rewriteLongSentence: splits at comma + coordinating conjunction, preferring the centre', () => {
  const s =
    'The village built a large stone market hall on the green and paved the square before it with granite setts, and the merchants ' +
    'filled its arcades with cloth, grain, and pottery from across the whole kingdom and bargained loudly with every passing traveller.';
  assert.ok(s.length > 220);
  const out = rewriteLongSentence(s);
  assert.equal(out.length, 2);
  assert.ok(out[0].endsWith('.'));
  assert.ok(out[1].startsWith('The merchants'));
  assert.ok(!out[1].startsWith('and '));
});

test('rewriteLongSentence: splits at a plain comma when both halves are finite clauses', () => {
  const s =
    'The astronomers built a large brass telescope on the hill and polished its mirrors until they shone brightly, the young students ' +
    'observed the planets each clear night, and the professor recorded every measurement in the observatory ledger by lamplight.';
  assert.ok(s.length > 220);
  const out = rewriteLongSentence(s);
  // The conjunction path (", and ") wins if it qualifies; otherwise the plain
  // comma path splits. Either way: exactly two finite sentences.
  assert.equal(out.length, 2);
  assert.ok(out.every((p) => endsWithTerminalPunctuation(p)));
});

test('rewriteLongSentence: participial clause with a verbless first half stays whole', () => {
  // The first comma half is a non-finite participial phrase (standing, with…);
  // splitting there would emit a verbless fragment, so the sentence stays whole.
  const s =
    'The old clock tower, a tall stone building beside the market square with four faces and a door and a vane above the cross, was finally restored by volunteers in the spring of 1998 and reopened to visitors with a new exhibition of local history and a restored clock mechanism.';
  assert.ok(s.length > 220);
  const out = rewriteLongSentence(s);
  assert.equal(out.length, 1);
  assert.ok(endsWithTerminalPunctuation(out[0]));
});

test('rewriteLongSentence: long sentence with no safe boundary is kept whole, no ellipses', () => {
  const s = 'The expedition ' + longWords(50, 'traveled') + ' through the valley.';
  assert.ok(s.length > 220);
  const out = rewriteLongSentence(s);
  assert.equal(out.length, 1);
  assert.ok(out[0].endsWith('.'));
  assert.ok(!out[0].includes('...') && !out[0].includes('…'));
});

test('rewriteLongSentence: strong boundary too close to the start is ignored', () => {
  const s =
    'Short; the museum then displayed many rare paintings sculptures manuscripts and photographs gathered from every province during the long and difficult war years before the new building opened its doors to the public in the capital city and welcomed thousands of visitors each week.';
  assert.ok(s.length > 220);
  const out = rewriteLongSentence(s);
  assert.equal(out.length, 1);
});

// ---------------------------------------------------------------------------
// countWords
// ---------------------------------------------------------------------------

test('countWords: empty, whitespace, and multi-space text', () => {
  assert.equal(countWords(''), 0);
  assert.equal(countWords(null as unknown as string), 0);
  assert.equal(countWords('   '), 0);
  assert.equal(countWords('one'), 1);
  assert.equal(countWords('one  two\nthree\tfour'), 4);
});

// ---------------------------------------------------------------------------
// boundByWordCap
// ---------------------------------------------------------------------------

test('boundByWordCap: at/under the cap returns the text unchanged', () => {
  assert.deepEqual(boundByWordCap('A short card.'), ['A short card.']);
  assert.deepEqual(boundByWordCap(sentenceOf(45, 'short')), [sentenceOf(45, 'short')]);
});

test('boundByWordCap: splits at sentence boundaries when over the cap', () => {
  const text = [sentenceOf(30, 'alpha'), sentenceOf(30, 'bravo'), sentenceOf(30, 'charlie')].join(' ');
  const out = boundByWordCap(text);
  assert.ok(out.length >= 2);
  assert.ok(out.every((p) => countWords(p) <= 45));
  assert.ok(out.every((p) => endsWithTerminalPunctuation(p)));
});

test('boundByWordCap: single egregious sentence is grouped by word boundaries', () => {
  const text = 'The survey ' + longWords(140, 'recorded') + ' observations.';
  const out = boundByWordCap(text);
  assert.ok(out.length >= 3);
  assert.ok(out.every((p) => countWords(p) <= 45));
  assert.ok(out.every((p) => endsWithTerminalPunctuation(p)));
  assert.ok(out[0].startsWith('The'));
});

test('boundByWordCap: custom cap splits a multi-sentence text', () => {
  const text = [sentenceOf(12, 'one'), sentenceOf(12, 'two'), sentenceOf(12, 'three')].join(' ');
  const out = boundByWordCap(text, 15);
  assert.equal(out.length, 3);
});

// ---------------------------------------------------------------------------
// boundHookText
// ---------------------------------------------------------------------------

test('boundHookText: empty / whitespace / null returns empty string', () => {
  assert.equal(boundHookText(''), '');
  assert.equal(boundHookText('   '), '');
  assert.equal(boundHookText(null as unknown as string), '');
});

test('boundHookText: within word and char caps returns punctuated text, collapsing whitespace', () => {
  assert.equal(boundHookText('A  short   hook'), 'A short hook.');
  assert.equal(boundHookText('Already done.'), 'Already done.');
});

test('boundHookText: accumulates complete sentences until the next would exceed the cap', () => {
  const text = [sentenceOf(20, 'first'), sentenceOf(20, 'second'), sentenceOf(20, 'third')].join(' ');
  // sentenceOf(n) yields n+2 words (its head phrase is three words); use a
  // generous char cap so only the word cap decides.
  const out = boundHookText(text, 45, 1000);
  assert.ok(countWords(out) <= 45);
  assert.ok(out.includes('first') && out.includes('second'));
  assert.ok(!out.includes('third'));
});

test('boundHookText: char cap alone stops accumulation', () => {
  const text = [sentenceOf(20, 'first'), sentenceOf(20, 'second')].join(' ');
  const out = boundHookText(text, 45, 60);
  assert.ok(out.length <= 60);
  assert.ok(endsWithTerminalPunctuation(out));
});

test('boundHookText: single over-long opening sentence is rewritten at a clause boundary', () => {
  const first = SEMICOLON_SENTENCE;
  assert.ok(first.length > 220);
  const out = boundHookText(first, 45, 260);
  assert.ok(endsWithTerminalPunctuation(out));
  assert.ok(!out.includes('...'));
  assert.ok(out.length <= 260);
});

test('boundHookText: falls back to word-capped first sentence when rewrite yields nothing usable', () => {
  // Opening sentence is over the char cap but a single sentence; rewriteLongSentence
  // (with maxChars=260) keeps it whole, so the 1.15x check may pass or the
  // boundByWordCap fallback runs — either way the result is bounded and punctuated.
  const first = 'The expedition ' + longWords(60, 'traveled') + ' through the valley.';
  const out = boundHookText(first, 45, 260);
  assert.ok(endsWithTerminalPunctuation(out));
  assert.ok(out.length <= Math.ceil(260 * 1.15) + 1);
});

test('boundHookText: very tight caps truncate at a word boundary, never mid-word', () => {
  const out = boundHookText('The quick brown fox jumps over the lazy dog again and again.', 45, 12);
  assert.ok(out.length <= 13);
  assert.ok(endsWithTerminalPunctuation(out));
  assert.ok(!out.includes('...'));
});

// ---------------------------------------------------------------------------
// assertCardBounds
// ---------------------------------------------------------------------------

test('assertCardBounds: silent under the bound, warns once over it', () => {
  const warnings: unknown[][] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  try {
    assertCardBounds('A short card.');
    assert.equal(warnings.length, 0);

    const over = longWords(61, 'word') + '.';
    assertCardBounds(over);
    assert.equal(warnings.length, 1);
    assert.match(String(warnings[0][0]), /60-word bound \(61 words\)/);

    // Same over-bound text is deduped.
    assertCardBounds(over);
    assert.equal(warnings.length, 1);

    // Custom bound.
    assertCardBounds('one two three four five', 4);
    assert.equal(warnings.length, 2);
  } finally {
    console.warn = original;
  }
});

// ---------------------------------------------------------------------------
// splitIntoTargetBoundCards
// ---------------------------------------------------------------------------

test('splitIntoTargetBoundCards: empty input yields no cards', () => {
  assert.deepEqual(splitIntoTargetBoundCards(''), []);
  assert.deepEqual(splitIntoTargetBoundCards('   '), []);
});

test('splitIntoTargetBoundCards: groups sentences into 20–60 word cards', () => {
  const text = [sentenceOf(25, 'one'), sentenceOf(25, 'two'), sentenceOf(25, 'three')].join(' ');
  const out = splitIntoTargetBoundCards(text);
  assert.ok(out.length >= 2);
  assert.ok(out.every((c) => countWords(c) >= 20 && countWords(c) <= 60));
});

test('splitIntoTargetBoundCards: legacy char targets are ignored', () => {
  const text = sentenceOf(30, 'solo');
  assert.deepEqual(splitIntoTargetBoundCards(text, 160, 220), splitIntoTargetBoundCards(text, 1, 2));
});

// ---------------------------------------------------------------------------
// hasContentOverlap
// ---------------------------------------------------------------------------

test('hasContentOverlap: empty or stopword-only inputs never overlap', () => {
  assert.equal(hasContentOverlap('', 'anything'), false);
  assert.equal(hasContentOverlap('The the and of', 'The and of in on'), false);
  assert.equal(hasContentOverlap('ab cd ef', 'ab cd ef'), false);
});

test('hasContentOverlap: identical / paraphrased content overlaps (Jaccard)', () => {
  assert.equal(hasContentOverlap(
    'The lighthouse beam guided ships safely into the harbour at night',
    'Ships were guided safely into the harbour by the lighthouse beam at night',
  ), true);
});

test('hasContentOverlap: shared 5+ word phrase overlaps even when surroundings differ', () => {
  assert.equal(hasContentOverlap(
    'It ranged from less than a hundred metres to several kilometres across the region',
    'Surveyors reported that it ranged from less than a hundred metres to several kilometres in 1920',
  ), true);
});

test('hasContentOverlap: distinct facts about the same subject do not overlap', () => {
  assert.equal(hasContentOverlap(
    'The lighthouse was built by masons during the reign of Henry',
    'The lighthouse featured a rotating lens invented by a Dutch engineer',
  ), false);
});

test('hasContentOverlap: a shared subject title alone is stripped, not overlap', () => {
  const a = 'The Great Lighthouse of Alexandria stood on a rocky island';
  const b = 'The Great Lighthouse of Alexandria was destroyed by earthquakes';
  assert.equal(hasContentOverlap(a, b, 'The Great Lighthouse of Alexandria'), false);
  // Identical text is overlap regardless of subject handling.
  assert.equal(hasContentOverlap(a, a), true);
});

test('hasContentOverlap: subject stripping handles the leading-article variant', () => {
  const a = 'The Eiffel Tower was designed by Gustave Eiffel';
  const b = 'The Eiffel Tower was completed for the exhibition';
  assert.equal(hasContentOverlap(a, b, 'The Eiffel Tower'), false);
});

test('hasContentOverlap: punctuation and case are normalized', () => {
  assert.equal(hasContentOverlap(
    'Lighthouses! Guided SHIPS, safely.',
    'lighthouses guided ships safely',
  ), true);
});

// ---------------------------------------------------------------------------
// getFontBracket
// ---------------------------------------------------------------------------

test('getFontBracket: boundaries 119/120/200/201', () => {
  assert.deepEqual(getFontBracket(119), {
    fontSize: '1.5rem', lineHeight: '1.4',
    className: 'text-[1.5rem] leading-[1.4]', category: 'short',
  });
  assert.deepEqual(getFontBracket(0).category, 'short');
  assert.equal(getFontBracket(120).category, 'medium');
  assert.equal(getFontBracket(120).fontSize, '1.25rem');
  assert.equal(getFontBracket(120).lineHeight, '1.4');
  assert.equal(getFontBracket(200).category, 'medium');
  assert.equal(getFontBracket(201).category, 'long');
  assert.deepEqual(getFontBracket(201), {
    fontSize: '1.0rem', lineHeight: '1.5',
    className: 'text-[1.0rem] leading-[1.5]', category: 'long',
  });
  assert.equal(getFontBracket(500).category, 'long');
});

// ---------------------------------------------------------------------------
// modularizeTopicCards
// ---------------------------------------------------------------------------

test('modularizeTopicCards: null and empty input return []', () => {
  assert.deepEqual(modularizeTopicCards(null as unknown as FeedCard[]), []);
  assert.deepEqual(modularizeTopicCards([]), []);
});

test('modularizeTopicCards: statement card with empty text is dropped', () => {
  assert.deepEqual(modularizeTopicCards([makeCard({ extractText: '   ' })]), []);
});

test('modularizeTopicCards: statement card whose chunks all fail validation is dropped', () => {
  assert.deepEqual(modularizeTopicCards([makeCard({ extractText: 'Too short.' })]), []);
});

test('modularizeTopicCards: single valid chunk keeps id and ensures punctuation', () => {
  const card = makeCard({ extractText: sentenceOf(30, 'solo') });
  const out = modularizeTopicCards([card]);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'c1');
  assert.equal(out[0].extractText, sentenceOf(30, 'solo'));
  assert.equal(out[0].boldEmphasisPhrase, sentenceOf(30, 'solo').slice(0, 80));
});

test('modularizeTopicCards: multi-chunk card splits into statement parts with media rules', () => {
  const text = [sentenceOf(25, 'one'), sentenceOf(25, 'two'), sentenceOf(25, 'three')].join(' ');
  const card = makeCard({
    extractText: text,
    mediaUrl: 'https://example.com/img.jpg',
    mediaType: 'image',
    videoUrl: 'https://example.com/vid.mp4',
    videoThumbnailUrl: 'https://example.com/thumb.jpg',
    youtubeVideoId: 'abc123',
  });
  const out = modularizeTopicCards([card]);
  assert.ok(out.length >= 2);
  assert.equal(out[0].id, 'c1');
  assert.equal(out[0].mediaType, 'image');
  assert.equal(out[0].videoUrl, 'https://example.com/vid.mp4');
  for (const [i, part] of out.slice(1).entries()) {
    assert.equal(part.id, `c1_part_${i + 2}`);
    assert.equal(part.cardType, 'statement');
    assert.equal(part.mediaUrl, 'https://example.com/img.jpg');
    assert.equal(part.mediaType, 'text_dominant');
    assert.equal(part.videoUrl, undefined);
    assert.equal(part.videoThumbnailUrl, undefined);
    assert.equal(part.youtubeVideoId, undefined);
  }
  for (const part of out) assert.ok(endsWithTerminalPunctuation(part.extractText));
});

test('modularizeTopicCards: narrative card is never split, short hook passes through', () => {
  const hook = 'A short narrative hook.';
  const out = modularizeTopicCards([makeCard({ cardType: 'narrative', extractText: hook })]);
  assert.equal(out.length, 1);
  assert.equal(out[0].extractText, hook);
});

test('modularizeTopicCards: long narrative card is bounded to one slide', () => {
  const text = [sentenceOf(30, 'one'), sentenceOf(30, 'two'), sentenceOf(30, 'three')].join(' ');
  const out = modularizeTopicCards([makeCard({ cardType: 'narrative', extractText: text })]);
  assert.equal(out.length, 1);
  assert.ok(countWords(out[0].extractText) <= 45);
  assert.ok(out[0].extractText.length <= 260);
  assert.ok(endsWithTerminalPunctuation(out[0].extractText));
});

test('modularizeTopicCards: narrative card with empty text stays a single card', () => {
  const out = modularizeTopicCards([makeCard({ cardType: 'narrative', extractText: '' })]);
  assert.equal(out.length, 1);
});

test('modularizeTopicCards: summary cards go through the chunking path', () => {
  const out = modularizeTopicCards([
    makeCard({ cardType: 'summary', extractText: sentenceOf(28, 'sum') }),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].extractText, sentenceOf(28, 'sum'));
});
