# BUG-2026-12-03T00-55-58Z — the trace freshness gate demands a stamp no commit can carry

**Date:** 2026-12-03
**Severity:** high
**Priority:** P2
**Scope:** `scripts/test-trace-strict.sh` (HEAD-freshness check), `scripts/lib/trace-stories.py:_generated_at`, `scripts/land-branch.sh`
**Status:** open
**Story:** closeout
**anchors:** `scripts/lib/trace-stories.py:47-52` (INPUT_PATHS), `scripts/lib/trace-stories.py:55-81` (`_generated_at`), `scripts/test-trace-strict.sh:172-179` (HEAD comparison)

## Symptom

On a **clean** tree, the strict trace gate fails and leaves the tree dirty:

```
$ git status --porcelain            # empty
$ bash scripts/test-trace-strict.sh
PASS trace-stories.sh --strict exits 0 on repo
PASS the tree holds exactly what the engine renders today (scratch render == working bytes)
PASS regenerating the matrix twice writes identical bytes (the stamp is content-derived)
FAIL 3 tracked artefact(s) disagree with HEAD — the committed matrix is stale, so
     land-branch.sh will refuse this tree (codes are porcelain statuses):
       M specs/TRACEABILITY_LATEST.md  M specs/codebase-wiki/index.md  M specs/traceability-matrix.json
PASS the wiki page set is exactly the set the SoT generates (no orphan, no gap)
test-trace-strict: FAIL (1 failure(s))
```

Reproduced on `main` at `8f25ac5` after `git stash` confirmed an empty porcelain. The three diffs are
two lines each, and in all three the removed and added line are the provenance stamp and nothing else:

| Artefact | committed | freshly derived |
|---|---|---|
| `specs/TRACEABILITY_LATEST.md:3` | `2026-12-02 16:51:59 UTC` | `2026-12-02 22:56:30 UTC` |
| `specs/codebase-wiki/index.md` | `generated_at: 2026-12-02T16:51:59+00:00` | `...T22:56:30+00:00` |
| `specs/traceability-matrix.json` | `"generated_at": "2026-12-02T16:51:59+00:00"` | `...T22:56:30+00:00` |

## Root cause

The stamp is deliberately *not* wall clock — `trace-stories.py:55-81` derives it from
`git log -1 --format=%cI -- $INPUT_PATHS`, so repeated renders of unchanged inputs are byte-identical
("A wall-clock stamp … made every gate run dirty the tree", the docstring's own words, citing
`BUG-2026-11-30T02-10-00Z`). That fixed the clock and left the gate self-referential:

1. `INPUT_PATHS` (`trace-stories.py:47-52`) is `release-plan.yaml`, `execution-status.yaml`, `specs/epics`,
   `specs/product` — the SoT the artefacts are rendered *from*.
2. The HEAD check (`test-trace-strict.sh:172-179`) requires the committed artefact bytes to equal what the
   engine renders *now*.
3. What the engine renders now is stamped with the date of the last commit that touched the inputs.
4. For any commit that both changes an input and carries the regenerated artefacts — every epic or spec
   land — that commit **is** the last input commit. Its own committer date was unknowable at render time,
   so the artefacts inside it necessarily carry the previous input commit's date.

The demand is therefore unsatisfiable by construction: the artefact can only carry the stamp of a commit
that already happened, and the gate compares it against the commit that carries the artefact. The gate is
satisfiable only by a commit that touches *no* input, which is why it reads green in the narrow window right
after a regeneration-only land and red after any subsequent spec change. Both of today's lands exhibit it:
`main` demands `22:56:30` and carries `16:51:59`; this branch's input commit `8db1e02` demands `00:40:06`
and carries `22:56:30`.

## Second, smaller falsehood in the same message

The failure text asserts "so `land-branch.sh` will refuse this tree". It will not.
`scripts/land-branch.sh` contains no reference to trace or to these artefacts (`grep -nE 'trace|regen|generate'
scripts/land-branch.sh` is empty), and its `run_verify_suite` (`:117-137`) prefers `npm run compliance` — which
`package.json` does not define — and otherwise runs `npm test`. So the gate's stated consequence is invented,
and the drift it warns about is invisible to the only land path this repo uses. A warning that names a
mechanism which does not exist is worse than no warning: it reads as if the exposure were already closed.

## Impact

- Every land that touches the trace SoT leaves `test-trace-strict.sh` red on `main`, which conflicts with
  `AGENTS.md` ("Never proceed on red Preflight or red CI") and with the intent of `BUG-2026-11-30T02-10-00Z`.
- Agents running the gate are handed a dirty tree plus an unsatisfiable instruction, and the cheapest way to
  silence it is a regeneration-only commit — which is churn that *looks* like a fix and re-dirties on the next
  land.
- The real thing the check exists to catch (an artefact whose **content** disagrees with the engine, as in
  `e39b96c`) is still measured by the scratch render; the stamp comparison adds no content signal, only
  provenance noise.

## Proposed fix (not implemented — this record is the finding)

Compare **content modulo the provenance stamp**, and keep idempotence as the clock guard:

- In `test-trace-strict.sh`, replace the `git status --porcelain` HEAD test with a byte comparison of
  `git show HEAD:<artefact>` against the scratch render, both filtered by one function that drops only the
  stamp line (`^"generated_at":`, `^generated_at:`, `^\*\*Generated:\*\*`). Content drift must still fail —
  prove it by self-test, in the style of the existing `fixture — done P0 with 0 links` controls, using two
  temp files: stamp-only difference → fresh, any other line → stale.
- Correct the message: name the gate that actually refuses a tree (`land-branch.sh` runs `npm test`), or drop
  the claim.
- Keep `_generated_at()` as it is. Its derivation is correct and its docstring documents exactly why; the
  defect is in what the checker compares it against, not in the stamp.

## Post-landing confirmation

The gate re-produced itself on the land of the branch that filed it. `1f2e401` touched
`specs/epics`, so it became the last input commit and the engine now demands `01:38:33 UTC` — its
own committer date — while the artefacts inside it carry `00:40:06`, the date of the commit that
rendered them. Same single FAIL, same three `M` artefacts, two lines each.

Between filing this record and fixing it, `main` is kept green by regeneration-only lands: the
artefacts are re-rendered (which stamps them with the last *input* commit, unchanged by an
outputs-only land) and committed. That is the interim measure, not the remedy — it converges for one
commit and re-drifts on the next land that touches the SoT, which is why this record exists.

## Out of scope here

Do not "fix" this by committing the regenerated artefacts on every land. That converges for one commit and
drifts again on the next input-touching land, which is the churn this record exists to prevent.
