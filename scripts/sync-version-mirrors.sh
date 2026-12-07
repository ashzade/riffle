#!/usr/bin/env bash
# story: e38s08
# sync-version-mirrors.sh — bump version mirrors across all config files
# Called by: @semantic-release/exec prepareCmd during release
# Usage: bash scripts/sync-version-mirrors.sh <version>
#
# Runs AFTER the package.json version bump (see .releaserc.json prepareCmd —
# the repo is private, so @semantic-release/npm is not used; prepareCmd bumps
# package.json itself before this script runs).
# Runs BEFORE @semantic-release/git commits everything.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/python-env.sh"

VERSION="${1:?usage: sync-version-mirrors.sh <version>}"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"

echo "sync-version-mirrors.sh: bumping mirrors to $VERSION"

# ── 1. YAML mirror fields ──────────────────────────────────────────────
# NOTE: no bigpowers_version mirror here. That key stamps the installed
# bigpowers package version (scripts/check-spec-version-gap.sh compares it
# against BP_ROOT/package.json); stamping the riffle app version into it would
# put the spec-version-gap gate permanently red.
$PYTHON "$REPO_ROOT/scripts/yaml-tools.py" set \
  "$REPO_ROOT/specs/release-plan.yaml" release.version "$VERSION"

# release.last_tag mirrors the tag semantic-release is about to create (e83s01)
$PYTHON "$REPO_ROOT/scripts/yaml-tools.py" set \
  "$REPO_ROOT/specs/state.yaml" release.last_tag "v$VERSION"

# ── 2. Regenerate derived artifacts (reads already-bumped package.json) ─
# BUG-2026-12-06T18-25-00Z: this repo never vendored scripts/sync-skills.sh, and
# `set -euo pipefail` aborted the whole tag cut on the missing file. Skip with a
# warning when it is absent; the YAML mirrors above are what this script owns.
if [[ -f "$REPO_ROOT/scripts/sync-skills.sh" ]]; then
  bash "$REPO_ROOT/scripts/sync-skills.sh"
else
  echo "sync-version-mirrors.sh: WARNING scripts/sync-skills.sh not present in this repo; skipping derived-artifact regeneration"
fi

echo "sync-version-mirrors.sh: done — all mirrors at $VERSION"
