# audit-code — e03 / e03s01 "Runtime proof that no card renders a blank plate"

Date: 2026-11-26 · Mode: full checklist · Target: `test/e03s01-media-render-contract` @ fa4e34c
Commits: 332592a (shared browser lookup) · a2cef5c (the contract) · 3d92210 (cross-platform discovery) · fa4e34c (named wait predicates)
Diff vs main: 870 insertions / 83 deletions, 10 files (4 test/fixture, 1 script lib, 1 script caller, 1 CI workflow, 2 spec capsules).

VERDICT: PASS

## Supply Chain & Security

- ✓ **No new dependencies.** `git diff main -- package.json` is empty. The harness drives the
  DevTools protocol with Node's global `WebSocket` (Node ≥ 22), so no puppeteer/playwright/jsdom
  was added. This contradicts task 1's original `verify` line, which demanded a browser package;
  the line was amended in the capsule rather than satisfied by installing an unused dependency.
- ✓ No `[SLOP]` packages — none added. The one network-adjacent instruction added is in CI:
  `npx --yes playwright@1 install --with-deps chromium`, which runs **only** when the runner has
  no browser. Deviation recorded: the pin is a major, not a SHA. Accepted because the fallback is
  not on the primary path (GitHub ubuntu runners ship Chrome) and the alternative — vendoring a
  browser into the image — is a bigger change than this story justifies.
- ✓ No secrets in diff (`git diff | grep -inE "sk-|ghp_|AKIA|password=|secret"` → nothing).
- ✓ OWASP spot-check: no auth, no SQL, no user data. The one trust boundary is the fixture page,
  which is served by the app's own Vite dev server on `127.0.0.1` with an ephemeral port; media
  requests are failed inside the browser via `Fetch.failRequest`, so the suite never touches the
  network and cannot be steered by a remote host.
- ✓ `specs/security/epics/e03/THREAT_MODEL.md` — not present; this story adds no runtime surface,
  only test tooling. The epic's security read is attribution-shaped (e03s02), not this story.

## Provenance & Metadata

- ✓ Story and tasks carry `id`, `type`, `risk`, `bcps`, `delta`, `spec`, and per-task `verify`.
- ✓ Deviations are recorded in the capsule with evidence, not left in commit prose: the two false
  premises (`feed-audit.sh` as a reusable lookup; a media path in all four cards) and the amended
  task-1 verify line, each with the grep or line reference that settled it.

## Law of Demeter

- ✓ No chains through unrelated objects. `vite.resolvedUrls?.local[0]` is a two-step walk of the
  server the test itself started, guarded by `assert.ok(viteUrl, …)`.
- ✓ `evaluate(cdp, …)` is called on the client the driver created; the page-side predicate is a
  string shipped to the browser, not a poke through someone's internals.

## CONVENTIONS.md Compliance

- ✓ Plan output is in `specs/`; no docs in the repo root. (`specs/agent-locks.yaml` is a
  session-local scratch note, left untracked, and its header no longer claims CONVENTIONS.md
  defines a locking scheme — it does not.)
- ✓ No `gh issue create`; `gh` is not invoked by any new code.
- ✓ No direct GitHub REST calls.
- ✓ **Scope.** Everything touched serves the story: the shared lookup (task 1 says "reuse
  scripts/dcr-inflation-measure.mjs's browser lookup"), the CI step (an unenforced contract is
  worthless), the capsule corrections. No card component was modified — the story's exit criterion
  is a *proof*, and the fix-or-log ladder did not need to fire because no product defect surfaced.
- ✓ **Discovered defects, all fixed in-branch rather than labelled "pre-existing":**
  1. the DCR harness's 30s default test timeout could kill a cold Vite start → `describe({ timeout })`;
  2. browser discovery was macOS-only, which made the CI install step a fallback that did not fall
     back → 3d92210, verified against a fabricated Linux `chrome-linux64` cache;
  3. Chrome refuses to run as root without `--no-sandbox`, which is how some containers run →
     already unconditional in the launcher, confirmed rather than assumed.

## Boy Scout Rule

- ✓ `scripts/dcr-inflation-measure.mjs` lost its inline `findChrome`/`launchChrome`/CDP plumbing to
  `scripts/lib/headless-browser.mjs`; the file is smaller and the discovery is now cross-platform,
  which the DCR harness needed as much as the contract did.
- ✓ No dead code, no commented-out blocks. `waitForStage` gained a `reason` argument that is used
  by every call site.
- ✓ Longest file is 296 lines (the contract driver), all four new/changed script files are under
  the 300-line cap; the 140-line in-page predicate was extracted to `tests/fixtures/renderContractPage.ts`
  because it is browser-side code, not driver code.

## Types and Safety

- ✓ No `any` in any new or changed file — the two matches across these files are both prose
  comments ("Failing those (and any stray request…)", "an explicit override any harness must honour").
- ✓ No `@ts-ignore`, no `as unknown as`, no `eslint-disable`. An earlier draft disabled
  `no-await-in-loop` in the polling loop; the disable was removed instead of kept, because the
  await *is* the poll and a reviewer should not have to trust a suppression to read it.
