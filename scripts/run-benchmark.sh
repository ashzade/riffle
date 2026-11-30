#!/usr/bin/env bash
# bp-manual-utility: vendored bigpowers helper, run by hand; no gate/doc/workflow in this repo invokes it (G-13 counted it as an orphan once its bash-3.2 crash was fixed)
# story: e45s01
# run-benchmark.sh — N-run with/without-skill delta grading + train/validation split.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/python-env.sh"
exec "$PYTHON" "$(dirname "${BASH_SOURCE[0]}")/lib/run-benchmark.py" "$@"
