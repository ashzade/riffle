#!/usr/bin/env bash
# story: e40s04
# git-hours.sh — deterministic, additive git-hours effort engine.
# Source this file in scripts that compute effort from commit history.
# Requires: IDLE_SECONDS, PAD_SECONDS, ROOT set before sourcing.
#
# Model (kimmobrunfeldt/git-hours):
#   * commits sorted by author-date across the WHOLE range;
#   * gap < IDLE  -> real elapsed time, credited to later commit's story;
#   * gap >= IDLE -> session boundary: credit PAD to later commit's story;
#   * first commit never padded;
#   * a commit carrying several `Story:` trailers splits its share equally between them, so that
#     sum(per-story effort) still equals whole_range_hours(). See the note in partition().
#
# partition() emits per-story TSV: story \t effort_hours \t commits \t first_epoch \t last_epoch
# whole_range_hours() emits a single float: whole-range effort (additivity oracle)

partition() {
  local range="$1" key="$2"
  git -C "$ROOT" log --no-merges "$range" \
      --pretty=format:"%at%x1f%H%x1f%(trailers:key=${key},valueonly,separator=%x2C)" \
    | sort -n \
    | awk -v FS="$(printf '\037')" -v IDLE="$IDLE_SECONDS" -v PAD="$PAD_SECONDS" '
        {
          ts = $1 + 0; raw = $3
          gsub(/[[:space:]]/, "", raw)
          # %(trailers,...,separator=%x2C) folds EVERY value of the key into one field. A squash land
          # of two stories therefore arrives as "e05s01,e05s02", which the old code filed verbatim as
          # a story named `e05s01,e05s02`: the land was silently unattributable to either story, and
          # `append` then refused with "no attributable commits" (BUG-2026-12-01T19-00-00Z).
          n = split(raw, parts, ","); m = 0; split("", ids)
          for (i = 1; i <= n; i++) if (parts[i] != "") ids[++m] = parts[i]
          if (m == 0) ids[++m] = "unattributed"
          # Effort is credited to the later commit, and split evenly across its stories so the per-story
          # rows still sum to whole_range_hours(). Doubling would break the additivity self-check.
          share = 0
          if (NR > 1) {
            gap = ts - prev
            if (gap < 0) gap = 0
            share = (gap < IDLE ? gap : PAD) / m
          }
          for (i = 1; i <= m; i++) {
            s = ids[i]
            count[s]++; seen[s] = 1; eff[s] += share
            if (!(s in first)) first[s] = ts
            last[s] = ts
          }
          prev = ts
        }
        END {
          for (s in seen)
            printf "%s\t%.4f\t%d\t%d\t%d\n", s, eff[s] / 3600.0, count[s], first[s], last[s]
        }' \
    | sort
}

whole_range_hours() {
  local range="$1"
  git -C "$ROOT" log --no-merges "$range" --pretty=format:"%at" \
    | sort -n \
    | awk -v IDLE="$IDLE_SECONDS" -v PAD="$PAD_SECONDS" '
        { ts=$1+0; if(NR>1){gap=ts-prev; if(gap<0)gap=0; if(gap<IDLE)e+=gap; else e+=PAD} prev=ts }
        END { printf "%.4f\n", e/3600.0 }'
}
