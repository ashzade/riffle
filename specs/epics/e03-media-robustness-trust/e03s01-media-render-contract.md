# Story e03.1 — Runtime proof that no card renders a blank plate

**type:** fix
**risk:** P1
**context:** verification
**bcps:** 3
**spec:** `e03s01-media-render-contract.md`
**tasks:** `e03s01-tasks.yaml`
**epic:** e03 · **delta:** MODIFIED · **depends_on:** none

## 1. Business narrative

This epic's exit criterion is written as a proof, not a behaviour: *"headless capture
suite shows every card type renders with real or fallback media, never a blank plate."*
No such suite can exist in this repository today.

`package.json` declares no `puppeteer`, no `playwright` and no `jsdom` — verified at plan
time with `grep -nE '"(puppeteer|playwright|jsdom)"' package.json`, which returns nothing.
The one harness that touches media, `scripts/media-regression-run.ts`, is an offline URL
resolver whose own header states it "makes live network calls" and should be run
"deliberately, not in CI". It asserts nothing about what is painted.

So the fallback chain — `imageFailed`, the category gradient plate from
`src/utils/categoryGradients.ts:49`, and the poster/video branches at
`RiffleMediaViewer.tsx:1192`/`:1202` — is implemented and unproven. Every card type is a
separate component (`IntroCard`, `NarrativeHookCard`, `StatementTwistCard`, `SummaryCard`)
with its own media path, and a regression in any one of them today shows up as a blank
rectangle in production rather than a red test.

This is the honest remainder of e03 once the capsule's false premise is removed: it is a
verification story about code that already works, and its deliverable is the ability to
say so with evidence.

## 5. Solution and main flow

Mount each card type against media that always fails, then sample what was painted.

1. A harness mounts each of the four card types with stubbed media URLs that resolve to
   failure (404 or malformed), so `imageFailed` becomes true by the component's own logic.
2. The assertion reads the **rendered slide**, not React state: for every card type, fail
   when the slide's background resolves to a flat colour while `imageFailed` is true. A
   flat colour where `getCategoryGradient(category)` should have produced a gradient is the
   blank plate the contract forbids.
3. Each card type is named in its own test id, so adding a fifth card later produces an
   omission that is visible in the test list rather than silently uncovered.
4. The suite runs under `npm test` with media stubbed locally and **no network**, matching
   the repo convention of isolating `DATA_DIR`/`LOG_DIR` under `/tmp`.
5. `scripts/media-regression-run.ts` stays excluded from CI; the reason is recorded in the
   new test's header so the exclusion is deliberate rather than an oversight.

## 6. Constraints and alternative flows

- **Assertions are on output, not flags.** Reading `imageFailed` proves the state machine
  and nothing about pixels; a component can hold `imageFailed = true` and still paint a
  blank plate, which is exactly the failure being prevented.
- **No network in CI.** Any test that reaches Wikipedia or a media host is nondeterministic
  and slow. Stub at the boundary the component fetches through.
- **The dependency question is open and this story must answer it in writing.** Task 1's
  `verify` requires a browser/DOM dependency to appear in `package.json`. If the harness is
  instead built on the raw-CDP path already proven twice in this repo (`scripts/feed-audit.sh`
  and `scripts/dcr-inflation-measure.mjs`, both of which drive Playwright's cached Chromium
  over the DevTools protocol with **no declared dependency**), then a new dependency is the
  wrong deliverable and that `verify` line should be amended in the same commit — with the
  reason stated — rather than satisfied by adding a package the harness does not need.
- Reuse the CDP browser discovery in `scripts/feed-audit.sh` rather than writing a third
  browser lookup.
- Alternative considered: screenshot diffing against golden images. Rejected — golden images
  are brittle across platforms and this contract is about a property (gradient present, not
  flat) rather than an exact rendering.

## Requirements

#### ADDED: A render contract for media failure
Every card type, when its media fails, renders the category gradient plate. The contract is
enforced at runtime by a test that samples the painted slide, not by reading component
state.

