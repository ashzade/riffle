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
| Surfaces | Every named surface is graded from painted pixels on every run. Four are declared: `flagship-hint@1280x800=text:flip cards`, `mobile-summary@390x844=text:Key Takeaways`, and `media-fallback` in the image-killed pass at **both** viewports (`+noimg`). Anchors are the **copy the reader sees**, never a colour class: e06 is paid to repaint these surfaces, and a class-string anchor would have stopped grading the hint on the commit that fixed it (`BUG-2026-12-01T16-15-00Z`). Targets are viewport-scoped because the markup is. A surface promised for a viewport and not measured **fails the run**, with the reason split in three: `no text carried this copy` (the words changed), `no node matched its selector` (the markup moved), `exists but never came on screen` (the run failed to reach it). |
| Frames | The oracle shoots a pair of screenshots around one mutation, so it settles the page first: finite animations and transitions are finished, infinite ones paused. Measuring a fade at 12% opacity reported text as a 4.19:1 violation (`BUG-2026-12-01T20-00-00Z`). |
| Side effects | The gate **observes; it does not edit.** Its image interception makes the viewer report a media failure, and the server answers that report by persisting the asset as broken and re-resolving the card; the drive's presses do the same through telemetry, metrics, bookmarks and media signals. Measured before the guard: one `bash scripts/a11y-audit.sh` rewrote `data/contentPool.json`, `mediaFailures.json`, `feedDecisions.json`, `analytics.json`, `metrics.json`, `mediaIndex.json` and `userSignals.json`. So the next run measured a deck the last run had edited — `feedDecisions.json` feeds the very ordering the next pass is served — and a developer running the gate at a desk wrote analytics for a device nobody owns. The six write endpoints are answered `204` at the protocol in every pass (`stateMutatingPatterns` in `scripts/lib/a11y-instrument.mjs`, method-checked so the `GET` half of `/api/bookmarks` still works); `a11y: ... state-mutating request(s) silenced` prints the count, and a run that silenced none has stopped guarding. |
| Exit code with this baseline applied | **0** — the four findings below are carried by named owners; one new finding, one stale row, or one row whose route widens, is red. |
| Commit under test | `7a24cdd`, against a `tsx server.ts` whose `DATA_DIR` was seeded only from the repo snapshot (74 cards), which is the same starting state CI will have. |
| Date | 2026-12-01 |

## Waived findings

Three rule/surface pairs, all pre-existing defects owned by another epic. A fourth — `target-size` at
390x844, the slide dots — was deleted when e06s02 landed: the dots now measure 24x24 in the driven pass and
nothing about them is waived any more. Deleting a row when its owner lands is how this table stays a record
rather than a dump, and the instrument that proved the fix is the one described under "Measured hit boxes".

The flagship hint's contrast row is **gone**, because the finding it waived was fixed: `SummaryCard.tsx:507`
read `text-[#5B6B61]/70`, a translucent wash over whatever gradient the topic painted behind it, and now
carries the DESIGN.md moss token. It measures **5.17:1** against the card ground.

A second contrast row lived here briefly and is also gone: the pixel oracle found the muted-video chip —
`Tap to unmute`, white text on `bg-black/70` over a light video frame — at **1.50:1**. That chip is now
`bg-[#10231A]`, the DESIGN.md ink, so its white text sits on a colour the page paints rather than on
whatever frame happens to be underneath. The gate proved both fixes the same way: it printed `stale
baseline row: color-contrast on /feed was not reported this run; the finding it waives is gone, so delete
the row`.

A row that used to sit at the top of this table is gone, and the gate is what said so. `meta-viewport` (SC
1.4.4, owner e06 obligation 11) waived `index.html:97`'s `maximum-scale=1.0, user-scalable=no`. Removing the
two suppressions made the finding stop being reported, and the run then printed `stale baseline row:
meta-viewport on /feed was not reported this run; the finding it waives is gone, so delete the row` — the
row was retired because the defect left, not because the file was edited. What replaced the waiver is a
measurement: the gate now renders the page at 200% and reports what it measures there, recorded below.

| # | Rule | WCAG SC | Viewport | Measured | Source | Route | Owner |
|---|------|---------|----------|----------|--------|-------|-------|
| 1 | `nested-interactive` | 4.1.2 | any | 1 node — `div[aria-label="Play video"]` has focusable descendants | `src/components/media/RiffleMediaViewer.tsx:989` | /feed | e07 (obligation 6) |
| 2 | `aria-required-children` | 1.3.1 | 390x844 | 3 nodes — `[role="tablist"]` with no `role="tab"` children | `src/components/TopicCardFooter.tsx:85` | /feed | e08 (obligation 5) |

Row 2 is the one mapping that is judgement rather than quotation. Obligation 6 is written about the three
overlays' focus containment and names `RiffleMediaViewer.tsx:1358`; it does not mention a `role="button"`
that contains focusable children. It is still the closest obligation, because it is the one about whether
these overlays are operable by keyboard at all, and `nested-interactive` is the same defect seen from the
ARIA side. If e07 decides otherwise, the fix is to widen obligation 6's wording in the ADR, not to leave
the row unowned — which is the mistake this table exists to prevent.

Row 1 stays scoped `any`, and the reason is a measurement, not a preference. e06s03's runs saw the video
card's focusable descendants at `1280x800` on some runs and at `390x844` on others, because which slide the
served deck lands on depends on the shuffle the server hands back. Scoping the row to the desktop viewport
turns the narrow pass red the day the video card is served there — which is the same finding, waived at one
size and counted at the other. The consequence is the opposite noise: a run in which no video card is served
at a viewport prints `stale baseline row: nested-interactive … was not reported this run`. That warning is
informational — it exits 0 — and it is the honest reading: the card was not on the deck, not that e07 fixed
it. When the row goes stale on *every* viewport in a row, that is the moment to delete it, and the gate says
so.

