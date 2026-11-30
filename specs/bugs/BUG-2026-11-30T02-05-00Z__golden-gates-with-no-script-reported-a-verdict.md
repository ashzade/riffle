# BUG-2026-11-30T02-05-00Z — ten golden gates ran nothing and reported a verdict anyway

**Date:** 2026-11-30
**Severity:** high
**Priority:** P1
**Scope:** `scripts/lib/golden-suite-gates.sh`, `scripts/lib/golden-suite-report.sh`
**Status:** fixed — scripts/test-golden-gate-runner.sh (assertions (e) and (f))
**Story:** e04s03 (metrics/delivery evidence closeout)
**anchors:** `scripts/lib/golden-suite-gates.sh` (`GOLDEN_GATES`, `golden_run_deterministic_gates`'s missing-script branch), `scripts/lib/golden-suite-report.sh`

## Symptom

`bash scripts/run-golden-suite.sh` prints a verdict for 72 gates. Ten of them never executed a line of
code, and the suite could not tell you which:

```
[install-manifest] SKIP (script not found: tests/test-install-manifest.sh)
[g06-migrate-version] FAIL (script not found: tests/run-golden-migrate-version.sh)
```

`tests/test-install-manifest.sh`, `tests/test-verify-distribution.sh`,
`tests/test-skill-frontmatter-strict.sh`, `tests/test-render-assets.sh`,
`tests/test-render-targets-not-discoverable.sh`, `tests/test-okf-bundles.sh`,
`tests/test-no-ai-coauthors.sh`, `scripts/test-ci-pipeline-contract.sh` and its `--self-test` row,
plus `tests/run-golden-migrate-version.sh`: **nine entries named files that were never vendored into
this repository**, and the tenth (the pair of `ci-pipeline-contract` rows) is the same defect with two
names. Eight carried `:true` in the registry, so the runner answered "optional gate, script not found"
with a **SKIP and exit 0** — the skip line never reached the report, and the run carried on as if the
invariant had been checked.

## Root cause

`golden_run_deterministic_gates()` resolved each gate's script path *after* the label had been printed
with `echo -n "[$name] "`, and for `is_optional == "true"` it counted a missing file as a skip:

```bash
if [[ ! -f "$script_path" ]]; then
  if [[ "$is_optional" == "true" ]]; then
    echo -e "${GOLDEN_YELLOW}SKIP${GOLDEN_NC} (script not yet implemented)"
```

`is_optional` was therefore doing double duty — *this gate is allowed to fail the run* and *this gate
is allowed to not exist*. Nothing distinguished a temporarily-deferred gate from a typo, from a
deleted file, or from a path copied out of the upstream bigpowers package into a project that never
had it. That is why the eight package-only rows survived: their SKIP looked exactly like a gate that
had simply been deferred. The critical `g06` row at least failed loudly, but the failure was reported
as "the test is broken", not as "the registry is lying".

Worse, the SKIP was recorded nowhere. The gate report
(`scripts/lib/golden-suite-report.sh`) writes `exit_code: skipped` only for the
`GOLDEN_SKIP_GATES` path. A reader of `specs/benchmarks/reports/GOLDEN-*.yaml` saw neither the eight
skips nor their reason, so the number of gates that had actually run was not recoverable from the
artifact.

Same shape as the two verification gates that could not fail (BUG-2026-11-29T23-05-00Z) and the
ledger-append that reported success without writing (BUG-2026-11-30T00-20-00Z): the check's failure
mode and its success mode emit the same signal.

## Fix

1. **Registry integrity is a per-gate verdict, printed under the gate's own label.**
   `golden_check_gate_target` runs immediately after `echo -n "[$name] "`: if the gate's command is
   `bash <path>` and the file does not exist, the gate is accounted for there and never executed. The
   ordering matters — the earlier draft ran it as a pre-pass over all gates, which produced interleaved
   output like `[golden-g11-worktree-venv] FAIL… [install-manifest] SKIP…` because the label was still
   unterminated.
2. **An absent target is a FAIL unless it is declared.** `is_optional` keeps its meaning of *may fail
   the run*; a new syntax declares unrunnability explicitly — a third field starting with `-- `:
   `"install-manifest:bash tests/test-install-manifest.sh:-- vendored from the bigpowers package: it
   tests package internals absent from this tree"`. A declared gate SKIPs with its reason in the report;
   an undeclared one FAILs with the fix hint (`vendor the script, or declare it absent`).
   `:true`/`:false` alone can no longer hide a nonexistent file.
3. **No double counting.** The in-loop `script not found` branch now `continue`s, because every
   `bash <missing>` gate has already been counted once by the target check.
4. **The ten offenders were dispositioned, not papered over.** All eight package-only rows and both
   `ci-pipeline-contract` rows are declared absent with the reason recorded in the registry. `g06`
   needed more than a declaration: I vendored `tests/run-golden-migrate-version.sh` and its three
   fixtures, watched it report `0 passed, 7 failed` against vendored
   `scripts/migrate-version.sh` — which resolves `MIGRATIONS_DIR` to `$PROJECT_DIR/specs/migrations`
   plus a `registry.okf.md` this project does not have — and concluded the golden test belongs to the
   package, not to Riffle. The vendored copies are removed and the gate is declared absent. The
   `migrate-version*` scripts remain reachable as manual utilities and G-13 still requires that status.
5. **Two assertions in `scripts/test-golden-gate-runner.sh`** lock the behaviour: (e) an optional gate
   whose target is absent fails exactly once and names the file; (f) a declared-absent gate skips and
   the reason reaches the output.

## Evidence

The defect this harness locks is the *undeclared* case — the pre-fix runner's real behaviour, read from
`git show HEAD:scripts/lib/golden-suite-gates.sh` against a registry row copied verbatim from that
commit, was a skip that exited 0 and reported nothing. Assertion (e) replaces that with a failure:

```
[phantom-gate] FAIL (gate target does not exist: tests/test-a-script-nobody-vendored.sh)
COUNTS 1 1 0
```

```
PASS (e) an optional gate whose target is absent fails once, with a fix hint
PASS (f) a declared-absent gate skips, and says why
OK: golden gate runner
```

Registry self-audit after dispositioning, using the runner's own parser over the live table:

```
GATES total=72 bash-target=66 declared-absent=10 undeclared-absent=0
```
