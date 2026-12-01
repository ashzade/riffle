# BUG-2026-12-01T15-00-00Z — record-cycle-time.sh reflows the files it writes and calls a commit burst "effort"

**Date:** 2026-12-01
**Severity:** high
**Priority:** P1
**Scope:** `scripts/record-cycle-time.sh` (`append`, and the `--exec-file` write path), `scripts/yaml-tools.py` (the serializer it delegates to), `scripts/bp-timing.sh` (same reflow through the same writer)
**Status:** open — worked around by hand in `feat(a11y)`; the writer itself is unfixed
**Story:** e05s01 (the story whose metrics this run recorded)
**Anchors:** `specs/execution-status.yaml` (header warning), `specs/metrics/cycle-times.yaml`, `specs/state.yaml` (`metrics.skill_timings`)

## Symptom

`scripts/record-cycle-time.sh append --story e05s01 --bcps 2 --range 722cad4..HEAD` recorded the ledger
row correctly and then damaged two other files. `git diff --numstat` immediately after the run:

| File | Insertions | Deletions | Comment lines deleted |
|------|-----------:|----------:|----------------------:|
| `specs/metrics/cycle-times.yaml` | 69 | 0 | 0 |
| `specs/execution-status.yaml` | 11 | 32 | **26** |
| `specs/state.yaml` | 387 | 333 | 0 (reflow only) |

`execution-status.yaml` lost 26 comment lines. Among them was the file's own header warning, whose entire
purpose is to tell the next reader not to let a tool rewrite this file:

> `WARNING -- read before running scripts/sync-status-from-epics.sh against this file. It is a seeder,
> not a reconciler. Run against the file as it stands today it silently DELETES the per-story measured
> effort … strips the explanatory comments …`

The file documents comment-stripping as a known hazard, records that it was "Confirmed on 2026-12-02"
against one script, and a *different* script invoked by the workflow does the same thing. The warning
could not survive the tool it warns about.

`specs/state.yaml` kept its content but was re-serialised at a narrower wrap width, turning a five-line
timing change into a 720-line diff. The same reflow appeared twice in one session — once from
`scripts/bp-timing.sh start develop-tdd` and once from `record-cycle-time.sh append` — and the first
instance was silently committed inside a test-only RED commit by `git add -A`.

## Reproduction

```bash
git stash && git checkout -- specs/execution-status.yaml
python3 -c "import yaml,sys;print(len([l for l in open('specs/execution-status.yaml') if l.lstrip().startswith('#')]))"
bash scripts/record-cycle-time.sh append --story e05s01 --bcps 2 --range <range>
git diff --numstat specs/execution-status.yaml   # 11 inserted, 32 deleted
```

Verified semantic-only diff afterwards:

```bash
python3 -c "
import yaml,subprocess
a=yaml.safe_load(subprocess.run(['git','show','HEAD:specs/execution-status.yaml'],capture_output=True,text=True).stdout)
b=yaml.safe_load(open('specs/execution-status.yaml'))
print([k for k in set(a)|set(b) if a.get(k)!=b.get(k)])"   # ['stories'] — one key changed, 26 comments gone
```

The writer parses with `yaml.safe_load` and emits with `yaml.safe_dump`. PyYAML has no comment-preserving
round-trip mode, so any write to either file discards every comment and re-wraps every scalar. The blast
radius is therefore proportional to file size, not to the size of the intended edit.

## Second defect: effort is wall-clock between commits

The same run produced:

```
story e05s01  effort_hours 0.0042  commits 3  coding_span 0 min
→ stories.e05s01.bcp_per_hour: 476.2
```

`e04s03` records `1.7128 h` and `0.6 bcp_per_hour`. The two are not comparable. `effort_hours` is derived
from the interval between commits in `--range`, and a story whose commits are written in one burst at the
end of a long thinking session measures as zero effort. `bcp_per_hour` then divides the story's BCP count
by that near-zero denominator, so the metric is not merely small — it is unbounded as the burst shrinks,
and a 6-minute span over 2 BCP yields 476.2.

The design intent in the script's own header is sound — replace hand-written timestamps with
git-derived numbers so agents cannot inflate them. The derivation assumes commits are spread across the
work, which is false exactly when the agent batches its commits, which is what disciplined RED/GREEN
commits encourage.

## Blast radius

- `specs/execution-status.yaml` is declared the single source of truth for progress and is cross-checked
  by `scripts/golden-g12-status-consistency.sh`; the gate reads it, so silent re-serialisation makes every
  future diff there unauditable.
- `specs/state.yaml` carries `handoff` and `closeout.golden_suite`; a 720-line reflow hides the one line
  that mattered, which is how the churn reached a commit in the first place.
- `specs/metrics/cycle-times.yaml` is appended with comment blocks preserved (`69 insertions, 0
  deletions`), so its write path is either different or lucky; confirm before trusting it.
- Any story measured through this tool inherits a `bcp_per_hour` that cannot be compared across stories.

## Proposed fix

1. Make the two `--exec-file` and timing writes surgical: locate the story's block by key and insert or
   replace only its metric lines, leaving the rest of the file byte-identical. A line-oriented edit is
   enough; there is no need for a round-trip YAML library.
2. Assert it: extend `scripts/test-record-cycle-time-append.sh` to fail when the target's comment count
   decreases or when unchanged lines appear in the diff. The current test proves the row lands; it does
   not prove the file survived.
3. For effort, either floor the denominator at the skill timing recorded in `specs/state.yaml`
   (`metrics.skill_timings`, which measured 2383 s against a 6 min commit-span for the same work), or
   publish `bcp_per_hour: null` when the measured span is under a threshold rather than a large number
   that reads like throughput.

## Workaround used by e05s01

`specs/execution-status.yaml` and `specs/state.yaml` were reverted and then edited by hand, keeping the
tool's numbers verbatim so the ledger and the SoT still agree. The three metric lines under
`stories.e05s01` carry an inline comment explaining why `476.2` must not be read as throughput.
