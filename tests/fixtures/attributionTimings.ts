/**
 * story: e03s02 — the clock budget for the attribution contract, in one place.
 *
 * These numbers used to live in two files: the fixture polled on `SETTLE_MS`/`DETAILS_MS`, and the
 * harness passed `{ timeout: 45_000 + 4 * 30_000 }` to `describe`. When the fixture's clocks were
 * widened for CI hardware the `describe` sum was not touched, so the parent suite's ceiling fell
 * below the work it was supposed to cover: on CI the run was cancelled (`cancelledByParent`, four
 * subtests, `fail 0` before the tally guard existed) rather than finishing slowly or failing with the
 * fixture's own diagnostic. A budget that is arithmetic on a guess about someone else's constants is
 * the same class of defect this epic keeps finding — a control that cannot fail.
 *
 * The fixture imports the clocks. The harness imports the clocks *and* `describeBudgetMs`, so the
 * ceiling is computed from the waits it must contain. `tests/attributionBudget.test.ts` asserts the
 * inequality, which is what keeps the two from drifting apart again.
 */

/** Mounted licensing runs in the fixture. The harness asserts this many reach readable state. */
export const RUN_COUNT = 6;

export interface ContractClocks {
  /** Ceiling for booting vite + headless Chrome. */
  bootMs: number;
  /** Ceiling for the page to report `__e03s02Ready`. */
  mountMs: number;
  /** Ceiling for one run's sheet, Details toggle, and raw line to paint. */
  runSettleMs: number;
  /** Ceiling for one run's Details toggle to appear. */
  detailsMs: number;
  /** Hard ceiling for the whole open pass, so the worst case is bounded by a constant, not by RUN_COUNT × every poll. */
  openPassDeadlineMs: number;
  /** Ceiling for one assertion test, which re-reads or re-paints a bounded slice. */
  testMs: number;
  /** Ceiling for the CDP request that carries the open pass. Must exceed `openPassDeadlineMs`. */
  evaluateCeilingMs: number;
}

/** Laptop timings: what these clocks were before CI showed them to be optimistic. */
export const FAST_CLOCKS: ContractClocks = {
  bootMs: 20_000,
  mountMs: 45_000,
  runSettleMs: 8_000,
  detailsMs: 2_000,
  openPassDeadlineMs: 40_000,
  testMs: 15_000,
  evaluateCeilingMs: 60_000,
};

/** CI timings. Only the clocks widen on CI — every assertion stays identical. */
export const CI_CLOCKS: ContractClocks = {
  bootMs: 60_000,
  mountMs: 60_000,
  runSettleMs: 30_000,
  detailsMs: 10_000,
  openPassDeadlineMs: 150_000,
  testMs: 40_000,
  evaluateCeilingMs: 180_000,
};

/**
 * The parent suite's ceiling: every bounded wait it contains, plus slack for the CDP round-trips the
 * fixture cannot see from inside the page. This is a *sum of ceilings*, so it is an upper bound on
 * the work, not an estimate of it — a healthy run finishes far inside it and a slow one reports its
 * own diagnostic instead of being cancelled.
 */
export function describeBudgetMs(clocks: ContractClocks, testCount: number): number {
  return (
    clocks.bootMs +
    clocks.mountMs +
    clocks.evaluateCeilingMs +
    clocks.openPassDeadlineMs +
    clocks.testMs * testCount +
    30_000 // slack: navigation, evaluate() round-trips, teardown
  );
}

/**
 * The open-pass deadline must be large enough that a slow run can finish and report its own failure.
 *
 * A run's worst case is its panel poll, its Details poll, and its readability poll. If the whole-pass
 * deadline is smaller than one such run, the deadline — not the fixture — decides the outcome, and a
 * run that would have passed gets cut off with no diagnostic. That is the shape this pins: the cap has
 * to sit above the per-run ceiling, while `describeBudgetMs` keeps the ceiling above the cap.
 */
export function openPassAllowsASlowRun(clocks: ContractClocks): boolean {
  const oneRunWorstCase = clocks.runSettleMs + clocks.detailsMs + clocks.runSettleMs;
  return clocks.openPassDeadlineMs >= oneRunWorstCase;
}