- ✓ `npm run typecheck` exit 0. `tsconfig.json` sets `allowJs: true` with no `checkJs`, so the
  shared `.mjs` lookup is in the program but its body is not type-checked; that is why the lib can
  stay `.mjs` while everything the browser runs (`renderContractPage.ts`, the `.tsx` fixture) is
  `.ts`/`.tsx` and genuinely checked.

## Test Coverage

- ✓ The deliverable *is* coverage: 7 new tests, one named per shipped card type plus enumeration,
  browser-level failure capture, and the terminal "Media unavailable" rung.
- ✓ **Proven able to fail, by mutation, not by reading:**
  - flattening `getCategoryGradient` to one solid colour → 4 of 7 red, each in ~1.5s, message names
    the void ("…This is the blank plate the epic forbids");
  - adding `src/components/cards/ZzUnmountedCard.tsx` → 2 red as an omission.
- ✓ The wait condition no longer hard-codes a card count: `mediaAttemptsHaveFailed()` keys on
  attempted-vs-failed media, so adding a card type cannot silently weaken the settle condition.
- ✓ Tests assert through observable paint (computed style + DOM presence), not component internals.
- ✓ F.I.R.S.T: independent (fresh CDP client per test, per-call budget), fast (31s whole file,
  including a Vite boot), repeatable (no network — every media request is failed locally).
- ✗ → **justified deviation:** `scripts/lib/headless-browser.mjs` has no unit tests of its own.
  `findChrome` is exercised by three environment probes run during this story (macOS cache,
  fabricated Linux bundle, empty `HOME` → null), and launch/CDP are exercised end-to-end by the
  contract and by `npm run measure:dcr`. Unit-testing process spawning would assert the mock, not
  the browser. Logged here so the next agent does not mistake the gap for oversight.

## SOLID and Heuristics

- ✓ SRP holds across the split: the lib knows how to get a browser and talk CDP; the fixture knows
  how to render cards and record media outcomes; the page module holds the predicate; the test
  drives and asserts.
- Named smells, both accepted deliberately:
  - **Data Clumps / long string** — `SAMPLE_EXPRESSION` is a 108-line template string. A function
    passed to `Runtime.evaluate` cannot be a real function (no closure crosses the boundary), so the
    string *is* the interface; it is now isolated in its own module with the record type beside it.
  - **Middle Man** — `scripts/feed-audit.sh` keeps its own shell `find_chrome()`. A shell cannot
    import an ES module; folding it in would mean rewriting a working probe for no behavioural gain.

## Code Style

- ✓ Functions 4–22 lines (`sample()` is the longest at 22). The two longer blocks are the
  `before()`/`after()` hooks (~44 and ~12 lines): they are one linear start-Vite → launch-Chrome →
  attach-CDP → arm-interception sequence and its mirror, where splitting would scatter a resource
  lifecycle across functions and invite leaks.
- ✓ Max indentation 3 levels in the new test (was 5 in the inline settle predicate; removed by
  extracting `platesArePainted`).
- ✓ Names are specific and unique (`mediaAttemptsHaveFailed`, `shippedCardComponents`,
  `fixtureMountedCards`, `bundleExecutable`, `playwrightCacheDirs`).
- ✓ Comments explain why: the opaque-stop rule, the unmount-before-sample trap, the asymmetric
  skip-vs-fail policy, the per-call budget.
- ✓ DRY: one browser lookup shared by two harnesses; the story's prose lives in the capsule and the
  test header points at it rather than restating it.

## Red Flags — rationalizations caught during this story

1. I wrote in a test header that `phase5`/`phase6` already gate on render, and that
   `media-regression-run.ts` was an "offline resolver harness". Both were wrong: the phase files
   contain no render assertion (their gate is `PHASE5_TEST_BASE`/`PHASE6_TEST_BASE`), and the media
   script makes live calls and asserts nothing. I checked before shipping the claim and rewrote it.
2. I nearly added puppeteer because task 1's `verify` line demanded a browser package. The line was
   the thing that was wrong, not the implementation.
3. I nearly committed `specs/agent-locks.yaml` citing CONVENTIONS.md as the source of a locking
   convention that file does not contain.
4. The first screenshot pass recorded zero media failures and I was about to read that as "no
   failures happen". It was my own invalid `Fetch.failRequest` error reason leaving requests paused
   — which is exactly why the contract samples recorded outcomes rather than the live DOM.

## Gates

| Gate | Result |
|------|--------|
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0, 50 warnings, **0 in files touched here** |
| `npm test` | 455 run / 451 pass / 0 fail / 4 skip (baseline on main: 448 / 444 / 0 / 4) |
| `npm run measure:dcr` | `PASS: a swipe lights the deck-open funnel stage and converts nothing` |
| story `verify` | exit 0 — `tests/` references the plate contract and the suite is green |
| mutation: flattened plate | 4 of 7 red, ~1.5s each, message names the void |
| mutation: unmounted card | 2 of 7 red, reported as omission |
| CI shape, no browser | local: 1 skip with a reason, exit 0 · `GITHUB_ACTIONS=true`: red with the reason, exit 1 |
| headless screenshot pass | `/tmp/e03s01-<Card>.png` — dead media gone from DOM (`imgs: 0, videos: 0`), amber→cream plate fills the slide in all four |

