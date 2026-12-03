# Story e06.1 — Muted text clears its own ground, and the gate can see the ground it cannot reach

**type:** dev
**risk:** P2
**context:** ops
**bcps:** 3
**spec:** `e06s01-legible-grounds.md`
**tasks:** `e06s01-tasks.yaml`
**epic:** e06 · **delta:** MODIFIED · **depends_on:** none

## 1. Business narrative

ADR-0001 obligation 2 commits the reader surface to WCAG 1.4.3 on every ground the app actually paints —
including gradient and translucent grounds, where the source literal is not the colour a reader sees. The
epic capsule named two failures. One is already gone; the other is real but invisible.

The capsule's flagship case was `SummaryCard.tsx:507` at `text-[#5B6B61]/70`, computed at 2.98:1. Verified
at HEAD: the line is now full-strength `text-[#5B6B61]` — the `/70` was removed in `e39b96c`, the commit
that landed e05s02 — and the baseline records the flagship hint measuring **5.17:1** in its
measured-and-passing table. **No story cuts that line.** The capsule asserted a fixed defect as live, which
is the same failure class this branch just spent six commits closing in the gates.

The second case survives. `RiffleMediaViewer.tsx:1305` renders the media-unavailable fallback as
`text-[#5B6B61]` over `getCategoryGradient(category)`, whose default stop is `from-[#CFE8D5]`
(`categoryGradients.ts:9`), with two radial washes layered at `:1306` inside a `bg-[#10231A]` frame. The
capsule's `4.34:1` is hex arithmetic over one stop and cannot describe that stack; the painted ground is
darker than any stop in it. So the first act of this story is to **measure the ground, not re-derive it**.

The reason no measurement exists is a gap in the gate, and it is the real subject of this story.
`scripts/a11y-audit.sh:61` grades exactly two named surfaces — `flagship-hint@1280x800=text:flip cards` and
`mobile-summary@390x844=text:Key Takeaways`. The drive (`scripts/lib/a11y-drive.mjs`) dismisses onboarding
and presses arrows; it never opens a media viewer, so **the fallback is never on screen during an audit and
nothing can fail on it.** A defect the epic assumes is graded has never been measured.

Three routes to that surface were considered and two are closed by fact: every one of the 106 cards in
`data/contentPool.json` carries an `imageUrl`, so a fresh snapshot never renders the fallback naturally,
and `data/mediaFailures.json` is consumed by `contentPool.reresolveFailedMedia` to *replace* dead media —
it is not a switch that forces the degraded state. Hand-editing `data/` is forbidden. So the gate reaches
the fallback the way it reaches everything else: through the browser, by failing the image request.

## 5. Solution and main flow

1. Add a request-interception arm to the audit harness (`Network.setRequestInterception` or `Fetch.enable`
   over CDP — `grep -rn 'Network\.\|Fetch\.' scripts/lib` returns nothing today, so this is new code, in
   `scripts/lib/`, not in the app). For one named card it aborts the image response, which drives
   `imageFailed` (`RiffleMediaViewer.tsx:232`, set via the `<img>` error path at `:696`) and renders the
   fallback deterministically.
2. Name the surface by the copy the reader sees — `media-fallback@390x844=text:Media Unavailable` — never by
   a colour class. This is the standing lesson of `BUG-2026-12-01T16-15-00Z`: a class-string anchor stops
   grading the moment the fix lands, so the gate would go quiet on the exact commit it exists to police.
3. Measure the painted ground and record ink, ground, and ratio in `e06s01-tasks.yaml` evidence **before**
   any colour changes. The capsule's nine-percent band is not an input here: it was computed against a
   `bg-white/75` ground that appears at `IntroCard.tsx:138, :306`, not on this surface.
