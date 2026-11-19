import { test } from 'node:test';
import assert from 'node:assert/strict';

import { validateCard, isBalanced } from '../src/utils/cardFlow.js';

/**
 * docs/v2/chunking-rules.md §C — the deterministic automatic checks that run
 * before a card is accepted (reject on failure). The LLM reader check (§C's
 * final item) is intentionally not covered here.
 */

const card = (text: string, sentences?: string[]) => ({
  text,
  sentences: sentences ?? text.split(/(?<=[.!?])\s+/).filter(Boolean),
});

// 1. Starts with a capital letter or digit. Ends with . ! ? or a closing quote.
test('C1: a clean sentence passes', () => {
  assert.deepEqual(validateCard(card('Roger Tichborne was a young English aristocrat.')), []);
});
test('C1: a lowercase start fails', () => {
  assert.ok(validateCard(card('roger was a young aristocrat.')).includes('bad_start'));
});
test('C1: a missing terminal mark fails', () => {
  assert.ok(validateCard(card('Roger was a young aristocrat')).includes('bad_end'));
});
test('C1: a digit start passes', () => {
  assert.ok(!validateCard(card('1873 was a pivotal year.')).includes('bad_start'));
});
test('C1: a closing quote at the end passes', () => {
  assert.ok(!validateCard(card('He said, "go."')).includes('bad_end'));
});

// 2. Parentheses, brackets, and quotes are balanced.
test('C2: balanced parentheses pass', () => {
  assert.ok(!validateCard(card('He was born in London (in 1989).')).includes('unbalanced'));
});
test('C2: unbalanced parentheses fail', () => {
  assert.ok(validateCard(card('He was born in London (in 1989.')).includes('unbalanced'));
});
test('C2: unbalanced quotes fail', () => {
  assert.ok(validateCard(card('He said "hello to the crowd.')).includes('unbalanced'));
});
test('C2: isBalanced reports straight-quote parity', () => {
  assert.equal(isBalanced('He said "hi" to her.'), true);
  assert.equal(isBalanced('He said "hi to her.'), false);
});

// 3. No leading punctuation, no " 's", no double spaces, no empty brackets.
test('C3: a leading closer fails', () => {
  assert.ok(validateCard(card(') He was born in 1989.')).includes('leading_punct'));
});
test('C3: a double space fails', () => {
  assert.ok(validateCard(card('He was  born in 1989.')).includes('double_space'));
});
test('C3: an empty bracket fails', () => {
  assert.ok(validateCard(card('He was born () in 1989.')).includes('empty_brackets'));
});
test('C3: a clean sentence passes', () => {
  assert.ok(!validateCard(card('He was born in 1989.')).includes('double_space'));
  assert.ok(!validateCard(card("It was Ken's idea.")).includes('space_apostrophe'));
});

// 4. Parses as a sentence with a subject and a main verb.
test('C4: a fragment (verb opener, no subject) fails', () => {
  assert.ok(validateCard(card('Was angry that the verdict was delayed.')).includes('no_subject_verb'));
});
test('C4: a sentence with a subject and verb passes', () => {
  assert.ok(!validateCard(card('The court reached a verdict.')).includes('no_subject_verb'));
});
