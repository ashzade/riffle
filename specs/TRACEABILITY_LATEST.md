# Traceability Matrix

**Generated:** 2026-11-26 12:58:57 UTC
**Total stories:** 12
**Tagged stories:** 3
**Dark stories:** 0
**Orphan tags:** 86
**Stale tags:** 3

## Oracle Stats

- **High** (explicit tag): 7
- **Medium** (file heuristic): 11
- **Low** (task reference): 17

## Story Coverage

| Story | Title | Epic | BCP | WSJF | Status | Links |
|-------|-------|------|-----|------|--------|-------|
| e01s01 | Make the P1 gate runnable and record its baseline | e01 | 0 | 1.33 | backlog | 4 |
| e01s02 | Functional text meets the 11px legibility floor | e01 | 0 | 1.33 | backlog | 2 |
| e01s03 | The intro card fan stops burying its own labels | e01 | 0 | 1.33 | backlog | 3 |
| e02s01 | Dive deeper is the moment DCR measures | e02 | 0 | 2.0 | done | 5 |
| e02s02 | Deck open is a funnel stage, not a depth conversion | e02 | 0 | 2.0 | done | 4 |
| e02s03 | The footer promise matches the chapters that exist | e02 | 0 | 2.0 | done | 4 |
| e03s01 | Runtime proof that no card renders a blank plate | e03 | 0 | 2.6 | backlog | 2 |
| e03s02 | The licence badge describes the asset actually on screen | e03 | 0 | 2.6 | backlog | 1 |
| e04s01 | Post-deploy smoke reaches the live service | e04 | 0 | 1.29 | backlog | 2 |
| e04s02 | Security review of the media proxy and auth routes | e04 | 0 | 1.29 | backlog | 4 |
| e04s03 | Deploy image audit is a named CI gate | e04 | 0 | 1.29 | backlog | 3 |
| e04s04 | Accessibility posture is a written decision | e04 | 0 | 1.29 | backlog | 1 |

## Orphan Tags (tag in code, no matching story)

- `e00s00`
- `e00s01`
- `e13s02`
- `e13s03`
- `e21s03`
- `e22s01`
- `e28s01`
- `e28s04`
- `e31s04`
- `e32s06`
- `e33s02`
- `e37s05`
- `e37s06`
- `e37s08`
- `e38s01`
- `e38s04`
- `e38s06`
- `e38s08`
- `e38s09`
- `e39s01`
- `e39s02`
- `e39s03`
- `e39s04`
- `e39s05`
- `e39s06`
- `e40s04`
- `e40s06`
- `e41s01`
- `e42s04`
- `e44s02`
- `e44s03`
- `e45s01`
- `e45s02`
- `e45s04`
- `e45s05`
- `e45s10`
- `e45s12`
- `e45s14`
- `e45s16`
- `e45s18`
- `e45s20`
- `e45s25`
- `e45s31`
- `e48s01`
- `e48s15`
- `e51s04`
- `e53s01`
- `e53s02`
- `e54s01`
- `e54s02`
- `e58s01`
- `e58s05`
- `e58s07`
- `e58s08`
- `e58s09`
- `e58s10`
- `e60s01`
- `e61s02`
- `e62s02`
- `e64s02`
- `e65s02`
- `e66s02`
- `e67s02`
- `e68s02`
- `e69s02`
- `e70s02`
- `e71s02`
- `e72s02`
- `e73s02`
- `e74s02`
- `e76s02`
- `e79s02`
- `e80s01`
- `e80s02`
- `e80s04`
- `e80s05`
- `e82s01`
- `e82s03`
- `e83s01`
- `e83s03`
- `e83s04`
- `e83s05`
- `e86s01`
- `e86s02`
- `e99s01`
- `e99s99`

## Stale Tags (story done, tag still in code)

- `e02s01`
- `e02s02`
- `e02s03`

## Gate verdict — `gate-trace`, release of e02 (2026-11-26)

**Verdict: PASS for the epic being landed. CONCERNS project-wide, overridden
explicitly in `specs/state.yaml` under `release.override_rationale`.**

Inputs: this file, `specs/traceability-matrix.json`, `scripts/check-blind-spots.sh`
(9 findings: 6 MEDIUM, 3 LOW, **0 HIGH**), `scripts/lib/completeness-critic.sh`
(BLOCKER 0, WARNING 2).

| Rule | Reading | Result |
|---|---|---|
| R1 — story with no code link | `dark_stories: 0`, applied to implemented stories; a `backlog` story has no code by definition, so applying it literally would FAIL every unstarted epic and say nothing. | not triggered |
| R2 — done without verify evidence | e02s01/s02/s03 are `done`, each with an explicit `story:` tag in both an implementation file and its test, plus `specs/verifications/AUDIT-e02-e02s03.md` and `REVIEW-e02-e02s03.md`. | not triggered |
| R3 — top-WSJF story at 0% coverage | e03 (2.6) leads and is unimplemented; not a merge blocker for e02. | not triggered |
| Oracle downgrade | Repo-wide the ratio is 80% heuristic (7 high / 11 medium / 17 low), which would downgrade twice. That figure is dominated by spec-file heuristics for the three epics with no code. Among implemented stories: 46% heuristic (high 7 / medium 1 / low 5), under the 50% threshold. | scoped, not triggered |
| Completeness critic | `BLOCKER=0`. Warnings: no `active_story` in state.yaml — so the zero-tag check was skipped, **not passed** — and no `specs/verifications/*-verify.yaml` bundles, because this project records evidence in story docs, audit reports and review files instead. | warnings only |
| Blind spots — 3 LOW `stale-tag` | These appeared *because* of the explicit tags added for this gate: the checker wants a `done` story's tags removed. Kept deliberately — G-12 check 5 reads the same tags to catch shipped-but-unrecorded work, so removing them would trade a real guard for a clean report. | accepted, LOW |
| Blind spots — 6 MEDIUM `double-tag` | Tasks files that cite a neighbouring story (`e02s02-tasks.yaml` referring to `e02s03`) and `telemetryService.ts`, which legitimately serves both e02s01 and e02s02. | accepted, MEDIUM |

**Project-wide CONCERNS, stated plainly:** 12 stories, 3 implemented and landed, 0
dark. The matrix cannot say more until e01/e03/e04 have code. Two gaps this release
also exposes:

- **No coverage instrumentation exists.** `release-branch` step 2 asks for ≥ 80%
  overall and ≥ 95% on business logic. `package.json` has no coverage runner, so the
  gate is *unmeasurable* — not passed. Wiring one deserves its own story.
- **86 orphan tags** (`e00s00`, `e38s01`, `e45s15`, …) are `# story:` comments in
  vendored bigpowers scripts under `scripts/`, carrying upstream ids that are not this
  project's stories. They inflate the orphan count and are noise here.

The e02 capsule moved to `specs/epics/archive/e02-depth-conversion-closure` after the
land; `release-plan.yaml` follows it, and this file is regenerated by
`scripts/trace-stories.sh --json`, so this section must be re-appended after any
regeneration.
