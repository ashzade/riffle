# BUG-2026-12-06T18-25-00Z — sync-version-mirrors.sh reformats the YAMLs wholesale and calls a missing sync-skills.sh

**Date:** 2026-12-06
**Severity:** medium
**Priority:** P2
**Scope:** `scripts/sync-version-mirrors.sh`, `scripts/yaml-tools.py`, `specs/state.yaml`, `specs/release-plan.yaml`
**Status:** fixed — `set_path` is now a line-oriented edit that preserves comments, quoting, and untouched bytes (top-level key insertion appends as text; deeper missing keys still round-trip). `sync-version-mirrors.sh` skips the missing `sync-skills.sh` with a warning instead of aborting. Pinned by `tests/yamlSetPreservesComments.test.ts` (RED reproduced both defects; GREEN after the fix) and G-09 still passes. Remaining sub-item: implement or delete the `sync-skills.sh` call for real derived-artifact regeneration.
**Story:** found during the 1.1.0 release cut
**Anchors:** `specs/release-plan.yaml` `release:` block, `specs/state.yaml` `release:` block

## Symptom

Running `bash scripts/sync-version-mirrors.sh 1.1.0` during the manual v1.1.0 tag cut:

1. **Wholesale reformat.** `yaml-tools.py set` round-tripped `specs/release-plan.yaml` and
   `specs/state.yaml` through a YAML dump: 510 and 243 changed lines respectively for two
   one-line value changes. All comments were stripped — including the header block in
   `release-plan.yaml` that five other documents cite by line number — and quoting was
   normalized (`version: "1.1.0"` → `version: 1.1.0`).
2. **Missing script.** The second step calls `scripts/sync-skills.sh`, which does not exist
   in this repo (`bash: scripts/sync-skills.sh: No such file or directory`). The script is
   `set -euo pipefail`, so it aborts before finishing — but only after the destructive
   reformat has already happened.

## Root cause

- `yaml-tools.py set` re-serializes the whole document instead of doing a targeted text edit.
- `sync-version-mirrors.sh` step 2 was vendored from a project that has `sync-skills.sh`;
  this repo does not (G-13 script-orphans pins the reverse direction, not this one).
- Neither failure is covered by a test: no gate runs `sync-version-mirrors.sh` end to end.

## Impact

Anyone cutting a tag with this script loses every comment in two SoT files and gets a
non-zero exit at the end. On 2026-12-06 the damage was caught by `git diff --stat` before
commit and reverted; the mirrors were then synced by hand.

## Fix options

1. Make `yaml-tools.py set` do a targeted line edit that preserves comments (best — it is
   used by `bp-yaml-set.sh` too).
2. Gate the script with a dry-run mode and a golden test (`tests/` or a `test-golden-*.sh`
   sibling) that pins comment preservation and drops or implements the `sync-skills.sh` call.

## Evidence

- Repro: `git checkout chore/release-1.1.0-tag && bash scripts/sync-version-mirrors.sh 1.1.0`
  on a clean tree, then `git diff --stat` — 510/243-line churn on the YAMLs, then the
  `sync-skills.sh: No such file` abort.
- The manual v1.1.0 cut that worked around it: commit on `chore/release-1.1.0-tag`
  (package.json 1.1.0, hand-synced mirrors, `release-plan.yaml` status `released`).