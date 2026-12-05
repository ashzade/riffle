# Story e09.1 — One seam owns reduced motion, and the reader path consults it

**type:** dev
**risk:** P2
**context:** domain
**bcps:** 3
**spec:** `e09s01-motion-seam.md`
**tasks:** `e09s01-tasks.yaml`
**epic:** e09 · **delta:** MODIFIED · **depends_on:** none

## 1. Business narrative

ADR-0001 obligation 3 requires that the motion policy be stated once in CSS, not re-decided per call
site. Verified at HEAD (`docs/slice-e09-motion-policy`, main `1645ac0` + slice commits): there is
nothing to consolidate *into*. No `src/hooks/useReducedMotion.ts`, no `REDUCED_MOTION_QUERY`, no
shared convention class. The preference is re-decided at three unrelated mechanisms:

1. Raw `window.matchMedia('(prefers-reduced-motion: reduce)')` inlined twice in
   `src/components/FeedContainer.tsx` — `:302` (help-overlay close timing) and `:479`
   (topic-advance loader skip). These gate **behaviour**, not just visuals.
2. Tailwind's `motion-reduce:` variant, six usages — `FeedContainer.tsx:948`,
   `LoadingSlide.tsx:127`, `RiffleMediaViewer.tsx:1046`, `:1224`, `:1260`, `:1261`.
