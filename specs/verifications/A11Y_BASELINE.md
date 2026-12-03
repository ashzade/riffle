# Accessibility baseline — WCAG 2.2 AA gate

Measured, not remembered. These are the findings `npm run a11y:audit` produces against the served feed
today, each with the source line behind it and the epic that owns fixing it. The file has a second life:
`scripts/lib/a11y-baseline.mjs` parses the **Waived findings** table below, so a row here is what stands
between a red CI job and a gate nobody can turn on. Nothing else in the file is read by code.

The shape is taken from `specs/verifications/FEED_AUDIT_BASELINE.md`, which does this job for the
legibility gate: every row owned, one accepted finding waived **with a reason in the file itself**, and a
test that fails if the waiver quietly becomes a project-wide suppression
(`tests/feedAuditGate.test.ts:511`; the a11y half is `tests/a11yGate.test.ts`).

| Field | Value |
|-------|-------|
| Command | `npm run a11y:audit` (`bash scripts/a11y-audit.sh`) |
| Instrument | axe-core **4.14.1** (`node_modules/axe-core/axe.min.js`, injected after navigation) plus the pixel contrast oracle in `scripts/lib/a11y-contrast-page.js`. Rules are selected by the `wcag2a`, `wcag2aa` and `wcag22aa` tags — AA, which is what ADR-0001 commits to. |
| Target | Both viewports the layout contract ships: **390x844** (phone-first swipe deck) and **1280x800** (the wide read). One browser per viewport, because two tabs on one CDP port is what made `feed-audit.sh` exit 1 with an error that looked like a verdict. |
| Route | `/feed`. Waivers are scoped to the route they were measured on; the Route column is not decorative and a `*` in it waives nothing. |
| Drive | Every viewport is driven with **real input events** on whichever gesture the page answers, after the phone viewport became a real phone (`BUG-2026-12-01T16-00-00Z`: metrics emulation alone left a desktop UA and zero touch points, so the app rendered its wide branch at 390px). The gate presses the declared keys, watches which scroll containers move — the app hides its scrollbars and puts the scroll on an inner `div`, so `document.scrollingElement` is not the answer — and falls back to touch swipes where keys are swallowed. Slide changes are read from **keyboard focus**, because the deck virtualiser keeps one container element across a swipe. Traversal takes full scans mid-drive (`MAX_MID_SCANS=3`) as well as at the ends, since a slide unmounts once it has passed. Landing-page-only grading is what let `BUG-2026-12-01T15-40-00Z` sit behind a green gate. |
| Surfaces | Two named surfaces are graded from pixels on every run, in addition to whatever axe files: `flagship-hint@1280x800=text:flip cards` (the keyboard hint in `SummaryCard`'s wide branch) and `mobile-summary@390x844=text:Key Takeaways` (the phone summary card's source row). Both are anchored by the **copy the reader sees**, not by a colour class: e06 is paid to repaint these surfaces, and a class-string anchor would have stopped grading the hint on the commit that fixed it (`BUG-2026-12-01T16-15-00Z`). Targets are viewport-scoped because the markup is — the hint does not exist below 1024px. A surface promised for a viewport and not measured **fails the run**, with the reason split in three: `no text carried this copy` means the words changed, `no node matched its selector` means the markup moved, `exists but never came on screen` means the run failed to reach it. |
| Frames | The oracle shoots a pair of screenshots around one mutation, so it settles the page first: finite animations and transitions are finished, infinite ones paused. Measuring a fade at 12% opacity reported text as a 4.19:1 violation (`BUG-2026-12-01T20-00-00Z`). |
| Exit code with this baseline applied | **0** — the four findings below are carried by named owners; one new finding, one stale row, or one row whose route widens, is red. |
| Commit under test | `7a24cdd`, against a `tsx server.ts` whose `DATA_DIR` was seeded only from the repo snapshot (74 cards), which is the same starting state CI will have. |
| Date | 2026-12-01 |

## Waived findings

