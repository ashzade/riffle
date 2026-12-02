# Story e05.2 — The gate's findings each name an owner, and CI cannot be talked out of running it

**type:** dev
**risk:** P2
**context:** ops
**bcps:** 1
**spec:** `e05s02-ci-baseline-owners.md`
**tasks:** `e05s02-tasks.yaml`
**epic:** e05 · **delta:** ADDED · **depends_on:** e05s01

## 1. Business narrative

A gate that opens red on eleven pre-existing findings is a gate that gets switched off. The epic
says so: shipping without a baseline is shipping a gate nobody can use. So e05s01 puts a working
measurement on the served feed, and this story is what makes that measurement survivable — a record
of what it currently finds, an owner for each finding, and a CI wiring whose failure is provable.

This is not a new invention. `specs/verifications/FEED_AUDIT_BASELINE.md` already does exactly this
for the legibility gate: it records each counted finding with the source line behind it, and the one
accepted finding is waived through `.impeccable/config.json` with the reason stored in the config
itself, scoped to the audited route, owned by
`BUG-2026-11-27T22-20-00Z__cream-page-ground-waived-without-an-owner.md`, whose closure deletes the
waiver. `tests/feedAuditGate.test.ts:511` then asserts the waiver has not quietly become a
project-wide `ignoreRules` suppression. This story carries that shape to WCAG findings.

The plan arrived with a hole that measuring exposed, and it is the reason this story exists at all.
The gate's first run at 390x844 reports **one** AA violation, and it is `meta-viewport` — WCAG 1.4.4
Resize Text, from `maximum-scale=1.0, user-scalable=no` at `index.html:97`. No ADR obligation and no
epic in `SCOPE_LATEST.yaml` covered zoom, while the initiative's own summary names "a reader who
uses ... low-vision zoom" as the beneficiary. The epic's third exit criterion requires every
first-run violation to be "recorded with a named owning story in e06-e09, not waived silently", so
as planned the criterion was unsatisfiable: there was no story that could own it. That gap is filed
as `BUG-2026-12-01T01-02-42Z__feed-pins-zoom-off-and-no-obligation-owns-it.md`, and obligation 11
now exists and maps to e06. This story depends on that correction, not on the tag fix.

## 5. Solution and main flow

1. `specs/verifications/A11Y_BASELINE.md`, same structure as `FEED_AUDIT_BASELINE.md`: rule id, WCAG
   SC, viewport, measured value, the source line responsible, and **a named owning epic and story**.
   Rows this gate opens with, all measured at planning:
   - `meta-viewport` / SC 1.4.4 / both viewports / `index.html:97` → owner **e06** (obligation 11).
   - `color-contrast` 3.02:1 / SC 1.4.3 / 1280x800 only, hint scrolled in /
     `SummaryCard.tsx:507` → owner **e06** (obligation 2).
   - nine `color-contrast` **incomplete** on gradient grounds / SC 1.4.3 and 1.4.111 / 390x844 →
     owner **e06**, recorded as unresolved-by-tool rather than as passing, because axe cannot compute
     a gradient ground. These are the ADR's point about grounds, not nine separate bugs.
   - `target-size` **passes** at 37 (390x844) and 52 (1280x800) nodes → recorded as measured-and-
     passing under obligation 8, so e06 inherits a number rather than an assumption.
2. Wire `npm run a11y:audit` into `.github/workflows/ci.yml`'s `check` job, after the render
   contract's browser step (`:34`), which is the same job that already ensures a Chromium build.
3. Add `a11y:audit` to `npm run check`, next to `deploy:check`, so a contributor hits it locally.
4. A battery case proving the gate goes red when its config is emptied or its baseline waived away:
   point the waiver list at a project-wide suppression, or delete the baseline, and assert a
   non-zero verdict. This is exit criterion 2, and without it the baseline is a way to hide the gate
   rather than a way to make it honest.

## 6. Constraints and alternative flows

- **A waived finding must stay scoped and owned.** `.impeccable/config.json` is the existing
  precedent for a waiver that carries its own reason and dies with a bug; accessibility waivers get
  the same treatment. An unowned waiver is the defect that bug already records.
- **`incomplete` findings are recorded, never waived as passes.** They are grounds the tool cannot
  resolve. If a future change makes them resolvable and they fail, that must be a new violation the
  baseline has to name, not a suppression.
- **The gate must fail closed on a harness error.** Exit 1 is not green; CI must treat it as red. A
  job that goes green because the browser did not start is the e04 smoke failure again.
