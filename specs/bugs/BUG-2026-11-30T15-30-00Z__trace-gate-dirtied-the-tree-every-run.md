# BUG-2026-11-30T15-30-00Z — the traceability gate dirtied the tree every time it ran

**Date:** 2026-11-30
**Severity:** medium
**Priority:** P2
**Scope:** `scripts/lib/trace-stories.py`, `scripts/test-trace-strict.sh`
**Status:** fixed — the stamp is content-derived and the harness asserts idempotence
**Story:** e04s03 (metrics/delivery evidence closeout)
**anchors:** `scripts/lib/trace-stories.py` (`_generated_at`), `scripts/test-trace-strict.sh` ("regeneration is idempotent")

## Symptom

Every golden-suite run left three tracked files modified, with nothing but a clock difference:

```
$ bash scripts/run-golden-suite.sh >/dev/null; git status --porcelain
 M specs/TRACEABILITY_LATEST.md
 M specs/codebase-wiki/index.md
 M specs/traceability-matrix.json
$ git diff specs/TRACEABILITY_LATEST.md | grep Generated
-**Generated:** 2026-11-30 15:26:21 UTC
+**Generated:** 2026-11-30 15:36:43 UTC
```

Two consequences. A verification run could never leave a clean tree, so "did anything change?" stopped
being answerable; and any freshness rule of the form *regenerate and compare* (`workflow-diagrams-fresh`
style) would be permanently red on these files.

## Root cause

`trace-stories.py` stamped its three outputs with `datetime.now(UTC)` in the header (`Generated:`,
`generated_at` in the JSON, and the OKF index front-matter), while the wrapper writes them into tracked
paths under `specs/`. `scripts/test-trace-strict.sh` — itself a gate — invokes the generator against the
real repo, so the act of checking rewrote committed bytes. It is the same class as
[BUG-2026-11-30T02-10-00Z](BUG-2026-11-30T02-10-00Z__verification-harness-committed-onto-the-branch-under-gate.md):
a check that mutates the thing it checks.

## Fix

`_generated_at()` derives the stamp from the inputs instead of the clock:

1. `SOURCE_DATE_EPOCH` when set (the reproducible-build convention, so CI can pin it);
2. the committer date of the last commit that touched `specs/` — which is exactly when the matrix's
   inputs could have changed;
3. wall clock only when git knows nothing (a fixture tree outside a repo).

`scripts/test-trace-strict.sh` now asserts the property directly: hash the three artefacts, regenerate,
hash again, require equality.

## Verification

```
$ bash scripts/trace-stories.sh --json && git hash-object specs/TRACEABILITY_LATEST.md   # run twice
  IDEMPOTENT: reruns are byte-identical
$ bash scripts/test-trace-strict.sh
  PASS regenerating the matrix twice writes identical bytes (the gate leaves the tree clean)
  … 4 PASS, test-trace-strict: PASS
$ bash scripts/test-pipefail-pipe-race.sh
  PASS (c) no pipefail script pipes git output into grep -q/-m or head — 6 passed, 0 failed
```

The first assertion in the failure-diagnostics path was itself caught by an existing gate: the new
`trace_strict_fail` branch was written as `diff <(git show …) file | head -6`, and
`test-pipefail-pipe-race.sh` (c) scans the whole tree for git output piped into an early-exit reader.
It now slices with `sed -n '1,6p'`, which reads to EOF instead of SIGPIPE-ing the producer.
