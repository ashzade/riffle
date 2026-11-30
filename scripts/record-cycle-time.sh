#!/usr/bin/env bash
# story: e04s03 — this story's own verify directive calls it
#
# record-cycle-time.sh — deterministic, git-derived delivery metrics.
#
# Replaces the agent's hand-written story_start/story_end timestamps and
# hand-arithmetic (which produced fabricated / wall-clock-inflated rows in
# specs/metrics/cycle-times.yaml). Two metrics, honestly separated:
#
#   effort_hours     ADDITIVE. Idle-stripped estimated effort. Computed as a
#                    GLOBAL PARTITION of the commit stream so that
#                    Σ(per-story effort) == whole-repo effort, exactly.
#                    Overnight / weekend / UAT gaps are dropped by construction.
#
#   lead_time_minutes  NON-ADDITIVE. Calendar latency, first-commit → merge.
#                      Aggregate by median/p75 over many stories. NEVER sum.
#
# Effort model (git-hours): commits sorted by author-date; gap < IDLE (120 min)
# credits elapsed time to the later commit's story; gap >= IDLE starts a new
# session with a flat PAD (120 min). Global partition keeps Σ effort additive.
#
# Story attribution: a `Story: <id>` trailer in the commit message. Commits
# with no trailer land in the `unattributed` bucket (surfaced, never dropped).
# Merge commits are excluded (--no-merges); duplicate SHAs cannot occur in a
# single range.
#
# Usage:
#   scripts/record-cycle-time.sh report [--range <git-range>] [--story-key <key>]
#   scripts/record-cycle-time.sh append --story <id> --bcps <n> \
#         [--bcp-plus <n>] [--range <git-range>] [--merged-at <epoch>] [--file <path>] [--story-key <key>]
#         [--exec-file <path>] [--telemetry <path>]
#         append writes the companion execution-status.yaml to --exec-file, or next to --file (for a
#         ledger under …/specs/metrics/ that is specs/execution-status.yaml; otherwise the ledger's own
#         directory). It never resolves the companion from this script's repo, so a harness pointing
#         --file at a throwaway path cannot rewrite the tracked execution-status.yaml.
#
# `report`  prints the per-story partition + an additivity self-check.
# `append`  recomputes the partition and appends one row for <id> to the ledger.
#
set -euo pipefail

IDLE_SECONDS=$(( 120 * 60 ))
PAD_SECONDS=$(( 120 * 60 ))
STORY_KEY="Story"
# git-hours engine — partition + whole_range_hours (additivity oracle)
true && source "$(dirname "${BASH_SOURCE[0]}")/lib/git-hours.sh"
true && source "$(dirname "${BASH_SOURCE[0]}")/lib/record-cycle-time-lib.sh"
true && source "$(dirname "${BASH_SOURCE[0]}")/lib/python-env.sh"

die() { record_cycle_die "$@"; }
usage_cycle() { record_cycle_usage; }

command -v git >/dev/null 2>&1 || die "git not found"
ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || die "not inside a git repo"

cmd_report() {
  local range="HEAD" key="$STORY_KEY"
  while [ $# -gt 0 ]; do
    case "$1" in
      --range) range="$2"; shift 2 ;;
      --story-key) key="$2"; shift 2 ;;
      *) die "unknown flag: $1" ;;
    esac
  done

  local rows; rows="$(partition "$range" "$key")"
  [ -n "$rows" ] || die "no commits in range '$range'"

  printf '%-16s %12s %8s   %s\n' "story" "effort_hours" "commits" "coding_span"
  printf '%-16s %12s %8s   %s\n' "----------------" "------------" "--------" "-----------------"
  local sum
  sum="$(printf '%s\n' "$rows" | awk -F'\t' '
    {
      span = ($5 - $4) / 60.0
      printf "%-16s %12.2f %8d   %.0f min\n", $1, $2, $3, span
      total += $2
    }
    END { printf "__TOTAL__ %.4f\n", total > "/dev/stderr" }
  ' 2> >(cat >&2))"
  printf '%s\n' "$sum"

  # Additivity self-check: Σ(per-story) must equal the whole-range oracle.
  local part_total whole
  part_total="$(printf '%s\n' "$rows" | awk -F'\t' '{t+=$2} END{printf "%.4f\n", t}')"
  whole="$(whole_range_hours "$range")"
  printf -- '----\n'
  printf 'Σ(per-story effort_hours) = %s\n' "$part_total"
  printf 'whole-range effort_hours  = %s   (independent oracle)\n' "$whole"
  # Compare with a rounding tolerance (per-story values are rounded before summing).
  if awk -v a="$part_total" -v b="$whole" 'BEGIN{d=a-b; if(d<0)d=-d; exit !(d < 0.01)}'; then
    printf 'ADDITIVITY: PASS — the partition sums to the whole (within rounding).\n'
  else
    printf 'ADDITIVITY: FAIL — Σ(%s) != whole(%s)\n' "$part_total" "$whole" >&2
    return 1
  fi
}

