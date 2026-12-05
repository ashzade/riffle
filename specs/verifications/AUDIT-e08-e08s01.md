# AUDIT — e08s01 (every deck is named; the heading outline gate)

**Range:** `c81301d..a9ccb29` on `feat/e08s01-heading-outline` — 4 code commits, 9 files
**Code surface:** `src/components/TopicRow.tsx` (+10/−1: sr-only deck h2 + section aria-labelledby),
card h1→h3 demotions (`NarrativeHookCard` x5, `StatementTwistCard` x5, `SummaryCard` x2, classNames
untouched), `scripts/lib/heading-outline-page.js` (new probe), `scripts/lib/a11y-audit-run.mjs`
(`headingRule` + `gradeHeadingOutline`), `scripts/a11y-audit.sh` (HEADING_SRC/FIXTURE wiring),
`tests/headingOutline.test.ts` (new, 6 pins), `tests/fixtures/headingOutline.unguarded.html` (new)
**Verdict:** APPROVED
**Date:** 2026-12-05

## Review path — why in-parent

The mandated `bp-review-graph.json` run (`agent_team` r3) launched but both lanes (`ui-design-critic`,
`bp-architect-critic`, local omlx/Qwen4-35B) thrashed for ~15 minutes in
`context_overflow_recovering` / `progress-watchdog error` with zero artifacts; the run was cancelled as
stuck work. The critique pass was executed in-parent per the repo convention, with the full diff read
end-to-end. Same shape as the BUG-2026-12-02T14-10-00Z lesson: an unproductive graph is recorded, not
promised around.

## UI/UX lane (impeccable lens)

- ✓ **No visual change.** Every card edit is a tag-name swap (`<h1>`→`<h3>`) with `className`, `title`,
  and children byte-identical; the deck heading is `sr-only`. `npx impeccable detect` on the four
  changed UI files: 0 anti-patterns, 2 advisory color notes pre-existing at `TopicRow.tsx:599`
  (untouched lines).
- ✓ **Hierarchy is now correct, not just flat.** Inside a deck section: sr-only `<h2>` deck heading →
  `<h3>` card titles. The demotion skipping `<h2>` for card titles is the right depth because the deck
  h2 now owns that level.
- ✓ **Boundary audible at swipe.** Each `TopicRow` section resolves `aria-labelledby` to
  `deck-heading-${topic.id}` — one deterministic id per row, always rendered, so the reference never
  dangles.
- ✓ `aria-hidden` duplicates and status surfaces (LoadingSlide headline) excluded structurally, and the
  wide-viewport run proved the exclusion logic against the real rendered page (not a fixture guess).

## Architecture/spec lane

- ✓ **Scope:** exactly the story's decision table; `TopicHeader` untouched (orphaned, decision
  recorded); no DOM restructure, no list semantics (capsule constraint 1 honored — the carousel's
  single-child-per-row DOM is byte-unchanged).
- ✓ **The gate can fail.** Mutation-proven twice against the shipped probe shape:
  `A11Y_HEADING_MUTATION=1` → exit 2 on both viewports, naming 2 unnamed sections + 1 card h1.
- ✓ **Harness failure ≠ clean.** Probe install failure, load timeout, and zero-inspected each exit 1;
  the graded line comes from the probe's own return value, never the axe reporter.
- ✓ **Regression coverage:** `tests/headingOutline.test.ts` (6 pins, RED-proven first), mutation
  fixture, opt-outs in the two fixture-driven gate tests are explicit `A11Y_HEADING_PROBE: '0'` — a
  real audit never sets it (shell defaults `1`).
- ✓ No new dependencies; no `any` in the TS diff; named exports preserved; secrets scan clean
  (diff touches no env/token paths).
- ✓ Conventional Commits with `Story: e08s01` trailers; RED (`c81301d`) precedes GREEN (`3647d4a`).

## Findings acted on during the run

1. Wide viewport caught LoadingSlide's `role="status"` h1 — resolved structurally in the probe
   (`inStatusSurface`), pinned in the test (`a9ccb29`), not by string-matching headlines.
2. Mutation re-proven after the probe change (`/tmp/e08s01-mutation2.log`) so the final shape of the
   gate is the shape that was proven red.
