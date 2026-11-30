/**
 * story: e03s02 — the attribution contract's budget must cover its own waits.
 *
 * Why this exists instead of a bigger magic number: the suite was cancelled on CI (`cancelledByParent`,
 * four subtests) because `describe` carried `{ timeout: 45_000 + 4 * 30_000 }` while the fixture polled
 * six runs against `SETTLE_MS`/`DETAILS_MS` that had just been widened for CI hardware. The two numbers
 * lived in different files and nothing related them, so the fixture could grow past its own ceiling
 * without any check noticing — and a cancelled test was not a failure until the tally guard landed.
 *
 * These assertions are pure arithmetic on the shared constants, so they cost milliseconds and they fail
 * at the moment someone edits one side of the relationship.
 */
// story: e03s02
import assert from 'node:assert/strict';
import { test } from 'node:test';

import fs from 'node:fs';
import path from 'node:path';

import { CDP_REQUEST_TIMEOUT_MS } from '../scripts/lib/headless-browser.mjs';

import {
  CI_CLOCKS,
  FAST_CLOCKS,
  RUN_COUNT,
  describeBudgetMs,
  oneRunCeilingMs,
  openPassAllowsASlowRun,
  perRunPassBudgetMs,
  type ContractClocks,
} from './fixtures/attributionTimings.js';

const CASES: [string, ContractClocks][] = [
  ['laptop', FAST_CLOCKS],
  ['CI', CI_CLOCKS],
];

test('the suite ceiling covers every bounded wait it contains', () => {
  for (const [name, clocks] of CASES) {
    const budget = describeBudgetMs(clocks, 4);
    const work = clocks.mountMs + clocks.openPassDeadlineMs + clocks.testMs * 4;
    assert.ok(
      budget > work,
      `${name}: describe ceiling ${budget}ms does not exceed the waits it must contain (${work}ms)`,
    );
  }
});

test('the open pass leaves a slow run room to report its own failure', () => {
  for (const [name, clocks] of CASES) {
    assert.ok(
      openPassAllowsASlowRun(clocks),
      `${name}: open-pass deadline ${clocks.openPassDeadlineMs}ms cannot cover ${RUN_COUNT} runs at ` +
        `${oneRunCeilingMs(clocks)}ms each, so the deadline decides the outcome and a slow-but-correct ` +
        'run is cut off with no diagnostic',
    );
  }
});

test('one slow run cannot spend the deadline its siblings are polling against', () => {
  // The shape CI actually hit (runs 46446914852, 46452231557): the first run lost its click and ate
  // the whole 150 s shared deadline, so five runs were polled with ~1 ms left and the suite reported
  // `5 !== 6` instead of naming the run that never opened. The old rule — the pass merely has to
  // exceed one run — passed that configuration, which is why it survived as a "flake".
  const ciSharedDeadline: ContractClocks = { ...CI_CLOCKS, openPassDeadlineMs: 150_000 };
  assert.ok(
    !openPassAllowsASlowRun(ciSharedDeadline),
    'a pass shorter than one ceiling per run must not clear the guard — that is the configuration ' +
      'that produced the recurring CI red',
  );

  // Each run's slice must be its own ceiling, and the slices must not exceed the pass they come from.
  for (const [name, clocks] of CASES) {
    const slice = perRunPassBudgetMs(clocks);
    assert.ok(
      slice >= oneRunCeilingMs(clocks),
      `${name}: a run gets ${slice}ms but needs ${oneRunCeilingMs(clocks)}ms for its own three polls`,
    );
    assert.ok(
      slice * RUN_COUNT <= clocks.openPassDeadlineMs + RUN_COUNT, // floor() rounding
      `${name}: the per-run slices add up to more than the pass that grants them`,
    );
  }

  // The guard must also be able to fail on the other side: a pass that grew while the per-run slice
  // stayed tiny is the same starvation in a different file.
  const starvedSlice: ContractClocks = { ...FAST_CLOCKS, openPassDeadlineMs: oneRunCeilingMs(FAST_CLOCKS) };
  assert.ok(
    !openPassAllowsASlowRun(starvedSlice),
    'a pass equal to one run\'s ceiling must not clear the guard while the fixture mounts more than one run',
  );
});

test('the fixture hands each run its slice instead of the shared remainder', () => {
  // A correct constant nobody uses is the same drift, relocated — so pin the call site too.
  const src = fs.readFileSync(
    path.resolve(import.meta.dirname, 'fixtures', 'attributionContract.entry.tsx'),
    'utf8',
  );
  assert.match(
    src,
    /perRunPassBudgetMs\(CLOCKS/, 
    'the open pass must bound a run by its own slice',
  );
  assert.match(
    src,
    /Math\.min\(runSlice,\s*passDeadline - Date\.now\(\)\)/,
    'a run must be bounded by both its slice and the pass it runs inside',
  );
});

test('the CDP request that carries the open pass outlives the open pass', () => {
  // The transport, not the test, decides the outcome if this is false. CI run 46214106394 reported
  // `CDP Runtime.evaluate timed out after 30000ms` at 33s while the node suite budget was 460s:
  // `send()` gave every request the same ceiling, and the open pass is one long expression.
  for (const [name, clocks] of CASES) {
    assert.ok(
      clocks.evaluateCeilingMs > clocks.openPassDeadlineMs,
      `${name}: the evaluate ceiling (${clocks.evaluateCeilingMs}ms) must exceed the open-pass deadline (${clocks.openPassDeadlineMs}ms) it carries`,
    );
    assert.ok(
      clocks.openPassDeadlineMs > CDP_REQUEST_TIMEOUT_MS,
      `${name}: the open pass (${clocks.openPassDeadlineMs}ms) outlives the ${CDP_REQUEST_TIMEOUT_MS}ms CDP default, so the harness must pass an explicit ceiling`,
    );
  }
  // And it must actually pass it — a constant nobody hands to evaluate() is the same drift, relocated.
  const src = fs.readFileSync(
    path.resolve(import.meta.dirname, 'mediaAttributionContract.test.ts'),
    'utf8',
  );
  assert.match(
    src,
    /__e03s02Open\(\)'\s*,\s*CONTRACT_CLOCKS\.evaluateCeilingMs/,
    'the open-pass evaluate must carry the derived ceiling',
  );
});

test('widening a clock widens the ceiling, never the other way round', () => {
  // The regression this pins: CI clocks grew, the describe budget did not. If a future edit shrinks the
  // CI ceiling below the laptop ceiling while CI is the slower machine, this fails.
  assert.ok(
    describeBudgetMs(CI_CLOCKS, 4) > describeBudgetMs(FAST_CLOCKS, 4),
    'the CI ceiling must exceed the laptop ceiling — CI is the slower machine',
  );
  for (const key of ['runSettleMs', 'detailsMs', 'openPassDeadlineMs', 'mountMs'] as const) {
    assert.ok(
      CI_CLOCKS[key] >= FAST_CLOCKS[key],
      `CI clock ${key} (${CI_CLOCKS[key]}ms) must not be tighter than the laptop clock (${FAST_CLOCKS[key]}ms)`,
    );
  }
});
