#!/usr/bin/env bash
# bp-manual-utility: vendored bigpowers helper, run by hand; no gate/doc/workflow in this repo invokes it (G-13 counted it as an orphan once its bash-3.2 crash was fixed)
# bp-yaml-set.sh — patch a dotted key in a specs YAML file
# Usage: bp-yaml-set.sh <file> <dotted.key> <value>
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/python-env.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/skill-common.sh"
resolve_repo_root
FILE="${1:?file}"
KEY="${2:?dotted.key}"
VAL="${3:?value}"
$PYTHON "$REPO_ROOT/scripts/yaml-tools.py" set "$FILE" "$KEY" "$VAL"
