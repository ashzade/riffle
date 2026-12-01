# BUG-2026-12-01T15-40-00Z — the a11y gate cannot grade contrast on the live feed, so a green run would not prove AA

**Date:** 2026-12-01
**Severity:** high
**Priority:** P1
**Scope:** `scripts/a11y-audit.sh`, `scripts/lib/a11y-axe-page.js`; affects ADR-0001 obligation 1 (body text 4.5:1) and e05s02's baseline
**Status:** fixed — measured from pixels on the live app; the 3.02:1 flagship finding is now carried by
**Story:** e05s01 (found), fixed in e05s02 (`fix/a11y: grade named surfaces from pixels`, 458b6b1)
**Follow-up:** e05s02 also waived that finding by ratio in `specs/verifications/A11Y_BASELINE.md`, so the
gate is green while e06 owns the palette; and it cannot yet grade the hint at 390x844 — see
`BUG-2026-12-02T09-30-00Z__the-gate-never-grades-below-the-fold-surfaces-on-mobile.md`
**Story:** e05s01 (the gate), e05s02 (the baseline that inherits this)
**Anchors:** `scripts/lib/a11y-axe-page.js` (`incomplete` is reported, never counted), `specs/adr/ADR-0001-accessibility-posture.md`

## Symptom

First run of the new gate against the real app, `A11Y_AUDIT_URL=http://localhost:3000/feed`:

```
a11y: 390x844 — findings present: meta-viewport (moderate) — 1 node(s)
a11y: 390x844 — findings present: scrollable-region-focusable (serious) — 1 node(s)
a11y: 390x844 — 1 incomplete check(s), not counted as findings: color-contrast(9)
a11y: 1280x800 — findings present: meta-viewport (moderate) — 1 node(s)
a11y: 1280x800 — 1 incomplete check(s), not counted as findings: color-contrast(12)
```

The gate exits 2 today, but not because it measured contrast. It exits 2 because of `meta-viewport`.
The contrast promise — the first obligation in ADR-0001 and the reason e06 exists — is in `incomplete`,
and `incomplete` is deliberately excluded from the verdict.

axe returns `incomplete` rather than a violation because it cannot resolve the background under text that
sits on gradient grounds: the colour is not a static DOM property. Planning measured the same 9 nodes and
the same reason. So on the live surface the gate grades nothing about contrast at all.

**Consequence:** once e06/e08 remove the `meta-viewport` and `scrollable-region-focusable` findings, this
gate will print `clean — no WCAG AA findings` and exit 0 while every contrast claim on the feed remains
unverified. That is the exact shape initiative i02 exists to close, reintroduced by the gate itself.

## Second gap: surfaces behind interaction are never reached

`flagship-hint absent from DOM (not graded)` is printed at **both** viewports, including 1280x800. That is
correct — and it is weaker than it looks. The flagship hint lives on the summary slide, which is only
rendered after the reader advances cards; the cold `/feed` HTML contains no `5B6B61` ink at all
(`curl -s http://localhost:3000/ | grep -c 5B6B61` → `0`). Planning reached it by driving the app, not by
loading a URL.

So the one measurement the story's acceptance names — "the flagship hint is graded and its ratio lands
within 0.05 of 3.02:1" — is not produced by the gate as written. It needs the gate to navigate to the
summary slide first.

## Reproduction

```bash
npm run dev
A11Y_AUDIT_URL=http://localhost:3000/feed bash scripts/a11y-audit.sh   # exit 2, contrast is in incomplete
```

## Proposed fix

Two independent changes; neither is a wording tweak.

1. **Make unmeasured contrast a non-pass.** If `color-contrast` appears in `incomplete`, the run must not
   exit 0. Which code it exits with is a real decision: 2 calls an ungradeable page a violation, 1 calls
   the run undecidable. Recommendation: exit 1 with the wording "contrast unresolved on N node(s); the
   AA promise was not measured", because the gate's job is to distinguish *clean* from *unknown*, and it
   already refuses to call an ungraded page clean when axe itself is missing. Then resolve the unknown by
   grading contrast the way `scripts/dcr-inflation-measure.mjs` and the render-contract suite already do —
   pixel readback through CDP `Page.captureScreenshot` — for nodes axe cannot decide.
