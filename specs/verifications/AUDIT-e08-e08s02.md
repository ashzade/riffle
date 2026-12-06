# AUDIT — e08s02 no-drag pass (review graph r4)

Date: 2026-12-06. Branch: `feat/e08s02-no-drag-surface` (base commit f042010).
Graph: `bp-review-graph.json` copy at `.bp-review-e08s02.graph.json`, run **r4** —
`ui-design-critic` (Impeccable gate review) and `bp-architect-critic` (architecture/spec gate)
in parallel, read-only children (read/grep/find/ls). Both lanes succeeded this run
(the e08s01 r3 thrash did not recur, after an initial progress-watchdog scare).

## Lane 1 — ui-design-critic: VERDICT: NEEDS_POLISH

Gate/harness code, not reader UI; the gradeable surface in scope is the mutation fixture.
Nielsen 34/40. Findings and disposition:

| # | Finding | Disposition |
|---|---------|-------------|
| P1 | `a11y-audit.sh` aggregation: viewport-1 findings (exit 2) + viewport-2 clean overwrote `EXIT_CODE=0` — green CI on a red gate, pre-existing since e39b96c but voiding the exit-2 contract the no-drag rule now rides | **FIXED** — clean arm now fires only from `overall -eq 0`; pinned structurally in `tests/a11yGate.test.ts` ("keeps the 0/1/2 contract distinct"); full a11yGate suite re-run 31/31 green against the fixed shell |
| P2 | media surface can drop silently on poster/copy drift (`no-drag-page.js` detection keys) | **FIXED** — `tests/noDragSurface.test.ts` now pins the `Retry loading the media` copy the probe keys on; copy drift fails the test instead of shrinking the probe population |
| P3 | `fail_image_urls_for` dead `case` arm with a comment contradicting the code (`a11y-audit.sh:118-127`) | **LOGGED** — pre-existing, outside this story's diff; queue for quick-fix |
| P3 | help-overlay assertion coupled to `introCadenceAndHelpGesture` flag | **LOGGED** — flag defaults `true` (`feedConfig.ts:223`) and is pinned by `tests/v1Audit.test.ts` / `v1Alignment.test.ts`; failure direction is red-never-green. Deferred per fix-or-log ladder |
| P3 | stale opt-out comment (`tests/a11yGate.test.ts:47-49`) | **FIXED** — comment now names all three opt-out passes (motion, heading, no-drag) |
| P3 | `gradeHitTargets(instrument, null)` undeclared arg (`a11y-audit-run.mjs:160,170`) | **LOGGED** — pre-existing call shape, outside this story's diff; queue with the architect-critic's out-of-scope items |

## Lane 2 — bp-architect-critic: VERDICT: REJECTED (3 fixes) → all applied

Verified clean: probe contracts hold against shipped DOM (`?` window listener at
`FeedContainer.tsx:763`, `aria-modal` dialog, `aria-labelledby` deck headings, native
footer buttons, poster `role=button`/Enter/Space, retry copy match); gate can still go
red on every arm; timeouts on every external call; opt-outs ordered before `...env`
spread; scope discipline (all changes carry story tags); fixture design sound.

| # | Fix | Disposition |
|---|-----|-------------|
| 1 | Pin the `main()` call site — the helper could be tested while unwired | **FIXED** — `tests/noDragSurface.test.ts` now asserts `const noDrag = await gradeNoDrag(` and the `violations.push` wiring |
| 2 | `state.yaml` cockpit lied about the branch (`feat/e07s01…`/`db8efe6`) | **FIXED** — `git.branch`/`git.head` updated to `feat/e08s02-no-drag-surface`/`f042010` |
| 3 | AC3 mutation-red evidence must be recorded before close | **DONE** — `A11Y_NODRAG_MUTATION=1` → exit 2 naming `deck-carousel` (`/tmp/e08s02-mutation3.log`), green run 6/6 surfaces (`/tmp/e08s02-gate.log`), both recorded in `specs/verifications/e08s02-verify.yaml` |

Logged non-blocking (architect lane): flag coupling (matches ui lane P3); 60ms settle-timing
flake potential (failure direction is bounded red); out-of-scope dead `return` in `gradeZoom`
and the fragile `checkRequiredControls` TDZ-safe ordering — both queued for deepen-architecture.

## Post-fix validation

- `npx tsx --test tests/noDragSurface.test.ts` — 6/6 pass (with the two new pins)
- `npx tsx --test tests/a11yGate.test.ts` — 31/31 pass against the fixed shell aggregation
- `npm run typecheck` — clean
- `bash -n scripts/a11y-audit.sh` — clean

**Overall: APPROVED after fixes.** The two review verdicts' actionable items are all
applied in the review-response commit on this branch; the two logged-out-of-scope items
(pre-existing `fail_image_urls_for`, `gradeHitTargets` arg) are queued, not dismissed.