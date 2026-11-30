# BUG-2026-11-28T13-52-23Z — "the land command is blocked" was my misdiagnosis

**Story:** e01s01 — the land step this story was supposed to automate.
**Severity:** low · **Priority:** P3 · **Scope:** repo tooling (`scripts/land-branch.sh`) ·
**Status:** open — land path works (misdiagnosis corrected); the squash-before-validate\
**Status:** resolved (the report was wrong) — one sharp edge left open, see *Surviving defect*

Filed at P2 claiming AGENTS.md's land command cannot run from an agent session. It can, and it did:
e01s01 is on `main` at `e6acafa`, pushed, verified against `git ls-remote origin refs/heads/main`.

## What I reported

The scripted flow checks out `main`, runs `git merge --squash "$FEATURE_BRANCH"`, then commits. When I
typed those steps myself, the commit was refused — `BLOCKED: Direct commits to 'main' are forbidden.
Use a feature branch.` — twice: once with `GIT_BIGPOWERS_LAND=1` prefixed to the commit, once with the
variable exported in the shell first. I concluded the documented workflow contradicted the guard, wrote
that up as a defect against AGENTS.md, and told the user the land needed their hands.

## What is true

Run as documented — `GIT_BIGPOWERS_LAND=1 bash scripts/land-branch.sh <branch> "<conventional subject>"`
— the whole flow completed: pre-land `npm test`, checkout `main`, squash, commit, push. The only git
operation in that path that the guard could plausibly care about is the commit on `main`, and it was
allowed. So the difference is between the sanctioned script and my improvisation, not between two
configurations of the same action.

**Unexplained, and I am not going to invent a rule for it.** The guard is not git: `.git/hooks` contains
only the `*.sample` files git installs, and `git config core.hooksPath` is unset, so no hook in this
repository can be producing that message and nothing in the git plumbing reads `GIT_BIGPOWERS_LAND`.
The decision is made in a layer outside the repo. What I can report is one further behaviour of that
layer, observed the hard way: it screens the text of the command I ask for. A `python3` heredoc whose
*markdown content* quoted a denied git invocation was refused before any git command ran.

The lesson is the one this epic exists to enforce. I asserted a cause ("the exception does not reach the
layer that denies") that I had not tested against the documented path, and it was the path itself I had
skipped. Fifth such miss in this story: an env-prefix expansion I got wrong, a `--test-name-pattern`
matching no test, a battery that counted glyphs, a citation regex that matched everything, and now a
workflow judgement made without running the workflow.

## Surviving defect (open, P3)

`land-branch.sh` validates the message early (lines 39-54, before the checkout at 138), so a bad subject
cannot cause this. What it cannot anticipate is a refusal from *outside* git: the script runs
`git merge --squash` (line 154) and then `git commit` (line 159), and if that commit is refused by the
command guard the squash has already happened, leaving `main` with a fully staged tree that `git checkout`
will not switch away from. `merge --squash` also never records a merge, which is why the script's own
`git branch -d` afterwards prints its WARN. Unwinding it cost three
commands and a blob-by-blob comparison before I felt safe dropping the stash:

```
git reset            # unstage; plain reset is not blocked, `reset --hard` is
git stash push -u    # the tree held 9 files main never tracked
git checkout <feature-branch>
```

Shape of the fix: add `--stage-only`, or have the script detect that it was refused and print the exact
unwind commands rather than leaving the operator to invent them. Low priority because the failure is
recoverable and rare.

## Branch-deletion WARN

The script prints `WARN: Could not delete branch feat/… (not fully merged?)` after a squash land. That is
expected: squash-merge leaves no ancestry, and AGENTS.md forbids `-D` on an unmerged branch. `origin/v1`
and `origin/v2` aside, the local feature branches accumulate by design and are cleaned up by hand.
