# BUG-2026-11-29T21-40-00Z — the status seeder deleted the keys it did not own

**Story:** e04s03 — the status seeder that deleted keys it did not own.
**found by:** e04s04 (running the documented sync after landing the accessibility ADR) ·
**Status:** REOPENED 2026-12-02 — the top-level fix holds; the same defect recurs one level down, at per-story keys (see Recurrence)
**severity:** high · **status:** reopened (fixed 2026-11-29, recurred 2026-12-02)
**anchors:** `scripts/sync-status-from-epics.sh` (preload regex, output builder)

## Summary

`scripts/sync-status-from-epics.sh` rewrites `specs/execution-status.yaml` from scratch, but it only
knows three top-level sections — `development_status`, `epics`, `stories`. `specs/execution-status.yaml`
also carries `gate_trace` (the traceability verdict, its `rationale`, and `dev_status_note`). Those
were never in the writer's section list, so one invocation dropped them: the file went from 235 lines
to 194 and the gate-trace verdict that `gate-trace` and `release-branch` read was gone.

A second defect made the loss worse and quieter. The preload scanned the **whole file** with
`^  ([a-z0-9._-]+):[ \t]*(\S+)?$`, a pattern that matches any two-space-indented scalar regardless of
which block it belongs to. `gate_trace.story: e01s01`, `gate_trace.verdict: CONCERNS`,
`gate_trace.generated_at`, and `gate_trace.heuristic_ratio` were therefore harvested as if they were
story keys, and re-emitted **inside** `development_status` — a green-looking SoT with four fabricated
entries and two deleted sections.

Observed in one run, with no error and no warning:

```
sync-status-from-epics: wrote specs/execution-status.yaml (26 development keys, 4 epics, 13 stories)
```

26 development keys was the tell: the real block has 22.

## Reproduce

```bash
cp specs/execution-status.yaml /tmp/es-orig.yaml
bash scripts/sync-status-from-epics.sh
python3 -c "import yaml;d=yaml.safe_load(open('specs/execution-status.yaml'));print(list(d))"
# ['development_status', 'epics', 'stories']  — gate_trace and dev_status_note are gone
# development_status now contains story/verdict/generated_at/heuristic_ratio harvested from them
```

Recovery was `git checkout -- specs/execution-status.yaml`, then hand-editing the four status rows.

## Fix

- Preload parses the file with `yaml.safe_load` and seeds **only** from the `development_status`
  mapping, so nested scalars in sibling blocks can no longer be mistaken for story keys.
- Every top-level block the seeder does not own is split out by indentation and re-emitted verbatim
  after the three sections it writes. Blank-line-separated blocks and multi-line quoted scalars
  survive, which a regex bounded by `^(?=\S)` could not do — the first attempt at this fix lost
  `dev_status_note` for exactly that reason.
- `BP_SPECS_ROOT` points the whole operation at a fixture tree, so the script is now testable without
  mutating the real `specs/`.

`tests/executionStatusSeeder.test.ts` builds a fixture carrying `gate_trace` and `dev_status_note`,
runs the seeder twice, and asserts content equality plus the absence of foreign keys. It fails against
the previous implementation on both counts.

## Why this was not caught earlier

The script's own header described it as a "seeder, not a reconciler", which is true of its *values*
and false of its *shape*: setdefault protects keys it recognises and silently deletes keys it does
not. Nothing round-tripped the file, and G-12 (`scripts/golden-g12-status-consistency.sh`) compares
story status only — it never looks for the traceability block, so a sync run passes every gate while
erasing the record of the last one.

## Prevention

- tests/executionStatusSeeder.test.ts — content preservation and key-scoping assertions.
- `scripts/golden-g12-status-consistency.sh` still does not check for unmanaged sections; the seeder
  test is the guard. If another writer is ever pointed at `execution-status.yaml`, it must reuse the
  same carry-through logic.

## Recurrence — 2026-12-02, same defect one level down

The 2026-11-29 fix carries through **top-level blocks the writer does not own**. It did not change how a
*story* is emitted: `scripts/sync-status-from-epics.sh` builds each story from a fixed field list
(`status`, `title`, `bcps`, `epic`, `tasks_total`, `tasks_passing`, `tasks_failing`, `risk_max`,
`security_max`) and writes the section out. Any per-story key outside that list is still deleted, which
is the same setdefault-vs-shape confusion the Summary describes, at one level of nesting deeper.

`scripts/record-cycle-time.sh` writes exactly such keys — `effort_hours`, `lead_time_minutes`,
`bcp_per_hour` — into `stories.<id>`. One invocation of the seeder erased two stories' worth of them:

```
$ git show :specs/execution-status.yaml | grep -c effort_hours   # → present (e04s03, e05s01)
$ scripts/sync-status-from-epics.sh --check; git diff --stat specs/execution-status.yaml
 specs/execution-status.yaml | 36 ++++++++++++++++-------------------
$ git diff specs/execution-status.yaml | grep '^-.*_hours\|^-.*lead_time\|^-.*bcp_per_hour'
-    effort_hours: 1.7128        # e04s03
-    lead_time_minutes: 65
-    bcp_per_hour: 0.6
-    effort_hours: 0.0042        # e05s01
-    lead_time_minutes: 6
-    bcp_per_hour: 476.2
```

Six fields, no warning, and the run printed `PASS`-shaped success output. The metrics are not derivable
from the capsules, so this is a real loss, not a reflow — recoverable only from git history.

### Second finding: `--check` is not a mode

The script has no flag parsing. `--check` is not ignored-with-a-warning; it falls through to the normal
path, which writes the file and prints `wrote …`. A caller that runs `--check` to look without touching
the tree has just rewritten the ledger and dropped the cycle-time metrics, then been told everything was
clean. This is how the loss above was discovered — a read-only verification command in a session that had
no intention of mutating specs/.

### Fix shape (not taken in this record)

Two small changes, both testable against the existing fixture:

1. Merge, do not replace, per-story output: carry any pre-existing story key the builder does not emit,
   the way `carried` already does for top-level blocks. `tests/executionStatusSeeder.test.ts` guards only
   `gate_trace` today — its content-preservation assertion must be extended to an unowned *story* key, or
   the guard keeps proving the 2026-11-29 fix and nothing else.
2. Either implement `--check` (render to a temp file, diff, exit 1 on drift, never write) or reject
   unknown flags loudly. A verification affordance that writes is worse than no affordance, because it is
   what an agent reaches for when it wants to be safe.
