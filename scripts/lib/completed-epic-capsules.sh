#!/usr/bin/env bash
# story: e04s03 — see specs/bugs/BUG-2026-12-02T00-00-00Z__land-archived-a-backlog-epic-from-a-prose-citation.md
# (the bug's own Story: field says e04s03; this header said e05s01, a story id that did not exist when the
# fix landed. e05s01 is now the accessibility-gate slice, so leaving it here would attribute this helper to
# an unrelated epic.)
#
# Print the epic capsule directories that are genuinely complete, one per line, as paths relative to
# the repo root. scripts/land-branch.sh moves exactly these into specs/epics/archive/.
#
# "Complete" means the capsule's OWN declared stories are all `done` in specs/execution-status.yaml.
# The word "own" is the whole point of this file. The land script used to derive story ids by
# grepping the capsule for `e[0-9]+s[0-9]+`, which matches prose as freely as it matches the
# `stories:` list. A backlog capsule that cited a completed story from another epic therefore looked
# finished and archived itself; the zero-story guard underneath it used the same grep, so the foreign
# citation counted as a story and disabled the guard as well.
#
# Ids are read from the structure, not the text: only `- id:` entries inside the top-level `stories:`
# block, and only ids whose epic prefix equals this capsule's own id. Anything else in the file —
# rationale prose, evidence paths, a citation of e04s01 — is not a story this capsule owns.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SPECS="${BP_SPECS_ROOT:-$REPO_ROOT/specs}"
STATUS_FILE="$SPECS/execution-status.yaml"
EPICS_DIR="$SPECS/epics"

[ -d "$EPICS_DIR" ] || exit 0
[ -f "$STATUS_FILE" ] || exit 0

for capsule in "$EPICS_DIR"/e[0-9]*-*/; do
  [ -d "$capsule" ] || continue
  manifest="$capsule/epic.yaml"
  [ -f "$manifest" ] || continue

  capsule_name="$(basename "$capsule")"
  epic_id="$(printf '%s' "$capsule_name" | grep -oE '^e[0-9]+' || true)"
  [ -n "$epic_id" ] || continue

  # Collect this capsule's own declared story ids from the `stories:` block only. The block ends at
  # the next top-level key (column 0), so nested keys under a story entry stay inside it.
  story_ids="$(
    awk -v epic="$epic_id" '
      /^stories:[[:space:]]*$/ { inside = 1; next }
      inside && /^[^[:space:]#]/ { inside = 0 }
      inside {
        if (match($0, /^[[:space:]]*-[[:space:]]+id:[[:space:]]*[A-Za-z0-9_-]+/)) {
          id = substr($0, RSTART, RLENGTH)
          sub(/^.*id:[[:space:]]*/, "", id)
          # Owned iff the id is <this epic>s<number>. The prefix test is what excludes foreign cites.
          if (id ~ "^" epic "s[0-9]+$") print id
        }
      }
    ' "$manifest" | sort -u
  )"

  # Zero owned stories is NOT completeness. A scoped, unsliced epic is exactly this shape, and it is
  # the shape that got archived by mistake.
  if [ -z "$story_ids" ]; then
    continue
  fi

  all_done=true
  while IFS= read -r story_id; do
    [ -n "$story_id" ] || continue
    # Anchored lookup on a two-space-indented scalar key, so a similarly-named nested key elsewhere
    # in the file cannot satisfy it. head -1 keeps a malformed duplicate from emitting two statuses.
    status="$(grep -E "^[[:space:]]+${story_id}:[[:space:]]*" "$STATUS_FILE" 2>/dev/null | head -1 | awk '{print $2}' || true)"
    if [ "$status" != "done" ]; then
      all_done=false
      break
    fi
  done <<<"$story_ids"

  if [ "$all_done" = true ]; then
    # Relative to the repo root, matching how the land script consumes the list.
    printf 'specs/epics/%s\n' "$capsule_name"
  fi
done
