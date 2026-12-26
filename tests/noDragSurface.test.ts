// story: e08s02 — the pointer-free route is asserted, not assumed.
//
// Story e08.2: "Every swipe-only surface is operable without the wheel and
// without a touch gesture" (WCAG 2.5.7 Dragging Movements, AA — the capsule's
// "1.4.9" is not a WCAG SC number; the story names the real criterion).
// The verified premise is that keyboard operability ALREADY exists through
// controls, and this story ships its own probe as exit evidence (the e09s02
// pattern): scripts/lib/no-drag-page.js enumerates the four swipe/scroll
// surfaces and asserts each has a keyboard-operable route, so the claim is
// graded on the served page — never assumed from e07's work.
//
// This repo has no DOM harness (no jsdom, no Testing Library), so per the
// pattern set by e02s03 (endOfDeckHonesty.test.ts) and e08s01
// (headingOutline.test.ts) the surface pins are source reads on the files
// the story spec names, plus the probe-contract pins that the gate grades.
// The rendered-page assertion itself lives in the gate (task 2), mutation-
// proven by tests/fixtures/noDrag.keyboardless-deck.html.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const repo = new URL('..', import.meta.url);
const readSrc = (p: string): string => readFileSync(new URL(p, repo), 'utf8');

const PROBE = 'scripts/lib/no-drag-page.js';
const SURFACES = [
  'deck-carousel',
  'feed-container-gestures',
  'help-overlay',
  'media-dialog',
] as const;

// ---------------------------------------------------------------------------
// The probe contract — the same shape the motion and heading passes ship.
// ---------------------------------------------------------------------------

test('the no-drag probe exists and carries the { inspected, operable, findings } contract', () => {
  assert.ok(existsSync(new URL(PROBE, repo)), `${PROBE} must exist — the probe is the exit evidence`);
  const probe = readSrc(PROBE);
  assert.ok(probe.includes('__NO_DRAG__'), 'the probe installs its measure() under window.__NO_DRAG__');
  for (const key of ['inspected', 'operable', 'findings']) {
    assert.ok(probe.includes(key), `the probe return value must carry ${key}`);
  }
  // The help-overlay assertion is a REAL keyboard round-trip, not a DOM guess:
  // dispatch the '?' the app's keydown map listens for, then close with Escape.
  assert.ok(probe.includes("'?'"), 'the probe exercises the ? key route (opens the help overlay)');
  assert.ok(probe.includes('Escape'), 'the probe closes the help overlay with the Escape route');
  for (const surface of SURFACES) {
    assert.ok(probe.includes(surface), `the probe names the ${surface} surface (findings must name surfaces)`);
  }
});

// ---------------------------------------------------------------------------
// The four surfaces carry a keyboard route in the served components.
// ---------------------------------------------------------------------------

test('deck carousel + container gestures ride the footer nav controls', () => {
  const footer = readSrc('src/components/TopicCardFooter.tsx');
  // Horizontal route: prev/next slide buttons are native <button>s (focusable, Enter-activatable).
  assert.ok(/<button/.test(footer) && /Go to previous slide/.test(footer),
    'the footer prev/next buttons are native focusable controls');
  // Vertical route: the skip-to-next-topic control is the pointer-free deck nav.
  assert.ok(/Skip to the next topic/.test(footer),
    'the footer carries the skip-to-next-topic control (the vertical pointer-free route)');
  const topicRow = readSrc('src/components/TopicRow.tsx');
  assert.ok(/aria-labelledby/.test(topicRow) && /deck-heading-/.test(topicRow),
    'deck sections stay enumerable by the probe via aria-labelledby deck-heading ids');
});

test('help overlay has a keyboard route: ? opens it, Escape closes it, the close button is focusable', () => {
  const feed = readSrc('src/components/FeedContainer.tsx');
  assert.ok(/role="dialog"/.test(feed) && /aria-modal/.test(feed),
    'the help overlay is a modal dialog the probe can recognize');
  assert.ok(/e\.key === '\?'/.test(feed), "the '?' key opens the overlay without a pointer or touch");
  assert.ok(/e\.key === 'Escape'/.test(feed), 'Escape closes the overlay without a pointer or touch');
  const intro = readSrc('src/components/cards/IntroCard.tsx');
  assert.ok(/onCloseHelp/.test(intro) && /<button/.test(intro),
    'the overlay carries a native focusable close button');
});

test('media dialog is entered by keyboard: the poster trigger is focusable with Enter/Space activation', () => {
  const viewer = readSrc('src/components/media/RiffleMediaViewer.tsx');
  assert.ok(/View full uncropped image/.test(viewer) && /tabIndex=\{0\}/.test(viewer),
    'the poster trigger is a focusable role=button control');
  assert.ok(/e\.key === 'Enter'/.test(viewer),
    'the poster activates with Enter/Space — the dialog is reachable without a pointer');
  assert.ok(/aria-label="Close full image"/.test(viewer),
    'the dialog itself carries a named close control');
  // The probe treats "media cards present" as a poster OR the retry-fallback copy (r4 review P2): if
  // this copy drifts, the media surface would silently stop being asserted on the served page.
  assert.ok(/Retry loading the media/.test(viewer),
    'the retry-fallback copy the probe keys on is pinned here — copy drift must fail this test, ' +
    'not silently shrink the probe population');
});

// ---------------------------------------------------------------------------
// The gate wires the probe — same channel discipline as motion/heading.
// ---------------------------------------------------------------------------

test('the audit runner grades the no-drag pass from the probe return value, with opt-out and mutation arms', () => {
  const run = readSrc('scripts/lib/a11y-audit-run.mjs');
  assert.ok(run.includes('no-drag: '),
    'the graded line prints from the probe return value (the e09s02 contract)');
  assert.ok(run.includes('A11Y_NODRAG_PROBE'), 'fixture-driven gate tests can opt out explicitly');
  assert.ok(run.includes('A11Y_NODRAG_MUTATION'), 'the mutation proof runs through the audit itself');
  // The helper being tested is not the gate: main() must actually call gradeNoDrag and push its
  // verdict, or the pass silently disappears while every test above stays green (r4 audit fix 1).
  assert.ok(/const noDrag = await stage\('no-drag', \(\) => gradeNoDrag\(/.test(run) && /noDrag.*violations\.push/.test(run),
    'main() invokes gradeNoDrag and pushes its verdict — the call site itself is pinned');
  const sh = readSrc('scripts/a11y-audit.sh');
  assert.ok(sh.includes('A11Y_NODRAG_SRC'), 'the shell gate wires the probe source path');
  assert.ok(sh.includes('no-drag-page.js'), 'the shell gate pins the probe file as part of the gate');
});

test('the mutation fixture strips the deck carousel keyboard controls', () => {
  const fixture = readSrc('tests/fixtures/noDrag.keyboardless-deck.html');
  assert.ok(fixture.includes('deck-heading-'), 'the fixture keeps the enumerable deck section');
  assert.ok(!fixture.includes('Go to previous slide'),
    'the fixture removes the footer nav — the mutated surface the run must name');
});