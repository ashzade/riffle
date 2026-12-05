# AUDIT — e07s01 (deck-key guard: repeat, IME, contenteditable)

**Range:** `db8efe6..037530d` on `feat/e07s01-deck-key-guard` — 8 commits, 8 files, +405/−71
**Code surface:** `src/components/FeedContainer.tsx` (+28/−2), `tests/deckKeyboardInput.test.ts` (+101, new)
**Verdict:** PASS
**Date:** 2026-07-29

## Look-here-first (churn)

`src/components/FeedContainer.tsx` is the highest-churn source file in the window (169
commits in 90 days per `bp-churn-rank.sh` — specs files dominate raw churn and are not code).
It received the only production edit in this diff, and it is reviewed first below.

## Supply chain & security

- ✓ No new dependencies. Slopcheck not applicable — plan-work tagged "no external packages
  proposed — [OK] by absence" (story spec, Design section).
- ✓ No secrets in the diff (`sk-`, `ghp_`, `AKIA`, password patterns — grep clean).
- ✓ OWASP spot-check: the diff adds a pure predicate and a guard clause. No user data, no
  auth, no external APIs, no interpolation into evaluated source. The predicate reads two
  boolean fields and one tag string off the event; nothing can be injected.
- ✓ `security-review` gate: not run at P2 per verify-work risk scaling; the diff has no
  security surface (no network, no storage, no eval). Stated here per the Red-Flags rule.

## Provenance & metadata

- ✓ The predicate docblock cites the story spec path; both commits carry `Story: e07s01`
  trailers; the ledger and state.yaml record the RED/GREEN pair SHAs.

## Law of Demeter

- ✓ The predicate takes primitives (`event` subset, `targetTag`). The handler reads
  `e.target.isContentEditable`/`.tagName` — immediate neighbors only.

## CONVENTIONS.md compliance

- ✓ All output files under `specs/`. No `gh` calls, no REST API, no docs at project root.

## Scope

- ✓ The diff is the story: predicate + guard routing + contract test + ledger/state/evidence
  bookkeeping. Nothing else was refactored; the help-overlay branch, deck dispatch, and
  vertical movement are untouched (AC4 pins the help branch by source anchor).
- ✓ Discovered defect fixed, not waved away: the verify-work gap (tagName-only target
  computation made the contenteditable clause unreachable in a real browser) was closed in
  place with its own RED/GREEN pair (`da7f24a` → `037530d`) and an 8th contract assertion.
- ✓ Boy Scout on touched files: the gap fix left the handler comment explaining WHY
  (real DOM reports `div`), and the test file explains the AC-to-assertion mapping.

## Types and safety

- ✓ No `any`. The predicate types the event structurally (`{ repeat: boolean; isComposing:
  boolean }`) — narrower than `KeyboardEvent`, which is what keeps it DOM-free and
  unit-testable.
- ✗ (accepted, documented) One `eslint-disable-next-line react-refresh/only-export-components`
  was added (9e535c7). Justification: the story spec pins the predicate to `FeedContainer.tsx`
  and the story verify greps that file for it; the disable is single-line, rule-scoped, and
  carries a reason. Repo precedent: five identical-scoped disables in `App.tsx`, `TopicRow.tsx`,
  `RiffleMediaViewer.tsx`. Lint returns to the 49-warning baseline.
- ✓ No `@ts-ignore`, no `as unknown as` in production code. The test file's
  `as unknown as` cast is on the test-side module handle and is followed by a runtime
  `assert.ok(typeof … === 'function')` — it cannot mask a missing export.

## Test coverage

- ✓ Every new branch is behaviourally tested: the predicate has direct unit tests for all
  five false cases and both true edges (`'div'`, `''`); the wiring is pinned by source-level
  assertions in the repo's established `diveDeeperDcr.test.ts` pattern.
- ✓ Regression proven falsifiable: six in-place mutations each fail exactly the expected
  assertions (recorded in the story verification and session evidence).
- ✓ F.I.R.S.T: fast (ms, no DOM), independent, self-checking via `node:assert/strict`,
  threaded through the public export plus one source pin per wiring rule.

## SOLID and heuristics

- ✓ Single Responsibility: the predicate decides exactly one question; the handler still
  routes. G30 clean.
- ✓ G29 (positive conditionals): the guard reads `if (!shouldHandleDeckNavKey(...))` — the
  negative is the predicate's job, the handler's early return is the established guard shape.
- ✓ G28: the compound condition is encapsulated behind a named function, not inline.
- ✓ No smells named: no duplication introduced (the tag list lives only in the predicate),
  names are specific (`shouldHandleDeckNavKey` greps < 5 hits), comments explain WHY.

## Code style

- ✓ Predicate is 7 lines; the handler delta is 9 lines. Early returns preserved.
- ✗ (pre-existing, not this diff) `FeedContainer.tsx` is 1029 lines — over the 300-line
  guide. The story spec explicitly pins the predicate to this file; splitting the navigator
  is epic-scale work that this story does not propose. Recorded, not actioned.

## Red flags

Self-intersection log, per the gate: I nearly skipped the "no `eslint-disable`" item as
"it's just a lint pragma" — written up above instead with precedent and the spec constraint
that forces it. I also considered not running the browser probe because P2 allows skipping
manual UAT; the probe is what caught the contenteditable gap, which is why the AC3 clause
existed in the first place.

**Verdict: PASS — proceed to request-review.**