2. **Drive the app before scanning.** Reuse the interaction harness the render-contract tests already have
   to reach the summary slide at each viewport, so the flagship hint exists by the time axe runs.

## Why this is filed rather than fixed here

Both fixes change what "green" means for the gate, and e05s02 is the story that turns the gate's output
into a recorded baseline with named owners and a CI job. Landing a baseline on top of a gate that silently
skips its headline rule would freeze the wrong number. The gap is recorded here so e05s02 cannot be
planned as if the gate already enforces contrast.

## Verification — fixed on `fix/e05s02-contrast-pixel-oracle`

Both halves landed, and the acceptance number was hit on the live feed.

**Measured, not skipped.** `bash scripts/a11y-audit.sh` against `http://127.0.0.1:3000/feed` at 1280x800,
after driving the deck 20 presses:

```
a11y: 1280x800 — drove the deck 20 press(es) — every required surface was on screen, after dismissing onboarding
a11y: 1280x800 — flagship-hint on screen
a11y: 1280x800 — contrast graded from pixels for a named surface: p[class*="text-[#5B6B61]/70"]
                 measured 3.02:1 (floor 4.5:1), ink #8c9790 on ground #ffffff
  p[class*="text-[#5B6B61]/70"] — measured 3.02:1 (floor 4.5:1) — ink #8c9790 on ground #ffffff
                 across 550 glyph pixel(s)
exit=2
```

3.02 against the recorded expectation of 3.02 ± 0.05, with the predicted ink `#8c9790` on the predicted
ground `#ffffff`. axe independently reports the same node at 3.02, which is the cross-check: the oracle
reads painted pixels, axe reads a colour model, and here they agree. The gate exits 2 where it used to
exit 0. Reproduced on two consecutive runs with identical output.

**Unmeasured contrast can no longer pass.** Three verdicts, each pinned by a fixture in
`tests/a11yGate.test.ts`: graded-and-failing → 2, graded-and-passing → 0, ungradeable → 1 with the wording
"contrast unresolved … the AA promise was not measured", and `reportVerdict` is the only function that can
say "clean".

**Three findings the live app added to the original diagnosis.** The record proposed pixel readback and
driving; the live app turned those into:

1. **A third silence, worse than the gradient.** axe files off-viewport text in *no* bucket — not
   violations, not incomplete, not passes — because it does not evaluate it at all. Measured directly: the
   hint sat at x=1376 in a 1280-wide viewport. So the gate measures any surface named in
   `A11Y_AUDIT_TARGETS` from pixels regardless of what axe reported, instead of only chasing axe's
   `incomplete` list.
2. **"Mounted" is not "reachable".** The deck virtualises, so the hint entered the DOM long before the
   reader could see it. The drive phase stops on a node being fully inside the viewport; the oracle
   re-scrolls a node into the captured viewport or refuses to grade it, because sampling pixels a screenshot
   never contained would print a confident, invented ratio.
3. **Axe's verdict on this node is timing-dependent** — reported in one live run, filed nowhere in the
   next, same code. That is the argument for the unconditional named-surface measurement above.

**Also fixed, unrequested:** the run previously printed `clean` and `not counted as findings` in the same
breath when the oracle found an ungradeable node, and read `drivenTargets` *after* the ~15s axe pass, which
scrolls as it runs — one live run printed "every required surface was on screen" and "flagship-hint not on
screen" back to back.

**Preflight:** 541 tests, 537 pass, 0 fail, 4 skipped; `npm run typecheck` clean; `npm run lint` 0 errors
(49 pre-existing warnings, none in the a11y scripts).
