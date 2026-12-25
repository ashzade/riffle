#!/usr/bin/env bash
# Tier detection for scripts/land-branch.sh — Fast / Standard / Release.
# Fast is presentation-only: *.css, src/**.tsx (minus hooks/stores/db/test
# files), and index.html. Anything else, or an empty diff, is Standard.
# Release is never auto-detected: it requires LAND_TIER=release.
# Sourced by land-branch.sh and by scripts/test-land-tier.sh (which
# extracts the functions the same way test-land-branch-cleanup.sh does).

# land_tier_is_fast_file <path> — 0 when the file alone may ride the Fast tier.
land_tier_is_fast_file() {
  local path="$1" base
  case "$path" in
    server/*|tests/*|scripts/*|specs/*|riffle-pipeline/*) return 1 ;;
  esac
  case "$path" in
    *.test.*|*.spec.*) return 1 ;;
    *.config.*|package.json|package-lock.json|tsconfig*.json|eslint.config.*|vite.config.*|*.yaml|*.yml|*.json) return 1 ;;
  esac
  case "$path" in
    *.css) return 0 ;;
    index.html) return 0 ;;
    src/*.tsx|src/*/*.tsx|src/*/*/*.tsx|src/*/*/*/*.tsx|src/*/*/*/*/*.tsx) ;;
    *) return 1 ;;
  esac
  base="${path##*/}"
  case "/$path" in
    */hooks/*|*/db/*) return 1 ;;
  esac
  case "$base" in
    use*.tsx|*Store*.tsx|*store*.tsx) return 1 ;;
  esac
  return 0
}

# detect_land_tier_from_files <path>... — fast only when every path is
# Fast-eligible and at least one path was given; otherwise standard.
detect_land_tier_from_files() {
  [ "$#" -gt 0 ] || { echo standard; return; }
  local path
  for path in "$@"; do
    land_tier_is_fast_file "$path" || { echo standard; return; }
  done
  echo fast
}

# detect_land_tier <default-branch> <feature-branch> — tier from the diff.
# LAND_TIER=release overrides; any other LAND_TIER value is ignored.
detect_land_tier() {
  if [ "${LAND_TIER:-}" = "release" ]; then
    echo release; return
  fi
  local changed
  changed="$(git diff --name-only --diff-filter=ACMRT "$1..$2" 2>/dev/null || true)"
  [ -n "$changed" ] || { echo standard; return; }
  # shellcheck disable=SC2086
  detect_land_tier_from_files $changed
}
