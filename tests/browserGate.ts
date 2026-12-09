// story: fix-ci-a11y-harness — BUG-2026-12-08T19-56-16Z cause A.
//
// The browser-capability rule, in one place. A browser-backed test declares its dependency: it skips with
// a reason on a machine without Chromium, and FAILS under CI, where a skip would be a quiet hole in the
// gate. The two variants of this rule that lived in tests/a11yGate.test.ts and tests/a11yZoom.test.ts
// diverged — the zoom copy kept the comment and dropped the probe — and the suite has been red on CI ever
// since. Both suites import this; neither may keep a private copy.
import assert from 'node:assert/strict';

import { findChrome } from '../scripts/lib/headless-browser.mjs';

export type SkipCapable = { skip(message?: string): void };

/**
 * True when the control may run. Probe and CI flag are injectable so the three arms are unit-testable
 * (tests/browserGate.test.ts); production callers pass neither.
 */
export const requireBrowserFor = (
  t: SkipCapable,
  why: string,
  probe: () => unknown = findChrome,
  ci: boolean = process.env.GITHUB_ACTIONS === 'true',
): boolean => {
  if (probe()) return true;
  assert.ok(!ci, `${why} — CI installs a browser, so skipping there would hide the control`);
  t.skip('no Chromium browser found (set IMPECCABLE_BROWSER to run this locally)');
  return false;
};
