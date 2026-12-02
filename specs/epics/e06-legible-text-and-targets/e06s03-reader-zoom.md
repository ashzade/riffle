# Story e06.3 — The feed stops pinning zoom, and the gate proves the page survives 200%

**type:** dev
**risk:** P2
**context:** ops
**bcps:** 2
**spec:** `e06s03-reader-zoom.md`
**tasks:** `e06s03-tasks.yaml`
**epic:** e06 · **delta:** MODIFIED · **depends_on:** [e06s02]

## 1. Business narrative

`index.html:97` reads `width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no,
viewport-fit=cover`. The two suppression tokens take away the one accommodation WCAG 1.4.4 guarantees — a
reader can always enlarge text — and `A11Y_BASELINE.md` row 1 already assigns the resulting `meta-viewport`
violation to e06 under obligation 11.

There is **no design rule to reconcile with.** `grep -c zoom DESIGN.md` returns 0: the design doc says nothing
about zoom, pinch, or user scaling, and its `:203` is the 11px legibility floor. An earlier draft of this
spec cited "DESIGN.md:203 — do not use transform-based zoom on cards"; that sentence does not exist anywhere
in the repository, and the citation is retracted here rather than carried forward. The real tension is with
the layout contract — a fixed-viewport virtualised snap column — which task 4 measures instead of arguing
about. This story therefore *adds* a zoom rule to DESIGN.md rather than honouring one.

Permitting zoom is the easy half and is where a careless story stops. Removing the pin does not prove the
page is usable at 200%: the feed is a virtualised snap column with fixed-viewport overlay chrome, so
enlarged text can clip against a container that never grows, and the snap scroll can lose its travel. The
gate cannot see any of that today — `scripts/lib/a11y-instrument.mjs:53` hardcodes `deviceScaleFactor: 1`
and nothing in the harness sets a scale.

So the deliverable is not the deleted attribute; it is a measurement that says the reader can double the text
and still operate the app. This story depends on e06s02 because its proof reuses that story's hit-area probe:
a control that clears both floors at 100% must still clear them at 200%, and without the probe there is no
way to say so.

The one finding that makes this story more than a deletion: `openPage` throws when `window.innerWidth` or
`innerHeight` differs from the requested viewport (`a11y-instrument.mjs:60-66`, the check this repository
added so a stale Chromium on the CDP port cannot be labelled as the run's own viewport). A zoom override can
perturb exactly that read, so the arm must be built around the self-check deliberately — extend the
assertion to the scaled expectation rather than weakening it into a no-op. Silently dropping the viewport
check to make the zoom arm pass would reintroduce the very mislabelling the check exists to prevent.

## 5. Solution and main flow

1. Remove `maximum-scale=1.0` and `user-scalable=no`; keep `width=device-width`, `initial-scale=1.0`, and
   `viewport-fit=cover`.
2. Add a zoom arm to the instrument: a second metrics override per viewport at 200%, using whichever of
   `Emulation.setPageScaleFactor`, `setDeviceMetricsOverride` scale, or `textZoom` the pinned Chromium
   supports. Nothing in `scripts/lib` sets a scale today, so this is verified against the real browser before
   any assertion is written — an arm that silently does nothing would certify the page at 100% while claiming
   200%.
3. Reconcile the viewport self-check with the scaled arm: the check asserts measured equals requested, and
   under scaling those are different numbers. The expected size is computed per arm, so a browser that
   reports something else is still an error rather than a waived assertion.
4. Assert the resize actually happened and the app still works — text box heights at least double, the drive's
   own travel probe reports motion, and e06s02's hit-area probe clears both floors at 200%.
5. Retire baseline row 1 and record the measured 200% numbers, so the row's disappearance is a fact the gate
   reports rather than an edit nobody checked.
6. Add the rule that keeps the suppression from returning: a line in DESIGN.md's Do/Don't list that the
   reader surface never suppresses user scaling, naming the gate as the enforcer.

## 6. Constraints and alternative flows

- If zoom turns out to break the snap column or the `100vh` layout, the resolution is a layout fix, not a
  re-pin — obligation 11 and baseline row 1 stay open until the page survives 200%.
- Zoom is verified on the same served app as everything else (task 6 re-runs the existing suite; no second
  harness).
- No new dependency.
- A run that reports 200% while measuring 100% is the most dangerous outcome available here, because it makes
  a broken promise look enforced. Hence the doubling assertion is on measured geometry, not on the emulation
  call having returned success.

## Requirements

- **R1.** Given `index.html:97`, then `maximum-scale` and `user-scalable=no` are gone and
  `width=device-width, initial-scale=1.0, viewport-fit=cover` remains.
- **R2.** Given the fix, then `npm run a11y:audit` reports the `meta-viewport` waiver row as **stale** — the
  proof it failed before and passes after — and exits 0 once the row is deleted.
- **R3.** Given the page at 200% text scale at 390x844, then measured text boxes are at least twice their
  100% height and every measured control still clears a 24px hit box.
- **R4.** Given the zoomed page, then the snap column still travels according to the drive's own travel probe
  (`a11y-drive.mjs`).
- **R5.** Given anyone re-adds a scaling suppression, then a check is red.

## 17. Acceptance Criteria

AC1 is R1. AC2 is R2 — note the gate's existing stale-row behaviour (`tests/a11yGate.test.ts` already pins
that a row whose finding is gone is reported stale), so this criterion is graded by machinery the repo has,
not by a new claim. AC3 is R3, the criterion that cannot be satisfied by deleting an attribute. AC4 is R4.
AC5 is R5.

