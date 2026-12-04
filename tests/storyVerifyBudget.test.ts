// story: e06s03
//
// The verify-timeout tiers, pinned by a test rather than by a comment. A budget shorter than the work it
// bounds does not detect a hang — it *is* a failure, and it fails as "this gate is red" for a gate that
// passes when run by hand. That is what happened to e06s03#7: its verify chains `npm run check`,
// `npm run test:coverage` and `npm run feed:audit:battery` (~770s measured), and none of those strings
// names a browser script, so the classifier saw a plain command and gave it the 120s unit budget.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB = path.join(REPO_ROOT, 'scripts', 'lib', 'story-verify-budget.sh');

// A completed epic's capsule moves to specs/epics/archive/ when it lands; the pin below
// must keep resolving after that move, so read from whichever location holds the file
// (same live-or-archived rule as scripts/lib/trace-stories.py).
const readCapsule = (...rel: string[]): string => {
  const live = path.join(REPO_ROOT, 'specs', 'epics', ...rel);
  const archived = path.join(REPO_ROOT, 'specs', 'epics', 'archive', ...rel);
  return readFileSync(existsSync(live) ? live : archived, 'utf8');
};

/** Ask the real classifier what budget a verify command gets, in the real shell. */
const budgetFor = (command: string): number => {
  const out = execFileSync('bash', ['-c', `source ${JSON.stringify(LIB)}; verify_budget_for ${JSON.stringify(command)}`], {
    encoding: 'utf8',
  });
  const value = Number(out.trim());
  assert.ok(Number.isFinite(value) && value > 0, `classifier returned a non-budget for "${command}": ${out}`);
  return value;
};

test('a verify that runs the aggregate gates gets a budget that covers the chain', () => {
  // e06s03#7 verbatim, read from the capsule so the pairing is checked and not remembered.
  const capsule = readCapsule('e06-legible-text-and-targets', 'e06s03-tasks.yaml');
  const verify = capsule.match(/^\s*verify: "npm run check[^\n]*"/m)?.[0];
  assert.ok(verify, 'the capsule no longer declares an aggregate `npm run check` verify');
  const command = verify.slice(verify.indexOf('"') + 1, verify.lastIndexOf('"'));

  const budget = budgetFor(command);
  // ~770s measured for the chain on this machine; the floor is what stops a future edit from sliding the
  // tier back under the work, and the ceiling stops the tier becoming an any-budget.
  assert.ok(budget >= 900, `"${command}" gets ${budget}s; the chain measures ~770s and needs headroom`);
  assert.ok(budget <= 3600, `the aggregate tier is ${budget}s, which would let a real hang run an hour`);
});

test('the tiers stay distinct, so a hung unit test still dies fast', () => {
  const unit = budgetFor("grep -q 'user-scalable' index.html");
  const browser = budgetFor('npx tsx --test tests/a11yGate.test.ts');
  const aggregate = budgetFor('npm run check');

  assert.equal(unit, 120, 'the unit budget is the hang detector; widening it hides real hangs');
  assert.ok(browser > unit, 'a browser verify cannot finish inside the unit budget');
  assert.ok(aggregate >= browser, 'the aggregate chain is at least as long as one browser spec');
});
