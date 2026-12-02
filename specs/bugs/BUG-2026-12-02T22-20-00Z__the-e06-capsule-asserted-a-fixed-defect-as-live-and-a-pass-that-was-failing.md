# BUG-2026-12-02T22-20-00Z — the e06 capsule asserted a fixed defect as live, and a passing construction that was failing

**Date:** 2026-12-02
**Severity:** high
**Priority:** P1
**Scope:** `specs/epics/e06-legible-text-and-targets/epic.yaml`, `specs/release-plan.yaml`, `specs/state.yaml`
**Status:** fixed — capsule re-measured at slicing, cost corrected, and the false claims struck
**Story:** e06s01, e06s02 (both were written from the corrected capsule)
**anchors:** `src/components/cards/SummaryCard.tsx:507`, `specs/verifications/A11Y_BASELINE.md` (waived row 4), `src/components/TopicCardFooter.tsx:96`, `:97`, `:112`, `:113`

## Symptom

The e06 capsule opened with two claims, each stated as verified at HEAD:

1. `SummaryCard.tsx:507` renders the keyboard-hint copy as `text-[#5B6B61]/70` at 2.98:1 and **fails AA**;
   the capsule made this the epic's flagship case and derived a "nine-percent usable alpha band" from it.
2. Hit targets "clear 2.5.8's 24px and the 44px house rule **by construction**" — `after:` padding on
   28px and 36px circles — with the only risk being that a future change might shrink the painted circle.

Claim 1 is false at the commit being sliced. The line reads `text-[#5B6B61]` with no alpha; `/70` was
removed by `e39b96c`, the commit that landed e05s02. `specs/verifications/A11Y_BASELINE.md` records the
surface in its **measured and passing** table at 5.17:1, with the note "after its `/70` dilution was
removed". Claim 2 is false in a way the capsule could not see because it reasoned about CSS instead of
measuring: baseline row 4 in the same file already records **10 nodes failing `target-size` at 4.2 × 4.2px**
from the slide dots, and the active dot (`w-4 h-1.5`, `TopicCardFooter.tsx:96`, `:112`) measures 16 × 6px and
fails both floors as well.

## Evidence

Measured at HEAD `28adbf6` by direct file inspection, then cross-read against the baseline the same repo
maintains:

| Capsule claim | Reality at HEAD | Where proven |
|---|---|---|
| `SummaryCard.tsx:507` is `text-[#5B6B61]/70`, 2.98:1, failing | `text-[#5B6B61]`, full strength, 5.17:1, **passing** | `SummaryCard.tsx:507`; `git log -S'text-[#5B6B61]/70'` → `e39b96c`; `A11Y_BASELINE.md` measured-and-passing |
| nine-percent band governs the summary card | band was computed over `bg-white/75`, painted at `IntroCard.tsx:138`, `:306`, not on `SummaryCard` | `e05s01-accessibility-gate-tracer.md` records the same discrepancy |
| hit targets pass by construction | 10 nodes fail at 4.2 × 4.2px; active dot 16 × 6px | `A11Y_BASELINE.md` waived row 4; `TopicCardFooter.tsx:96`, `:97`, `:112`, `:113` |
| `RiffleMediaViewer.tsx:1304` fails at 4.34:1 | the surface **is** bad but was never measured — hex arithmetic over one gradient stop, and no graded surface reaches it | `scripts/a11y-audit.sh:61` names two surfaces; `a11y-drive.mjs` never opens a media viewer |

Three further planning SoT defects surfaced while slicing, recorded here rather than in separate files
because none blocks a story:

- `specs/state.yaml` handoff still named `scope-work` and a branch that had already landed. `SCOPE_LATEST.yaml`
  carried e06 in `in_scope` and the capsule said `next_skill: slice-tasks`, so following the handoff would
  have re-scoped an epic that was already scoped.
- `A11Y_BASELINE.md`'s measured-and-passing table carries **two rows for the same rule/SC/viewport triple**
  (`target-size` 2.5.8 390x844 at 63 nodes and at 88 nodes), one of them a stale measurement left beside its
  replacement. Assigning the cleanup is e06s02 task 7.
