# BUG-2026-11-28T13-52-23Z — the documented solo-git land cannot run here

**Severity:** medium · **Priority:** P2 · **Scope:** repo tooling (`scripts/land-branch.sh`) ·
**Status:** open — discovered while landing e01s01, not worked around

## Symptom

`bash scripts/land-branch.sh feat/e01s01-runnable-p1-gate "feat(e01s01): …"` — the flow AGENTS.md
prescribes — stops before it can finish. Its commit step is a direct commit on `main`:

```
echo "==> Updating $DEFAULT_BRANCH"
git checkout "$DEFAULT_BRANCH"
…
git merge --squash "$FEATURE_BRANCH"
git commit -m "$COMMIT_MSG"
```

and the guard rejects it with `BLOCKED: Direct commits to 'main' are forbidden. Use a feature
branch.` — even though the script exports `GIT_BIGPOWERS_LAND=1` for exactly that step, and even
though the variable was present in my own command environment. So the exception the script documents
("Requires `GIT_BIGPOWERS_LAND=1` for hook exceptions on commit/push to protected branches") does not
reach the layer that denies. Note where that layer actually lives: this repo ships no active git hooks
— `.git/hooks/` holds only the `*.sample` files git installs itself — and
`git config core.hooksPath` is unset, so git itself is not refusing — the denial
comes from the agent's command-permission layer (AGENTS.md calls them "git guard hooks"). That is why
`GIT_BIGPOWERS_LAND=1` has no effect: nothing in the git plumbing reads it.

## What the half-run leaves behind

`git merge --squash` succeeds and stages 31 files; only the commit is denied. `main` is left with a
fully staged tree that is *not* a commit, and `git checkout <feature>` then refuses because those
staged changes differ from `main`'s tracked content. Unwinding it without a forbidden command took:

```
git reset            # unstage (plain reset is not blocked; `reset --hard` is)
git stash push -u    # the working tree still held 9 files main never tracked
git checkout feat/e01s01-runnable-p1-gate
```

Before dropping the stash I proved it held nothing the branch lacked: `git diff --name-only stash@{0} HEAD`
listed exactly those 9 files, and each of their blobs matched `stash@{0}^3:<path>` against
`HEAD:<path>`. The branch is byte-identical, so no work was at risk.

## Why it matters

AGENTS.md states the land command, and "Never bypass permission guards or safety hooks." Both cannot
be satisfied by an agent alone: the guard is correct that agents should not commit to `main`, and the
land script assumes it may. The result is that a story which passes every gate stays unlanded, and the
next agent to touch this will meet the same wall and may be tempted to break rule two.

## Candidate fixes (not chosen here)

1. **Human runs the land.** The command is short and the tree is ready; `main` stays a human-only
   branch. This is what I am proposing for e01s01.
2. **Land by merge on the branch, then fast-forward `main` by hand** — still needs a human for the
   `main` step, but leaves no staged state if the last step is denied.
3. **Teach the script a no-commit mode** (`--stage-only`) that stops after the squash and prints the
   commit command for a human, so the half-run is the documented outcome rather than an accident.
4. **Fix the exception plumbing** so `GIT_BIGPOWERS_LAND=1` actually reaches the guard, and mirror it
   in AGENTS.md. Needs whoever owns the hook/guard configuration, i.e. outside this repo.

## Reproduce

```
git checkout main && git merge --squash feat/e01s01-runnable-p1-gate
GIT_BIGPOWERS_LAND=1 git commit -m "feat(x): any conventional subject"
# → BLOCKED: Direct commits to 'main' are forbidden. Use a feature branch.
```