#### ADDED: Every card type is named in the suite
**Before:** four card components and no harness that enumerates them; a new card type could
be uncovered with nothing to notice.
**After:** one named test id per card type, so coverage is legible from the test list.

#### MODIFIED: Media proof is offline and runs in CI
**Before:** the only media harness is explicitly not-for-CI and makes live network calls.
**After:** the render contract runs under `npm test` with media stubbed locally and no
network access, and the live resolver harness stays excluded with its reason recorded.

## 17. Acceptance Criteria

```gherkin
Scenario: A card whose media all fails shows the gradient plate  [FAILS — no such suite exists]
  Given a card whose every media URL 404s
  When the harness samples the painted slide
  Then the slide's background resolves to the category gradient, not a flat colour

Scenario: The suite covers each card type by name
  Given the four card types in src/components/cards
  When the suite lists its tests
  Then IntroCard, NarrativeHookCard, StatementTwistCard and SummaryCard each appear by name

Scenario: CI with no network still runs the contract
  Given an environment with no outbound network
  When npm test executes
  Then the media render contract runs and passes
  And scripts/media-regression-run.ts is not invoked

Scenario: A fifth card type cannot be skipped silently
  Given a new card component added to src/components/cards
  When the suite runs without a matching test id
  Then the omission is reported by the suite rather than passing unnoticed
```

## Implementation Steps

1. **Task 1 — harness and dependency decision.** Mount each card type against always-failing
   media; reuse the CDP discovery proven in `scripts/feed-audit.sh`. Record, in the commit,
   whether a declared dependency was added or the raw-CDP path was reused, and amend task 1's
   `verify` if the latter.
2. **Task 2 — assert rendered output.** Fail when the slide background is a flat colour while
   `imageFailed` is true; name every card type in a test id. Verify:
   `grep -rln 'getCategoryGradient\|gradient plate\|blank plate' tests/ | grep -q .`
3. **Task 3 — wire offline into `npm test`** and record why the live resolver harness is
   excluded. Verify:
   `test -f tests/mediaRenderContract.test.ts && grep -qE "getCategoryGradient|gradient plate" tests/mediaRenderContract.test.ts`

## Verification Script

```bash
npm test 2>&1 | grep -E '^# (tests|pass|fail)'
ls tests/mediaRenderContract.test.ts
grep -c -E 'IntroCard|NarrativeHookCard|StatementTwistCard|SummaryCard' tests/mediaRenderContract.test.ts
npm run typecheck && npm run lint
```

Story-level gate: `grep -rln 'getCategoryGradient\|blank plate' tests/ | grep -q .`

## Measurements

Filled during implementation, from runs of the code:

```
suite before 426 tests / 422 pass
suite after  <n> tests / <m> pass
```

Plan-time reference: `npm test` is 426 tests / 422 pass / 0 fail on
`fix/dcr-depth-conversion-closure`. The contract should add at least four named tests and
zero failures.

## Out of scope

- Attribution and licence wording. That is e03s02.
- Improving the fallback chain's behaviour. This story proves the current behaviour; if the
  proof finds a defect, the defect gets its own bug file under `specs/bugs/`.
- Including `scripts/media-regression-run.ts` in CI. It makes live calls by design.
- Golden-image visual regression.

## Risks

- **Headless browser in CI is a new class of flake.** Mitigation: reuse the CDP discovery
  already proven in this repo, keep the harness offline, and prefer a DOM-level assertion on
  computed background over a pixel screenshot.
- **A dependency added to satisfy a `verify` line rather than a need.** Mitigation: the
  constraint above makes the decision explicit and lets the `verify` be amended with a reason.
- **The contract passes for the wrong reason** — e02s01 hit exactly this, where a test posted
  telemetry straight into the server queue and never touched the client path. Mitigation:
  assertions sample the painted slide, and the acceptance scenario names a real 404 rather
  than a mocked flag.