- The capsule's own cost was wrong: it declared 5 BCP for work that requires two instruments that do not
  exist. Re-costed to 8, which moves its WSJF from 2.0 to 1.25.

## Why this happened

The capsule was accurate when it was written and nothing re-checks a capsule before slicing it. Between
writing and slicing, e05s02 landed — and e05s02's whole job was to fix and then *measure* exactly the
surface the capsule used as its flagship example. The plan therefore drifted by being correct at the wrong
time, and the drift was invisible because the capsule cites source literals (`text-[#5B6B61]/70`) where the
baseline cites measurements. A reader comparing the two documents sees a contradiction only if they open
both.

The second half is the same error one level down. `existing_state` was re-measured; `hit_targets` was reasoned
about from CSS, and its conclusion — "passes by construction, nothing checks the construction" — was stated in
the same document that already recorded ten failing nodes. The capsule contradicted its own evidence file
because the claim about construction came from reading components and the claim about failing nodes came from
running the gate, and nobody put them in one sentence.

## Impact

Had the capsule been trusted, e06s01 would have opened by darkening ink on a surface that already passes,
its acceptance criterion would have been unfalsifiable in the direction that matters, and the epic would have
been costed at 5 BCP for work that needs a hit-area probe and a zoom arm first. Worse, the second failure —
the one that is real — was described as already measured when in fact no run in the repository's history has
ever measured it, which is the "green run that graded nothing" shape this branch exists to close.

## Fix

- `epic.yaml` gained a `slicing_verification` block naming all three corrections with their provenance, and
  `existing_state`/`hit_targets`/`design_system_gap` were rewritten to separate *worked example* from *live
  work*.
- The surviving contrast case is now framed as **unmeasured** rather than measured, and e06s01 task 3 is the
  measurement, ordered before the fix.
- e06s02 names both dot states and the real gap values (`gap-1.5` at `:85`/`:87`, `gap-1` at `:103`), and its
  task 4 cannot be satisfied by editing a class string.
- Costed 8 BCP in both `epic.yaml` and `specs/release-plan.yaml`, WSJF recomputed to 1.25 by the same formula
  the other entries use, with the note explaining the drop. Order within i02 is unchanged and remains
  dependency-driven rather than strict WSJF — e09 scores 2.5 and is still listed last because it has nothing
  to grade until e05's gate exists.
- Two new epic constraints turn the specific failures into rules: no story may grade a control by class-name
  matching *including in its verify command*, and every verify command must be able to fail before the work
  and pass after it.

## Prevention

- **Re-measure a capsule at slicing, not at authoring.** `slice-tasks` reads `existing_state` claims as
  inputs; where a claim names a source literal, the literal is re-read at the commit being sliced and where
  it names a ratio, the baseline row is re-read. This epic's capsule is the proof that a
  "verified at HEAD" note decays the moment another branch lands.
- **A capsule's prose must not contradict the baseline file it cites.** If `existing_state` says a class of
  control passes and the baseline records failing nodes for that class, the measurement wins and the capsule
  is stale until rewritten. e06s02 task 7 makes the baseline's own duplicate row a tracked defect so the rule
  has somewhere to be checked.
- **Slices are graded by whether their checks can fail.** Three of the planning draft's verify commands were
  rejected by measurement rather than inspection: one returned a count and exited 0 regardless of content
  (`grep -vc`), one chained with `;` so the deciding assertion's exit code was discarded, and one asserted
  the absence of a Tailwind literal while its own acceptance criterion forbade grading by class name.
  A note on method: `grep -q 'w-1.5 h-1.5' file && exit 1 || true` *does* fail correctly, because `exit`
  terminates before `||` is evaluated — that one was expected to be broken and testing proved it sound,
  which is why the rule is "run it" rather than "read it".

## Related

- `BUG-2026-12-01T16-40-00Z` — preflighting everything except the harness (a claim about a tool that was not
  checked against the tool).
- `BUG-2026-12-02T19-35-00Z` — the freshness assertion blind to a page the SoT dropped (an assertion that
  could not fail in the direction it existed to catch).
- `BUG-2026-12-01T01-02-42Z` — a measured defect with no owner; this record is its mirror, a claimed defect
  with no existence.