cmd_append() {
  local range="HEAD" key="$STORY_KEY" story="" bcps="" bcp_plus="" merged_at="" file="$ROOT/specs/metrics/cycle-times.yaml"
  local exec_file=""   # companion metrics file; defaults beside the ledger, see cmd_append's tail
  local telemetry=""  # path to harness telemetry JSON (GSD-2/gsd-pi format, optional)
  while [ $# -gt 0 ]; do
    case "$1" in
      --story) story="$2"; shift 2 ;;
      --bcps) bcps="$2"; shift 2 ;;
      --bcp-plus) bcp_plus="$2"; shift 2 ;;
      --range) range="$2"; shift 2 ;;
      --merged-at) merged_at="$2"; shift 2 ;;
      --file) file="$2"; shift 2 ;;
      --exec-file) exec_file="$2"; shift 2 ;;
      --story-key) key="$2"; shift 2 ;;
      --telemetry) telemetry="$2"; shift 2 ;;
      *) die "unknown flag: $1" ;;
    esac
  done
  [ -n "$story" ] || die "append requires --story <id>"
  [ -n "$bcps" ]  || die "append requires --bcps <n>"
  [ -n "$merged_at" ] || merged_at="$(date -u +%s)"

  local rows line eff count first last
  rows="$(partition "$range" "$key")"
  line="$(printf '%s\n' "$rows" | awk -F'\t' -v s="$story" '$1==s')"
  # A squash land drops the branch's trailers, so on a default branch this failure is usually the
  # land's doing, not the operator's. Saying only "check the trailer" sends them to the wrong place.
  [ -n "$line" ] || die "story '$story' has no attributable commits in range '$range': no commit there
  carries a 'Story: $story' trailer. If $range is a squash-merged default branch, the land dropped the
  branch trailers — pass --range <feature-branch>, or re-land with a scripts/land-branch.sh that keeps
  them."

  eff="$(printf '%s' "$line"   | cut -f2)"
  count="$(printf '%s' "$line" | cut -f3)"
  first="$(printf '%s' "$line" | cut -f4)"
  last="$(printf '%s' "$line"  | cut -f5)"

  # lead time: first commit of the story -> merge (calendar latency; NEVER summed).
  local lead_min
  lead_min="$(awk -v m="$merged_at" -v f="$first" 'BEGIN{printf "%.0f", (m-f)/60.0}')"

  local merged_iso
  merged_iso="$(date -u -d "@$merged_at" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null \
                || date -u -r "$merged_at" +%Y-%m-%dT%H:%M:%SZ)"

  local first_iso range_lo range_hi
  first_iso="$(date -u -d "@$first" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -r "$first" +%Y-%m-%dT%H:%M:%SZ)"
  # awk used to print the second line and the range's head was dropped, so an empty range_lo made
  # the bundle claim `<head>..<head>` — a zero-commit range on a story that had commits.
  range_lo="$(git -C "$ROOT" log --no-merges "$range" --pretty=%h --reverse 2>/dev/null \
              | sed -n '1p')"
  range_hi="$(git -C "$ROOT" rev-parse --short HEAD)"

  local generated_at
  generated_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  # printf eats a bare `%` in a format string; the notes scalar needs a literal percent sign.
  local PERCENT='%'

  # ---- telemetry ingestion (GSD-2/gsd-pi style; e40s04) ----
  # If --telemetry <json-file> is provided, read the harness data and populate
  # agent.* fields. Otherwise, agent.* stays null (git effort is the fallback).
  local agent_cost agent_tokens_in agent_tokens_out agent_tokens_cache_read
  local agent_tokens_cache_write agent_tokens_total agent_cache_hit
  local agent_compression agent_tool_calls agent_api_requests
  local agent_duration_ms agent_model agent_tier agent_downgraded agent_skills
  agent_cost="null"; agent_tokens_total="null"; agent_cache_hit="null"
  agent_compression="null"; agent_tool_calls="null"; agent_api_requests="null"
  agent_duration_ms="null"; agent_model="null"; agent_tier="null"
  agent_downgraded="null"; agent_skills="[]"
  agent_tokens_in="null"; agent_tokens_out="null"
  agent_tokens_cache_read="null"; agent_tokens_cache_write="null"

  if [ -n "$telemetry" ] && [ -f "$telemetry" ]; then
    # GSD-2/gsd-pi snapshotUnitMetrics JSON format:
    #   { cost_usd, tokens: {input, output, cache_read, cache_write, total},
    #     cache_hit_rate_pct, compression_savings_pct, tool_calls, api_requests,
    #     agent_duration_ms, model, tier, model_downgraded, skills[] }
    if command -v jq >/dev/null 2>&1; then
      agent_cost="$(jq -r '.cost_usd // "null"' "$telemetry")"
      agent_tokens_total="$(jq -r '.tokens.total // "null"' "$telemetry")"
      agent_cache_hit="$(jq -r '.cache_hit_rate_pct // "null"' "$telemetry")"
      agent_compression="$(jq -r '.compression_savings_pct // "null"' "$telemetry")"
      agent_tool_calls="$(jq -r '.tool_calls // "null"' "$telemetry")"
      agent_api_requests="$(jq -r '.api_requests // "null"' "$telemetry")"
      agent_duration_ms="$(jq -r '.agent_duration_ms // "null"' "$telemetry")"
      agent_model="$(jq -r '.model // "null"' "$telemetry")"
      agent_tier="$(jq -r '.tier // "null"' "$telemetry")"
      agent_downgraded="$(jq -r '.model_downgraded // "null"' "$telemetry")"
      agent_skills="$(jq -c '.skills // []' "$telemetry")"
      agent_tokens_in="$(jq -r '.tokens.input // "null"' "$telemetry")"
      agent_tokens_out="$(jq -r '.tokens.output // "null"' "$telemetry")"
      agent_tokens_cache_read="$(jq -r '.tokens.cache_read // "null"' "$telemetry")"
      agent_tokens_cache_write="$(jq -r '.tokens.cache_write // "null"' "$telemetry")"
    else
      echo "record-cycle-time: jq not found — telemetry file ignored (git effort fallback)" >&2
    fi
  fi

  # Emit the story's ledger record. The previous shape concatenated a `---` frontmatter bundle and
  # a markdown body per story, so specs/metrics/cycle-times.yaml was never one YAML document: the
  # prose broke `safe_load` on the first record and a second append turned the file into a YAML
  # stream. tests/specYamlParses.test.ts `safe_load`s every YAML under specs/, so the ledger is now
  # one `stories:` sequence of comment-delimited records that scripts/lib/cycle-time-ledger.py
  # splices (and refuses to write if the result would not parse). A sequence, not a map, because
  # scripts/build-receipts.sh and scripts/generate-allure-report.sh iterate `stories:` — a map would
  # hand them bare key strings and crash on the first record.
  mkdir -p "$(dirname "$file")" || die "cannot create the ledger directory for $file"
  local record
  record="$(
    printf '  # --- begin: %s ---\n' "$story"
    printf '  - id: %s\n' "$story"
    # Flat keys first: scripts/build-receipts.sh reads `bcps`/`cycle_minutes`/`source`/`end` off each
    # record and scripts/generate-allure-report.sh reads `bcps`/`effort_hours`/`end`. The nested OKF
    # blocks below carry the same measurements; these four are the contract the consumers parse, and
    # an earlier revision of this file emitted only the nested form — so both readers summed nothing.
    printf '    epic: %s\n' "${story%%s*}"
    printf '    bcps: %s\n' "$bcps"
    if [ -n "$bcp_plus" ]; then
      printf '    bcp_plus: %s\n' "$bcp_plus"
    fi
    printf '    cycle_minutes: %s\n' "$(awk -v h="$eff" 'BEGIN{printf "%.2f", h*60}')"
    printf '    end: %s\n' "$merged_iso"
    printf '    source: measured\n'
    printf '    okf_kind: story-metrics\n'
    printf '    okf_version: "0.1"\n'
    printf '    type: StoryMetrics\n'
    printf '    commit_range: "%s..%s"\n' "${range_lo:-$range_hi}" "$range_hi"
    printf '    generated_at: %s\n' "$generated_at"
    printf '    generator: scripts/record-cycle-time.sh\n'
    printf '    first_commit_at: %s\n' "$first_iso"
    printf '\n'
    # No value carries a trailing comment. The fallback parser (scripts/lib/simple_yaml.py, used when
    # PyYAML is absent) returns `1.0394                 # Σ idle-stripped …` as a string, so a comment
    # on a numeric line makes the number unusable for exactly the readers this ledger exists to feed.
    # Aggregate tags (Σ additive · ⌀ median/p75 · % rate · · static) live in the header.
    printf '    # DORA — the four keys. ⌀ median aggregate; lead time is calendar latency, never summed.\n'
    printf '    dora:\n'
    printf '      lead_time_for_changes_min: %s\n' "$lead_min"
    printf '      deployment_frequency: null\n'
    printf '      change_failure: null\n'
    printf '      time_to_restore_min: null\n'
    printf '\n'
    printf '    # Agent code-generation telemetry. Σ additive; null means the git-effort fallback was used.\n'
    printf '    agent:\n'
    printf '      cost_usd: %s\n' "$agent_cost"
    printf '      tokens:\n'
    printf '        input: %s\n' "$agent_tokens_in"
    printf '        output: %s\n' "$agent_tokens_out"
    printf '        cache_read: %s\n' "$agent_tokens_cache_read"
    printf '        cache_write: %s\n' "$agent_tokens_cache_write"
    printf '        total: %s\n' "$agent_tokens_total"
    printf '      cache_hit_rate_pct: %s\n' "$agent_cache_hit"
    printf '      compression_savings_pct: %s\n' "$agent_compression"
    printf '      tool_calls: %s\n' "$agent_tool_calls"
    printf '      api_requests: %s\n' "$agent_api_requests"
    printf '      agent_duration_ms: %s\n' "$agent_duration_ms"
    printf '      model: %s\n' "$agent_model"
    printf '      tier: %s\n' "$agent_tier"
    printf '      model_downgraded: %s\n' "$agent_downgraded"
    printf '      skills: %s\n' "$agent_skills"
    printf '\n'
    printf '    # Effort — git-derived, idle-stripped (git-hours, 120-min threshold), additive.\n'
    printf '    effort:\n'
    printf '      effort_hours: %s\n' "$eff"
    printf '      commits: %s\n' "$count"
    printf '      idle_threshold_min: 120\n'
    printf '\n'
    printf '    # Quality gate. ⌀ median / · static.\n'
    printf '    quality:\n'
    printf '      audit_score_pct: null\n'
    printf '      coverage_pct: null\n'
    printf '      tests_passed: null\n'
    printf '      verify_status: null\n'
    printf '      rework_count: null\n'
    printf '\n'
    printf '    # Flow — worktree telemetry.\n'
    printf '    flow:\n'
    printf '      merge_duration_ms: null\n'
    printf '      merge_conflicts: null\n'
    printf '      worktree_orphaned: null\n'
    printf '\n'
    printf '    # A squash land attributes the whole branch to the land commit. Land scripts predating\n'
    printf '    # the trailer fix dropped those trailers, so THIS record cites the branch range rather\n'
    printf '    # than HEAD''s — the ledger stays a floor, not a census. See\n'
    printf '    # specs/bugs/BUG-2026-11-30T01-10-00Z__squash-land-dropped-story-trailers.md\n'
    printf '    notes: |\n'
    printf '      Aggregation tags: Σ additive (sum → total) · ⌀ median/p75 (never sum)\n'
    printf '      · %s rate (ratio over a window) · · static (identity).\n' "$PERCENT"
    printf '  # --- end: %s ---\n' "$story"
  )" || die "failed to render the ledger record for $story"

  # `local record="$(…)"` hides the subshell's exit status, and an invalid format in any printf above
  # truncates the record where it stands — which is how a bare `%` in a comment turned the notes
  # scalar into the end sentinel. The block is checked before it is spliced, not after.
  case "$record" in
    "  # --- begin: $story ---"*) : ;;
    *) die "the rendered record for $story does not start with its begin sentinel" ;;
  esac
  case "
