#!/usr/bin/env bash
# story: e04s04 — the epic closeout that required these gates to be able to fail
# land-branch.sh — Solo-local integrate: squash-merge feature branch onto main and push.
# Requires GIT_BIGPOWERS_LAND=1 for hook exceptions on commit/push to protected branches.
# Usage: bash scripts/land-branch.sh <feature-branch> "<conventional commit message>"
# Run from the primary repository root (not a linked worktree).
set -euo pipefail

# shellcheck source=lib/land-branch-push.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/land-branch-push.sh"

CONVENTIONAL_REGEX='^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\(.+\))?!?: .+'

usage_land() {
  echo "Usage: $0 <feature-branch> \"<conventional commit message>\" [--skip-verify]" >&2
  echo "  Run from primary repo root after release-branch gates (solo-local mode)." >&2
  exit 1
}

land_branch_deny() {
  echo "ERROR: $1" >&2
  exit 1
}

SKIP_VERIFY=false
ARGS=()
for arg in "$@"; do
  if [ "$arg" = "--skip-verify" ]; then
    SKIP_VERIFY=true
  else
    ARGS+=("$arg")
  fi
done

FEATURE_BRANCH="${ARGS[0]:-}"
COMMIT_MSG="${ARGS[1]:-}"

[ -n "$FEATURE_BRANCH" ] && [ -n "$COMMIT_MSG" ] || usage_land

# Both checks below judge the subject line, not the whole message. The length
# test used to read ${#COMMIT_MSG}, so any Conventional Commit carrying a body
# was rejected no matter how short its subject — the error text said "subject
# line" while the check measured the entire string.
COMMIT_SUBJECT="${COMMIT_MSG%%$'\n'*}"

if [[ ! "$COMMIT_SUBJECT" =~ $CONVENTIONAL_REGEX ]]; then
  land_branch_deny "Commit message must follow Conventional Commits: <type>(<scope>): <subject>"
fi

