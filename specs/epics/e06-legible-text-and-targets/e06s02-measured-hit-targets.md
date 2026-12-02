# Story e06.2 — The gate measures the box a finger hits, and the slide dots clear it

**type:** dev
**risk:** P2
**context:** ops
**bcps:** 3
**spec:** `e06s02-measured-hit-targets.md`
**tasks:** `e06s02-tasks.yaml`
**epic:** e06 · **delta:** MODIFIED · **depends_on:** none

## 1. Business narrative

Obligation 8 commits two floors: WCAG 2.5.8's 24px, and the house rule of 44px at `DESIGN.md:173` and
`:179`. Neither is measured. The gate's only target instrument is axe's `target-size` rule, which grades the
element's own box and reports **63 and 88 passing nodes at 390x844** (`A11Y_BASELINE.md`
measured-and-passing) while the same file's waived row 4 records **10 nodes failing at 4.2 × 4.2px**. Both
numbers are true; together they show the instrument counts a population the failing controls are not in.

The failing controls are the slide dots — `w-1.5 h-1.5` at `TopicCardFooter.tsx:97` and `:113` for inactive
dots, and `w-4 h-1.5` at `:96` and `:112` for the active one, which measures **16 × 6px and fails both
floors too**. A plan that fixes only the 4.2px case would leave the active dot red and call the story done,
which is why the active state is named here explicitly.

The controls the capsule *did* discuss — `w-9 h-9` circles padded by `after:-inset-1`
(`TopicCardFooter.tsx:65`, `:75`, `:127`), `w-7 h-7` padded by `after:-inset-2` (`CardMoreMenu.tsx:107`,
`SaveButton.tsx:35`) — pass 24px by arithmetic on the CSS, not by measurement. The capsule's claim that
"hit targets are constructed from 28px and 36px elements padded with `after:` pseudo-elements" is exactly
the source-literal reasoning ADR-0001 obligation 1 rejects. The epic's fourth exit criterion demands proof:
a mutation that shrinks the painted circle while leaving the class untouched must turn a check red. Nothing
in `scripts/` can do that today — `grep -rln elementFromPoint scripts/` returns nothing.

So this story builds the instrument first and lets it judge the design. That ordering is the whole point:
e06s02's deliverable is a number the next epic inherits, not a colour change.

## 5. Solution and main flow

1. **Settle the instrument's premise before trusting it.** Two claims this story rests on are unproven: that
   axe's `target-size` cannot see an `::after` expansion, and that `document.elementFromPoint()` returns the
   padded button for such a hit area. A spike against a served page — a control with and without `after:`
   padding, measured three ways (`getBoundingClientRect`, `elementFromPoint` at padded mid-edges, axe's own
   result) — records what each instrument reports and what it cannot see. Its output decides whether task 2
   is a new probe or a wiring change.
2. Write `scripts/lib/a11y-hit-targets-page.js`: for each control, union `el.getBoundingClientRect()` with
   the `::after` expansion resolved from `getComputedStyle(el, '::after')` inset values, and confirm with
   `document.elementFromPoint()` at the four padded mid-edges. Never match a class string. It runs as a page
   program over the existing CDP connection, beside `a11y-contrast-page.js`.
3. Wire the probe into the gate with **both** floors — 24px (WCAG) and 44px (house) — and have it print the
   measured count. `A11Y_AUDIT_PASS_REPORT` (`scripts/a11y-audit.sh:49`) is a list of **axe rule ids**:
   `scripts/lib/a11y-report.mjs:43` does `rows.find(p => p.id === id)` over axe's passing rows, so adding a
   non-axe id like `hit-area` prints `0 node(s) in scope (nothing to grade)` while asserting nothing. The
   hit-area number must therefore come from the probe's own report path, and its verify must assert a printed
   count greater than zero — not the presence of a string in a shell script.
4. Enumerate the reader-operable controls the drive measures at 390x844: the three `after:`-padded circles
   (`:65`, `:75`, `:127`), the narrow-branch `w-7 h-7` pair (`CardMoreMenu.tsx:107`, `SaveButton.tsx:35`),
   both dot rows (`:89-99`, `:105-115`, active and inactive), and `App.tsx:1415`, `:1452`,
   `RiffleMediaViewer.tsx:1074`, `:1087`, `:1101`, `:1135`.
5. Fix the dots so the **measured** hit box clears both floors. The spacing constraint is real and was
   mis-stated in the planning draft: the dot rows are `gap-1.5` (6px) at `:85` and `:87` but `gap-1` (4px) at
   `:103`, and the container is `gap-2.5` at `:84`. Padding a 4.2px dot to 24px with 4-6px gutters makes
   neighbouring hit boxes overlap, which forfeits 2.5.8's spacing exception, so visible size, gap, or both
   must change. Record which trade-off was chosen and the measured boxes before and after.
