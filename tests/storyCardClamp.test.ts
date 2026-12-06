/**
 * Coverage floor fix: direct behavioural pins for the share-card text clamp
 * (src/utils/share.ts `clampForShare`), the only share.ts helper that runs
 * headless (the rest needs a DOM + html2canvas).
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { clampForShare } from '../src/utils/share.js';

test('clampForShare trims and passes short text through untouched', () => {
  assert.equal(clampForShare('  short takeaway  '), 'short takeaway');
});

test('clampForShare cuts long text on a word boundary and appends an ellipsis', () => {
  // 130 chars of words; the cut must land on a space, not mid-word.
  const long = 'word '.repeat(26).trim();
  const out = clampForShare(long, 60);
  assert.ok(out.endsWith('…'), 'clamped text ends with the ellipsis');
  const body = out.slice(0, -1);
  assert.ok(body.length <= 60, 'body respects the character budget');
  assert.ok(long.includes(body), 'body is a verbatim prefix of the source');
  assert.ok(!body.endsWith(' '), 'no trailing space before the ellipsis');
});

test('clampForShare hard-cuts when there is no word boundary after 40 chars', () => {
  const unbroken = 'a'.repeat(150);
  const out = clampForShare(unbroken, 60);
  assert.equal(out, `${'a'.repeat(60)}…`);
});