- Alternative considered: baseline the findings in `.impeccable/config.json` and skip a second
  baseline file. Rejected — that config is the impeccable detector's vocabulary (rules, values,
  routes) and has no field for a WCAG SC or an owning story, which is the whole content of this
  record.

## Requirements

#### ADDED: Every first-run accessibility finding has a named owner
**Before:** the gate would open with findings no one owns, and the epic's exit criterion could not
be met.
**After:** `specs/verifications/A11Y_BASELINE.md` lists each finding with rule id, SC, viewport,
measured value, source line, and owning epic/story.

#### ADDED: CI runs the accessibility gate and cannot be silently disarmed
**Before:** no accessibility check runs in CI.
**After:** the `check` job runs `npm run a11y:audit`; a battery case fails when the baseline is
emptied or a project-wide suppression is configured; `npm run check` invokes the same gate locally.

## 17. Acceptance Criteria

```gherkin
Scenario: The baseline accounts for everything the gate reports  [FAILS — no baseline exists]
  Given a run of the gate against the served feed
  Then every violation and incomplete it reports appears in A11Y_BASELINE.md
  And each row names an owning epic and story

Scenario: An emptied baseline does not read as clean
  Given the gate's waiver configuration removed
  When the battery case runs
  Then the gate exits non-zero

Scenario: A project-wide suppression is caught
  Given the waiver widened from one route to all routes
  When the assertion runs
  Then it fails, the way tests/feedAuditGate.test.ts:511 pins the legibility gate

Scenario: CI fails an introduced violation
  Given a branch that adds text failing AA contrast on the served feed
  When the check job runs
  Then the accessibility step is the one that goes red

Scenario: The local preflight includes the gate
  Given npm run check
  Then a11y:audit executes
```

## Implementation Steps

1. **Task 1 — write the baseline.** `specs/verifications/A11Y_BASELINE.md` with the rows above.
   Verify: `test -f specs/verifications/A11Y_BASELINE.md && grep -q 1.4.4 specs/verifications/A11Y_BASELINE.md`
2. **Task 2 — wire CI and the local chain.** Verify:
   `grep -q 'a11y:audit' .github/workflows/ci.yml && grep -q 'a11y:audit' package.json`
3. **Task 3 — the disarm battery case.** Verify:
   `DATA_DIR=/tmp/riffle-test-a11y LOG_DIR=/tmp/riffle-test-a11y node --import tsx --test tests/a11yGate.test.ts`

## Verification Script

```bash
test -f specs/verifications/A11Y_BASELINE.md
grep -q 'a11y:audit' .github/workflows/ci.yml
grep -q 'a11y:audit' package.json
DATA_DIR=/tmp/riffle-test-a11y LOG_DIR=/tmp/riffle-test-a11y node --import tsx --test tests/a11yGate.test.ts
```

Story-level gate: `grep -q 'a11y:audit' .github/workflows/ci.yml && grep -q 'a11y:audit' package.json`

## Measurements

Filled during implementation, from runs of the code:

```
baseline violations recorded       2   meta-viewport, color-contrast 3.02:1
baseline incomplete recorded       9   gradient grounds at 390x844
target-size pass counts        37/52   390x844 / 1280x800
owning epics named                 1   e06 (obligations 2, 8, 11)
```

Plan-time reference: measured at HEAD against a seeded `tsx server.ts` serving `/feed`, axe-core
4.14.1, `runOnly` limited to the three AA tag sets.

## Out of scope

- Changing `index.html:97` or `SummaryCard.tsx:507`. e06 owns both fixes; e05 records them. If e05
  repairs them, the gate ships having silently resolved its own findings, which is the failure mode
  both prior bug records in this area describe.
- The gate implementation itself — e05s01.
- Non-AA rules and AAA conformance.

## Risks

- **The baseline becomes a permanent excuse.** Mitigation: every row names an owner and a bug whose
  closure deletes the row; the battery case fails if the waiver widens.
- **CI red on landing.** The gate opens red by design. Mitigation: the baseline is what makes that
  survivable, so this story and the CI step must land together — landing the step without the
  baseline breaks the "i01 gates stay green" constraint the epic names.
- **Server-driven feed drift.** The feed's content changes as the deck pool changes, so which
  gradient grounds appear can vary. Mitigation: rows are keyed by rule id and SC rather than by
  per-slide node counts; the `incomplete` count is reported, not asserted exactly.