if [ ${#COMMIT_SUBJECT} -gt 72 ]; then
  land_branch_deny "Commit subject line must be 72 characters or less (got ${#COMMIT_SUBJECT})"
fi

# Block AI agent attribution (P1 — CONVENTIONS.md § Git Attribution)
if echo "$COMMIT_MSG" | grep -qiE '^co[- ]authored[- ]by:' || echo "$COMMIT_MSG" | grep -qiE '\nco[- ]authored[- ]by:'; then
  land_branch_deny "Commit must not include Co-authored-by: footer. All commits must appear as if authored solely by the human user."
fi

# Primary worktree only (.git is a directory, not a gitdir pointer file)
if [ -f .git ]; then
  land_branch_deny "Run from the primary repository root, not a linked worktree (cd to main repo first)"
fi

detect_default_branch() {
  local remote_head
  remote_head=$(git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null | sed 's@^refs/remotes/origin/@@' || true)
  if [ -n "$remote_head" ]; then
    echo "$remote_head"
    return
  fi
  if git show-ref --verify --quiet refs/heads/main; then
    echo "main"
  elif git show-ref --verify --quiet refs/heads/master; then
    echo "master"
  else
    land_branch_deny "Could not detect default branch (main/master)"
  fi
}

DEFAULT_BRANCH=$(detect_default_branch)
REPO_ROOT=$(pwd)

echo "==> Land branch: $FEATURE_BRANCH -> $DEFAULT_BRANCH"
echo "    Repo root: $REPO_ROOT"

if ! git show-ref --verify --quiet "refs/heads/$FEATURE_BRANCH"; then
  land_branch_deny "Feature branch '$FEATURE_BRANCH' does not exist"
fi

# A squash land reads this file from the working tree, and at that moment the working tree still
# holds the default branch. So any change to this script on the branch being landed is NOT the code
# that runs — it only takes effect on the following land. Observed: the trailer-carrying fix landed
# main's old prose-grep behaviour because it was invoked as `bash scripts/land-branch.sh` from main.
SELF_PATH="$(git rev-parse --show-toplevel)/scripts/land-branch.sh"
SELF_ON_DISK="$(git hash-object "$SELF_PATH" 2>/dev/null || true)"
SELF_ON_DEFAULT="$(git rev-parse --verify -q "$DEFAULT_BRANCH:scripts/land-branch.sh" || true)"
if [ -n "$SELF_ON_DISK" ] && [ -n "$SELF_ON_DEFAULT" ] && [ "$SELF_ON_DISK" != "$SELF_ON_DEFAULT" ]; then
  echo "WARNING: scripts/land-branch.sh on disk differs from $DEFAULT_BRANCH, so this land runs"
  echo "         pre-land code. If the branch changes this script, land again (or land with"
  echo "         \"bash <(git show \$FEATURE_BRANCH:scripts/land-branch.sh)\") to see the new behaviour."
fi

# Scan all commits in feature branch for Co-authored-by: footers.
# Capture first: `git log | grep -q` under pipefail fails at random when grep
# exits before git finishes writing (SIGPIPE) — BUG-2026-11-02-pipefail-pipe-race.
FEATURE_BODIES="$(git log "$DEFAULT_BRANCH..$FEATURE_BRANCH" --format="%B" 2>/dev/null || true)"
if grep -qiE '^co[- ]authored[- ]by:' <<<"$FEATURE_BODIES"; then
  land_branch_deny "Feature branch '$FEATURE_BRANCH' contains Co-authored-by: footer(s). Amend commits to remove all AI agent attribution before landing."
fi

for protected in main master; do
  if [ "$FEATURE_BRANCH" = "$protected" ]; then
    land_branch_deny "Cannot land protected branch '$FEATURE_BRANCH'"
  fi
done

# shellcheck source=lib/land-tier.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/land-tier.sh"

run_verify_suite() {
  # Tiered gates: LAND_TIER=release forces Release; otherwise auto-detect
  # Fast/Standard from the branch diff vs the default branch (see
  # scripts/lib/land-tier.sh). Fast skips the full `npm test`; Standard
  # keeps the historical behaviour below; Release adds a11y, deploy
  # check, and build on top of Standard. Runs on the pre-checkout tree,
  # as before — a branch editing this script is still verified by the
  # default branch's copy (see the SELF_ON_DISK warning above).
  local tier
  tier=$(detect_land_tier "$DEFAULT_BRANCH" "$FEATURE_BRANCH")
  echo "==> Running pre-land verification (tier: $tier)..."
  case "$tier" in
    fast)
      if [ -f package.json ] && jq -e '.scripts.typecheck' package.json >/dev/null 2>&1; then
        npm run typecheck
      fi
      local changed_file
      changed_file=$(git diff --name-only --diff-filter=ACMRT "$DEFAULT_BRANCH..$FEATURE_BRANCH" 2>/dev/null | grep -E '\.(ts|tsx|js|jsx|mjs|cjs)$' || true)
      if [ -n "$changed_file" ]; then
        # Pre-checkout tree: only files present here can be linted; new
        # files are linted by the branch's own pre-land gates.
        local lintable=""
        while IFS= read -r f; do [ -f "$f" ] && lintable="$lintable $f"; done <<<"$changed_file"
        if [ -n "$lintable" ]; then
          # shellcheck disable=SC2086
          npx eslint $lintable
        fi
      fi
      return
      ;;
    release)
      npm run check:standard
      npm run check
      npm run build
      return
      ;;
  esac
  if [ -f package.json ] && command -v jq >/dev/null 2>&1; then
    if jq -e '.scripts.compliance' package.json >/dev/null 2>&1; then
      npm run compliance
      return
    fi
    if jq -e '.scripts.test' package.json >/dev/null 2>&1; then
      local test_script
      test_script=$(jq -r '.scripts.test' package.json)
      if [ "$test_script" = "echo \"Error: no test specified\" && exit 1" ]; then
        :
      elif [ "$test_script" = "false" ]; then
        :
      else
        npm test
        return
      fi
    fi
    if jq -e '.scripts.lint' package.json >/dev/null 2>&1; then
      npm run lint
    fi
  fi
  if [ -f scripts/sync-skills.sh ]; then
    bash scripts/sync-skills.sh
  fi
}

if [ "$SKIP_VERIFY" = false ]; then
  run_verify_suite
else
  echo "==> Skipping verification (--skip-verify)"
fi

echo "==> Updating $DEFAULT_BRANCH"
git checkout "$DEFAULT_BRANCH"
if ! git diff-index --quiet HEAD -- 2>/dev/null; then
  land_branch_deny "Working tree on $DEFAULT_BRANCH is not clean. Stash or commit first."
fi

if git remote get-url origin >/dev/null 2>&1; then
  git pull --ff-only origin "$DEFAULT_BRANCH" || land_branch_deny "git pull --ff-only failed; resolve before landing"
fi

if ! git merge-base --is-ancestor "$DEFAULT_BRANCH" "$FEATURE_BRANCH" 2>/dev/null; then
  land_branch_deny "Feature branch '$FEATURE_BRANCH' is not based on current $DEFAULT_BRANCH (rebase or recreate branch)"
fi

export GIT_BIGPOWERS_LAND=1

echo "==> Squash merge $FEATURE_BRANCH"
git merge --squash "$FEATURE_BRANCH"
if git diff-index --quiet HEAD -- 2>/dev/null; then
  land_branch_deny "Squash merge produced no changes (already merged?)"
