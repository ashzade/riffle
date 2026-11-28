// story: e01s01 — the P1 gate's own runner must not be able to report green on an unrun test.
//
// Reads the node:test reporter's tally lines from stdin and exits non-zero when the run did not
// account for itself. This exists because a full-suite run lost four browser-contract tests to
// cancellation (`test did not finish before its parent and was cancelled`) and `node --test` still
// exited 0 while printing `ℹ fail 0`. A gate that cannot see its own missing coverage is the failure
// mode the whole epic was opened against, so the check lives in the runner rather than in someone's
// reading of the log.
import { readFileSync } from 'node:fs';

// Two reporters, two prefixes: `spec` (what a human sees, `ℹ tests 490`) and `tap` (what CI
// captures, `# tests 490`). A guard that only understands one of them fails the other environment
// with "no tally line", which is exactly the false alarm it fired in CI on its first run.
const TALLY = /^(?:ℹ|#) (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/gm;

/**
 * @param {string} text raw reporter output
 * @returns {Record<string, number>}
 */
export function parseTally(text) {
  const tallies = {};
  for (const m of text.matchAll(TALLY)) {
    tallies[m[1]] = Number(m[2]);
  }
  return tallies;
}

/**
 * @param {Record<string, number>} t
 * @returns {{ok: boolean, problems: string[], tallies: Record<string, number>}}
 */
export function guardVerdict(t) {
  const problems = [];
  if (t.tests === undefined) {
    return { ok: false, problems: ['no `ℹ tests N` tally line: the reporter output was not captured'], tallies: t };
  }
  if (t.tests === 0) {
    return { ok: false, problems: ['the run collected 0 tests'], tallies: t };
  }
  const accounted = (t.pass ?? 0) + (t.fail ?? 0) + (t.skipped ?? 0) + (t.cancelled ?? 0) + (t.todo ?? 0);
  if ((t.cancelled ?? 0) > 0) {
    problems.push(`${t.cancelled} test(s) were cancelled; their assertions never ran`);
  }
  if (accounted !== t.tests) {
    problems.push(`pass+fail+skipped+cancelled+todo = ${accounted} but the reporter counted ${t.tests} tests`);
  }
  return { ok: problems.length === 0, problems, tallies: t };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const text = readFileSync(0, 'utf-8');
  const verdict = guardVerdict(parseTally(text));
  const t = verdict.tallies;
  console.log(
    `tally guard: tests=${t.tests ?? '?'} pass=${t.pass ?? '?'} fail=${t.fail ?? '?'} ` +
      `skipped=${t.skipped ?? '?'} cancelled=${t.cancelled ?? '?'}`,
  );
  for (const p of verdict.problems) console.error(`tally guard: ${p}`);
  process.exit(verdict.ok ? 0 : 1);
}
