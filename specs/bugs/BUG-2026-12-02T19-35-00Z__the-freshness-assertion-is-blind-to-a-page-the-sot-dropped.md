# BUG-2026-12-02T19-35-00Z — the new freshness assertion cannot see a wiki page the SoT stopped generating

**Date:** 2026-12-02
**Severity:** medium
**Priority:** P1
**Scope:** `scripts/test-trace-strict.sh`, `scripts/lib/trace-stories.py`, `specs/codebase-wiki/`
**Status:** fixed — the gate now set-compares the owned page directory against a scratch render of the SoT
**Fixed:** 2026-12-02
**Story:** found by the read-only review graph (`agent_team` r2, step `trace-freshness-audit`) while gating
this branch for landing
**Anchors:** `scripts/test-trace-strict.sh`, `scripts/lib/trace-stories.py`

## Symptom

`trace-strict` reports PASS over a wiki that asserts a story the source of truth no longer names. Plant a
page for a story that does not exist, hide it from git the way a commit would, and every byte-level
assertion stays green:

```
$ printf -- '---\ntype: Story\nid: e99s99\n---\n' > specs/codebase-wiki/e99s99.md
$ echo specs/codebase-wiki/e99s99.md >> .git/info/exclude   # stands in for "already committed"
$ git status --porcelain -- specs/codebase-wiki             # empty: git sees nothing
$ bash scripts/test-trace-strict.sh | sed -n '6,9p'
PASS the tree holds exactly what the engine renders today (scratch render == working bytes)
PASS regenerating the matrix twice writes identical bytes (the stamp is content-derived)
PASS the committed artefacts are what the SoT generates (freshness, not just idempotence)
```

Before this branch's fix the fourth assertion did not exist, so the gate certified a stale wiki.

## Root cause

The freshness assertion added in `7676959` asks `git status --porcelain` whether the regenerated artefacts
differ from HEAD. That question is about *bytes that changed*, and an orphan page never changes:
`scripts/lib/trace-stories.py` writes `index.md` plus one page per story in the matrix (§7) and contains no
`unlink`, `rmtree`, or prune pass — its only directory walk is the `epics_dir.rglob("*tasks.yaml")` read at
line 261. So a story removed or renamed in `specs/epics/**/epic.yaml` leaves its old page on disk,
byte-identical, and once that page is committed the tree is clean and the gate prints PASS over the gap.

This is the same PASS-over-drift class as BUG-2026-12-02T16-30-00Z — the branch exists to close gates that
cannot fail, and the gate this branch added had inherited the identical blind spot. A review that only
asked "does it fail on the case it was written for" would have missed it.

## Fix

Render the repo into scratch with the engine itself, then set-compare the generated page names against the
owned directory, in both directions:

```bash
gen_pages=$(cd "$scratch_wiki" && ls *.md | LC_ALL=C sort)
real_pages=$(cd "$REPO_ROOT/$TRACE_OWNED_DIR" && ls *.md | LC_ALL=C sort)
orphans=$(LC_ALL=C comm -13 <(printf '%s\n' "$gen_pages") <(printf '%s\n' "$real_pages") | tr '\n' ' ')
gaps=$(LC_ALL=C comm -23 <(printf '%s\n' "$gen_pages") <(printf '%s\n' "$real_pages") | tr '\n' ' ')
```

The scratch render is also what the byte comparison now uses, which removes a second weakness the same
review flagged: the assertion previously depended on an in-tree regeneration it did not verify, and its
first implementation used an `[[ -nt ]]` mtime test that misfired inside one clock tick. `diff` against
absent or empty scratch output fails loudly instead of passing quietly.

Fixing it in the gate rather than pruning inside `trace-stories.py` keeps the generator read-only with
respect to the archive: `specs/codebase-wiki/` is frozen by convention, and deleting files from a gate is a
wider blast radius than asserting about them.

## Evidence

Green on the real tree (15 stories, 15 pages + `index.md`) and red on the planted orphan — the new
assertion is the *only* one that fires, which is the proof that the blind spot was real:

```
FAIL specs/codebase-wiki holds page(s) the SoT no longer generates — stale-by-absence, invisible to git status: e99s99.md
```

Also re-anchored: the freshness assertion still fails when a line is inserted above a `# story:` tag
(`M specs/codebase-wiki/e05s02.md`, `M specs/traceability-matrix.json`), and passes once the artefacts are
regenerated. Full suite: 566 tests, 0 failures.

## Residual (not fixed here)

Pruning orphan pages automatically would need the generator to own deletions in a frozen archive directory;
the gate now makes that state visible instead of silent. If the archive is ever legitimately renamed, this
assertion is the place that has to be told.
