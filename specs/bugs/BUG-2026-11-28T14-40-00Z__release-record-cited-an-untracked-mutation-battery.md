# BUG-2026-11-28T14-40-00Z — the release record cited a mutation battery that could not be re-run

**Story:** e01s01 — the mutation battery the release record cited.
**Severity:** medium · **Priority:** P2 · **Scope:** release evidence (`specs/verifications/AUDIT-e01-e01s01.md`,
**Status:** fixed — 26 tracked controls biting; the count in the docs is now a\
`specs/state.yaml`) · **Status:** fixed in-tree — harness and controls are tracked now

## Symptom

e01s01's release checklist says, in three places:

> Mutation battery — 32 controls, all biting.

None of it was reproducible. The harness was `/tmp/battery.py`, it restored sources from a scratch
snapshot at `/tmp/snap3`, and the controls list it consumed was a JSON file passed on argv — a file
that no longer exists. `git log --all -- '*battery*'` returns nothing. So the claim was true of a run
on one machine on one evening and false everywhere else, including CI, including tomorrow.

## Why it matters more here than usual

The battery exists to answer one question: *can this test fail?* Its output is the only evidence behind
every "the control bites" sentence in the story. An evidence artifact that cannot be re-run is not
evidence — it is a quote. This story spent three rounds removing controls that reported success while
doing nothing (a `grep -vq` that could not fail, a citation regex matching every line, a harness that
counted check-mark glyphs and so read "nothing ran" as "the control worked"), and then shipped a final
gate whose headline number rested on a scratch directory. Same failure, one level up.

## Fix

- `scripts/feed-audit-mutation-battery.py` — the harness, tracked. It restores from memory: every
  touched file is read at start and rewritten after each control, so no snapshot directory exists to
  lose and an interrupted run cannot leave the tree dirty. Verdicts are read from the reporter's own
  `ℹ tests` / `ℹ fail` tallies (counting glyphs is what mis-reported nine biting controls as
  no-matches). `NO-OP`, `PATTERN-MATCHED-NO-TESTS` and `DOES-NOT-BITE` are all counted and printed;
  exit 0 requires every control to bite.
- `tests/fixtures/feedAuditGate.controls.json` — 26 controls, written against the current source.
  The historical count of 32 is **not** carried forward: those controls are gone and I will not claim a
  number I cannot produce. The committed count is whatever `npm run feed:audit:battery` prints today.
- `tests/feedAuditGate.test.ts` → `the mutation battery is in the tree and its controls are live`.
  The battery itself cannot run inside `npm test` — it rewrites tracked files and node's test runner
  runs files in parallel, so it would corrupt sources its siblings are reading. What the suite pins
  instead is that the battery has not rotted: the harness exists, there are ≥20 controls, every
  control's `old` string is present in the file it names (a missing one is a NO-OP that would report a
  verdict about code it never touched), `old != new`, and every `pattern` matches at least one test
  name in this file. Those are the four ways a control silently stops meaning anything.
- `package.json` → `npm run feed:audit:battery`.

## Reproduce / verify

```
npm run feed:audit:battery        # full battery, ~3 min, prints a per-control verdict
node --import tsx --test --test-name-pattern="mutation battery is in the tree" tests/feedAuditGate.test.ts
```

## Residual risk

The static test proves the controls are *live*, not that they *bite* — only a battery run proves that,
and it is manual. Nothing today forces someone to run it before a release; `specs/state.yaml` and the
release checklist say to. A future step could run it in CI behind a dedicated job (it rewrites tracked
files, so it must not share a checkout with the parallel test run).