$record" in
    *$'\n  # --- end: '"$story"' ---') : ;;
    *) die "the rendered record for $story is truncated (no end sentinel)" ;;
  esac

  # A failing redirect inside a `{ …; } >> "$file"` block is not caught by `set -e`, which is how the
  # append came to print "OKF bundle written" while creating nothing. The write and its verification
  # are now separate commands whose exit status the shell actually checks.
  # A ledger written by the old append has `id: <story>` lines and no sentinels, so it cannot be
  # spliced: appending a second record to it would duplicate the first. Re-derive it instead.
  local ledger_args=(--file "$file" --story "$story")
  if [ -f "$file" ] && ! grep -q "^  # --- begin: " "$file"; then
    ledger_args+=(--rebuild)
  fi

  printf '%s' "$record" | "$PYTHON" "$ROOT/scripts/lib/cycle-time-ledger.py" "${ledger_args[@]}" \
    || die "append could not splice the record for $story into $file"

  "$PYTHON" "$ROOT/scripts/lib/cycle-time-ledger.py" --file "$file" --story "$story" --parse-only \
    || die "append wrote $file but the ledger no longer parses with a $story record"

  echo "record-cycle-time: ledger record written for $story → $file (effort=$eff h, lead=$lead_min min, commits=$count)"

  # The companion execution-status.yaml is updated with the same numbers. It resolves relative to the
  # ledger the caller chose, never relative to this script's repo: a harness that passes --file a
  # scratch path used to rewrite the tracked specs/execution-status.yaml on every run, which is a test
  # dirtying the very tree it is testing.
  local exec_yaml="$exec_file"
  if [ -z "$exec_yaml" ]; then
    case "$file" in
      */specs/metrics/*) exec_yaml="${file%/metrics/*}/execution-status.yaml" ;;
      *)                 exec_yaml="$(dirname "$file")/execution-status.yaml" ;;
    esac
  fi

  local bph
  bph="$(awk -v b="$bcps" -v e="$eff" 'BEGIN{if(e>0)printf "%.1f", b/e; else print "0.0"}')"

  mkdir -p "$(dirname "$exec_yaml")" 2>/dev/null || {
    echo "WARN: could not create $(dirname "$exec_yaml") — execution-status not updated" >&2
    return 0
  }
  $PYTHON -c "
import os, sys
sys.path.insert(0, '$ROOT/scripts/lib')
import yaml
path = sys.argv[1]
data = {}
if os.path.exists(path):
    try:
        data = yaml.safe_load(open(path)) or {}
    except Exception:
        data = {}
if not isinstance(data, dict):
    data = {}

stories = data.setdefault('stories', {})
if not isinstance(stories, dict):
    stories = {}
    data['stories'] = stories
entry = stories.setdefault('$story', {})
if not isinstance(entry, dict):
    entry = {}
    stories['$story'] = entry
entry['effort_hours'] = float('$eff')
entry['lead_time_minutes'] = int('$lead_min')
entry['bcp_per_hour'] = float('$bph')

with open(path, 'w') as f:
    yaml.dump(data, f, default_flow_style=False, sort_keys=False, allow_unicode=True)
" "$exec_yaml" 2>/dev/null || echo "WARN: could not update $exec_yaml with cycle-time data" >&2
}

[ $# -ge 1 ] || { usage_cycle; }

# Trap --help before subcommand dispatch
for a in "$@"; do
  if [ "$a" = "--help" ] || [ "$a" = "-h" ]; then usage_cycle; fi
done

sub="$1"; shift
case "$sub" in
  report) cmd_report "$@" ;;
  append) cmd_append "$@" ;;
  self-test) cmd_report "$@" ;;
  help) usage_cycle ;;
  --help) usage_cycle ;;
  *) die "unknown subcommand '$sub' (run 'record-cycle-time.sh help' for help)" ;;
esac