## Measured and passing

Recorded so the next epic inherits numbers rather than assumptions. These rows do **not** waive anything;
they are what the gate reports when a rule ran clean.

| Rule | WCAG SC | Viewport | Measured | Obligation |
|------|---------|----------|----------|------------|
| `color-contrast` | 1.4.3 | 390x844 | nodes graded from painted pixels, 6 of them, lowest **5.10:1** — moss `#5B6B61` label ink over the paper/card ground (`.tracking-[0.04em]`), with `#10231A` body over `#FDFCFB` at 16.04:1. The media fallback is graded at this viewport too, in the `+noimg` pass — see the row below | 2 |
| `color-contrast` | 1.4.3 | 1280x800 | nodes graded from painted pixels, lowest 5.17:1 — the flagship hint, after its `/70` dilution was removed | 2 |
| `target-size` | 2.5.8 | 390x844 / 1280x800 | axe found no node below 24px in the driven pass. Its node count is **not** recorded here: axe reads the border box and ignores a control's `::after`, so it cannot see a padded target at all, and the same rule reported 63, 70, 77, 83 and 90 nodes across five runs of the same page. The number the epic is graded against is the measured one below | 8 |
| hit boxes measured | 2.5.8 | 390x844 | 16 controls — **0 below 24px, 0 below 44px, 0 unmeasurable** — of 95 pressable elements on the page; the other 79 are off the audited fold | 8 |
| hit boxes measured | 2.5.8 | 1280x800 | 11 controls — **0 below 24px, 0 below 44px, 0 unmeasurable** — of 77; 66 off the audited fold | 8 |
| `color-contrast` | 1.4.3 | 390x844 `+noimg`, 1280x800 `+noimg` | the degraded media state, measured from composite pixels on every run: the fallback's caption **5.17:1** (floor 4.5:1), moss `#5B6B61` on the `bg-surface/90` overlay `RiffleMediaViewer.tsx:1055`. SummaryCard's own dark degraded panel is the same copy over `#1A1814`; its pale ink is `#F7F5EE/70` → `#8B967F`, **5.41:1**, computed in DESIGN.md § Text alpha ramp because the anchor resolves the viewer's overlay first | 2 |
| `meta-viewport` / zoom | 1.4.4 | 390x844, 1280x800 | the page is rendered at 200% by `Emulation.setPageScaleFactor` and measured in **device** pixels, because pinch zoom does not relayout: text boxes come back **145.86px vs 72.93px** at 390x844 and **211.13px vs 105.56px** at 1280x800 — exactly 2.00x both — with `scrollWidth − innerWidth = 0`, the drive's own travel probe still moving, and 13 and 11 controls measured over the zoomed page with 0 below either floor. Text is measured in device pixels on purpose: the CSS-computed height is unchanged by page scale, and an arm that read CSS px would print `72.93px vs 72.93px` and call that 200% | 11 |
| text alpha ramp | 1.4.3 | computed | weakest active small ink on the dark chrome: `#F7F5EE/60` → 6.23:1; the ramp floor is 60%, and one disabled label at `/40` (3.17:1) relies on the inactive-component exemption — see DESIGN.md § Text alpha ramp | 2 |

The gradient rows are the difference between this gate and the one e05s01 shipped. ADR-0001 obligation 2 is
about grounds, and `SummaryCard`'s hero text sits on `linear-gradient(180deg,#CFE8D5,#CFE2F4)`: axe cannot
take a colour difference across a gradient, filed all nine nodes as `incomplete`, and the old gate printed
that list and discarded it, which made a green run mean "no opinion". The oracle samples the two pixels —
text visible, text hidden — and diffs them, so those nodes now have ratios.

### Measured hit boxes

axe's `target-size` reads `getBoundingClientRect()`. It does not resolve `::after`, so a control whose padding
comes from a pseudo-element — every circle in `TopicCardFooter`, the media chrome's `after:` targets — is
graded by its border box, and a control that clears 24px there is invisible to the 44px floor DESIGN.md
asserts. e06s02 replaced the trust with a probe: it walks outward from the border box in half-pixel steps and
stops where the page stops answering on the control's behalf, which is the box a press actually lands in.

Two properties of that measurement belong in the record because both were assumed wrongly during planning:

- **A border is subtracted from a pseudo-element's reach.** `::after` resolves its insets against the padding
  box, so `after:-inset-1` on a 1px-bordered 36px circle reaches 3px past the border box, not 4: a 42px target
  where the source comment claimed 44. The comment at `TopicCardFooter.tsx:63` said otherwise until this
  branch; the probe is what corrected it.
- **A neighbour that paints over the padding takes the press.** The same 42px circle lost 11px of reach where
  a sibling's opaque background covered it, and `clip-path` on an ancestor cut reach without clipping the
  border box at all. Both are reported on the finding line, because "the padding is not there" and "the
  padding is covered" need different fixes.

The floors are chosen from semantics — ARIA `role` first, then `aria-controls`/`aria-expanded`, then `role`
attributes, then the element's own pointer region, then whether it is inside a `[role="tablist"]` — and never
from a class name. That ordering is the reason the two dot rows could be graded at all: both live one element
below the `role="tablist"` that makes them tabs, and a `closest('[role=tablist] > *')` test graded them as
44px pills, which would have failed the run for the wrong reason. Controls that clear the floor they are
graded against produce no line; controls below it produce a finding that fails the run through the baseline,
the waivers, and the exit code like any other rule.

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
