#!/usr/bin/env bash
# story: BUG-2026-10-25-ci-critical-path
# test-golden-gate-runner.sh — regression guard for golden_run_deterministic_gates.
#
# Runs the real runner against a fixture gate list and asserts:
#   (a) a failing gate prints the tail of its output (CI used to show only FAIL)
#   (b) GOLDEN_SKIP_GATES reports a named gate as SKIP with its reason
#   (c) an unknown name in GOLDEN_SKIP_GATES is a FAIL, so a typo cannot
#       silently disable nothing while claiming to skip something
#   (d) without GOLDEN_SKIP_GATES every gate runs — the default stays full
#   (e) a gate whose `bash <script>` target does not exist FAILS the run — an optional flag does not
#       license the registry to name a file that is not there
#   (f) the same gate with a `-- <reason>` declaration SKIPs, and the reason reaches the report
#   (g) a gate whose harness exists but whose declared dependency (`|dep=<path>`) does not: SKIP when
#       the row declares it, FAIL when it does not
#
# Usage: bash scripts/test-golden-gate-runner.sh

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/skill-common.sh"
resolve_repo_root
cd "$REPO_ROOT"

source scripts/lib/test-assertions.sh
TA_PASS=0
TA_FAIL=0

# Run the runner in a subshell with a fixture gate list; prints its stdout and
# the final counters as "COUNTS pass fail skip".
ggr_run_fixture() {
  (
    source scripts/lib/golden-suite-gates.sh
    GOLDEN_GATES=(
      "ok-gate:true:false"
      "bad-gate:sh -c 'echo marker-line-from-failing-gate; exit 3':false"
      "covered-gate:true:false"
    )
    golden_run_deterministic_gates
    echo "COUNTS $PASS_COUNT $FAIL_COUNT $SKIP_COUNT"
  )
}

out=$(GOLDEN_SKIP_GATES="" ggr_run_fixture)
echo "$out" | grep -q 'marker-line-from-failing-gate' \
  && ta_pass "(a) failing gate output is printed" \
  || ta_fail "(a) failing gate output is missing"
echo "$out" | grep -q '^COUNTS 2 1 0$' \
  && ta_pass "(d) no skip list runs every gate" \
  || ta_fail "(d) default run counts wrong: $(echo "$out" | grep COUNTS)"

out=$(GOLDEN_SKIP_GATES="covered-gate" GOLDEN_SKIP_REASON="runs in its own CI job" ggr_run_fixture)
echo "$out" | grep -q '^\[covered-gate\] .*SKIP.*runs in its own CI job' \
  && ta_pass "(b) skipped gate reported with reason" \
  || ta_fail "(b) skipped gate not reported with reason"
echo "$out" | grep -q '^COUNTS 1 1 1$' \
  && ta_pass "(b) skipped gate counted as skip, not pass" \
  || ta_fail "(b) skip counts wrong: $(echo "$out" | grep COUNTS)"

out=$(GOLDEN_SKIP_GATES="no-such-gate" ggr_run_fixture)
echo "$out" | grep -q 'no-such-gate' && echo "$out" | grep -q '^COUNTS 2 2 0$' \
  && ta_pass "(c) unknown skip name fails the run" \
  || ta_fail "(c) unknown skip name accepted: $(echo "$out" | grep COUNTS)"

# (e) the registry may not name a script that does not exist and call it a pass. Before the integrity
# pass this shape reported SKIP forever: nine gates in scripts/lib/golden-suite-gates.sh pointed at
# bigpowers package scripts that were never vendored here, and the suite stayed green on nothing.
ggr_missing_fixture() {
  (
    source scripts/lib/golden-suite-gates.sh
    GOLDEN_GATES=(
      "$1"
      "ok-gate:true:false"
    )
    golden_run_deterministic_gates
    echo "COUNTS $PASS_COUNT $FAIL_COUNT $SKIP_COUNT"
  )
}

out=$(ggr_missing_fixture "phantom-gate:bash tests/test-a-script-nobody-vendored.sh:false")
echo "$out" | grep -q 'gate target does not exist' && echo "$out" | grep -q '^COUNTS 1 1 0$' \
  && ta_pass "(e) an optional gate whose target is absent fails once, with a fix hint" \
  || ta_fail "(e) absent optional target misreported: $(echo "$out" | grep COUNTS)"

out=$(ggr_missing_fixture "declared-gate:bash tests/test-a-script-nobody-vendored.sh:-- package-only, absent from this tree")
echo "$out" | grep -q 'declared absent: package-only' && echo "$out" | grep -q '^COUNTS 1 0 1$' \
  && ta_pass "(f) a declared-absent gate skips, and says why" \
  || ta_fail "(f) declared-absent gate misreported: $(echo "$out" | grep COUNTS)"

# (g) a harness that exists but drives files this tree never vendored. The two guard gates ran
#     `bash hooks/pre-tool-use.sh` against a path that is not in the repository and reported seven
#     "exit 127: No such file or directory" failures, which read as broken code rather than a missing
#     dependency. `|dep=` must skip when declared, and still fail when it is not.
ggr_dep_fixture() { # row
  (
    source scripts/lib/golden-suite-gates.sh
    GATE_RESULTS=(); PASS_COUNT=0; FAIL_COUNT=0; SKIP_COUNT=0
    golden_check_gate_target "$1"
    echo "COUNTS $PASS_COUNT $FAIL_COUNT $SKIP_COUNT"
  )
}

out=$(ggr_dep_fixture "dep-gate:bash scripts/test-golden-gate-runner.sh:-- needs a file that is not here |dep=hooks/not-vendored-for-this-test.sh")
echo "$out" | grep -q 'dependency hooks/not-vendored-for-this-test.sh not in this tree' && echo "$out" | grep -q '^COUNTS 0 0 1$' \
  && ta_pass "(g) a declared-absent dependency skips with its reason" \
  || ta_fail "(g) declared-absent dependency misreported: $(echo "$out" | tail -1)"

out=$(ggr_dep_fixture "dep-gate:bash scripts/test-golden-gate-runner.sh:false |dep=hooks/not-vendored-for-this-test.sh")
echo "$out" | grep -q 'gate dependency does not exist' && echo "$out" | grep -q '^COUNTS 0 1 0$' \
  && ta_pass "(g) an undeclared missing dependency still fails — |dep= cannot hide a gate" \
  || ta_fail "(g) undeclared missing dependency misreported: $(echo "$out" | tail -1)"

out=$(ggr_dep_fixture "dep-gate:bash scripts/test-golden-gate-runner.sh:-- reason |dep=scripts/test-golden-gate-runner.sh")
echo "$out" | grep -q '^COUNTS 0 0 0$' \
  && ta_pass "(g) a present dependency is no barrier: the gate is left to run" \
  || ta_fail "(g) present dependency accounted for wrongly: $(echo "$out" | tail -1)"

[ "$TA_FAIL" -eq 0 ] && echo "OK: golden gate runner" || { echo "$TA_FAIL check(s) failed"; exit 1; }