## Implementation Steps

See `e06s03-tasks.yaml`. Task 2's spike precedes task 3's assertion: the emulation method is chosen from
observed behaviour on the pinned Chromium build, not from documentation.

## Verification Script

```
npm run a11y:audit && npm run check && npm run feed:audit && npm run deploy:check
```

## Measurements

Verified at HEAD `28adbf6`:

| Fact | Value | Where |
|------|-------|-------|
| Viewport meta | `maximum-scale=1.0, user-scalable=no` present | `index.html:97` |
| Baseline owner for the violation | e06, obligation 11, SC 1.4.4 | `A11Y_BASELINE.md` waived row 1 |
| Scale fixed | `deviceScaleFactor: 1` | `scripts/lib/a11y-instrument.mjs:53` |
| Any scale set in harness | none | grep `setPageScaleFactor|textZoom` in `scripts/lib` |
| Viewport self-check that will fight the arm | throws when inner ≠ requested | `a11y-instrument.mjs:60-66` |
| Travel probe exists to reuse | yes, drive watches scroll containers | `scripts/lib/a11y-drive.mjs` |
| Stale-row detection exists | yes, pinned by `tests/a11yGate.test.ts` | e05s02 task 3 evidence |
| Zoom rule in DESIGN.md today | **none** — `grep -c zoom DESIGN.md` is 0, and `:203` is the 11px floor | DESIGN.md |
| Obligation 11 provenance | added while slicing e05; no earlier epic owned it | `SCOPE_LATEST.yaml:53-56`, `BUG-2026-12-01T01-02-42Z` |

## Out of scope

Re-styling at large text sizes beyond what the gates prove operable, tablet breakpoints, the waived cream
page ground, and the media-viewer chrome's own layout under zoom — recorded as risk if it clips, not fixed
here unless a criterion fails.

## Risks

- **Removing the pin may reflow the snap column.** Unmeasured today; AC4 and task 4 are written so the run
  fails rather than passes if it does.
- **`textZoom` and `setPageScaleFactor` differ in what they scale** — one scales text, the other the page.
  The choice changes the doubling assertion's meaning, so task 2 records which one is used and why, and the
  criterion is stated in terms of measured text box heights either way.
- **Weakening the viewport self-check** is tempting and forbidden; task 3 exists to make that explicit rather
  than let it happen mid-implementation.
