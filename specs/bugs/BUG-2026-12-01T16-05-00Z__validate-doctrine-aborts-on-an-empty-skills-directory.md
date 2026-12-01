# BUG-2026-12-01T16-05-00Z — validate-doctrine.sh aborts on an empty skills/ directory

**Date:** 2026-12-01
**Severity:** low
**Priority:** P3
**Scope:** `scripts/validate-doctrine.sh` (vendored `bp-manual-utility` helper, run by hand)
**Status:** open — found while looking for a green run to compare e05s02 against
**Story:** none (the helper is not invoked by any gate, doc or workflow in this repo)
**Anchors:** `scripts/validate-doctrine.sh:63-76`, `scripts/bp-yaml-set.sh` header note on vendored helpers

## Symptom

```
$ bash scripts/validate-doctrine.sh
--- [Epic 1] legacy MD artifact names in docs/ ---
ok  : no legacy MD artifact names in live docs/ (docs/archive/ exempt)
--- [Epic 1] skill count consistency ---
$ echo $?
1
```

No `doctrine_fail` line is printed. The script stops mid-check with nothing to read, which is the exact
shape this initiative keeps meeting — a harness failure that is indistinguishable from a verdict.

## Root cause

The check guards its glob with `2>/dev/null` but not with `pipefail`:

```bash
set -euo pipefail
LIVE_COUNT=$(ls -d skills/*/SKILL.md 2>/dev/null | wc -l | tr -d ' ')
```

This repo's `skills/` directory is empty — the skills live in `node_modules/bigpowers/.pi/skills/` and
`~/.pi/agent/skills/` — so `ls` exits 2, `wc` and `tr` exit 0, and under `pipefail` the pipeline returns
`ls`'s failure. The assignment inherits that status, `set -e` fires, and the script dies before it can
report the count it was trying to compute. The fallback on the next line has the same defect, so it cannot
rescue the first.

## Reproduction

```
mkdir -p /tmp/empty-skills && cd <repo>          # skills/ is already empty here
bash scripts/validate-doctrine.sh; echo $?       # 1, with no failure line
```

Confirmed pre-existing: `git diff --stat main...HEAD -- skills docs` is empty for every branch under
development, and the same abort happens at `main`.

## Proposed fix

Give the glob a status that cannot abort it, and keep the count honest about an absent directory:

```bash
LIVE_COUNT=$(find skills -mindepth 2 -maxdepth 2 -name SKILL.md 2>/dev/null | wc -l | tr -d ' ')
LIVE_COUNT=${LIVE_COUNT:-0}
```

The same pattern (`ls <glob> 2>/dev/null | wc -l` under `pipefail`) is worth grepping for across the other
vendored `validate-*.sh` helpers, since each will die the same way on a repo that does not have the
bigpowers package layout.

## Why this is filed rather than fixed here

The helper is vendored upstream code, and AGENTS.md keeps `scripts/` free of local edits to those copies.
Fixing it belongs with the package, not with an accessibility story.