3. A hand-maintained class list inside the `@media (prefers-reduced-motion: reduce)` block at
   `src/index.css:190` (drifted from the capsule's `:150`), which disables exactly
   `.riffle-skeleton-shimmer` and `.riffle-dot-pulse`.

The gap the mechanisms leave is specific: **nine animated surfaces in the reader path are in none
of the three** — the two drawer entrances (`SavedDrawer.tsx:49` `animate-[riffle-drawer-up_...]` +
`md:animate-[riffle-drawer-left_...]`, `App.tsx:1445` `animate-[riffle-drawer-up_...]`) and seven
bare `animate-spin` loaders (`App.tsx:1357`, `SummaryCard.tsx:132/:182/:208/:422`,
`TopicCardFooter.tsx:149`, `WideCardFooterControls.tsx:55`, `CardMoreMenu.tsx:130`,
`CardOverflowMenu.tsx:241`). The critic pass (agent_team run r1) found the seven spinners; the
capsule knew only of the drawers.

This story ships the user-visible half: a reader with the OS preference set stops seeing the drawer
entrances move and the loaders stop spinning, and the policy stops being re-decided per call site.
The rendered-page proof is e09s02.

## 5. Zoom-out (module purpose, callers, contracts)

The seam is new; the modules it touches are not.

- **Purpose.** `src/hooks/useReducedMotion.ts` answers one question — *may this surface animate?* —
  in one place, exportable both as a JS predicate/hook and as a declarable class convention.
- **Callers.** `FeedContainer` (close timing, loader skip, one transition utility), `LoadingSlide`,
  `RiffleMediaViewer` (four utilities), `SavedDrawer` and `App` (drawer entrances), plus the seven
  spinner sites. The stylesheet block at `index.css:190` is the CSS half of the same policy.
- **Contracts preserved.** (a) Under reduced motion the help-overlay close stays **synchronous** —
  the capsule records the timed close at `FeedContainer.tsx:303`; the seam may change where the
  answer comes from, never what the branch does with it. (b) The topic-advance loader skip keeps
  skipping. (c) `prefers-reduced-motion` is named in at most two files in `src/` — the seam module
  and `index.css` (task 4's count verify enforces exactly 2). (d) The unused `motion`
  (framer-motion) dependency is **not** the seam — no import of it is introduced.

## 6. Constraints and alternative flows

- One convention, two halves: a class name the stylesheet block disables (CSS declarable) and a
  predicate the timing sites call (JS callable). Both live in the seam module.
- A single CSS rule cannot reach Tailwind arbitrary-value `animate-[...]` utilities unless every
  such site adopts the shared class — so task 3 is a cross-file convention change, not a
  stylesheet edit (the capsule's `why_the_seam_is_the_work` prediction, confirmed at HEAD).
- No new dependency. The seam is ~20 lines of hand-written code; `useLayoutMode.ts` is the
  existing hook convention this file follows (`src/hooks/`).
- Slopcheck: `motion@^12.23.24` in package.json — **[SLOP]** for this story (zero imports in
  `src/`, and adopting a 100 kB animation runtime to answer one boolean is exactly the
  multiplication the epic exists to remove). No new packages proposed: `[OK]` by absence.

## Requirements

- **R1 [ADDED].** Given a fresh module `src/hooks/useReducedMotion.ts`, then it exports the media
  query string, a non-hook predicate, a hook, and the convention class name — and `tests/motionSeam
  .test.ts` passes against a stubbed `matchMedia`.
- **R2 [MODIFIED].** The two FeedContainer reads route through the seam.
  - *Before:* `FeedContainer.tsx:302` and `:479` each inline
    `window.matchMedia?.('(prefers-reduced-motion: reduce)')`; the reduced-motion close runs
    synchronously (`:303`) while the normal close waits a 180 ms timer.
  - *After:* both resolve through `prefersReducedMotion()`; the reduced-motion close is still
    synchronous — a source-level test fails if the branch regresses to a timer.
- **R3 [MODIFIED].** Every presentation consumer routes through the convention.
  - *Before:* six `motion-reduce:` variant usages, two drawer entrances as bare
    `animate-[riffle-drawer-*_...]` arbitrary utilities, seven bare `animate-spin` loaders, and a
    stylesheet block disabling two unrelated classes.
  - *After:* no `motion-reduce:` variant, no bare `animate-` utility, and no arbitrary-value
    animation remains in the reader path; every animated surface carries the convention class,
    which the single `@media` block disables.
- **R4 [MODIFIED].** The stylesheet owns the CSS half once.
  - *Before:* `index.css:190` disables `.riffle-skeleton-shimmer` and `.riffle-dot-pulse` only;
    dead classes `.animate-soft-bounce` (`:85`) and `.bg-fade-in` (`:99`) exist with zero usages.
  - *After:* the block disables every convention-named class; the two dead classes and their
    keyframes are deleted; `prefers-reduced-motion` appears in exactly two files in `src/`.
- **R5 [ADDED].** Given `tests/motionPolicy.test.ts`, then it fails on a raw `matchMedia`
  re-introduction, a re-added `motion-reduce:` variant, an `animate` utility without the
  convention class, or a reduced-motion close that regresses to a timer. Each assertion is proven
  by re-introducing its defect on a scratch copy (the e01s01 negative-test discipline).

## 17. Acceptance Criteria

AC1 is R1 (the seam exists and its unit test passes). AC2 is R2 (grep shows the seam consulted and
the raw read gone from FeedContainer; the timer regression is caught by R5's test). AC3 is R3
(task 3's `&&`-chained grep verify: no `motion-reduce:`, no arbitrary drawer animation, no `animate-`
line in the reader path without the convention class). AC4 is R4 (exactly 2 files in `src/` name the
media feature). AC5 is R5 (the contract test runs green, and its four assertions were each proven
to fail on their defect).

## Implementation Steps

1. Create the seam at `src/hooks/useReducedMotion.ts` — export `REDUCED_MOTION_QUERY`,
   `prefersReducedMotion()` (SSR-safe non-hook predicate), `useReducedMotion()`, and the
   convention class name (`riffle-motion`). No import of the `motion` package. Ship
   `tests/motionSeam.test.ts` with a stubbed `matchMedia`.
   → verify: `bash -c 'test -f src/hooks/useReducedMotion.ts && grep -q "prefers-reduced-motion" src/hooks/useReducedMotion.ts && node --import tsx --test tests/motionSeam.test.ts'`
2. Route the two FeedContainer reads (`:302`, `:479`) through `prefersReducedMotion()`. The
   reduced-motion close branch keeps its synchronous close; the timed branch keeps its timer.
   → verify: `bash -c 'grep -q "prefersReducedMotion" src/components/FeedContainer.tsx && ! grep -q "matchMedia?.(.prefers-reduced-motion" src/components/FeedContainer.tsx'`
3. Route every presentation consumer through the convention: replace the six `motion-reduce:`
   variants; convert the two drawer entrances (`SavedDrawer.tsx:49`, `App.tsx:1445`) from
   arbitrary-value utilities to named classes carrying the convention; put all seven
   `animate-spin` loaders under the same convention.
   → verify: `bash -c '! grep -rq "motion-reduce:" src/components src/App.tsx && ! grep -rq "animate-\[riffle-drawer" src/components/SavedDrawer.tsx src/App.tsx && { ! grep -rn "animate-" src/components src/App.tsx | grep -v "riffle-motion" | grep -q .; }'`
4. Extend the `@media` block at `index.css:190` to disable every convention-named class, keep the
   two existing rules, and delete `.animate-soft-bounce` and `.bg-fade-in` with their keyframes.
   → verify: `bash -c '[ "$(grep -rl "prefers-reduced-motion" src | wc -l | tr -d " ")" = "2" ]'`
5. Write `tests/motionPolicy.test.ts` pinning the convention (R5's four assertions), each proven
   to fail on a scratch copy before being restored.
   → verify: `bash -c 'node --import tsx --test tests/motionPolicy.test.ts'`
6. Run the preflight and confirm the built stylesheet carries the convention classes (Tailwind
   arbitrary values are inert without the build — the e05s01 caveat).
   → verify: `bash -c 'npm run typecheck && npm run lint && npm test && npm run build'`

## Verification Script (Step-by-Step)

1. `npm run build`, then `npm run dev`, open the feed, and open the OS-level "reduce motion"
   preference (System Settings → Accessibility → Display → Reduce motion on macOS; DevTools →
   Rendering → Emulate CSS media feature prefers-reduced-motion: reduce is the quick path).
2. Open the saved drawer: it appears instantly, with no slide-up or slide-left movement.
3. Trigger any loader (card menu, summary expansion, deep link): spinners are visible but static.
4. Close the help overlay while reduced motion is on: it closes instantly (no 180 ms wait); with
   reduced motion off it keeps its timed close.
5. `npm run a11y:audit` still exits 0 (this story changes no contrast or geometry).

## Out of scope

The rendered-page gate (e09s02), frame sampling, the cream page ground, and any decision to remove
the unused `motion` dependency from package.json (recorded as a constraint here; removal is a
separate cleanup decision).

## Risks

- **The convention-class grep (step 3) could over-match.** Any `animate-` occurrence without the
  class fails the verify — that is deliberate, but it means step 3 must touch *every* site found
  by `grep -rn "animate-" src/` at execution time, not just the nine counted at slicing. Detect
  early by running the grep before editing; the count is the work list.
- **A spinner that renders only conditionally may escape a casual manual check.** The contract
  test (step 5) is the real guard, not the eyeball pass in the verification script.
- **Deleting the dead CSS could break a test fixture.** `tests/fixtures/` is checked for
  `animate-soft-bounce`/`bg-fade-in` references before deletion (grep in step 4's work, not its
  verify — the verify is the file-count gate).

## Status

- executed: tasks 1–5 complete, all `status: passing` in the e45s06 ledger; the seam, consumer
  routing, convention conversion, CSS block, and the mutation-proofed contract test all landed
  on `feat/e09s01-motion-seam` (4 commits: RED/GREEN pairs)
- evidence: `tests/motionSeam.test.ts` 6/6, `tests/motionPolicy.test.ts` 5/5 with four injected
  defects each proven to fail the suite, full `npm test` 602 run / 598 pass / 0 fail / 4 skip,
  typecheck + lint clean, `npm run build` green, `a11y:audit` exit 0
- next: `e09s02` — the rendered-page gate, depends on this story