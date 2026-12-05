# AUDIT — e07s02 (focus containment: one seam, three overlays, focus returned)

**Range:** `047d4e9..2860a12` on `feat/e07s02-focus-containment` — 10 commits, 12 files, +465/−44
**Code surface:** `src/hooks/useFocusTrap.ts` (+142, new), `tests/focusContainment.test.ts` (+220, new),
`src/components/SavedDrawer.tsx` (+29/−?), `src/components/FeedContainer.tsx` (+17), `src/components/CardMoreMenu.tsx` (+14),
`src/components/media/RiffleMediaViewer.tsx` (+13), `src/App.tsx` (+4), `src/components/CardOverflowMenu.tsx` (+5)
**Verdict:** PASS
**Date:** 2026-12-05

## Look-here-first (churn)

Per `bp-churn-rank.sh`: `src/App.tsx` (60 commits/90d) and `src/components/FeedContainer.tsx` (51)
are the hot files in this diff and are reviewed first. Both deltas here are small and surgical:
App only passes a `restoreFocusTo` callback; FeedContainer only appends the registry guard after
the untouched help branch.

## Supply chain & security

- ✓ No new dependencies. Playwright-core was used for the browser probe from `/tmp` and never
  entered the repo.
- ✓ No secrets in the diff (`sk-`, `ghp_`, `AKIA`, password patterns — grep clean).
- ✓ OWASP spot-check: the seam manipulates focus, `inert`, and an in-memory Set. No user data,
  no network, no eval, no interpolation. The overlay registry holds no untrusted input.

## Provenance & metadata

- ✓ Commit messages follow Conventional Commits; every implementation commit carries a
  `Story: e07s02` trailer; no Co-authored-by footers (`git log` scan clean).
- ✓ RED/GREEN pair recorded: `b7498f5` (failing predicate contract) → `ec3ab8b` (implementation).
- ✓ Ledger flips only after the task's verify command exited 0; state.yaml handoff updated.

## Law of Demeter

- ✓ The hook takes a container getter and flat primitives; consumers pass callbacks, not objects
  they own. The registry guard is a module-level function call in FeedContainer — one hop.
- ✓ Consumers never reach into the seam's internals (`tabbableIn` etc. stay unexported except
  the predicate the contract pins).

## CONVENTIONS.md compliance

- ✓ Named exports only; no `any` on public API types. Options interface is fully typed.
- ✓ Output files under `specs/`; no root-level docs.
- ✓ Never touched `data/` by hand; no direct commits to `main`.

## Scope

- ✓ The diff is the story: one seam, three wirings, one routing guard, two menu focus returns,
  contract tests, bookkeeping. The help-overlay key branch, deck dispatch, and vertical movement
  are untouched — a source pin asserts the guard sits AFTER the help branch.
- ✓ Discovered gaps fixed in place: `CardOverflowMenu` restored focus on Escape but not on item
  activation, and `CardMoreMenu` did not restore at all; both fixed in `5f91e46` with contract pins.
- ✓ Negative discipline proven, not asserted: removing the drawer trap, dropping inert, or
  dropping the modal restore each fails `tests/focusContainment.test.ts` (17/1 vs 18/0 restored).

## Types and safety

- ✓ No `any`, no `@ts-ignore`, no `as unknown as` in production code.
- ✓ TS-native `HTMLElement.inert` (5.9.3 lib) — no feature-detect shim.
- ✓ Deferred container getters avoid the TDZ/portaling hazards found during wiring (viewer modal
  portals to `document.body`; the getter is resolved when the effect runs).

## Test coverage

- ✓ Pure predicate (focus cycling) unit-tested DOM-free; seam wiring pinned by source-level
  assertions in the repo's established pinning pattern; registry behavior unit-tested.
- ✓ F.I.R.S.T: fast (ms), independent, self-checking via `node:assert/strict`, one assertion set
  per AC with the mutation battery proving falsifiability.
- ✓ Headless-Chromium probe: 15/15 checks across all three overlays (focus-in, Tab containment,
  inert set/released, deck frozen, Escape close, restore-to-trigger/poster).

## SOLID and heuristics

- ✓ Single Responsibility: the seam owns containment; consumers only declare identity
  (container, initial focus, restore target). G30 clean.
- ✓ Open/Closed: a fourth overlay joins by calling the hook — no consumer-side trap code
  (pinned by the "no per-overlay Tab re-implementation" test).
- ✓ No duplication: Tab-cycling math lives only in the seam; the menus' restore uses one
  shared shape.

## Code style

- ✓ Hook is ~140 lines with a docblock citing the story spec; early returns preserved.
- ✓ Comments explain WHY (portaling, inert-before-restore ordering, deferred getters).
- ✗ (pre-existing, not this diff) `FeedContainer.tsx` remains over the 300-line guide; splitting
  the navigator is epic-scale work this story does not propose. Recorded, not actioned.

## Red flags

Self-intersection log: the first mutation attempt "removed" the drawer trap by commenting out the
call — the comment still contained the pinned needle and the test stayed green, which would have
been a false negative-discipline claim. Re-run with a real removal (call renamed) before claiming
falsifiability. Also, the help overlay's restore is the one AC2 path the probe cannot directly
observe (opener is the `?` keypress, not an element); recorded in the verify yaml rather than
claimed as observed.

**Verdict: PASS — proceed to release (solo-git land).**