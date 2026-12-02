# BUG-2026-12-02T14-45-00Z — landing a capsule drifts the planning SoT, and the drift gate points at a record that does not exist

**Date:** 2026-12-02
**Severity:** medium
**Priority:** P2
**Scope:** `scripts/land-branch.sh` (capsule archive step), `specs/release-plan.yaml`, `scripts/golden-g12-status-consistency.sh`
**Status:** fixed — e05's row repointed and G-12's dangling citation made resolvable; the land step still cannot repoint the index itself
**Fixed:** 2026-12-02 (the drift), not the cause
**Story:** found during e06 planning
**Anchors:** `scripts/golden-g12-status-consistency.sh`, `specs/epics/archive/`

## Symptom

On `main` after `f7087c1` (the commit that archived the e05 capsule), two gates were red:

```
$ scripts/validate-specs-yaml.sh
release-plan: missing epic file /…/specs/epics/e05-accessibility-conformance-gate/epic.yaml

$ scripts/golden-g12-status-consistency.sh
  DRIFT e05: release-plan.yaml capsule_dir 'epics/e05-accessibility-conformance-gate' does not exist
  1 inconsistencies
FAIL  planning SoT has drifted
G-12: FAIL — see BUG-2026-07-26-planning-sot-drift
```

Both are correct. `specs/epics/` holds `archive/` plus e06–e09; e05 lives only under
`specs/epics/archive/e05-accessibility-conformance-gate`, while `release-plan.yaml:154-155` still named
the live path.

## Two defects, one mechanism

**1 — the archive move has no companion edit.** All four previously archived epics carry
`capsule_dir: epics/archive/<slug>` and `file: epics/archive/<slug>/epic.yaml`, so the convention is
unambiguous. But:

```
$ grep -n release-plan scripts/land-branch.sh
(no output)
```

The land script moves the capsule directory and never touches the index that points at it. The pair is
kept consistent by hand, at the one moment in the workflow — land time — where a human is least likely to
notice, because the land output looks successful. e04 got repointed by hand in its closeout; e05 did not,
and nothing failed at the time it should have.

**2 — the remediation pointer is dangling.** `golden-g12-status-consistency.sh` ends its failure with
`see BUG-2026-07-26-planning-sot-drift`. That file has never existed:

```
$ git log --all --oneline --diff-filter=A -- '*planning-sot-drift*'
(empty)
```

`specs/bugs/` carries no record for it and `registry.yaml` has no drift row. So the one instruction the
gate gives a reader following the failure leads to a file that is not in the repository — which is how a
recurring defect stays recurring: the previous occurrence was recorded nowhere, so the next agent read
"drift", saw the gate explain itself adequately, fixed the row by hand, and left the cause alone.

## Fix (this record)

`specs/release-plan.yaml` e05 row repointed to `epics/archive/e05-accessibility-conformance-gate` for
both `capsule_dir` and `file`. `scripts/validate-specs-yaml.sh` and
`scripts/golden-g12-status-consistency.sh` both pass afterwards; The execution-status ledger needed no change, which is what made G-12 the only visible symptom — the
ledger and the release index are checked by different scripts and only one of them reads the capsule path.
(The ledger was in fact rewritten while I was checking, by `sync-status-from-epics.sh`, which has no
read-only mode; that is recorded separately in `BUG-2026-11-29T21-40-00Z`, reopened for the recurrence.)

## Not fixed

The land script's archive step still does not repoint `release-plan.yaml`, so the next land drifts it
again. That is the part worth fixing properly: one `sed` alongside the existing archive move, plus a
G-12 assertion in the land sequence so the drift is caught at the commit that causes it rather than by
the next person to run a planning gate. Fixing it here is not safe — a squash land executes the copy of
`scripts/land-branch.sh` on `main`, so a branch that edits the land script cannot test its own change;
it lands inert and bites on the following land.

The dangling citation is fixed: all five sites (`golden-g12-status-consistency.sh` ×3,
`scripts/lib/golden-suite-gates.sh`, `scripts/sync-status-from-epics.sh`) now name this file. Nothing
outside those lines greps the old id, and `--self-test` still detects injected drift, so the pointer is
the only thing that changed. It matters because the pointer *was* the record: a gate whose advice resolves
to a nonexistent file has no history, and a defect with no history recurs.