Four rule/surface pairs. Three are pre-existing defects owned by another epic, and one (`target-size`) is
new *coverage* the drive bought rather than a regression. Changing `index.html:97` or
`src/components/TopicCardFooter.tsx:93` belongs to e06; deleting a row when its owner lands is how this
table stays a record rather than a dump.

The flagship hint's contrast row is **gone**, because the finding it waived was fixed: `SummaryCard.tsx:507`
read `text-[#5B6B61]/70`, a translucent wash over whatever gradient the topic painted behind it, and now
carries the DESIGN.md moss token. It measures **5.17:1** against the card ground.

A second contrast row lived here briefly and is also gone: the pixel oracle found the muted-video chip —
`Tap to unmute`, white text on `bg-black/70` over a light video frame — at **1.50:1**. That chip is now
`bg-[#10231A]`, the DESIGN.md ink, so its white text sits on a colour the page paints rather than on
whatever frame happens to be underneath. The gate proved both fixes the same way: it printed `stale
baseline row: color-contrast on /feed was not reported this run; the finding it waives is gone, so delete
the row`.

| # | Rule | WCAG SC | Viewport | Measured | Source | Route | Owner |
|---|------|---------|----------|----------|--------|-------|-------|
| 1 | `meta-viewport` | 1.4.4 | any | `maximum-scale=1.0, user-scalable=no` | `index.html:97` | /feed | e06 (obligation 11) |
| 2 | `nested-interactive` | 4.1.2 | any | 1 node — `div[aria-label="Play video"]` has focusable descendants | `src/components/media/RiffleMediaViewer.tsx:989` | /feed | e07 (obligation 6) |
| 3 | `aria-required-children` | 1.3.1 | 390x844 | 3 nodes — `[role="tablist"]` with no `role="tab"` children | `src/components/TopicCardFooter.tsx:85` | /feed | e08 (obligation 5) |
| 4 | `target-size` | 2.5.8 | 390x844 | 10 nodes — slide-dot buttons render `w-1.5 h-1.5` and measure 4.2px × 4.2px | `src/components/TopicCardFooter.tsx:93`, `:109` | /feed | e06 (obligation 8) |

Row 4 is new coverage, not a regression: the slide dots only exist on cards the drive reaches, and until
this branch the phone pass drove nothing. The same rule passes 88 nodes at that viewport in the same run,
so the row records a specific control, not a broken surface.

Row 3 is the one mapping that is judgement rather than quotation. Obligation 6 is written about the three
overlays' focus containment and names `RiffleMediaViewer.tsx:1358`; it does not mention a `role="button"`
that contains focusable children. It is still the closest obligation, because it is the one about whether
these overlays are operable by keyboard at all, and `nested-interactive` is the same defect seen from the
ARIA side. If e07 decides otherwise, the fix is to widen obligation 6's wording in the ADR, not to leave
the row unowned — which is the mistake this table exists to prevent.

## Measured and passing

Recorded so the next epic inherits numbers rather than assumptions. These rows do **not** waive anything;
they are what the gate reports when a rule ran clean.

| Rule | WCAG SC | Viewport | Measured | Obligation |
|------|---------|----------|----------|------------|
| `target-size` | 2.5.8 | 390x844 | 63 nodes met the 24px threshold | 8 |
| `target-size` | 2.5.8 | 1280x800 | 70 nodes met the 24px threshold | 8 |
| `color-contrast` | 1.4.3 | 390x844 | nodes graded from painted pixels, lowest 5.10:1 — moss `#5B6B61` label ink over the paper/card ground (`.tracking-[0.04em]`), with `#10231A` body over `#FDFCFB` at 16.04:1. Covers `mobile-summary` only: the media fallback is **not graded** at this viewport (BUG-2026-12-03T04-55-38Z) | 2 |
| `color-contrast` | 1.4.3 | 1280x800 | nodes graded from painted pixels, lowest 5.17:1 — the flagship hint, after its `/70` dilution was removed | 2 |
| `target-size` | 2.5.8 | 390x844 | 88 nodes met the 24px threshold | 8 |
| `color-contrast` | 1.4.3 | 390x844 `+noimg` | the degraded pass aborted 37 image requests and the fallback copy never mounted: every media card in `data/contentPool.json` is a video card, so the image-mode panel is unmounted at both viewports. The pass is wired and blind — BUG-2026-12-03T04-55-38Z | 2 |
| text alpha ramp | 1.4.3 | computed | weakest active small ink on the dark chrome: `#F7F5EE/60` → 6.23:1; the ramp floor is 60%, and one disabled label at `/40` (3.17:1) relies on the inactive-component exemption — see DESIGN.md § Text alpha ramp | 2 |