4. Fix the ink on the measured ground, choosing between darkening the gradient stop, promoting the text to
   forest-ink, and adopting a ramp value (ADR-0001's open question). The choice is recorded as a decision.
5. Write DESIGN.md's **first text-alpha rule**. Verified: DESIGN.md speaks of alpha only for borders,
   shadows, surfaces and one icon-button ground (`:99`, `:100`, `:168`, `:179`, `:192`) and never for text.
   The rule's worst case comes from the measured inventory below, not from a hex table.
6. Retire the answered baseline rows so the next epic inherits a number rather than an assumption.

## 6. Constraints and alternative flows

- Contrast figures come from the **rendered page at 390x844** and name the effective ground. Source literals
  are inadmissible evidence.
- The cream page ground stays waived (`BUG-2026-11-27T22-20-00Z`, `SCOPE_LATEST.yaml` out_of_scope). This
  story does not reopen it.
- Unresolved contrast exits 1 and is **unwaivable** (`BUG-2026-12-01T15-40-00Z`), so an unreachable surface is
  red, not green — which is what makes task 1's fail-closed behaviour testable.
- Tailwind arbitrary values are inert without the built stylesheet, so a standalone fixture cannot carry the
  ramp check; the assertion runs against the built app (`e05s01-tasks.yaml` records this caveat).
- No new dependency. axe-core 4.14.1 and Chromium already exist; interception is a CDP call on the existing
  connection.

## Requirements

- **R1 [ADDED].** Given the served feed at 390x844 with the media-unavailable fallback reached, then `npm run
  a11y:audit` prints a measured ratio and the effective ground for `text:Media Unavailable`, and exits **2**
  while the ink fails. The criterion must be able to fail before the fix.
- **R2 [ADDED].** Given the same surface after the ink change, then it measures ≥ 4.5:1 with the ground stated as a
  painted colour, and the run exits 0.
- **R3 [ADDED].** Given a run where the fallback never came on screen, then the gate exits non-zero with the "exists
  but never came on screen" reason. Verified at HEAD `8f25ac5`: the string is produced by `reportRequiredSurfaces` in
  `scripts/lib/a11y-audit-run.mjs:183`, and that function already returns the count the caller exits
  non-zero on — R3 is about the *new* surface being registered, not about inventing the mechanism.
- **R4 [MODIFIED].** DESIGN.md's alpha discipline.
  - *Before:* alpha is declared for borders (`DESIGN.md:99`), shadows (`:100`), surfaces (`:168`, `:179`) and
    one icon-button ground (`:192`). No rule states an alpha for text.
  - *After:* a text-alpha ramp with a named measured floor, and no text alpha below the ramp floor remains in
    the reader surface.
- **R5 [ADDED].** Given the already-fixed `SummaryCard.tsx:507`, then `flagship-hint@1280x800` still measures
  ≥ 4.5:1 after the ramp lands. Regression guard, not new work.

## 17. Acceptance Criteria

AC1 is R1 (fails today, provably: the surface is absent from `A11Y_AUDIT_TARGETS` and the drive cannot open
a media viewer). AC2 is R2. AC3 is R3, pinned by a fixture the way `tests/fixtures/a11yGate.fold.html` pins
the fold case. AC4 is R4. AC5 is R5.

## Implementation Steps

Ordered so the measurement (step 6) precedes the ink change (step 7) and the design rule (step 8) follows
both: a ramp floor derived before the measurement would be the capsule's error again.

1. Give `openPage` an interception arm. Add an optional `intercept` option to
   `openPage(port, width, height, intercept)` in `scripts/lib/a11y-instrument.mjs`, enabled **before**
   `Page.navigate`, and return the number of aborted requests on the page handle so a run that intercepted
   nothing can say so instead of passing. Protocol facts, read from
   `devtools-protocol/json/browser_protocol.json` (v1.3) rather than assumed: `Fetch.enable` takes
   `patterns?: RequestPattern[]` and its description states *"A request will be paused until client calls
   one of failRequest, fulfillRequest or continueRequest/continueWithAuth"* — so an unresolved pause hangs
   the page load and `waitForPage(…, "page load")` would time out; `RequestPattern.urlPattern` accepts
   `*`/`?` wildcards and omitting it means `*`, which is why the pattern must be narrow;
   `Fetch.failRequest` requires `requestId` and `errorReason`, and `Network.ErrorReason` includes `Failed`.
   The handler subscribes with the existing `cdp.on("Fetch.requestPaused", …)`, which `makeCdp` already
   dispatches by method name.
   → verify: `grep -q 'Fetch\.enable' scripts/lib/a11y-instrument.mjs && grep -q 'Fetch\.failRequest' scripts/lib/a11y-instrument.mjs`
2. Put the arm behind one env switch, defaulting to off. `A11Y_AUDIT_FAIL_IMAGE_URLS` is a
   comma-separated list of URL substrings, exported by `scripts/a11y-audit.sh` next to the other
   `A11Y_AUDIT_*` knobs and read by `scripts/lib/a11y-audit-run.mjs`, which converts each entry into a
   `*<entry>*` pattern with `resourceType: "Image"`. Scope is `/api/proxy-image` only — videos go to
   `/api/proxy-video` (`RiffleMediaViewer.tsx:953`) and killing those would test the video branch, not the
   image fallback. The report line prints the counter.
   → verify: `grep -q 'A11Y_AUDIT_FAIL_IMAGE_URLS' scripts/a11y-audit.sh && grep -q 'A11Y_AUDIT_FAIL_IMAGE_URLS' scripts/lib/a11y-audit-run.mjs`
3. Prove the arm changes what the page paints, with no dev server. Add
   `tests/fixtures/a11yGate.imageFallback.html`: an `<img src="/api/proxy-image?url=x">` whose `onerror`
   replaces it with text that reads `Media Unavailable`, run through the gate with
   `A11Y_AUDIT_TARGETS='fallback@390x844=text:Media Unavailable'` and the switch on. The fixture proves the
   mechanism — that aborting an image request reaches the DOM error path and the anchor then resolves —
   before any of it depends on app data. Browser-backed, so it skips with a reason locally and fails under
   CI, per the three rules at the top of `tests/a11yGate.test.ts`.
   → verify: `test -f tests/fixtures/a11yGate.imageFallback.html && DATA_DIR=/tmp/riffle-test-a11y LOG_DIR=/tmp/riffle-test-a11y node --import tsx --test tests/a11yGate.test.ts --test-name-pattern 'image interception'`
4. Register the real surface. Append `media-fallback@390x844=text:Media Unavailable` to
   `A11Y_DEFAULT_TARGETS` (`scripts/a11y-audit.sh:61`) and default `A11Y_AUDIT_FAIL_IMAGE_URLS` to
   `proxy-image` for the phone viewport only, so the wide pass keeps loading its media. Anchored by copy
   because the story is paid to recolour the node: a class-string anchor stops grading on the commit that
   fixes the class (`BUG-2026-12-01T16-15-00Z`). The fallback renders **inline** in the card
   (`StatementTwistCard.tsx:160`, `NarrativeHookCard.tsx:415`) — there is no viewer to open, so no new drive
   gesture is needed.
   → verify: `grep -q 'media-fallback@390x844=text:Media Unavailable' scripts/a11y-audit.sh`
5. Make an unreachable fallback red, not skipped. `reportRequiredSurfaces` already exits non-zero and names
   the reason, so what this step adds is the pin: a test that the *fallback* label specifically produces
   `exists but never came on screen` when the switch is off and the arm is not enabled. Three distinct
   reasons already exist in that function; the third is the one this story introduces a surface for.
   → verify: `grep -q 'Media Unavailable' tests/a11yGate.test.ts && DATA_DIR=/tmp/riffle-test-a11y LOG_DIR=/tmp/riffle-test-a11y node --import tsx --test tests/a11yGate.test.ts --test-name-pattern 'fallback surface'`
6. Measure, and record it in this file before changing colour. Run the gate against the served app at
   390x844 and write down the `ink … on ground …` pair and ratio for both fallback nodes — the 11px label
   (`RiffleMediaViewer.tsx:1312`) and the 12px sentence (`:1315`) — whose inherited ink is `#5B6B61` on the
   container at `:1305`. This replaces the capsule's 4.34:1, computed as hex arithmetic over one gradient
   stop while ignoring the two radial washes at `:1306` and the `bg-[#10231A]` frame at `:1234`.
   → verify: `bash -c 'npm run a11y:audit >/tmp/e06s01.measure 2>&1; grep -q "media-fallback on screen" /tmp/e06s01.measure && grep -qE "measured [0-9.]+:1 \(floor 4.5:1\), ink" /tmp/e06s01.measure'`
7. Change the muted ink against the measured ground, and record which option ADR-0001's open question took.
   Scope stays on the fallback branch; the cream page ground remains waived
   (`BUG-2026-11-27T22-20-00Z`, `SCOPE_LATEST.yaml` out_of_scope). The run must go from exit 2 to exit 0.
   → verify: `bash -c 'npm run a11y:audit >/tmp/e06s01.audit 2>&1; rc=$?; grep -q "media-fallback on screen" /tmp/e06s01.audit && [ $rc -eq 0 ]'`
8. Write the first text-alpha rule in `DESIGN.md`. Derive the floor from the step-6 measurement and the
   inventory of 17 `text-[…]/NN` sites, separating ink on light grounds (`#5B6B61`, `#10231A`) from ink on the
   dark video chrome (`#F7F5EE` ×11, `#CFE8D5` ×6) where the ground is not the card. Tailwind arbitrary values
   are inert without the built stylesheet, so the rule is checked against the built app, never a bare fixture.
   → verify: `grep -qiE 'text alpha|alpha ramp' DESIGN.md && grep -q '4.5:1' DESIGN.md`
9. Retire answered rows and add measured-passing rows to `specs/verifications/A11Y_BASELINE.md`, then re-run
   the i01 gates. Assert against table rows (`^|` + pipes), not prose: the same words appear in narrative
   above the tables, and a prose match makes a verify that can never fail.
   → verify: `bash -c '! awk "/^## Waived findings/,/^## Measured and passing/" specs/verifications/A11Y_BASELINE.md | grep -qE "^\|.*color-contrast"' && npm run check > /tmp/riffle-e06s01-check.log 2>&1

## Verification Evidence

Degraded ground under the fallback text (obligation 3), measured from painted pixels with image traffic killed at the
protocol, on the deep-linked image card the degraded pass is pinned to:

| Element | Ink | Painted ground | Measured | Floor |
|---------|-----|----------------| -------- | ----- |
| `Media Unavailable` (11px label) | `#5b6b61` | `#eaf0e7` | 4.87:1 | 4.5:1 |
| `Reading the text instead.` (12px) | `#5b6b61` | `#e9f0e7` | 4.86:1 | 4.5:1 |

Obligation 4 therefore changed no ink: the premise was a hex-arithmetic 4.34:1 that never described the painted
ground, and the real numbers clear AA. The one genuinely sub-floor site in the ramp's band stays
`RiffleMediaViewer.tsx:962` at 3.17:1, recorded with its owner rather than folded into this story.

Closing the surface cost three harness bugs, all of them ways for a red gate to look green; the account is in
`specs/bugs/BUG-2026-12-03T04-55-38Z__the-media-fallback-surface-the-gate-was-told-to-grade-never-mounts.md`.

## Verification Script

Per-task `verify:` commands are in the tasks file. The story-level check is the gate itself:

```
npm run a11y:audit
```

which must exit 0 with the fallback surface measured, not merely named.

## Measurements

Verified at HEAD `28adbf6` by direct file inspection, then re-checked and extended at HEAD `8f25ac5` during
planning (no colour was measured here — that is step 6):

| Fact | Value | Where |
|------|-------|-------|
| Capsule premise 1 | **already fixed** — no `/70`, recorded 5.17:1 | `SummaryCard.tsx:507`; `A11Y_BASELINE.md` measured-and-passing |
| Capsule premise 2 | live but **unmeasured** | `RiffleMediaViewer.tsx:1305` over `categoryGradients.ts:9` |
| Surfaces graded today | 2 (`flagship-hint@1280x800`, `mobile-summary@390x844`) | `scripts/a11y-audit.sh:61` |
| Cards with media in snapshot | **106 of 106** — fallback never renders naturally | `data/contentPool.json` |
| `mediaFailures.json` role | re-resolution, not a degraded-state switch | `server/mediaFailureLog.ts:9-18` |
| Text-alpha sites in `src/` | **17** | grep `text-[…]/NN` across `src/**/*.tsx` |
| Weakest text alphas | `/40` ×1, `/60` ×3, `/70` ×2 | `RiffleMediaViewer.tsx:962`; `:1102`, `:1150`, `App.tsx:1452`; `:963`, `App.tsx:1452` |
| Ramp targets (light ink) | `#F7F5EE` ×11, `#CFE8D5` ×6 | full inventory in `e06s01-tasks.yaml` |
| Media viewer mount shape | **inline per card** — no modal to open, so no new drive gesture | `StatementTwistCard.tsx:160`, `NarrativeHookCard.tsx:415` |
| Image request path | same-origin `/api/proxy-image?url=` (videos: `/api/proxy-video`) | `src/utils/imageProxy.ts:19`, `server.ts:614` |
| Interception semantics | `Fetch.enable` pauses each match *"until client calls one of failRequest, fulfillRequest or continueRequest"*; unresolved pause hangs the load | `devtools-protocol/json/browser_protocol.json` v1.3 |
| Three target states already reported | on screen / hidden ("exists but never came on screen") / no-match | `scripts/lib/a11y-audit-run.mjs:174`, `:183` |
| Waived `color-contrast` row | **already gone** — retired by e01s02; both rows sit under Measured and passing | `A11Y_BASELINE.md:36`, `:71`, `:72` |
| `npm run check` composition | **includes `a11y:audit`** — so registering this surface turns the scope gate red until the ink clears | `package.json` (`check`) |
| Land gate composition | `npm run compliance` does not exist, so `land-branch.sh` runs `npm test`; `a11yGate.test.ts` overrides `A11Y_AUDIT_TARGETS` in every case, so a new default target cannot break the land gate | `scripts/land-branch.sh:117-134`, `tests/a11yGate.test.ts:140` |

## Out of scope

Hit-target geometry (e06s02), reader zoom (e06s03), the cream page ground, colour-tokenisation, and
`TopicCardFooter.tsx:85`'s `role="tablist"` (e08, obligation 5).

## Risks

- **Interception may not drive `imageFailed` the way a real 404 does.** The fallback needs the `<img>` error
  path (`:696`) or an empty `effectivePosterSrc` (`:414`). Step 3 proves the flag flips on a fixture before
  step 6 trusts it on the app; if aborting a
  request leaves the viewer in a loading state, the story's premise is wrong and it stops rather than
  shipping a surface that measures nothing.
- **Steps 4 through 7 cannot land apart.** `npm run check` already embeds `npm run a11y:audit`, so the moment
  step 4 appends `media-fallback@390x844` to `A11Y_DEFAULT_TARGETS`, the scope gate fails on the ink this story
  exists to fix, and it stays failed until step 7. The land gate is `npm test`, which pins `A11Y_AUDIT_TARGETS`
  per fixture and therefore stays green throughout — the red window is real but invisible to
  `land-branch.sh`. Land 4–7 as one commit so `main` never carries a failing `check`.
- **The ramp rule touches surfaces this story does not measure.** Sixteen `#CFE8D5` sites are on dark video
  chrome, where a phone-viewport contrast measurement is not available. The rule is written for what was
  measured; unmeasured surfaces are recorded as remaining risk, not silently passed.

## Status

- landed: `tasks: 1, 2, 3, 4, 5, 6` — the degraded surface mounts, is driven to, and is graded from pixels at
  both viewports; the ramp's bottom rung is set from measured composites
- next: `e06s02` — measured hit targets (37 nodes under the 24x24 floor, worst 4.2x4.2px)
- gate: `npm run a11y:audit -- --fail-on any` exits 0 with `media-fallback on screen` at 390x844 and 1280x800
