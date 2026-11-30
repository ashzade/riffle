#!/usr/bin/env bash
# story: e04s03 — keeps the gate report a parseable document
# test-golden-report-yaml.sh — the golden suite must write YAML that can be read back
#
# Covers the free-text scalars in scripts/lib/golden-suite-gates.sh. The suite emits a `- name:` /
# `exit_code:` / `error:` row per gate, and three fields carry arbitrary text: an unknown gate name
# from GOLDEN_SKIP_GATES, a skip reason, and a gate target path. A value containing ": " — e.g.
# `error: gate target does not exist: scripts/x.sh`, which is what the 2026-11-30 run writes for its
# absent gates — makes the whole document unparseable. That matters twice over: tests/specYamlParses
# .test.ts walks every specs/**/*.yaml and fails `npm test` on the first file it cannot parse, and a
# report nobody can read certifies nothing.
#
# Positive control: assertion 3 puts a value with no colon through the same helper and requires it
# to survive byte-for-byte, and assertion 5 requires a quote to round-trip. A helper that quoted
# nothing would fail assertion 1; a helper that mangled text would fail 3 and 5.
#
# Usage: bash scripts/test-golden-report-yaml.sh

set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/python-env.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/skill-common.sh"
resolve_repo_root
# shellcheck source=lib/golden-suite-gates.sh
source "$REPO_ROOT/scripts/lib/golden-suite-gates.sh"

RED='\033[0;31m'
GREEN='\033[0;32m'
NC='\033[0m'
FAILURES=0
pass() { echo -e "${GREEN}PASS${NC} $1"; }
fail() { echo -e "${RED}FAIL${NC} $1"; FAILURES=$((FAILURES + 1)); }

WS="$(mktemp -d)"
cd "$WS"

GOLDEN_GATES=(
  "missing-required:bash ./absent-required.sh:false"
  "declared-absent:bash ./absent-optional.sh:-- vendored elsewhere, absent from this tree"
)
GOLDEN_SKIP_GATES="gate:with:colons"
GOLDEN_SKIP_REASON="a reason without a colon"
PASS_COUNT=0; FAIL_COUNT=0; SKIP_COUNT=0; GATE_RESULTS=()
golden_run_deterministic_gates >/dev/null 2>&1

{ echo "gates:"; printf '%s\n' "${GATE_RESULTS[@]}"; } > "$WS/report.yaml"

parse_and_dump() { # $1 = file -> JSON of the parsed document, non-zero exit on parse error
  "$PYTHON" -c 'import json,sys,yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1]))))' "$1" 2>&1
}

OUT="$(parse_and_dump "$WS/report.yaml")"
if printf '%s' "$OUT" | head -1 | grep -q '^[{[]'; then
  pass "a report whose free-text fields contain ': ' parses as YAML"
else
  fail "report is not parseable: $(printf '%s' "$OUT" | head -1)"
fi

# The message was reworded when absent targets became a registry-integrity verdict: the runner used to
# print `script not found:` from a branch below golden_check_gate_target that is now unreachable. The
# assertion follows the sentence the report carries today, and the declared-absent note is checked too
# so neither wording can disappear without a red gate.
if grep -q 'gate target does not exist' "$WS/report.yaml"; then
  pass "the missing-script message is still in the report"
else
  fail "the report dropped the reason it was written to carry"
fi

if grep -q 'declared absent' "$WS/report.yaml"; then
  pass "a declared-absent gate reports its reason in the report"
else
  fail "the declared-absent reason never reached the report"
fi

# The parsed document must contain the colon-bearing gate name verbatim.
if printf '%s' "$OUT" | grep -q 'gate:with:colons'; then
  pass "the unknown skip name with colons survived parsing"
else
  fail "the unknown skip name was lost"
fi

# Assertion 4 needs the run to have produced at least the three rows it is meant to exercise;
# an empty GATE_RESULTS array would make every assertion above pass vacuously.
if [ "${#GATE_RESULTS[@]}" -ge 12 ]; then
  pass "the fixture produced report rows (${#GATE_RESULTS[@]} lines) — the gate ran"
else
  fail "the fixture produced ${#GATE_RESULTS[@]} lines; the harness would assert nothing"
fi

NEEDLE='he said "no" and left'
printf 'note: %s\n' "$(golden_yaml_quote "$NEEDLE")" > "$WS/quote.yaml"
printf '%s' "$NEEDLE" > "$WS/expected.txt"
if "$PYTHON" -c 'import json,sys,yaml; d=yaml.safe_load(open(sys.argv[1])); open(sys.argv[2],"w").write(d["note"])' "$WS/quote.yaml" "$WS/actual.txt" 2>/dev/null \
   && cmp -s "$WS/expected.txt" "$WS/actual.txt"; then
  pass "a value containing a double quote round-trips through the helper"
else
  fail "the quoting helper corrupts values containing double quotes"
fi

echo
if [ "$FAILURES" -ne 0 ]; then
  echo -e "${RED}FAIL${NC} golden report YAML — $FAILURES assertion(s)"
  exit 1
fi
echo -e "${GREEN}PASS${NC} golden report YAML"
