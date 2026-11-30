# BUG-2026-11-27T15-26-00Z: completeness-critic looks for `active_story:`, this repo writes `active_story_id:`

**Story:** e03s03 — the completeness critic's phantom state key.
**Status:** open
**Found by:** `verify-work` step 5a2 on the e03s03 branch.
**Component:** `scripts/lib/completeness-critic.sh` (vendored bigpowers helper) vs `specs/state.yaml`
**Severity:** low — the check it skips is a BLOCKER-class check, so the loss is silent coverage, not a wrong verdict.

## Symptom

Every run of the completeness critic ends:

```
[WARNING] specs/state.yaml has no active_story set — zero-tag check skipped, not a pass
---
completeness-critic: BLOCKER=0 WARNING=2 FILLED=0
```

…even though `specs/state.yaml` has been carrying an active story the whole time:

```
$ grep -n "active_stor" specs/state.yaml
105:active_epic_id: e03
106:active_story_id: e03s03
```

## Root cause

`scripts/lib/completeness-critic.sh:40` reads a key this repository never writes:

```bash
ACTIVE_STORY="$(grep '^active_story:' specs/state.yaml 2>/dev/null | awk '{print $2}' || true)"
if [[ -z "$ACTIVE_STORY" ]]; then
  classify WARNING "specs/state.yaml has no active_story set — zero-tag check skipped, not a pass"
```

The repo's schema key is `active_story_id`. The empty-string branch therefore runs on every
invocation, and lines 44-55 — which look the story up in `specs/traceability-matrix.json` and
raise **BLOCKER** when a not-done story has zero `method: explicit_tag` links — never execute.

This is the same class of defect as `BUG-2026-11-27T14-08-58Z`: two vocabulary conventions for
one ledger field, and the consumer silently takes the "absent" path. The difference is that the
critic degrades honestly here (it says "skipped, not a pass") instead of reporting success.

## Consequence, bounded

No shipped story has ever had its zero-tag coverage checked by this gate. The traceability that
should have been caught this way is checked by `gate-trace` instead, which did run for e03s01
(`specs/execution-status.yaml` → `gate_trace`, verdict CONCERNS with the override recorded), so
the project is not blind — one of two overlapping guards is dead.

## Fix shape

Either read both keys in the vendored script:

```bash
ACTIVE_STORY="$(grep -oE '^active_story(_id)?: .*' specs/state.yaml | head -1 | awk '{print $2}')"
```

or have `seed-conventions` emit `active_story:` in this repo's schema. The first is a one-line
change in a vendored helper (so it should go through the upstream bigpowers repo); the second
touches every project generated from the template. Suggested owner: the e04 operational-gates
epic, alongside BUG-2026-11-27T14-08-58Z.

## Verify

```bash
bash scripts/lib/completeness-critic.sh 2>&1 | grep -c "zero-tag check skipped"   # want: 0
```
