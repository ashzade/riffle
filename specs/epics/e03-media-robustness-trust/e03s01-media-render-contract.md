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

**Two more premises in this story were wrong, and building the harness is what caught
them.** First, `scripts/feed-audit.sh` does not "drive Playwright's cached Chromium with
no declared dependency" — it is a shell script whose `find_chrome()` probes for a binary
and reads `IMPECCABLE_BROWSER`; the reusable lookup lives in
`scripts/dcr-inflation-measure.mjs`, and there was no `scripts/lib/` directory to import
from. Second, only two of the four card types have a media path: `grep -c "<img\|RiffleMediaViewer"`
returns 0 for `IntroCard.tsx` and 0 for `SummaryCard.tsx`, while `NarrativeHookCard` and
`StatementTwistCard` each render media. So step 1 below ("mount each of the four card
types with stubbed media") is achievable for two of them; for the other two the contract
is that the slide itself paints.

## 5. Solution and main flow

Mount each card type against media that always fails, then sample what was painted.

1. `tests/fixtures/mediaRenderContract.entry.tsx` mounts every card type found on disk in
   `src/components/cards/` — enumerated by the test with `readdirSync`, not listed by hand —
   with `FeedCard` payloads whose media URLs point at `https://media.invalid/…`. The fixture
   installs a capture-phase `error` listener on `window` *before* the first render, because
   `RiffleMediaViewer` unmounts the element it failed on: sampling the live DOM afterwards
   finds no media at all, so failures and the box they occupied are recorded as they happen.
2. `tests/mediaRenderContract.test.ts` boots Vite's dev middleware (`createServer` +
   `transformIndexHtml` + `ssrLoadModule`) on an ephemeral port, which serves the fixture with
   the **real** Tailwind CSS pipeline and needs no `dist/` build and no express server. It
   launches Chrome headless over the shared `scripts/lib/headless-browser.mjs` lookup and
   intercepts `https://media.invalid/*` with `Fetch.failRequest(..., 'Failed to load resource')`
   — the status line `RiffleMediaViewer.tsx:479` matches — so every media request fails inside
   the browser without any network.
3. The assertion samples the painted slide and requires, per card: zero gradients with
   unresolved `var()` stops; a plate covering ≥50% of the card's own box; and for every media
   element that failed, a plate over the exact box it vacated holding ≥2 distinct **opaque**
   colour stops. "Opaque" is load-bearing — sheens (transparent at both ends) and scrims (one
   colour at varying alpha) cover the same box, and a predicate that accepts them lets a
   flattened card pass.
4. Each card type gets its own named test id, derived from the filesystem, so a fifth card
   appears in the test list and an unmounted card fails with "the card has no contract" rather
   than going uncovered.
5. The suite runs under `npm test`. Media is stubbed locally; the only external URLs are
   intercepted before they leave the browser.
6. `scripts/media-regression-run.ts` stays out of CI. Its reason is recorded in the new test's
   header: it resolves live media for a fixed topic list and prints a distribution report,
   asserting nothing about paint.
## 6. Constraints and alternative flows

- **Assertions are on output, not flags.** Reading `imageFailed` proves the state machine
  and nothing about pixels; a component can hold `imageFailed = true` and still paint a
  blank plate, which is exactly the failure being prevented.
- **No network in CI.** Any test that reaches Wikipedia or a media host is nondeterministic
  and slow. Stub at the boundary the component fetches through.