The gradient rows are the difference between this gate and the one e05s01 shipped. ADR-0001 obligation 2 is
about grounds, and `SummaryCard`'s hero text sits on `linear-gradient(180deg,#CFE8D5,#CFE2F4)`: axe cannot
take a colour difference across a gradient, filed all nine nodes as `incomplete`, and the old gate printed
that list and discarded it, which made a green run mean "no opinion". The oracle samples the two pixels —
text visible, text hidden — and diffs them, so those nodes now have ratios.

The planning run recorded **37 and 52** passing target-size nodes; the driven run reports **88** at the
phone viewport alone.
The gap is the drive phase, which did not exist at planning time: pressing through the deck mounts the
slides whose controls the rule then counts. Both numbers are correct for their method; the larger pair is
the one that describes what a reader reaches.

## What this file changes about the verdict

These four rows are live: the moment this file lands, the gate stops calling them red on `/feed`. The run
whose output is quoted above was taken with `A11Y_AUDIT_BASELINE` pointed at a nonexistent path, to record
what the gate reports *without* a baseline; with this file in place the same run exits **0**, printing one
"finding waived by the baseline" line per rule with the owner named inline.

That is the trade this story makes, and it should be read deliberately: a gate that opens red on findings
that predate it is a gate that gets switched off, which is the failure the epic names. The mitigation is
not that the waivers are few. It is that a waived finding is still printed, that each row names an epic, and
that `tests/a11yGate.test.ts` fails if a row's route widens to `*`, if the baseline is emptied while
findings remain, if a row waives a viewport it was never measured on, or if a row goes stale without anyone
noticing.

## Resolutions

- **`incomplete` is no longer a place findings can hide.** The gate grades any node axe files under
  `color-contrast`/`incomplete` from pixels, and any node it cannot grade exits **1** with the words
  "contrast unresolved … the AA promise was not measured". Unresolved contrast is never waivable, in this
  file or any other.
- **A third silence, found on the live app.** axe does not evaluate text outside the viewport and files it
  in *no* bucket at all — not violated, not incomplete, not passed. The flagship hint was one such node:
  mounted at `x=1376` in a 1280-wide viewport. So the gate measures any surface named in
  `A11Y_AUDIT_TARGETS` from pixels regardless of what axe reported. That measurement is unconditional; a
  baseline row can suppress the *finding* but never the *attempt*.
- **SC 1.4.4 had no owner.** Recorded at planning, fixed in the plan rather than the code: ADR-0001
  obligation 11 and the mapping to e06 in `specs/product/SCOPE_LATEST.yaml`, per
  `specs/bugs/BUG-2026-12-01T01-02-42Z__feed-pins-zoom-off-and-no-obligation-owns-it.md`.
- **Translucent ink on the flagship hint.** `BUG-2026-12-01T15-40-00Z` — the gate could not grade the hint
  at all. Closed by the pixel oracle and the drive phase, which measured it at 3.02:1 — the number the
  record predicted. The ink itself is now fixed: `SummaryCard.tsx:507` dropped `text-[#5B6B61]/70` for the
  DESIGN.md moss token, and the same surface measures 5.17:1. ADR-0001 obligation 2 stays open until the
  remaining grounds are checked, but this row's waiver is gone: a baseline row that outlives its finding is
  reported by the gate as `stale baseline row … delete the row` and the run stops covering it.
