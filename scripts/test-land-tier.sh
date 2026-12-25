#!/usr/bin/env bash
# test-land-tier.sh — tier detection for land-branch.sh. Extracts the
# functions from scripts/lib/land-tier.sh (the code the land runs).
# Usage: bash scripts/test-land-tier.sh
set -uo pipefail
LIB="$(cd "$(dirname "$0")" && pwd)/lib/land-tier.sh"
[ -f "$LIB" ] || { echo "SKIP: $LIB missing"; exit 0; }
source "$LIB"

FAILURES=0
pass() { echo "PASS $1"; }
fail() { echo "FAIL $1"; FAILURES=$((FAILURES + 1)); }
expect() { # $1=expected $2=label; rest = paths
  local want="$1" label="$2"; shift 2
  local got
  got="$(detect_land_tier_from_files "$@")"
  [ "$got" = "$want" ] && pass "$label" || fail "$label (want $want, got $got)"
}

expect fast "css only" src/index.css
expect fast "tsx + css" src/components/Card.tsx src/index.css
expect fast "root css + index.html" styles.css index.html
expect standard "server file" server.ts
expect standard "tsx + server" src/components/Card.tsx server.ts
expect standard "hook tsx" src/hooks/useFeed.tsx
expect standard "store tsx" src/store/feedStore.tsx
expect standard "db tsx" src/db/schema.tsx
expect standard "plain ts logic" src/lib/format.ts
expect standard "test file" src/components/Card.test.tsx tests/card.test.ts
expect standard "config" package.json vite.config.ts eslint.config.js tsconfig.json
expect standard "docs/scripts" AGENTS.md scripts/land-branch.sh specs/state.yaml
expect standard "empty diff"
expect standard "single ineligible among fast" src/index.css server/index.ts

# detect_land_tier honours LAND_TIER=release and diffs a real repo.
WS="$(mktemp -d)"
(
  cd "$WS" || exit 1
  git init -q -b main; git config user.email t@example.com; git config user.name T; git config commit.gpgsign false
  mkdir -p src/components; echo x > src/index.css; echo x > src/components/Card.tsx; git add -A; git commit -qm seed
  git checkout -qb feat; echo y >> src/index.css; git commit -qam "style: tweak"
  [ "$(detect_land_tier main feat)" = fast ] || exit 11
  LAND_TIER=release detect_land_tier main feat >/dev/null || exit 12
  [ "$(LAND_TIER=release detect_land_tier main feat)" = release ] || exit 13
  git checkout -q main; git checkout -qb feat2; echo z > server.ts; git add -A; git commit -qm "feat: server"
  [ "$(detect_land_tier main feat2)" = standard ] || exit 14
  exit 0
) || fail "detect_land_tier against a real diff (rc=$?)"
rm -rf "$WS"

if [ "$FAILURES" -ne 0 ]; then echo "FAIL land tier — $FAILURES assertion(s)"; exit 1; fi
echo "PASS land tier"
