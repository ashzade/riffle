// Story e07s02 — overlays keep the focus they claim, and hand it back.
//
// The focus-containment seam is ONE hook (src/hooks/useFocusTrap.ts) applied
// to the three aria-modal overlays, and the focus-cycling decision inside it
// is ONE exported pure predicate so it can be graded without a DOM (story
// spec §6, R-section 1: no per-overlay re-decision of containment). Every
// assertion below is pinned to behavior a reader can feel: Tab must not
// escape an open overlay, and an overlay with no focusable content must not
// trap Tab on nothing.

import test from 'node:test';
import assert from 'node:assert/strict';

type FocusCycle = (currentIndex: number, count: number, backwards: boolean) => number;

async function loadCycle(): Promise<FocusCycle> {
  const mod = (await import('../src/hooks/useFocusTrap')) as unknown as {
    nextFocusIndex?: FocusCycle;
  };
  assert.ok(typeof mod.nextFocusIndex === 'function', 'nextFocusIndex must be exported from useFocusTrap');
  return mod.nextFocusIndex as FocusCycle;
}

test('Tab advances one focusable index inside the container', async () => {
  const next = await loadCycle();
  assert.equal(next(1, 4, false), 2);
});

test('Tab from the last focusable wraps to the first — focus never leaves the overlay forward', async () => {
  const next = await loadCycle();
  assert.equal(next(3, 4, false), 0);
});

test('Shift+Tab from the first focusable wraps to the last — focus never leaves the overlay backward', async () => {
  const next = await loadCycle();
  assert.equal(next(0, 4, true), 3);
});

test('Tab from outside the container (index -1) lands on the first focusable', async () => {
  const next = await loadCycle();
  assert.equal(next(-1, 4, false), 0);
});

test('Shift+Tab from outside the container (index -1) lands on the last focusable', async () => {
  const next = await loadCycle();
  assert.equal(next(-1, 4, true), 3);
});

test('a container with no focusables has nowhere to cycle (index stays -1, never wraps into a phantom slot)', async () => {
  const next = await loadCycle();
  assert.equal(next(-1, 0, false), -1);
  assert.equal(next(-1, 0, true), -1);
});

test('a single-focusable container cycles to itself in both directions', async () => {
  const next = await loadCycle();
  assert.equal(next(0, 1, false), 0);
  assert.equal(next(0, 1, true), 0);
});
