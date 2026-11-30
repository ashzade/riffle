# BUG-2026-11-27T14-08-58Z: a shipped story that follows the e45s06 ledger is never gated by run-story-verify

**Story:** e03s03 — the story gate that skipped ledger stories.
**Status:** open-vendored-helper
**Found by:** `plan-work` while preparing e03s03, resolving the capsule's MED finding.
**Component:** `scripts/run-story-verify.sh` + `scripts/lib/extract-story-verify.py` + `scripts/lib/plan-consistency-check.sh`
**Severity:** medium — the gate can silently shrink to a fraction of the stories it claims to cover, and it reports that as success.

## Symptom

Two rules in the tooling disagree about the word that marks a finished task.

`plan-work` step 4b (e45s06) mandates the ledger vocabulary:

> Every new task entry starts with `status: failing`. Only flip to `status: passing`
> after its `verify:` command exits 0 … Never pre-mark passing at plan time.

`run-story-verify.sh` (tier-2 gate, GH #106) gates on a different word:

```bash
GATED_STATUS="done"          # :48
if [ -z "$TARGET" ] && [ "$status" != "$GATED_STATUS" ]; then
  echo "SKIP: $sid (status: $status)"     # :116-117
```

A story that obeys 4b therefore ends up with every task `status: passing`, which the
tier-2 gate skips. Nothing in the lifecycle flips a shipped task from `passing` to
`done`.

Measured on this branch:

```
$ bash scripts/run-story-verify.sh
Results: 3 PASS, 0 FAIL, 27 SKIP
```

All three executed records come from `e03s01-tasks.yaml`, whose tasks were left
`status: done`. Every task of `e03s02-tasks.yaml` — shipped in `e08142c`, its verify
commands genuinely green — is skipped:

```
SKIP: 1 (status: passing)
SKIP: 2 (status: passing)
SKIP: 3 (status: passing)
```

So `e03s02`'s licence-badge contract (`! grep -q "return 'Public Domain';" …`) no longer
runs in the gate. If someone reintroduces the fallthrough, the gate stays green.

## Second defect: story ids never reach the extractor

Per-story targeting, the documented usage (`bash scripts/run-story-verify.sh e80s05`),
fails for every story in this repo:

```
$ bash scripts/run-story-verify.sh e03s01
ERROR: no story matching 'e03s01' declares a verify: command
$ bash scripts/run-story-verify.sh e03s02
ERROR: no story matching 'e03s02' declares a verify: command
```

`extract-story-verify.py` reads the story key as `story` or `id`:

```python
story_id = doc.get("story") or doc.get("id")     # _tasks_records
```

but every capsule file in `specs/epics/` spells it `story_id:`. The result:

1. `story_id` is `None`, so the story-level top-of-file `verify:` command — the
   story-level gate both `plan-work` and the capsule specs document — is never emitted
   as a record and never executed by tier 2. Only `plan-consistency-check.sh:94` reads
   it, and only when a record matching the story id exists (it never does; see 3).
2. Records fall back to bare task ids, so the TSV keys are `1`, `2`, `3`, `4`, `5`
   repeated across nine capsules. The gate output above is unreadable and ambiguous —
   three lines say `PASS: 1` for three different stories.
3. `plan-consistency-check.sh` builds `verify_cmd` with `awk -v s="$sid" '$1 == s'`
   against those same ids. It never matches, so its two CRITICAL rules — "verify: is
   prose, not a runnable command" and "verify: is fail-open" — are dead code for every
   task file in the project.

## Root cause

Vocabulary drift, unenforced. `run-story-verify.sh` predates the e45s06 ledger rule and
kept `done`; `plan-work` gained a rule about a different word. The only place that would
notice is `plan-consistency-check.sh`, and its ledger rule is a `MED` — non-blocking —
while its executable-shape rules are silently bypassed by the id mismatch.

## Impact

- The tier-2 story gate covers 3 of 30 declared verify directives (10%).
- A shipped story's acceptance criteria stop being re-checked the moment its ledger is
  marked `passing`, which is the exact state `plan-work` tells the agent to reach.
- Two CRITICAL protections in the consistency checker never run.

## Reproduce

```bash
bash scripts/run-story-verify.sh                       # 3 PASS / 27 SKIP
bash scripts/run-story-verify.sh e03s02                # ERROR: no story matching
python3 scripts/lib/extract-story-verify.py . | cut -f1 | sort | uniq -c | head
```

## Containment while open

- Keep a shipped story's task statuses at `done` (as `e03s01-tasks.yaml` does) so tier 2
  still executes them. This deliberately conflicts with the e45s06 wording and produces
  the `MED` finding from `plan-consistency-check.sh`; the `MED` is acknowledged here
  rather than "fixed" by dropping gate coverage.
- Do not rely on `plan-consistency-check.sh` to prove a `verify:` command is runnable.
  Run each new `verify:` line directly and confirm it exits 0 and can fail — done for
  all five e03s03 tasks on 2026-11-27 (all exit 1 against unimplemented code, as they
  must).

## Fix (not in scope for e03s03)

Pick one vocabulary and enforce it. Recommended: gate on the set
`{done, passing}` in `run-story-verify.sh` — one line, `GATED_STATUS` becomes a matcher —
and make `_tasks_records` read `doc.get("story_id") or doc.get("story") or doc.get("id")`
so story-level `verify:` records exist and per-story targeting works. Prefix task record
ids with the story id (`e03s02:1`) to remove the collision. Add a `plan-consistency-check.sh`
rule that a story whose epic.yaml status is `done` contributes at least one executed
record, which turns this class of silent shrinkage into a CRITICAL.

Sizing: ~15 lines across three vendored scripts plus a fixture in the `run-story-verify.sh`
self-test. It is tooling, not product; it belongs in the e04 operational-gates epic rather
than in a media story.

## Reproduced again on the e03s03 verify pass (2026-11-27T15:28Z)

```
$ bash scripts/run-story-verify.sh
SKIP: 1 (status: passing)      <- e03s03 task 1
SKIP: 2 (status: passing)      <- e03s03 task 2
SKIP: 3 (status: passing)      <- e03s03 task 3
SKIP: 4 (status: passing)      <- e03s03 task 4
SKIP: 5 (status: passing)      <- e03s03 task 5
...
Results: 3 PASS, 0 FAIL, 27 SKIP
```

All five of e03s03's completed tasks are in the SKIP set with `(status: passing)`, the exact
vocabulary `plan-work` step 4b requires, and the script exits 0 as if it had checked them.
The story's verify commands were therefore run by hand and their exit codes recorded in
`specs/verifications/e03s03-verify.yaml` (`phases.verify_command_validation`) — the gate did
not execute them. Same shape as the e03s02 report; no new information, so this is a note on
the existing bug rather than a new entry.

## Addendum, same evening — the gate can also report success having verified nothing

Archiving the finished e03 capsule moved its ledgers out of the `specs/epics/*/*.yaml` glob the
gate scans, so the run that used to report `3 PASS / 27 SKIP` now reports:

```
Results: 0 PASS, 0 FAIL, 19 SKIP
```

and still exits 0. The 19 remaining records are the `todo` tasks of e01 and e04. Nothing shipped is
verified by this gate any more, while its exit code is unchanged — the same failure mode as the
vocabulary bug above, reached a different way: coverage shrinks silently and the verdict stays
green.

Two properties worth having in the vendored script, whoever owns it next:

- exit non-zero, or at least print a loud line, when `PASS == 0` and `FAIL == 0`, so an empty sweep
  cannot be read as a pass;
- decide deliberately whether `specs/epics/archive/**` belongs in the scan. Keeping released
  stories gated is what caught e03s02's fixture sleeping instead of waiting — the assertion that
  went red under the land gate was exactly a shipped-behaviour contract, and a released story still
  describes code on `main`.

Not changed here: this is upstream helper behaviour, and re-adding the archive glob to the vendored
copy would be overwritten by the next install.
