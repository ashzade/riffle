# BUG-2026-11-30T15-20-00Z — AGENTS.md told agents to land with a copy that predates every land fix

**Date:** 2026-11-30
**Severity:** medium
**Priority:** P1
**Scope:** `AGENTS.md` (Land (solo) row, Workspace Facts)
**Status:** fixed — the documented command is now `bash scripts/land-branch.sh`
**Story:** e04s03 (metrics/delivery evidence closeout)
**anchors:** `AGENTS.md` ("Land (solo)", "Workspace Facts"), `scripts/land-branch.sh`

## Symptom

Following the documented command exactly produced a land that behaved like the pre-fix script:

```
$ GIT_BIGPOWERS_LAND=1 bash ~/.npm/_npx/ec89b700c6624bfe/node_modules/bigpowers/scripts/land-branch.sh \
    fix/land-branch-cleanup "fix(land): collect the branch a squash land leaves behind"
Land complete.
  Branch:   fix/land-branch-cleanup (removed)      # it is still in refs/heads
$ git show -s --format=%B fe7dfaa | git interpret-trailers --parse
                                             # empty: no Story:, no Bug:
```

Three fixes had just been written, tested and landed — trailer carry-through, the stale-self warning,
and the squash-land branch cleanup — and the land run by the documented command applied none of them.

## Root cause

`AGENTS.md` pointed the land at the **installed package copy**, not the repo copy:

| copy | lines | trailer carry | stale-self warning | squash-land cleanup |
|---|---|---|---|---|
| `~/.npm/_npx/ec89b700c6624bfe/node_modules/bigpowers/scripts/land-branch.sh` | 231 | no | no | no |
| `scripts/land-branch.sh` (this repo) | 320 | yes | yes | yes |

The npx tree is upstream `bigpowers`, vendored by `npx`; it is not updated by landing into this repo,
and the `(removed)` line it prints is unconditional — the old code runs `git branch -d` and reports
success regardless of whether the delete happened, which is the exact lie the fix was written for. The
project file had learned the wrong path while the repo copy was being fixed in-place, so every agent
following the doc landed through the stale script.

## Fix

`AGENTS.md` now documents `bash scripts/land-branch.sh` and a Workspace Fact that names the npx copies
as upstream-and-lagging, with the two symptoms they produce. The repo copy is the one under version
control, the one the golden gates and `scripts/test-land-*.sh` exercise, so the documented path and the
tested path are now the same file.

## Verification

```
$ GIT_BIGPOWERS_LAND=1 bash scripts/land-branch.sh fix/prod-dependency-advisories "fix(deps): …"
==> Deleted … / Branch: fix/prod-dependency-advisories (removed)
$ git branch --list fix/prod-dependency-advisories      # empty — actually gone
$ git show -s --format=%B d68b306 | git interpret-trailers --parse --only-trailers
Story: e04s03
Bug: BUG-2026-11-30T15-10-00Z
```

## Follow-up (not fixed here)

Landing through the stale copy left `fix/land-branch-cleanup` behind, and the repo holds 35 other local
branches: 15 have every commit already in `main` by patch id (`git cherry` reports none pending), the
rest carry 1–16 commits `main` lacks. Deleting those is a human call — "Never delete an unmerged
branch; fold superseded branches with `git merge -s ours` first".