fi

# `git merge --squash` commits a message the caller typed, and drops every commit body and trailer
# from the branch. scripts/record-cycle-time.sh attributes effort by the `Story: <id>` trailer, so
# after a squash land the whole branch is unattributable: `append` finds no commits, and the ledger
# keeps whatever the branch wrote by hand. Carry the branch's trailers into the land commit.
# Keys the land carries. `Story:` is the one scripts/record-cycle-time.sh attributes effort with; the
# rest are provenance this repo's conventions put in commit bodies.
TRAILER_KEYS=(Story Bug Ref Depends-On Cycle-Minutes)
BRANCH_TRAILERS=""
for land_commit in $(git log --format=%H "$DEFAULT_BRANCH..$FEATURE_BRANCH"); do
  # Parse each commit message separately: `git log --format=%B` concatenates bodies, so a single
  # --parse pass reads the whole range as one message and keeps only the newest commit's trailer
  # block. `--parse --only-trailers` returns that block alone, which is why prose shaped like
  # `Scope: something` stays out of the land commit.
  msg="$(git show -s --format=%B "$land_commit")"
  block="$(printf '%s\n' "$msg" | git interpret-trailers --parse --only-trailers 2>/dev/null || true)"
  [ -n "$block" ] || continue
  filtered=""
  for key in "${TRAILER_KEYS[@]}"; do
    hit="$(printf '%s\n' "$block" | grep "^$key:" || true)"
    # The newline has to be explicit: command substitution strips the one grep left at the end, so
    # without it a commit carrying two whitelisted keys glues them into one unparseable line.
    [ -n "$hit" ] && filtered="${filtered}${hit}"$'\n'
  done
  BRANCH_TRAILERS="${BRANCH_TRAILERS}${filtered}"$'\n'
done
# Two commits on the same story each carry their own `Story:` trailer; a squash land that repeats it
# says nothing the second time, and the ledger reads one value.
BRANCH_TRAILERS="$(printf '%s\n' "$BRANCH_TRAILERS" | awk 'NF && !seen[$0]++')"
if [ -n "$BRANCH_TRAILERS" ]; then
  # Merge into the caller's message, do not append below it. `git interpret-trailers` treats the final
  # paragraph as THE trailer block, so pasting a second block after a blank line demotes everything the
  # caller wrote to prose: a land of e05s01/e05s02 whose message said so was recorded as Story: e04s03,
  # the branch's, and record-cycle-time.sh attributed the effort to the wrong story. Feeding the message
  # as input makes git place the additions in the existing block. Lines the caller already declared
  # verbatim are skipped, because interpret-trailers happily repeats an identical pair.
  caller_trailers="$(printf '%s\n' "$COMMIT_MSG" | git interpret-trailers --parse --only-trailers 2>/dev/null || true)"
  trailer_args=()
  while IFS= read -r carried; do
    [ -n "$carried" ] || continue
    if printf '%s\n' "$caller_trailers" | grep -qxF "$carried"; then
      continue
    fi
    trailer_args+=(--trailer "$carried")
  done <<< "$BRANCH_TRAILERS"
  if [ "${#trailer_args[@]}" -gt 0 ]; then
    COMMIT_MSG_WITH_TRAILERS="$(printf '%s\n' "$COMMIT_MSG" \
      | git interpret-trailers --no-divider --where=end "${trailer_args[@]}")"
  else
    COMMIT_MSG_WITH_TRAILERS="$COMMIT_MSG"
  fi
else
  COMMIT_MSG_WITH_TRAILERS="$COMMIT_MSG"
fi

git commit -m "$COMMIT_MSG_WITH_TRAILERS"
LAND_SHA=$(git rev-parse --short HEAD)
echo "==> Land commit: $LAND_SHA"

if git remote get-url origin >/dev/null 2>&1; then
  echo "==> Pushing $DEFAULT_BRANCH to origin"
  if ! land_push_default_branch "$DEFAULT_BRANCH" "$LAND_SHA" "$FEATURE_BRANCH" "$COMMIT_MSG"; then
    land_branch_deny "git push origin $DEFAULT_BRANCH failed"
  fi
fi

