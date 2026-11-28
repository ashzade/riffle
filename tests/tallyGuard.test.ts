// story: e01s01
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { guardVerdict, parseTally } from '../scripts/lib/tally-guard.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Real reporter output, copied from the run that motivated this file: four browser-contract tests
// cancelled by their parent suite, `fail 0`, and `node --test` exiting 0.
const CANCELLED_RUN = [
  'ℹ tests 490',
  'ℹ suites 9',
  'ℹ pass 482',
  'ℹ fail 0',
  'ℹ cancelled 4',
  'ℹ skipped 4',
  'ℹ todo 0',
].join('\n');

const CLEAN_RUN = ['ℹ tests 490', 'ℹ suites 9', 'ℹ pass 486', 'ℹ fail 0', 'ℹ skipped 4', 'ℹ todo 0'].join('\n');

test('a cancelled test is not a pass, and the tally line that hides it is caught', () => {
  const t = parseTally(CANCELLED_RUN);
  assert.equal(t.cancelled, 4);
  assert.equal(t.fail, 0, 'the reporter really did say fail 0; that is the whole problem');
  const verdict = guardVerdict(t);
  assert.equal(verdict.ok, false);
  assert.match(verdict.problems.join('\n'), /4 test\(s\) were cancelled/);
});

test('a tally whose parts do not add up to the total is a broken run, not a green one', () => {
  // Node can also under-report: if a suite dies without emitting child lines, pass+fail+skipped is
  // less than tests. Summing them is the only way to notice the difference between "nothing failed"
  // and "nothing finished".
  assert.equal(guardVerdict(parseTally('ℹ tests 10\nℹ pass 7\nℹ fail 0\n')).ok, false);
  assert.equal(guardVerdict(parseTally(CLEAN_RUN)).ok, true);
});

test('no tally at all fails: a swallowed reporter is not a passing suite', () => {
  for (const text of ['', 'command not found: node\n', 'ℹ suites 0\n']) {
    const v = guardVerdict(parseTally(text));
    assert.equal(v.ok, false, `accepted reporter output with no test count: ${JSON.stringify(text)}`);
  }
  assert.equal(guardVerdict(parseTally('ℹ tests 0\nℹ pass 0\n')).ok, false);
});

test('CI reports the same tally with a different prefix; the guard reads both', () => {
  // `npm test` prints `ℹ tests 490`; the tap reporter CI captures prints `# tests 490`. A guard that
  // only understands the human reporter fails CI with "no tally line" on a green suite — which is what
  // it did on its first CI run, exactly the false alarm that makes people disable a new gate.
  const tap = CANCELLED_RUN.replace(/ℹ /g, '# ');
  assert.equal(guardVerdict(parseTally(tap)).ok, false);
  assert.equal(guardVerdict(parseTally(CLEAN_RUN.replace(/ℹ /g, '# '))).ok, true);
});

test('the runner wires the guard, and npm test goes through the runner', () => {
  // The guard is worth nothing if the command people actually run bypasses it. This is the same
  // assertion shape as the feed:audit wiring test, for the suite itself.
  const pkg = fs.readFileSync(path.join(REPO, 'package.json'), 'utf-8');
  const scripts = JSON.parse(pkg).scripts as Record<string, string>;
  for (const key of ['test', 'test:coverage']) {
    assert.match(scripts[key] ?? '', /run-tests\.sh/, `npm run ${key} must go through the guarded runner`);
    assert.ok(
      !/node --import tsx --test/.test(scripts[key] ?? ''),
      `npm run ${key} must not invoke the test runner directly and skip the guard`,
    );
  }
  const runner = fs.readFileSync(path.join(REPO, 'scripts', 'run-tests.sh'), 'utf-8');
  assert.match(runner, /tally-guard\.mjs/, 'the runner must consult the guard');
  assert.match(runner, /code.*-ne 0/, 'the runner must propagate the suite exit code, not just the guard');
});
