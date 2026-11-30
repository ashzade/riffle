# BUG-2026-12-02T00-00-00Z — the land step archived a backlog epic because its prose cited a finished story

**Date:** 2026-12-02
**Severity:** high
**Priority:** P1
**Scope:** `scripts/land-branch.sh`, `scripts/lib/completed-epic-capsules.sh`
**Status:** fixed — completeness is read from the `stories:` block and scoped to the capsule's own epic id
**Story:** e04s03 (deploy-check CI gate)
**anchors:** `scripts/land-branch.sh` (capsule archival block), `scripts/lib/completed-epic-capsules.sh`, `tests/landBranchCapsuleArchive.test.ts`

## Symptom

`land-branch.sh` printed `Archiving completed epic: e05-accessibility-conformance-gate → specs/epics/archive/`
and moved the directory, for an epic that was `status: backlog` with `stories: []`. It had never been
built, let alone completed.

The move happened *after* the land commit, so it surfaced as an uncommitted working-tree change rather
than a bad commit on `main`. That is the only reason `main` is currently correct: the pushed commit
`df9123b` still has e05 at `specs/epics/e05-accessibility-conformance-gate/epic.yaml`. Unwinding the
`mv` restored the tree. Had the script committed the move, `main` would have shipped a planning SoT
whose top-level epic index no longer matched its own capsule directory.

## Root cause

The archival block decided an epic was complete like this:

```sh
for story_id in $(grep -oE 'e[0-9]+s[0-9]+' "$capsule/epic.yaml" | sort -u); do
  STATUS=$(grep -E "^[[:space:]]+$story_id:[[:space:]]*" specs/execution-status.yaml | head -1 | awk '{print $2}')
  [ "$STATUS" != "done" ] && ALL_DONE=false && break
done
```

`grep -oE 'e[0-9]+s[0-9]+'` over the whole file cannot tell a declared story from a sentence that
mentions one. e05's rationale cites the post-deploy smoke story, `e04s01`, as precedent for recording
a baseline rather than shipping a red gate. `e04s01` is `done`. So the only story id the scan found in
a zero-story capsule resolved to `done`, `ALL_DONE` stayed true, and the capsule was archived.

Ownership was inferred from text instead of read from structure. That is the single defect; everything
else follows.

## Why the existing guard did not catch it

The block already contained a guard aimed at exactly this shape, added because an empty story list
leaves the loop unentered and `ALL_DONE` true:

```sh
STORY_COUNT=$(grep -oE 'e[0-9]+s[0-9]+' "$capsule/epic.yaml" | sort -u | wc -l | tr -d ' ')
if [ "${STORY_COUNT:-0}" -lt 1 ]; then ... continue; fi
```

It uses the same prose grep as the loop it protects. The foreign citation made the count 1, so the
guard reported "this capsule has stories" and stepped aside. The guard and the bug shared a root, which
is why the guard looked covered and was not.

Two earlier fixes to this same block are visible in its comments — one about `e[0-9]*s[0-9]*` matching
the bare string `es`, one about anchoring the status lookup. Both tightened the *regex*. Neither
questioned the idea that scanning free text identifies a capsule's stories, so each fix made the
instrument more precise without making it correct.

## Blast radius

Every capsule whose prose cites a story id from another epic. That is the normal way to write a
rationale: this repo's capsules routinely cite precedent stories, ADR obligations, and dependency
epics. Specifically at risk right now:

- e05 — contained `e04s01`; archived on this land.
- e06, e07, e08, e09 — currently contain no foreign story id, so the zero-story guard still protects
  them. Adding a single cross-epic citation to any of them would defeat it.

The failure is silent in the sense that the script prints the move as a success line.

## Fix

Extract the decision to `scripts/lib/completed-epic-capsules.sh` and source story ids from structure:

1. Walk only the top-level `stories:` block, terminated by the next column-0 key.
2. Accept only `- id:` entries inside it.
3. Require the id to match `^<epic_id>s[0-9]+$`, so an id belonging to another epic is never attributed
   to this capsule in either direction.
4. Treat zero owned stories as *not complete*, unconditionally, rather than as a vacuous truth.

`land-branch.sh` now consumes the helper's list and performs the moves. The path is resolved from
`BASH_SOURCE`, not `$REPO_ROOT`, because `$REPO_ROOT` is the caller's `pwd` and a land invoked from a
subdirectory would not find the helper.

## Tests

`tests/landBranchCapsuleArchive.test.ts`, four cases, all red before the fix:

- backlog capsule, `stories: []`, prose cites a done foreign story → not archived (the live defect).
- one fully-done and one partly-done capsule → only the done one is listed.
- capsule declaring nothing, citing `e09s01` → not attributed to it.
- done capsule whose prose cites an *undone* foreign story → still archived, which is the case a
  naive "scan prose for any id" fix would over-correct on.

Verified against real data, not just fixtures: pointed at the repo, the helper lists nothing (e05-e09
are backlog); pointed at a tree holding the genuinely completed `e04-beta-operational-gates` capsule
and the real `execution-status.yaml`, it lists e04. Correct in both directions.

## Lesson

The same class of defect was fixed in `scripts/sync-status-from-epics.sh` three days earlier
(`BUG-2026-11-29T21-40-00Z`): it harvested nested scalars from sibling YAML blocks because it read the
file as text rather than as structure, and invented story keys. Two tools in one repo, same week, same
mistake — inferring structure from a text scan. Where a tool decides *ownership*, parse the structure;
a regex over prose can only ever produce a superset of what the file claims.