# Epic capsule archival (evolved bigpowers v4.0.0+)
# Move completed epic capsules to archive. The decision lives in scripts/lib/
# completed-epic-capsules.sh so it can be tested. Inlining it here is what let a `status: backlog`
# capsule archive itself: the block grepped the whole capsule for `e<digits>s<digits>`, which matches
# prose as easily as it matches the `stories:` list, so an epic that merely cited a completed story
# from another epic read as finished. Its zero-story guard used the same grep, so that foreign
# citation counted as a story and disabled the guard as well. See
# specs/bugs/BUG-2026-12-02T00-00-00Z__land-archived-a-backlog-epic-from-a-prose-citation.md and
# tests/landBranchCapsuleArchive.test.ts.
echo "==> Checking for completed epic capsules to archive..."
if [ -d specs/epics ] && [ -f specs/execution-status.yaml ]; then
  # Resolved from this script, not $REPO_ROOT: $REPO_ROOT is the caller's cwd, so a land invoked
  # from a subdirectory would fail to find the helper. The helper resolves its own repo root the
  # same way and still honours BP_SPECS_ROOT for the test harness.
  _bp_here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  COMPLETED_CAPSULES="$(bash "$_bp_here/lib/completed-epic-capsules.sh" 2>/dev/null || true)"
  if [ -n "$COMPLETED_CAPSULES" ]; then
    mkdir -p specs/epics/archive
    while IFS= read -r capsule; do
      [ -n "$capsule" ] || continue
      [ -d "$capsule" ] || continue
      echo "  Archiving completed epic: $(basename "$capsule") -> specs/epics/archive/"
      mv "$capsule" "specs/epics/archive/"
    done <<<"$COMPLETED_CAPSULES"
  else
    echo "  nothing to archive: no capsule has all of its own declared stories done"
  fi
fi

# Worktree cleanup
WORKTREE_PATH="../$FEATURE_BRANCH"
WORKTREES="$(git worktree list --porcelain 2>/dev/null || true)"
if grep -q "^worktree $WORKTREE_PATH$" <<<"$WORKTREES"; then
  echo "==> Removing worktree $WORKTREE_PATH"
  git worktree remove "$WORKTREE_PATH" 2>/dev/null || git worktree remove -f "$WORKTREE_PATH"
fi
git worktree prune 2>/dev/null || true

# squash_land_left_nothing_to_apply <branch> <default> — true only when <default> already carries the
# full content of <branch>. `git cherry` marks patch-applied commits '-' and unapplied ones '+'; its
# exit status is 0 either way, so the verdict counts '+' lines rather than trusting the status. A
# squash land writes a commit with a different patch-id and no shared ancestry, so git can never call
# the branch merged — this check is what authorises the force delete below, and it fails closed.
squash_land_left_nothing_to_apply() {
  local branch="$1" default="$2" pending base paths p branch_blob default_blob
  git show-ref --verify --quiet "refs/heads/$branch" || return 1
  pending="$(git cherry "$default" "$branch" 2>/dev/null | grep -c '^+' || true)"
  [ "$pending" = "0" ] || return 1
  base="$(git merge-base "$default" "$branch" 2>/dev/null)" || return 1
  paths="$(git diff --name-only "$base" "$branch" 2>/dev/null)"
  [ -n "$paths" ] || return 0
  for p in $paths; do
    branch_blob="$(git rev-parse -q --verify "$branch:$p" 2>/dev/null || echo absent)"
    default_blob="$(git rev-parse -q --verify "$default:$p" 2>/dev/null || echo absent)"
    [ "$branch_blob" = "$default_blob" ] || return 1
  done
  return 0
}

if git show-ref --verify --quiet "refs/heads/$FEATURE_BRANCH"; then
  if git branch -d "$FEATURE_BRANCH" 2>/dev/null; then
    :
  elif squash_land_left_nothing_to_apply "$FEATURE_BRANCH" "$DEFAULT_BRANCH"; then
    git branch -D "$FEATURE_BRANCH" >/dev/null
    echo "==> Deleted $FEATURE_BRANCH (squash-landed: no commit left that main lacks)"
  else
    echo "WARN: Could not delete branch $FEATURE_BRANCH (not fully merged? use -D manually if intended)"
  fi
fi

git checkout "$DEFAULT_BRANCH"

echo ""
if [ "${LAND_PR_FALLBACK:-0}" = "1" ]; then
  echo "Land complete (protected-branch fallback — PR opened)."
  echo "  Branch:   $FEATURE_BRANCH (local cleanup below)"
  echo "  Recovery: $(land_recovery_branch_name "$FEATURE_BRANCH") @ $LAND_SHA"
  echo "  Message:  $COMMIT_MSG"
  echo "  Note:     local $DEFAULT_BRANCH reset to origin; merge via PR"
else
  echo "Land complete."
  echo "  Branch:   $FEATURE_BRANCH (removed)"
  echo "  Commit:   $LAND_SHA on $DEFAULT_BRANCH"
  echo "  Message:  $COMMIT_MSG"
  echo "  cwd:      $(pwd)"
  echo "  current:  $(git branch --show-current)"
  echo ""
  echo "semantic-release runs on the push to $DEFAULT_BRANCH (see the release job in .github/workflows/ci.yml)."
fi
