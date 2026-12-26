// Regression: right-swipe / right-drag on slide 0 must be a no-op — it no
// longer opens the help/start screen (Story: t_c8547b24). Source-level pin:
// no swipe/pointer trigger may call onOpenHelp, while the a11y help control
// and the left-swipe-past-last-slide gesture error must survive.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/components/TopicRow.tsx', import.meta.url), 'utf8');

test('TopicRow never records right_help or opens help from a swipe', () => {
  assert.equal(source.includes('right_help'), false);
  assert.equal(source.includes("onOpenHelpRef.current('swipe')"), false);
  assert.equal(source.includes("onOpenHelp('swipe')"), false);
});

test('TopicRow keeps the a11y help control', () => {
  assert.match(source, /onClick=\{\(\) => onOpenHelp\('a11y'\)\}/);
});

test('TopicRow keeps the left-swipe-past-last-slide gesture error', () => {
  assert.match(source, /recordGestureError\('left', currentCardId, topic\.id\)/);
});
