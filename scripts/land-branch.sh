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

run_verify_suite() {
  echo "==> Running pre-land verification..."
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
  COMMIT_MSG_WITH_TRAILERS="$(
    printf '%s\n\n' "$COMMIT_MSG"
    printf '%s\n' "$BRANCH_TRAILERS" | git interpret-trailers --no-divider
  )"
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
# Move completed epic capsules to archive when all stories are done
echo "==> Checking for completed epic capsules to archive..."
if [ -d specs/epics ] && [ -f specs/execution-status.yaml ]; then
  for capsule in specs/epics/e[0-9]*-*/; do
    [ -d "$capsule" ] || continue
    capsule_name=$(basename "$capsule")
    epic_id=$(echo "$capsule_name" | grep -o '^e[0-9]*' || true)
    [ -n "$epic_id" ] || continue
    # An empty story list would leave the loop below unentered and ALL_DONE true, so a capsule
    # with zero stories would archive itself. Count the stories separately and refuse.
    STORY_COUNT=$(grep -oE 'e[0-9]+s[0-9]+' "$capsule/epic.yaml" 2>/dev/null | sort -u | wc -l | tr -d ' ')
    if [ "${STORY_COUNT:-0}" -lt 1 ]; then
      echo "  Skipping archive for $capsule_name: no story ids found in epic.yaml"
      continue
    fi
    # Check if all stories in this epic are done
    ALL_DONE=true
    if [ -f "$capsule/epic.yaml" ]; then
      # `e[0-9]*s[0-9]*` matches the bare string "es" (both digit classes are optional), and
      # "stories:" is in every capsule. The loop therefore read a status for "es", got "", and
      # skipped archival for every completed epic — the feature never fired. The pattern requires
      # digits on both sides; the lookup is anchored, because a substring grep can return several
      # rows and awk would print several statuses for one story.
      for story_id in $(grep -oE 'e[0-9]+s[0-9]+' "$capsule/epic.yaml" 2>/dev/null | sort -u || true); do
        STATUS=$(grep -E "^[[:space:]]+$story_id:[[:space:]]*" specs/execution-status.yaml 2>/dev/null | head -1 | awk '{print $2}' || echo "todo")
        if [ "$STATUS" != "done" ]; then
          ALL_DONE=false
          break
        fi
      done
    fi
    if [ "$ALL_DONE" = true ]; then
      mkdir -p specs/epics/archive
      echo "  Archiving completed epic: $capsule_name → specs/epics/archive/"
      mv "$capsule" "specs/epics/archive/"
    fi
  done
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
  echo "semantic-release will pick up the push to $DEFAULT_BRANCH when configured."
fi