→ ready for `request-review`.
---

## Round 2 — findings recovered from the blind review

Both reviewers exhausted their 1800s budget without emitting a report. Their reasoning
transcripts were read directly (`~/.pi/agent/sessions/…`), and four claims were re-verified
against the source before being acted on. Three held; one was wrong.

**Held, and it was the story's real gap (A).** Every media failure in the suite is a hard
network error injected by CDP. `RiffleMediaViewer.tsx:631-644` also owns a *watchdog* — an 8s
poster timer and a 10s video timer — whose whole purpose is the case where media hangs instead
of failing ("Without this the reader sits on an endless spinner over a dark void", its own
comment). Nothing in the suite could reach those timers: instant failure resolves the wait
before the timer matters. Deleting the watchdog left 7/7 green. That is precisely the "suite
green while a real blank plate ships" answer I asked for. Added: an interception mode that
leaves requests pending forever, and a test asserting the plate arrives anyway. Measured:
**16.2s** for NarrativeHookCard — the first timeout retries the unproxied URL, which hangs too,
so the fallback is two grace windows deep. Mutation proof: stubbing `handlePosterError` to a
no-op reds this one test and leaves the other seven green.

**Held (A, second finding).** `Fetch.requestPaused` matched `*/api/proxy-*` and
`*media.invalid*`, but nothing asserted a request was ever intercepted. If
`getProxiedImageUrl` changes its prefix, Vite answers the media URL with a 404, the DOM fires a
real `error`, the plate paints, and the suite still passes — while testing a server error
instead of the network failure it claims to test. Added: intercepted URLs are recorded and every
asserted failure must appear among them.

**Held (A and B independently).** The comment above `sample()` claimed "A fresh window per call"
while the function polled the same live page without reloading. B's note that the predicates sat
inside the `describe` callback at column 0 was also correct — a leftover of the extraction.

**Did not hold (A).** The charge that the harness "records the failure itself and then asserts a
failure was recorded" is wrong: `mediaOutcomes` is filled from `window.addEventListener('error',
…, true)` on the actual `<img>`/`<video>` elements (`mediaRenderContract.entry.tsx:182`) and the
plate is found by walking up from the element that errored. The count is not interception
bookkeeping. The tautology A smelled was the *cause* one, which is the finding above.

Suite is now **8 tests, 456/452/0/4 overall**, typecheck 0, lint 50 warnings (unchanged from
main — the 51st was the summary line's own word), `RiffleMediaViewer.tsx` untouched on this
branch.


---

# Round 2 — two external reviewers against the product code (both findings fixed)

Dispatched as a two-step parallel graph (`package:reviewer`, thinking high). They read the
real files and returned 15 findings, 10 marked must-fix. Both reviewers independently found
the same two things, which is the signal that they were real:

- **Coverage was measured against the wrong box.** `slidePlates` divided each gradient's
  intersection with the slide by the *slide* area, so on a full-bleed slide an 84%-gradient
  over a header band counted as a plate while the artwork area stayed bare. Fixed: the
  denominator is now the media slot's intersection with the slide.
- **Alpha was parsed for one spelling only.** `alphaOf` matched the space-separated
  `rgb(0 0 0 / 0.5)` form while Chromium serialises `rgba(0, 0, 0, 0.5)`. The consequence was
  inverted in both directions: translucent sheen layers counted as plates, and translucent
  plates were rejected. Fixed, and the predicate is now browser-free and unit-tested, so a
  regression here fails in milliseconds instead of looking like a flaky browser suite.

The finding I would have missed: **the hang rung could not fail.** It asserted a slide-level
plate, and the video branch paints one unconditionally while its poster hangs. Rewritten to
assert per media slot — and it then found a live product defect, recorded in
`specs/bugs/BUG-e03s01-hung-poster-paints-nothing.md`: a poster whose request never completes
and never errors was marked loaded at 10s, which hid the plate and disarmed the 8s watchdog
that is documented to handle exactly this. Fixed in `RiffleMediaViewer.tsx`; the contract is
that component's only automated guard.

Also fixed: stale-document risk on re-navigation (now a `?run=` token the wait requires),
interception inherited between runs (disabled and re-armed in `finally`), suite-level timeouts
that named no card (per-test ceilings), a `? 0 : 1` that silently reclassified the video slide
as media-less, a trivially-true mount predicate, a stall shortcut that could fire inside the
grace window, and a CDP watchdog timer that stacked one live 30s timer per sample.

**Verdict on round 2:** every must-fix is addressed and verified against measured DOM, not
against reasoning. The contract is now the thing the epic asked for: it fails when a plate is
removed, and it failed once already on real product code.

**What remains:** a third review pass on the product change's blast radius (state transitions
reachable from the assume-loaded timer, retry bound, ref identity), because a 4-line change to
a component with no unit tests deserves a second opinion before it lands.
