/**
 * story: e04s01 — the smoke's wait must cover the boot it waits for.
 *
 * `postDeploySmoke.test.ts` spawns the real server and polls `/healthz` for a fixed 60 s. `server.ts`
 * boots through seven `bootStep()` calls before it listens, each capped by `BOOT_STEP_TIMEOUT_MS`
 * (45 s in production), so a wedged dependency can hold the port for up to 315 s. The harness gave up
 * on a server still inside its own declared boot budget: CI runs 46446914852 and 46452231557 reported
 * "the server never came up" with the log stopped at `[Boot] audit log ready` — step 3 of 7 — while
 * six concurrent browser suites starved the process of CPU. That read like a broken server and was a
 * harness that could not wait long enough.
 *
 * These tests pin the relationship between the two numbers by reading them out of the files that own
 * them, so changing one without the other fails. Same reasoning as `attributionBudget.test.ts`: a
 * ceiling must be arithmetic on the work it bounds, never a constant that happens to look big.
 */
// story: e04s01
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const SMOKE_TEST = path.resolve(import.meta.dirname, 'postDeploySmoke.test.ts');
const SERVER = path.resolve(import.meta.dirname, '..', 'server.ts');

/** Boot steps the server runs before it listens, read from the server itself. */
function bootStepCount(): number {
  return (fs.readFileSync(SERVER, 'utf8').match(/await bootStep\(/g) ?? []).length;
}

/** The ceiling this run asks the server to use, and the production one it would inherit. */
function bootCeilings(): { passedMs: number; defaultMs: number } {
  const smoke = fs.readFileSync(SMOKE_TEST, 'utf8');
  const server = fs.readFileSync(SERVER, 'utf8');
  const passed = /const BOOT_STEP_TIMEOUT_MS = ([\d_]+)/.exec(smoke)?.[1];
  const fallback = /BOOT_STEP_TIMEOUT_MS\) \|\| ([\d_]+)/.exec(server)?.[1];
  assert.ok(fallback, 'server.ts must declare a boot-step ceiling');
  return {
    passedMs: passed === undefined ? Number.POSITIVE_INFINITY : Number(passed.replace(/_/g, '')),
    defaultMs: Number(fallback.replace(/_/g, '')),
  };
}

/**
 * The wait the harness gives the server to answer `/healthz`.
 *
 * Declared as `BOOT_STEP_TIMEOUT_MS * BOOT_STEPS + slack` so it is arithmetic on the boot it covers.
 * Reading the three terms back out is the point: a future edit that hand-types a number stops parsing
 * here, which is the drift this file exists to catch.
 */
function serverUpBudget(): { ceilingMs: number; steps: number; slackMs: number; totalMs: number } {
  const src = fs.readFileSync(SMOKE_TEST, 'utf8');
  const decl = (name: string): string => {
    const raw = new RegExp(`const ${name} = ([^;]+);`).exec(src)?.[1];
    assert.ok(raw !== undefined, `postDeploySmoke.test.ts must declare ${name}`);
    return raw.trim();
  };
  const ceilingMs = Number(decl('BOOT_STEP_TIMEOUT_MS').replace(/_/g, ''));
  const steps = Number(decl('BOOT_STEPS'));
  const expr = decl('SERVER_UP_TIMEOUT_MS');
  const shape = new RegExp(
    `^BOOT_STEP_TIMEOUT_MS \\* BOOT_STEPS \\+ ([\\d_]+)( // .*)?$`,
  ).exec(expr);
  assert.ok(
    shape,
    `SERVER_UP_TIMEOUT_MS must be derived from the boot ceiling and step count, not hand-typed (got: ${expr})`,
  );
  const slackMs = Number(shape[1].replace(/_/g, ''));
  return { ceilingMs, steps, slackMs, totalMs: ceilingMs * steps + slackMs };
}

test('the smoke waits at least as long as the boot it is waiting for', () => {
  const steps = bootStepCount();
  const { passedMs, defaultMs } = bootCeilings();
  // Whichever ceiling the run actually gets: the one it passes, else the one it inherits.
  const ceiling = Number.isFinite(passedMs) ? passedMs : defaultMs;
  const work = steps * ceiling;
  const budget = serverUpBudget();

  assert.ok(
    budget.totalMs >= work,
    `the smoke waits ${budget.totalMs}ms but ${steps} boot steps at ${ceiling}ms each can take ` +
      `${work}ms, so a wedged dependency is reported as "never came up" — the timeout decides the ` +
      'outcome instead of the health check',
  );

  // The step count the wait is built from must be the server's real one, or an eighth boot step
  // breaks the relationship silently the moment someone stops reading this file.
  assert.equal(
    budget.steps,
    steps,
    `the smoke budget assumes ${budget.steps} boot steps but server.ts runs ${steps}; the wait must ` +
      'grow with the boot it covers',
  );
});

test('the smoke pins the boot ceiling instead of inheriting the production one', () => {
  // Raising the wait to 315s would make a genuinely dead server take five minutes to report. The fix
  // is to bound the boot, not the patience: pass a small per-step ceiling so the worst case stays
  // inside a wait a test can afford.
  const { passedMs, defaultMs } = bootCeilings();
  assert.ok(
    Number.isFinite(passedMs),
    'postDeploySmoke.test.ts must pass BOOT_STEP_TIMEOUT_MS; inheriting the production default leaves ' +
      `a worst-case boot of ${defaultMs * bootStepCount()}ms against any wait a test may use`,
  );
  assert.ok(
    passedMs < defaultMs,
    `the pinned ceiling (${passedMs}ms) must be below the production one (${defaultMs}ms), or the ` +
      'worst-case boot still outlasts the wait',
  );
});

test('the ceiling it pins leaves a healthy boot plenty of room', () => {
  // A ceiling so tight that a normal boot trips it would trade a flake for a false failure. Locally a
  // full boot reaches /healthz in a couple of seconds; 10s per step is order-of-magnitude slack.
  const { passedMs } = bootCeilings();
  assert.ok(
    passedMs >= 10_000,
    `${passedMs}ms per boot step is tight enough to cut off a healthy boot on loaded hardware`,
  );
});

test('the harness measures the observed boot instead of trusting the ceiling', () => {
  // The budget bounds a wedge; it is not an estimate of a normal start. Without this, a boot that
  // crept to 90s would still clear the wait while quietly becoming the new slow baseline.
  const src = fs.readFileSync(SMOKE_TEST, 'utf8');
  assert.match(
    src,
    /smokeBootMs < SERVER_UP_TIMEOUT_MS \/ 2/,
    'the harness must assert the observed boot time, not only that the server eventually came up',
  );
});
