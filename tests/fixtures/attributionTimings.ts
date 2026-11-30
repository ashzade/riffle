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
 *
 * Every field here is a *declared* number, deliberately not computed from its neighbours: deriving
 * the pass deadline from the per-run ceiling would make the guard that checks "the pass covers a slow
 * run" true by construction, and a guard that cannot fail guards nothing.
 */

/** Mounted licensing runs in the fixture. The harness asserts this many reach readable state. */
export const RUN_COUNT = 6;

export interface ContractClocks {
  /** Ceiling for booting vite + headless Chrome. */
  bootMs: number;
  /** Ceiling for the page to report `__e03s02Ready`. */
  mountMs: number;
  /** Ceiling for one run's panel, and again for its raw line, to paint. */
  runSettleMs: number;
  /** Ceiling for one run's Details toggle to appear. */
  detailsMs: number;
  /** Ceiling for the whole open pass. Must cover `RUN_COUNT` runs each spending `oneRunCeilingMs`. */
  openPassDeadlineMs: number;
  /** Ceiling for one assertion test, which re-reads or re-paints a bounded slice. */
  testMs: number;
  /** Ceiling for the CDP request that carries the open pass. Must exceed `openPassDeadlineMs`. */
  evaluateCeilingMs: number;
}

/**
 * What one run may spend inside the open pass: its panel poll, its Details poll, its readability poll.
 *
 * The pass deadline is compared against this times the run count, which is the relationship the
 * fixture's starvation bug violated.
 */
export function oneRunCeilingMs(clocks: ContractClocks): number {
  return clocks.runSettleMs + clocks.detailsMs + clocks.runSettleMs;
}

/**
 * The share the open pass gives a single run.
 *
 * The pass once held one shared deadline for all six runs, so a run whose click was lost spent the
 * whole budget and its five siblings were polled with about a millisecond each. Slicing bounds one
 * bad run to its own slice and lets the others report their own state.
 */
export function perRunPassBudgetMs(clocks: ContractClocks, count: number = RUN_COUNT): number {
  return Math.max(1, Math.floor(clocks.openPassDeadlineMs / Math.max(1, count)));
}

/** Laptop timings: what these clocks were before CI showed them to be optimistic. */
export const FAST_CLOCKS: ContractClocks = {
  bootMs: 20_000,
  mountMs: 45_000,
  runSettleMs: 8_000,
  detailsMs: 2_000,
  // one run costs 18s worst case; six of them get 108s.
  openPassDeadlineMs: 108_000,
  testMs: 15_000,
  evaluateCeilingMs: 138_000,
};

/** CI timings. Only the clocks widen on CI — every assertion stays identical. */
export const CI_CLOCKS: ContractClocks = {
  bootMs: 60_000,
  mountMs: 60_000,
  runSettleMs: 12_000,
  detailsMs: 4_000,
  // one run costs 28s worst case; six of them get 168s.
  openPassDeadlineMs: 168_000,
  testMs: 40_000,
  evaluateCeilingMs: 198_000,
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
 * Does the open pass leave a slow run room to finish and report its own failure?
 *
 * Two things have to hold, and the CI failures violated each in turn:
 *
 * 1. The pass must cover every run it contains. One shared 150 s deadline did not: the first run's
 *    lost click consumed all of it and the other five were polled with what remained.
 * 2. The share a single run gets must be at least that run's own ceiling, or a genuinely slow run is
 *    cut off mid-poll and reports a failure the product never had.
 */
export function openPassAllowsASlowRun(clocks: ContractClocks): boolean {
  const ceiling = oneRunCeilingMs(clocks);
  return clocks.openPassDeadlineMs >= ceiling * RUN_COUNT && perRunPassBudgetMs(clocks) >= ceiling;
}
