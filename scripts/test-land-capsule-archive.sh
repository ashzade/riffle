#!/usr/bin/env bash
# story: e04s03 — the capsule archiver this story's closeout depends on
# test-land-capsule-archive.sh — the land-time capsule archiver must actually archive
#
# Covers the archival block in scripts/land-branch.sh. It scanned a capsule with
# `grep -o 'e[0-9]*s[0-9]*'`, in which both digit classes are optional, so the pattern matched
# the bare string "es" — present in `stories:` and `existing_state:` in every capsule. The loop
# then looked up the status of story "es", got the empty string, set ALL_DONE=false, and skipped
# archival. No completed epic had ever been archived by the land, and nothing failed: the block
# printed nothing and the land reported success.
#
# The string "es" is the decoy the loose pattern produces. It is deliberately ABSENT from the
# status file: an implementation that repeats the pattern reads an empty status for "es", sets
# ALL_DONE=false, and fails assertion 1. A fixture that added an `es: done` row would make the
# broken pattern look correct, which is how the bug survived its first harness draft.
#
# Usage: bash scripts/test-land-capsule-archive.sh

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/python-env.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/skill-common.sh"
resolve_repo_root

RED='\033[0;31m'
GREEN='\033[0;32m'
NC='\033[0m'

LAND="$REPO_ROOT/scripts/land-branch.sh"
FAILURES=0
pass() { echo -e "${GREEN}PASS${NC} $1"; }
fail() { echo -e "${RED}FAIL${NC} $1"; FAILURES=$((FAILURES + 1)); }

# The block locates its helper as `$(dirname BASH_SOURCE)/lib/…`, so it must live in a directory
# shaped like scripts/. Extracting it to a bare `mktemp` file pointed the helper at $TMPDIR/lib,
# the lookup failed, `COMPLETED_CAPSULES` came back empty, and the assertion "e07 was NOT archived"
# fired for the wrong reason — the harness could not run the code under test rather than the code
# under test being wrong. Give it the sibling lib/ it expects.
BLOCK_DIR="$(mktemp -d)"
mkdir -p "$BLOCK_DIR/lib"
cp "$REPO_ROOT/scripts/lib/completed-epic-capsules.sh" "$BLOCK_DIR/lib/"
BLOCK="$BLOCK_DIR/land-block.sh"
# Extract only the archival block, so the harness cannot trigger a merge, a push, or a
# branch deletion. Anchored on the block's own comment and its closing `fi` at column 0.
awk '/^# Epic capsule archival/{on=1} on{print} /^fi$/{if(on)exit}' "$LAND" > "$BLOCK"
if ! grep -q "epics/archive" "$BLOCK"; then
  echo -e "${RED}FAIL${NC} could not extract the archival block from $LAND — the harness would assert nothing"
  exit 1
fi

WS="$(mktemp -d)"
mkdir -p "$WS/specs/epics/e07-complete" "$WS/specs/epics/e08-open" "$WS/specs/epics/e09-no-stories"
cat > "$WS/specs/epics/e07-complete/epic.yaml" <<'YAML'
id: e07
title: Closed epic
status: done
stories:
  - id: e07s01
    title: first
    status: done
  - id: e07s02
    title: second
    status: done
existing_state: nothing to see
YAML
cat > "$WS/specs/epics/e08-open/epic.yaml" <<'YAML'
id: e08
title: Open epic
status: in_progress
stories:
  - id: e08s01
    title: shipped
    status: done
  - id: e08s02
    title: still open
    status: backlog
YAML
cat > "$WS/specs/epics/e09-no-stories/epic.yaml" <<'YAML'
id: e09
title: Epic with an empty story list
status: done
stories: []
YAML
cat > "$WS/specs/execution-status.yaml" <<'YAML'
development_status:
  e07: done
  e07s01: done
  e07s02: done
  e08: in_progress
  e08s01: done
  e08s02: backlog
  e09: done
epics:
  e07:
    status: done
stories:
  e07s01:
    status: done
  e07s02:
    status: done
YAML

# The helper defaults SPECS to its own repo root; without this it would judge the real project's
# capsules instead of the fixture built above.
( cd "$WS" && BP_SPECS_ROOT="$WS/specs" bash "$BLOCK" ) >/dev/null

if [ -d "$WS/specs/epics/archive/e07-complete" ]; then
  pass "an epic whose stories are all done is archived"
else
  fail "e07 was NOT archived — the loose story-id pattern is back"
fi
if [ -d "$WS/specs/epics/e08-open" ] && [ ! -d "$WS/specs/epics/archive/e08-open" ]; then
  pass "an epic with an open story stays in place"
else
  fail "e08 was archived while e08s02 is still backlog"
fi
if [ -d "$WS/specs/epics/e09-no-stories" ]; then
  pass "an epic with no stories is not archived on an empty loop"
else
  fail "e09 (zero stories) was archived — vacuous ALL_DONE"
fi

# The defect this harness is named for, in the shape that actually triggered it. A scoped, UNSLICED
# epic — `stories: []`, so the zero-story guard is the only thing protecting it — whose prose cites a
# story another epic finished. The old block collected story ids by grepping the whole capsule for
# `e<digits>s<digits>`, so that foreign citation (a) counted as a declared story, disabling the
# zero-story guard, and (b) resolved to `done`, satisfying ALL_DONE. Both halves of the protection
# failed at once, and the backlog capsule archived itself.
#
# This fixture must sit alongside e09 (no stories, no citation): e09 alone proves the guard exists,
# e11 alone proves the guard survives a citation. Dropping either leaves the harness able to go green
# with the defect restored — which is how this file first shipped, asserting a bug it could not see.
# See specs/bugs/BUG-2026-12-02T00-00-00Z__land-archived-a-backlog-epic-from-a-prose-citation.md
mkdir -p "$WS/specs/epics/e11-prose-cited"
cat > "$WS/specs/epics/e11-prose-cited/epic.yaml" <<'YAML'
id: e11
title: Scoped epic with no stories of its own
status: backlog
stories: []
why: >-
  Follows the pattern e07s01 established, and e07s01 is done.
YAML
{
  printf '  e11: backlog\n'
  printf 'stories:\n  e11:\n    status: backlog\n'
} >> "$WS/specs/execution-status.yaml"
( cd "$WS" && BP_SPECS_ROOT="$WS/specs" bash "$BLOCK" ) >/dev/null
if [ -d "$WS/specs/epics/archive/e11-prose-cited" ]; then
  fail "e11 archived itself on a prose citation of another epic's story — the loose story-id grep is back"
else
  pass "an unsliced epic is not archived just because its prose cites a finished foreign story"
fi

echo
if [ "$FAILURES" -ne 0 ]; then
  echo -e "${RED}FAIL${NC} capsule archival — $FAILURES assertion(s)"
  exit 1
fi
echo -e "${GREEN}PASS${NC} capsule archival"
