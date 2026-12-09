// story: fix-ci-a11y-harness — BUG-2026-12-08T19-56-16Z cause A.
//
// Two gate suites need the same rule: a browser-backed test skips with a reason on a machine without
// Chromium, and FAILS under CI, where a skip would be a quiet hole. tests/a11yGate.test.ts had that rule;
// tests/a11yZoom.test.ts copied the comment but not the probe — under CI its copy fell straight through to
// assert.fail, so those two tests could never pass on the runner no matter which browser existed. One
// implementation, injected probe, three arms pinned here so a future copy cannot diverge again.
import test from 'node:test';
import assert from 'node:assert/strict';

import { requireBrowserFor } from './browserGate.ts';

type SkipCapable = { skip(message?: string): void };
const recordingSkip = (): { t: SkipCapable; skipped: string[] } => {
  const skipped: string[] = [];
  return { t: { skip: (m?: string) => skipped.push(m ?? '') }, skipped };
};

test('a machine with a browser runs the control, CI or not', () => {
  const { t, skipped } = recordingSkip();
  assert.equal(requireBrowserFor(t, 'the suite needs a browser', () => '/usr/bin/chromium', false), true);
  assert.equal(requireBrowserFor(t, 'the suite needs a browser', () => '/usr/bin/chromium', true), true);
  assert.deepEqual(skipped, [], 'a present browser never skips');
});

test('under CI a missing browser is a failure, not a skip — the arm that hid behind a dead probe', () => {
  const { t } = recordingSkip();
  // The exact defect: CI + no probe result must throw, and the message must name the suite that needed it.
  assert.throws(
    () => requireBrowserFor(t, 'the zoom gate needs a Chromium build', () => null, true),
    (err: Error) => err instanceof assert.AssertionError && /zoom gate needs a Chromium build/.test(err.message),
  );
});

test('locally a missing browser skips with the reason, and says how to opt in', () => {
  const { t, skipped } = recordingSkip();
  assert.equal(requireBrowserFor(t, 'the suite needs a browser', () => null, false), false);
  assert.equal(skipped.length, 1, 'a local skip must announce itself');
  assert.match(skipped[0], /IMPECCABLE_BROWSER/, 'the skip must name the opt-in');
});

test('the real probe is wired in by default, so callers cannot forget it', () => {
  // Default arguments must consult the actual harness resolver — a default of `() => null` would make every
  // browser-backed test fail under CI on a machine that has a browser, which is the mirror-image defect.
  const src = String(requireBrowserFor);
  assert.match(src, /findChrome/, 'the default probe must be the harness findChrome');
});