- **The dependency question is answered: no dependency was added.** Task 1's `verify` line
  required a browser/DOM package in `package.json`. Building the harness on the raw-CDP path
  (Node 22's global `WebSocket` driving DevTools directly) needs none, so the line is amended
  in this commit to assert the thing that actually matters — that browser discovery is shared
  through `scripts/lib/headless-browser.mjs` and that `npm run measure:dcr` still passes after
  its lookup moved there. Adding puppeteer/playwright/jsdom to satisfy a grep would have been a
  dependency the harness does not use.
- **Reuse means one lookup, not two.** `scripts/dcr-inflation-measure.mjs` and
  `tests/mediaRenderContract.test.ts` both import `findChrome()` from the new
  `scripts/lib/headless-browser.mjs`. `scripts/feed-audit.sh` keeps its own shell probe: a
  shell cannot import an ES module, and converting it is a separate change.
- **CI needs a browser on the runner.** The contract fails rather than skips when no Chrome is
  found under `GITHUB_ACTIONS`, so `.github/workflows/ci.yml` gains a discovery step that
  installs Playwright Chromium only when the image stops shipping Chrome. A media-render suite
  that silently skips is how a blank deck ships green.
- Alternative considered: screenshot diffing against golden images. Rejected — golden images
  are brittle across platforms and this contract is about a property (gradient present, not
  flat) rather than an exact rendering.

## Requirements

#### ADDED: A render contract for media failure
Every card type, when its media fails, renders the category gradient plate. The contract is
enforced at runtime by a test that samples the painted slide, not by reading component state.
**Delivered.** Sampled from a real Chromium: `NarrativeHookCard attempted=2 failed=2
loaded=0 plates=1 cover=100%`, the plate resolving to `linear-gradient(to right bottom in
oklab, rgb(244, 230, 195) 0%, rgb(247, 245, 238) 50%, rgb(229, 235, 223) …)` with 3 opaque
stops. `StatementTwistCard` attempted 4 (video, poster, lead image, fallback), failed all 4,
and still paints at 100%.

Which cards the plate is load-bearing for is a measured fact, not an assumption:
`grep -c "<img\|<video\|RiffleMediaViewer"` is 0 for `IntroCard` and 0 for `SummaryCard`, so
only two cards can reach `imageFailed`. But `SummaryCard` imports `getCategoryGradient` twice
for its own slide background, so its slide depends on the plate with no media involved. Under
the flattening mutation the contract turns 4 of 7 red — `NarrativeHookCard`, `StatementTwistCard`,
`SummaryCard` and the terminal video slide — and `IntroCard` survives because it paints its own
inline `radial-gradient` at `IntroCard.tsx:92`, which is the correct verdict: a card that never
depends on media never depends on the fallback.

#### Verified: the failure state was looked at, not only asserted

CONVENTIONS requires a headless screenshot pass before review. The fixture was shot per card in
the media-failed state (`/tmp/e03s01-<Card>.png`): the dead media element is gone from the DOM
(`imgs: 0, videos: 0`) and the amber-to-cream category gradient fills the slide behind the card
panel. No void in any of the four.

#### ADDED: Every card type is named in the suite
**Before:** four card components and no harness that enumerates them; a new card type could
be uncovered with nothing to notice.
**After:** one named test per card type (`NarrativeHookCard: paints a gradient plate, never a
void`, and so on), with the names read from the filesystem rather than a hand-maintained list,
so coverage is legible from the test list and an unmounted card is an error rather than an
absence.

#### MODIFIED: Media proof is offline and runs in CI
**Before:** the only media harness is explicitly not-for-CI and makes live network calls.
**After:** the render contract runs under `npm test`; media requests are intercepted inside the
browser, so nothing reaches the network. The live resolver harness stays excluded, with its
reason recorded in the test header. CI gains a browser-discovery step that installs Chromium
only when the runner image lacks one.

## 17. Acceptance Criteria

```gherkin
Scenario: A card whose media all fails shows the gradient plate        [PASS]
  Given a card whose every media URL 404s
  When the harness samples the painted slide
  Then the slide's background resolves to the category gradient, not a flat colour

Scenario: The suite covers each card type by name                      [PASS]
  Given the four card types in src/components/cards
  When the suite lists its tests
  Then IntroCard, NarrativeHookCard, StatementTwistCard and SummaryCard each appear by name

Scenario: CI with no network still runs the contract                   [PASS, amended]
  Given an environment with no outbound network
  When npm test executes
  Then the media render contract runs and passes
  And scripts/media-regression-run.ts is not invoked
  # Amended at implementation: "no outbound network" is necessary but not sufficient — the
  # contract also needs a browser binary. The CI job now discovers one and installs Playwright
  # Chromium only if the image stopped shipping Chrome.

Scenario: A fifth card type cannot be skipped silently                 [PASS]
  Given a new card component added to src/components/cards
  When the suite runs without a matching test id
  Then the omission is reported by the suite rather than passing unnoticed
  # Proven, not asserted: adding src/components/cards/ZzUnmountedCard.tsx turned the suite red
  # with "card components with no render-contract coverage: ZzUnmountedCard".
```

## Implementation Steps

1. **Task 1 — harness and dependency decision.** Done. Raw CDP reused; the browser lookup
   extracted into `scripts/lib/headless-browser.mjs` and imported by both the DCR harness and
   the contract test. No dependency added, so task 1's `verify` was amended in this commit (see
   Constraints). `npm run measure:dcr` still passes after the extraction: "PASS: a swipe lights
   the deck-open funnel stage and converts nothing".
