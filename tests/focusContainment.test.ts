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
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const readSource = async (relativePath: string): Promise<string> =>
  readFile(new URL(relativePath, `file://${repoRoot}`), 'utf8');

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

// ---- e07s02 task 3: the routing gap — an open drawer/modal must freeze the
// deck. The registry is the seam's module-level record; its pure part is the
// claim/release contract, pinned without a DOM.

test('no overlay trapped at rest — the deck guard never fires spuriously', async () => {
  const { isAnyOverlayTrapped } = await import('../src/hooks/useFocusTrap');
  assert.equal(isAnyOverlayTrapped(), false);
});

test('one live trap blocks the deck; releasing it unblocks', async () => {
  const { acquireFocusTrap, isAnyOverlayTrapped } = await import('../src/hooks/useFocusTrap');
  const release = acquireFocusTrap();
  try {
    assert.equal(isAnyOverlayTrapped(), true);
  } finally {
    release();
  }
  assert.equal(isAnyOverlayTrapped(), false);
});

test('nested overlays unblock only when every trap releases', async () => {
  const { acquireFocusTrap, isAnyOverlayTrapped } = await import('../src/hooks/useFocusTrap');
  const releaseA = acquireFocusTrap();
  const releaseB = acquireFocusTrap();
  releaseA();
  assert.equal(isAnyOverlayTrapped(), true);
  releaseB();
  assert.equal(isAnyOverlayTrapped(), false);
});

test('double release is idempotent — no phantom unblocking', async () => {
  const { acquireFocusTrap, isAnyOverlayTrapped } = await import('../src/hooks/useFocusTrap');
  const release = acquireFocusTrap();
  release();
  release();
  assert.equal(isAnyOverlayTrapped(), false);
});

test('the seam registers itself: the hook claims a trap slot', async () => {
  const seam = await readSource('src/hooks/useFocusTrap.ts');
  assert.ok(
    seam.includes('const releaseTrap = acquireFocusTrap();'),
    'useFocusTrap must claim the registry slot so the deck guard can see it',
  );
  assert.ok(
    seam.includes('releaseTrap();'),
    'the hook must release the registry slot on deactivation',
  );
});

test('the deck handler stands still while an overlay holds the trap', async () => {
  const feed = await readSource('src/components/FeedContainer.tsx');
  const helpBranch = feed.indexOf('if (helpOverlayOpenRef.current) {');
  const guard = feed.indexOf('if (isAnyOverlayTrapped()) return;');
  assert.ok(helpBranch > 0, 'the e07s01 help-overlay branch must still exist');
  assert.ok(guard > helpBranch, 'the trap guard must come AFTER the help branch');
  const beforeGuard = feed.slice(helpBranch, guard);
  assert.ok(
    !beforeGuard.includes('isAnyOverlayTrapped'),
    'the guard must sit outside the help branch — that branch is unchanged',
  );
});

test('menu item activation returns focus to the trigger', async () => {
  // CardOverflowMenu: both item handlers close and refocus the trigger.
  const overflow = await readSource('src/components/CardOverflowMenu.tsx');
  const shareAt = overflow.indexOf('const handleShare =');
  const showLessAt = overflow.indexOf('const handleShowLess =');
  assert.ok(shareAt > 0 && showLessAt > 0);
  assert.ok(
    overflow.slice(shareAt, showLessAt).includes('triggerRef.current?.focus()'),
    'handleShare must return focus to the trigger',
  );
  const afterShowLess = overflow.slice(showLessAt, overflow.indexOf('const isWide'));
  assert.ok(
    afterShowLess.includes('triggerRef.current?.focus()'),
    'handleShowLess must return focus to the trigger',
  );

  // CardMoreMenu: closeMenu (Escape + item activation) refocuses the trigger.
  const more = await readSource('src/components/CardMoreMenu.tsx');
  assert.ok(
    more.includes('triggerRef.current?.focus()'),
    'CardMoreMenu must return focus to its trigger on close',
  );
  assert.ok(
    more.includes('ref={triggerRef}'),
    'CardMoreMenu must attach the ref its focus return needs',
  );
});

// ---- e07s02 task 4 / AC5: negative discipline pins. Each of these must FAIL
// when the named regression lands — removing the trap from an overlay, dropping
// inert, or regressing a close path to lose focus. Proven on a scratch copy
// before commit.

test('every aria-modal overlay is wired to the one seam — no overlay opts out', async () => {
  const consumers: ReadonlyArray<readonly [string, string]> = [
    ['src/components/FeedContainer.tsx', 'useFocusTrap(helpOverlayRef,'],
    ['src/components/SavedDrawer.tsx', 'useFocusTrap(containerRef,'],
    ['src/components/media/RiffleMediaViewer.tsx', 'useFocusTrap(imageModalRef,'],
  ];
  for (const [file, needle] of consumers) {
    const src = await readSource(file);
    assert.ok(
      src.includes(needle),
      `${file} must apply the useFocusTrap seam — aria-modal is a promise only the seam keeps`,
    );
  }
});

test('the seam is the only containment decision — no per-overlay trap re-implementation', async () => {
  // A second home-grown trap (keydown Tab interception with wrap math) would
  // fork the decision the pure predicate owns.
  const offenders: string[] = [];
  for (const file of [
    'src/components/FeedContainer.tsx',
    'src/components/SavedDrawer.tsx',
    'src/components/media/RiffleMediaViewer.tsx',
  ]) {
    const src = await readSource(file);
    if (/event\.key === 'Tab'|key === 'Tab'/.test(src)) offenders.push(file);
  }
  assert.deepEqual(offenders, [], `Tab-cycling must live in the seam, not in ${offenders.join(', ')}`);
});

test('inert stays on both sides of activation — background containment is not dropped', async () => {
  const seam = await readSource('src/hooks/useFocusTrap.ts');
  assert.ok(seam.includes('.inert = true'), 'activation must inert the background');
  assert.ok(seam.includes('.inert = false'), 'deactivation must release inert before restoring focus');
  // Release must precede restore: the drawer's trigger lives inside #root.
  assert.ok(
    seam.indexOf('.inert = false') < seam.indexOf('restoreFocusTo?.()'),
    'inert release must happen before focus restoration',
  );
});

test('close paths restore focus — drawer to its trigger, modal to its poster', async () => {
  const drawer = await readSource('src/components/SavedDrawer.tsx');
  assert.ok(
    drawer.includes('restoreFocusTo'),
    'the drawer must accept the restore target from App',
  );
  const app = await readSource('src/App.tsx');
  assert.ok(
    app.includes('restoreFocusTo={() => savedDrawerTriggerRef.current}'),
    'App must wire the drawer restore target to the saved-topics trigger',
  );
  const viewer = await readSource('src/components/media/RiffleMediaViewer.tsx');
  assert.ok(
    viewer.includes('restoreFocusTo: () => imgRef.current'),
    'the image modal must restore focus to the poster that opened it',
  );
});
