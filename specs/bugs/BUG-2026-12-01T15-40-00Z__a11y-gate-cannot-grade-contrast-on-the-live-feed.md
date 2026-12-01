# BUG-2026-12-01T15-40-00Z — the a11y gate cannot grade contrast on the live feed, so a green run would not prove AA

**Date:** 2026-12-01
**Severity:** high
**Priority:** P1
**Scope:** `scripts/a11y-audit.sh`, `scripts/lib/a11y-axe-page.js`; affects ADR-0001 obligation 1 (body text 4.5:1) and e05s02's baseline
**Status:** open — found by the first live run of the gate e05s01 just added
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
