# i01-beta-polish — frozen scope

Byte-identical copy of the scope document that governed epics e01–e04, taken at the commit that closed
the initiative. `specs/product/SCOPE_LATEST.yaml` now describes i02.

Five documents cite this file **by line number**, so its lines are load-bearing and the file must not be
edited, reformatted, or reflowed — a comment added here shifts them exactly as it would in the live
copy. Point at this path instead of mutating it.

| Cited from | Line | Refers to |
|---|---|---|
| `specs/adr/ADR-0001-accessibility-posture.md:17`, `:187` | 71 | the beta exit criterion "Accessibility posture committed to a stated level in `specs/adr/`" |
| `specs/verifications/AUDIT-e01-e01s01.md:156` | 54 | `out_of_scope` — generative rewriting of card text |
| `specs/epics/archive/e02-depth-conversion-closure/e02s02-no-mid-deck-signals.md:20`, `:138` | 35 | e02 in-scope: citation clicks never credited to DCR |
| `specs/epics/archive/e02-depth-conversion-closure/e02s03-tasks.yaml:19` | 33 | the e02 `about` block |
| `specs/epics/archive/e02-depth-conversion-closure/e02s01-dive-deeper-fires-dcr.md:13` | 65 | the `success_criteria:` list |

## A test reads this file

`tests/endOfDeckHonesty.test.ts` asserts `/never credited/i` against this document, alongside
`server/telemetryQueue.ts` asserting `never count toward DCR`. It used to read
`specs/product/SCOPE_LATEST.yaml` instead, which broke the day i02 took that name: the citation/DCR
exclusion is an i01 decision (e02s03, Decision 2B), and a durable invariant must not be pinned to a
rotating path. So this file is not merely referenced by tests — deleting the exclusion here turns CI red
by design.
## What still points here

The four archived capsules (`specs/epics/archive/*/epic.yaml`) each declare
`scope_source: specs/product/SCOPE_LATEST.yaml`. Those are left alone on purpose:
`scripts/golden-g12-status-consistency.sh` defines `archive/` as frozen history, and nothing live reads
`scope_source` — it records which scope document the epic was sliced from, which was i01's. Rewriting it
would make the capsule claim it was planned against a document that did not exist yet.

Read the path in those capsules as "the i01 scope, now at this path".

## Why this path and not `snapshots/release-$VER`

`scripts/bp-yaml-snapshot.sh` implements a release-tagged snapshot convention under
`specs/requirements/snapshots/`. Both it and `scripts/convert-legado.sh` are tagged `bp-manual-utility`, which
is how G-13 exempts them from the orphan gate — no npm script, workflow or spec invokes either. Its copy loop
reads `specs/requirements/SCOPE_LATEST.yaml` and `specs/requirements/VISION_LATEST.yaml` behind
`[[ -f "$src" ]] || continue`, and this repo keeps both under `specs/product/`, so the paths it would freeze
do not exist here. This snapshot is therefore keyed by initiative rather than release version: i01's four
epics are done but `1.1.0` has never been tagged, so there is no release to key it on.
