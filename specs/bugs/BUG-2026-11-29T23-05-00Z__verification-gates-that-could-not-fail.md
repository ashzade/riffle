# BUG-2026-11-29T23-05-00Z — two verification gates could not fail: the land never archived a capsule, and negated story gates were never run

**Status:** fixed — scripts/test-land-capsule-archive.sh and scripts/test-fail-open-detect.sh
**Date:** 2026-11-29
**Severity:** high
**Priority:** P1
**Scope:** `scripts/land-branch.sh`, `scripts/lib/fail-open-detect.sh`, `specs/epics/archive/e01-feed-design-completion/`
**Status:** fixed
**Story:** closeout of e04s04 (found while archiving the epic capsule after the land)

## Symptom

Two gate mechanisms reported success while doing nothing.

1. `scripts/land-branch.sh` ends with "Checking for completed epic capsules to archive…". Across
   every land in this repo's history — e01, e02, e03 — **no capsule was ever archived by it**. It
   printed nothing and exited 0. `e02` and `e03` had been moved to `specs/epics/archive/` by hand;
   `e01` and `e04`, both fully `done` in `specs/execution-status.yaml`, were still live.
2. `scripts/run-story-verify.sh` reported four of ten story directives as
   `FAIL: … verify is prose, not a runnable command`, including three that begin with `!` and are
   ordinary shell. Because a prose verdict is emitted **without executing the directive**, a gate
   in that state cannot fail.

## Root cause

1. The archival loop scanned a capsule with `grep -o 'e[0-9]*s[0-9]*'`. In a basic regular
   expression both digit classes are optional, so the pattern matches the two-character string
   `es`, and `es` occurs in every capsule — in `stories:`, in `existing_state:`. The loop looked up
   the status of a story named `es`, got the empty string, set `ALL_DONE=false`, and skipped. The
   failure mode was silent because the block's only output was inside the branch it never reached.
   A second, latent fault rode along: the status lookup was an unanchored substring `grep`, and a
   capsule carrying both `e07s01` and `e07s010` would have printed two statuses for one story.
2. `is_executable_verify` admitted a directive only when its first character matched
   `^[a-zA-Z][a-zA-Z0-9_.-]*\b|^\[` — a letter or a bracket. A leading `! ` is the shell's negation
   operator (a POSIX reserved word), and negation is exactly how a design gate asserts an absence:
   `! bash scripts/feed-audit.sh 2>&1 | grep -q 'text-occlusion'`. The detector classified those
   directives as documentation and refused to run them.

## The interaction, which is the actual defect

The two bugs hid a third problem. With negated directives never executed, `e01s02` task 3 still ran
its non-negated clause `grep -q 'text-occlusion' /tmp/e01s02-gate.log`, and `e01s03`'s opposite
assertion — `! … grep -q 'text-occlusion'` — was refused as prose. So two stories marked `done`
demanded contradictory output from the same live command, and the suite was green.

Fixing the detector exposed it: `e01s02` task 3 began to fail, because `e01s03` was scoped to remove
the occlusion finding. That left a third, distinct fault, which is **not** a detector bug:

```
npm run feed:audit; echo $?   # → 2, 0, 2 across three runs of the same tree
```

`specs/verifications/FEED_AUDIT_BASELINE.md` records the cause and predates this session — the
`tiny-text` row is present only when the served feed mounts a `StatementTwistCard` in its narrow
layout. `e01s02` task 3 asserted `test $code -eq 2` and, after the contradiction was resolved,
`grep -q 'tiny-text'`. **Neither can be relied on to pass.** The live audit is non-deterministic by
observation, so it is not an invariant and cannot be a gate.

## Fix

| File | Change |
|------|--------|
| `scripts/land-branch.sh` | `grep -oE 'e[0-9]+s[0-9]+' \| sort -u`; status lookup anchored to `^[[:space:]]+<id>:[[:space:]]*` with `head -1`; a capsule with zero story ids is skipped explicitly instead of archiving on an empty loop. |
| `scripts/lib/fail-open-detect.sh` | `is_executable_verify` peels one leading `! ` and re-checks the remainder, so prose is still prose and a bare `!` is still a syntax error. |
| `scripts/test-land-capsule-archive.sh` | New. Extracts only the archival block from the land script (so the harness cannot merge, push, or delete a branch) and asserts three rules: all-done archives, open story does not, zero stories does not. |
| `scripts/test-fail-open-detect.sh` | New. Asserts negated directives are executable, prose stays prose (including negated prose), and negation does not launder a fail-open directive. |
| `scripts/lib/trace-stories.py` | Tag pattern anchored at a comment marker (`#`, `//`, `/*`, JSDoc `*`). |
| `scripts/lib/golden-suite-gates.sh` | Free-text report scalars (`note:`, `error:`, unknown gate names) go through `golden_yaml_quote`. |
| `tests/specYamlParses.test.ts` | Skips git-ignored paths, so a generated report cannot make `npm test` red; if git cannot answer, nothing is filtered. |
| `scripts/test-golden-report-yaml.sh`, `scripts/test-trace-tag-precision.sh` | New harnesses for the two above. |
| `server/ssrfGuard.ts`, `tests/ssrfGuard.test.ts`, `scripts/deploy-check.mjs`, `.github/workflows/ci.yml`, `scripts/land-branch.sh`, `scripts/lib/fail-open-detect.sh` | Real comment tags where the matrix had been resting on YAML-key matches: all 13 stories now carry an explicit Tier-1 link. |
| `specs/epics/archive/e01-feed-design-completion/e01s02-tasks.yaml` | Task 3 and the story-level directive now assert what holds on every run (`test $code -ne 1`, i.e. the harness did not fail, and the fixed rule never appears) plus two static clauses pinning where the surviving finding lives: `grep -qF 'text-[11px]' src/components/cards/StatementTwistCard.tsx` and the baseline's citation of `StatementTwistCard.tsx:109`. |

## Evidence

Against the code at `HEAD` (5f3dfbe), with the decoy `es:` row deliberately absent from the fixture
status file:

```
FAIL  an epic whose stories are all done is archived     ← the bug
PASS  an epic with an open story stays in place
```

Against the fixed code, twice, plus `run-story-verify.sh` twice:

```
PASS  an epic whose stories are all done is archived
PASS  an epic with an open story stays in place
PASS  an epic with no stories is not archived on an empty loop
Results: 10 PASS, 0 FAIL, 0 SKIP     (run twice — the e01s02 directives are now deterministic)
```

Before the fix, the same run reported `Results: 6 PASS, 4 FAIL`, three of them the detector refusing
to execute a valid directive.

## Prevention

- A regex whose quantifiers are all optional is a bug class, not a typo — `e[0-9]*s[0-9]*` reads as
  a story id and matches a substring of ordinary English. Require digits on both sides.
- A gate that reports "prose" instead of running is a gate that cannot fail. Any classifier that
  **declines to execute** needs its own positive and negative fixtures, or it will silently retire
  real assertions.
- A live-route assertion inside a `done` story must be justified by an invariant, not by the last
  observed run. The baseline already documented the non-determinism; no directive was required to
  agree with it.
