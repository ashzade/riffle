# BUG-2026-11-30T15-00-00Z — twenty-five golden gates assert bigpowers facts this repository is not

**Date:** 2026-11-30
**Severity:** high
**Priority:** P1
**Scope:** `scripts/lib/golden-suite-gates.sh`, `scripts/check-spec-version-gap.sh`, `scripts/golden-g12-status-consistency.sh`, `.gitignore`
**Status:** fixed — dependencies are declared in the registry (`|dep=`) and two genuine defects the noise was hiding are repaired
**Story:** e04s03 (metrics/delivery evidence closeout)
**anchors:** `scripts/lib/golden-suite-gates.sh` (`GOLDEN_GATES`, `golden_check_gate_target`), `scripts/test-golden-gate-runner.sh` (assertions (g))

## Symptom

`bash scripts/run-golden-suite.sh` ended with **32 failing gates out of 73**:

```
[g04-selftest]  FAIL  directory not found: .cursor/rules
[g07-negative-path] ERROR: Fixture directory not found: specs/verifications/fixtures/negative-path
[g14-adapter-dispatch] FAIL  FileNotFoundError: 'scripts/targets.yaml'
[install-hub]   (no output at all, exit 2)
[distribute]    FAIL  sync-skills.sh: missing --distribute-only flag
[security-migration] Error: Cannot find module 'tests/security/migration.cjs'
```

Nobody had run the suite in this line of work: nothing calls `run-golden-suite.sh` (G-13 keeps the
*scripts* referenced, not the suite *invoked*), so the failures had accumulated silently. A suite whose
verdict is "32 red" certifies nothing, and the two gates that were genuinely broken in this repository
were indistinguishable from the noise.

## Root cause

Three different causes, deliberately conflated by the registry format:

1. **Package internals vendored without their subject.** `scripts/` and `tests/` in this repository are
   copies of bigpowers' harnesses, but `scripts/targets.yaml`, `scripts/adapters/`, `scripts/install.sh`,
   `bin/`, `scripts/sync-skills.sh`, `website/`, `tests/security/*.cjs`, `.mcp.json` and the verification
   fixtures are not here. 25 gates assert facts about those files. This is the same defect class as
   [BUG-2026-11-30T02-05-00Z](BUG-2026-11-30T02-05-00Z__golden-gates-with-no-script-reported-a-verdict.md)
   — that fix covered gates whose *harness* was absent, and stopped there; these harnesses exist and
   fail on a *dependency*.
2. **A gate that could not run at all.** `check-spec-version-gap.sh` built its result JSON with
   `$PYTHON -c "…{'gap':True,…}"` inside `$( … )`. Bash restarts quote parsing inside a command
   substitution, so the single quotes that delimit the Python dict are stripped by the shell: both gap
   paths died with `SyntaxError: invalid syntax` before emitting anything. G-16 could therefore never
   report a gap, and its `--self-test` — whose entire job is to prove the gate can fail — was red for
   the wrong reason.
3. **A self-test that needs a live capsule.** `golden-g12-status-consistency.sh --self-test` injects
   drift into a live epic capsule. Every epic in this project is archived, so it aborted with
   "no live story with a status found to mutate" while the *gate* it guards passed on nothing.

## Fix

- `golden_check_gate_target` now understands a dependency declaration in the registry's third field:
  `|dep=<path>` (file or directory), `|dep=bin:<tool>`, `|dep=grep:<pattern>@<file>`. Missing **and
  declared** is a SKIP that carries its reason into the report; missing **and undeclared** still fails,
  so the mechanism cannot be used to hide a gate. 25 rows now declare what they need.
- `check-spec-version-gap.sh` builds both JSON payloads in a quoted heredoc fed through the
  environment, where no shell quoting is involved.
- G-12's self-test seeds a synthetic live capsule (`e00` / `e00s01`, `e00s02`) into its throwaway tree
  when the project has none, so all three proofs (drift, rollup, tagged source) run.
- `.venv/` and `venv/` added to `.gitignore`, which G-11 has required since it was vendored.

## Verification

```
$ bash scripts/test-golden-gate-runner.sh        # assertions (g): 3 new checks
  PASS (g) a declared-absent dependency skips with its reason
  PASS (g) an undeclared missing dependency still fails — |dep= cannot hide a gate
  PASS (g) a present dependency is no barrier: the gate is left to run
$ bash scripts/golden-g16-spec-version-gap.sh --self-test
  PASS injected version gap detected (exit 1): {"gap": true, "stamp": true, …}
$ bash scripts/golden-g12-status-consistency.sh --self-test
  PASS G-12 detected injected story drift / rollup drift / tagged drift
$ bash scripts/golden-g11-gitignore-venv.sh      → 5 passed, 0 failed
$ bash scripts/run-golden-suite.sh
  Deterministic gates: 34/73 passed, 37 skipped, 2 failed
```

The two remaining failures are honest verdicts, not noise: 25 of the 37 skips are this bug's declared
absences, and the last failure was the production dependency audit —
[BUG-2026-11-30T15-10-00Z](BUG-2026-11-30T15-10-00Z__prod-tree-26-advisories.md).