6. Add the mutation battery: a fixture whose painted circle shrinks while its class keeps `after:-inset-1`
   turns the hit-area check red, and one that drops the padding turns red **for the stated reason** rather
   than incidentally — because a check that fails for the wrong reason is the failure mode this repository
   keeps meeting.
7. Amend `DESIGN.md:167-180`: state that 44px is a measured hit-box floor, that the visible box may shrink
   only while the hit box holds, and that the dot geometry is part of the rule rather than per-call-site
   taste.

## 6. Constraints and alternative flows

- Measurement uses `getBoundingClientRect()` plus resolved `::after` geometry. Class-name matching is not an
  admissible instrument anywhere in this story, including in its own verify commands.
- `TopicCardFooter.tsx:85`'s `role="tablist"` (baseline row 3, owned by e08) is left intact — geometry only.
- `tests/a11yHitTargets.test.ts` does not exist; creating it is work in this story, not a precondition.
- No new dependency; the probe is page-side JavaScript over the existing CDP connection.
- The `after:-inset-*` pattern may not be the final mechanism. If the spike shows the padded box cannot be
  made to pass while neighbours stay 4-6px apart, the control's DOM changes and the design rule records why.

## Requirements

- **R1.** Given any reader-operable control at 390x844, then the gate reports a hit box measured from
  `getBoundingClientRect()` plus the resolved `::after` expansion, and no control is graded by class name.
- **R2.** Given the slide dots before the fix, then the run is red naming the measured 4.2 × 4.2px inactive
  and 16 × 6px active boxes; after the fix, green.
- **R3.** Given a mutation that shrinks the painted circle while leaving the class untouched, then the
  hit-area check turns red.
- **R4.** Given the 44px house floor, then it is measured rather than asserted, and DESIGN.md says how.
- **R5.** Given a clean run, then the gate prints the number of hit boxes measured, per viewport, and that
  number is greater than zero.

## 17. Acceptance Criteria

AC1 is R1. AC2 is R2 — this is baseline row 4 turning real, and it must name both dot states. AC3 is R3, the
epic's exit criterion 4. AC4 is R4. AC5 is R5, which exists because the planning draft's verify could go
green while the gate graded nothing.

## Implementation Steps

See `e06s02-tasks.yaml`. Task 1 (spike) gates tasks 2-3: if axe already sees the expansion, the probe
shrinks to wiring plus the 44px house floor.

## Verification Script

```
bash scripts/test-suite.sh
```

and, for the live numbers, the gate with the hit-area arm enabled (see task 3's verify, which asserts a
printed count rather than a token in a script).

## Measurements

Verified at HEAD `28adbf6`:

| Fact | Value | Where |
|------|-------|-------|
| axe target-size passing nodes | 63 and 88 at 390x844; 70 at 1280x800 | `A11Y_BASELINE.md` |
| Baseline waived row 4 | 10 nodes at 4.2 × 4.2px | `A11Y_BASELINE.md` row 4 |
| Inactive dot literals | `w-1.5 h-1.5` | `TopicCardFooter.tsx:97`, `:113` |
| **Active dot literals** | `w-4 h-1.5` → **16 × 6px, also failing** | `:96`, `:112` |
| Dot row gaps | `gap-1.5` (6px) `:85`, `:87`; **`gap-1` (4px) `:103`**; container `gap-2.5` `:84` | `TopicCardFooter.tsx` |
| `elementFromPoint` in harness | **absent** (0 matches in `scripts/`) | grep |
| `A11Y_AUDIT_PASS_REPORT` semantics | axe rule-id lookup; unknown id prints 0 nodes | `a11y-audit.sh:49`, `a11y-report.mjs:43` |
| `tests/a11yHitTargets.test.ts` | does not exist | `find tests -name 'a11y*'` |

## Out of scope

Contrast and the alpha ramp (e06s01), zoom (e06s03), the `aria-required-children` finding (e08), and the
desktop branch of `CardMoreMenu`/`SaveButton` (`w-11 h-11`), which already clears both floors by
construction and is graded, not changed.

## Risks

- **The probe could measure a box the finger does not hit.** `elementFromPoint` answers for the topmost
  element; an overlay scrim (`bg-[#10231A]/25` at `RiffleMediaViewer.tsx:1244`) can intercept. Task 1 must
  record whether the probe sees occlusion or only geometry, and say which it reports.
- **Fixing the dots may change the footer's visual rhythm**, which the i01 legibility gates grade. Task 5's
  evidence must include a re-run of `npm run feed:audit` so a contrast regression cannot ride in behind a
  geometry fix.
