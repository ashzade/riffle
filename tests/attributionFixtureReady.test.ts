/**
 * story: e03s02 — readiness must mean "React committed", not "module evaluated".
 *
 * The fixture used to publish `window.__e03s02Ready = true` as a top-level statement, immediately
 * after calling `root.render()`. `createRoot().render()` schedules a concurrent render and returns
 * before the tree is committed, so the flag flipped while the licensing buttons existed nowhere in
 * the document and React had attached no listeners. The driver polls for that flag and then
 * dispatches `info.click()`, which on CI landed in the gap and was never seen by React.
 *
 * That is the CI-only failure in runs 46446914852 and 46452231557: the runner spends far longer
 * inside Vite's cold transform graph than a warm laptop, so the commit arrives after the driver's
 * first click there and before it here. The lost click was always the *first* run in the list, and
 * because all six runs shared one pass deadline, that one lost click consumed the entire budget and
 * the remaining five were polled with ~1 ms each — `5 !== 6`, four `cancelled` subtests.
 *
 * The race cannot be made to lose on command in a warm browser, so this pins the invariant that
 * removes it instead: the flag is published from inside the committed tree. Top-level statements in
 * this fixture are unindented, so an unindented assignment is exactly the regression being guarded.
 */
// story: e03s02
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'attributionContract.entry.tsx',
);
const lines = fs.readFileSync(FIXTURE, 'utf8').split('\n');

test('readiness is published from inside the committed tree, not at module scope', () => {
  const publishers = lines
    .map((line, i) => ({ line, i }))
    .filter(({ line }) => /window\.__e03s02Ready\s*=\s*true/.test(line));

  assert.ok(publishers.length > 0, 'the fixture no longer publishes __e03s02Ready at all');
  for (const { line, i } of publishers) {
    assert.ok(
      /^\s+/.test(line),
      `attributionContract.entry.tsx:${i + 1} sets readiness at module top level, which can flip ` +
        'before React commits; the driver then clicks a button whose listener is not attached yet',
    );
  }
});
