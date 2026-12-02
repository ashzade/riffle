# BUG-2026-12-01T16-10-00Z — the trace anti-vacuity golden has no fixture, so it cannot run

**Date:** 2026-12-01
**Severity:** medium
**Priority:** P2
**Scope:** `scripts/golden-g10-trace-anti-vacuity.sh`, missing `specs/verifications/fixtures/trace-vacuous/`
**Status:** open — found by verify-work for e05s02, reproduced identically at `main`
**Story:** found during e05s02; belongs to e04s03 (the traceability work that wrote the golden)
**Anchors:** `scripts/golden-g10-trace-anti-vacuity.sh:31-34`, `specs/bugs/BUG-2026-12-02T00-00-00Z__land-archived-a-backlog-epic-from-a-prose-citation.md`

## Symptom

```
$ bash scripts/golden-g10-trace-anti-vacuity.sh
=== G-10: Trace Engine Anti-Vacuity Self-Test ===
Fixture: /Users/ashzade/Projects/smartscroll/specs/verifications/fixtures/trace-vacuous

ERROR: fixture not found: .../fixtures/trace-vacuous/specs/release-plan.yaml
$ echo $?
1
```

Same failure at `main`, same failure on this branch. The file has never existed in the repository's
history — `git log --all -- 'specs/verifications/fixtures/trace-vacuous*'` is empty — so the golden has
never once executed its assertion.

## Why this matters more than a dead test

G-10 is the only check that the trace engine *fails closed*. `test-trace-strict.sh` proves the engine
detects a done P0 story with zero links; G-10 proves that a degenerate plan producing **no stories at all**
exits 2 rather than reporting a vacuous green. The difference is the whole point: an empty matrix looks
identical to a fully-traced one from the outside — coverage reads as no findings either way.

verify-work regenerated `specs/traceability-matrix.json` while checking e05s02 and every trace test passed.
That green is weaker than it reads, because the anti-vacuity guard behind it has never been armed.

## Reproduction

```
git worktree add /tmp/g10 main && cd /tmp/g10
bash scripts/golden-g10-trace-anti-vacuity.sh; echo $?   # 1, "fixture not found"
```

## Proposed fix

Add the fixture the script already expects — a directory whose `specs/release-plan.yaml` is valid YAML
containing zero epics and zero stories:

```
specs/verifications/fixtures/trace-vacuous/specs/release-plan.yaml
specs/verifications/fixtures/trace-vacuous/specs/epics/          (empty, or absent)
```

Then confirm the engine exits 2 against it. If it exits 0, this bug is promoted to high: the engine would
be reporting success on an empty map, which is the fail-open the golden exists to catch. The test must not
be deleted or `|| true`-wrapped to make the check disappear.

## Why this is filed rather than fixed here

The fixture is e04s03's deliverable, and authoring the input for a guard I am about to judge by would put
the evidence and the assertion in the same story. It is surfaced here because e05s02's verification leans
on the matrix the guard protects.