2. **Task 2 — assert rendered output.** Done. The assertion is on computed paint, not the
   `imageFailed` flag; flattening `getCategoryGradient` to one solid colour turns the suite red.
3. **Task 3 — wire offline into `npm test`.** Done, plus the CI browser step above.

## Verification Script

```bash
npm test 2>&1 | grep -E '^ℹ (tests|pass|fail)'
grep -q IMPECCABLE_BROWSER tests/mediaRenderContract.test.ts
grep -q "lib/headless-browser.mjs" scripts/dcr-inflation-measure.mjs
grep -cE '"(puppeteer|playwright|jsdom)":' package.json | grep -q '^0$'
grep -c -E 'IntroCard|NarrativeHookCard|StatementTwistCard|SummaryCard' \
  tests/fixtures/mediaRenderContract.entry.tsx
npm run typecheck && npm run lint
```

Proof that the contract can fail — both mutations were run, and both were reverted:

- Flatten the plate: change `getCategoryGradient` to `return hit ? 'bg-[#10231A]' : …`. Result:
  4 red, each naming the void — `NarrativeHookCard: nothing paints a multi-stop opaque gradient
  over at least half of the 390x844 slide (background rgb(16, 35, 26), best coverage 0)`.
- Add a card the fixture does not mount: create `src/components/cards/ZzUnmountedCard.tsx`.
  Result: 2 red — `card components with no render-contract coverage: ZzUnmountedCard`.

Story-level gate: `grep -rln 'getCategoryGradient\|blank plate' tests/ | grep -q .`

## Measurements

Filled during implementation, from runs of the code:

```
suite before 448 tests / 444 pass / 0 fail / 4 skip  (git worktree at HEAD, harness absent)
suite after  455 tests / 451 pass / 0 fail / 4 skip  (+7 named tests, 0 new failures)
contract file alone  ~33s wall; ~2.2s of test time — the Vite cold start dominates
broken plate         ~1.5s per card before the assertions report (stall exit, not the budget)
```

Plan-time reference said 426 tests / 422 pass on `fix/dcr-depth-conversion-closure`; the branch
has moved since, and the measured baseline above is the number that matters.

## Out of scope

- Attribution and licence wording. That is e03s02.
- Improving the fallback chain's behaviour. This story proves the current behaviour; if the
  proof finds a defect, the defect gets its own bug file under `specs/bugs/`.
- Including `scripts/media-regression-run.ts` in CI. It makes live calls by design.
- Golden-image visual regression.
- Giving `IntroCard` and `SummaryCard` a media slot. Neither renders `img`, `video` or
  `RiffleMediaViewer` today; the contract covers what they actually paint, not what they cannot.

## Risks

- **Headless browser in CI is a new class of flake.** Mitigated: the harness needs no network,
  the sample loop waits for the *settled* state (every media element attempted has failed and
  every plate has painted) rather than the first frame after failure, and a stable-but-broken
  page stops the wait early so a real defect fails in ~1.5s per card instead of spending the 25s
  budget once per card.
- **A dependency added to satisfy a `verify` line rather than a need.** Did not happen: the line
  was amended instead, with the reason stated above.
- **The contract passes for the wrong reason.** This is the risk that actually bit, twice, during
  implementation. First predicate accepted *any* `linear-gradient` as a plate, which a decorative
  sheen satisfies — the flatten mutation caught it. The second sampled the live DOM after the
  viewer had unmounted the failed element, so failed boxes were never measured at all. Mitigation
  now in the design: failures are recorded at failure time by the fixture, opaque multi-stop
  colour is required, and both mutations are recorded above so the next person can re-run them.
- **The contract skips silently where no browser exists.** Mitigated asymmetrically: skip with a
  stated reason locally, hard failure under `GITHUB_ACTIONS`.
