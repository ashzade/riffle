# AUDIT — e08s03 image alternatives (review runs r5/r6)

Date: 2026-12-06. Branch: `feat/e08s03-image-alternatives` (base 3fbddea).
Graph: `bp-review-graph.json` copy at `.bp-review-e08s03.graph.json` — `ui-design-critic` and
`bp-architect-critic` (spec-audit lane) in parallel, read-only children. Parent error note:
the first launch (r5) carried unsubstituted `{{CHANGED_FILES}}` task placeholders; ui-critique
correctly returned BLOCKED, was relaunched as r6 with the explicit scope. spec-audit ran in r5.

## Lane 1 — ui-design-critic: VERDICT: PASS (r6), Nielsen 37/40

Attribute-only diff (three values) — zero rendered pixels touched at 390x844; all Nielsen
deductions are contract-pinning gaps, not UI. Findings and disposition:

| # | Finding | Disposition |
|---|---------|-------------|
| P2-1 | Pin-test hole: `role="button"`/`tabIndex={0}` unpinned — dropping the role keeps every test green while ADR row 3's claim rots | **FIXED** — `mediaAltPolicy.test.ts` now asserts both attributes inside the img block carrying the label (4b7277d) |
| P2-2 | ADR omitted the second consumer of the button-name string: `a11y-audit.sh`'s frozen `View full uncropped image: The Voynich Manuscript` control holds only while the pinned hook lacks `mediaCaption` | **FIXED** — ADR Consequences names the consumer and the re-freeze condition (4b7277d) |
| P3-1 | Guard scans `.ts/.tsx` only; `createElement('img')` evades it (false-green direction) | **FIXED** — guard extended to `.js/.jsx` + `createElement('img')`; this immediately exposed two live surfaces (`utils/share.ts:88,196` export bitmaps), decided as ADR row 5 (decorative, transient, offscreen) with `aria-hidden` on the export host |
| P3-2 | Decorative pin is attribute-order-sensitive (benign false-red direction) | **LOGGED** — failure direction is red-never-green; papercut deferred |
| P3-3 | Dialog name (`Full image view: …`) vs img alt ladder divergence unadjudicated | **FIXED** — ADR row 4 records the divergence as intentional: the dialog names the view, not the asset |
| P3-4 | White focus-visible outline on arbitrary photographic pixels may dip under SC 1.4.11 contrast | **LOGGED** — pre-existing, not in this diff; queued for backlog |

The critic verified every ADR `file:line` anchor and the pipeline claims at HEAD independently
(`types/index.ts:37`, `wikipediaService.ts:143,286,449`, `feedService.ts:211,419`, captions in
the shipped pool) — all accurate.

## Lane 2 — spec-audit (bp-architect-critic): VERDICT: REJECTED (1 mandatory) → fixed

Verified: ADR factual accuracy (line anchors exact at HEAD; 492 captions in the pool), the
RED/GREEN provenance, and the guard's real mechanism. The mandatory fix: both the ADR
Consequences bullet and the guard's failure message claimed an ADR-row edit clears the guard,
but the guard asserts a literal count and does not read the ADR — an over-promise a future
maintainer would discover only at red.

| # | Fix | Disposition |
|---|-----|-------------|
| 1 | Guard-clearing contract overstated | **FIXED** — both texts now state the real two-step mechanism (ADR row + guard count update), bdb3179 |
| adv | Capsule said `mediaCaption ?? card.title`; impl/ADR use `\|\|` | **FIXED** — capsule wording synced, bdb3179 |
| adv | Guard residual-risk clause silent on `createElement`/CSS/SSR escape | **FIXED** — clause updated; after the P3-1 extension it now covers tags + createElement, 4b7277d |
| adv | `state.yaml` release record stale (`e04s04` "pending") | **FIXED** — synced to its landing commit `96bf760`, bdb3179 |

## Post-fix validation

- `npx tsx --test tests/mediaAltPolicy.test.ts` — 4/4 pass (five-surface contract)
- Mutation proof: subject ladder reverted → fail; poster `aria-hidden` dropped → fail; fifth `<img>`
  in `src/components/tmp/` → fail; file restored, 4/4 green
- `npm run typecheck` / `npm run lint` — clean (0 errors); `npm test` — 644 pass / 0 fail
- `bash scripts/a11y-audit.sh` — exit 0, no-drag 6/6 both viewports, re-run after the share.ts
  host `aria-hidden` (`/tmp/e08s03-audit2.log`)

**Overall: APPROVED after fixes.** spec-audit's mandatory fix and all four actionable ui-critique
items are applied on this branch; the two logged items (order-sensitive decorative pin, focus
outline contrast) are pre-existing or benign-direction, queued, not dismissed.