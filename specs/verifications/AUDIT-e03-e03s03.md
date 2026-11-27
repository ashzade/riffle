# audit-code — e03 / e03s03 "The report affordance says what a tap actually does"

**Round 1 — self-review by the coding agent, before dispatching a reviewer.**
Diff target: `git diff main...HEAD` on `fix/e03s03-report-affordance-clarity` (commits `139fdc9`,
`fcf5521`, `2b7afe0`). Product surface touched: 22 added / 3 removed lines in
`src/components/media/RiffleMediaViewer.tsx`, 7 added / 2 removed in `docs/media-reporting.md`.
Everything else is tests (400 lines) and specs.

## Supply Chain & Security

- ✓ **No new dependencies.** `git diff main...HEAD -- package.json package-lock.json` is empty
  (0 lines). The contract reuses `scripts/lib/headless-browser.mjs`, added in e03s01.
- ✓ No `[SLOP]` packages — none added, so nothing needs human approval.
- ✓ No secrets in diff: `git diff main...HEAD | grep -icE '^\+.*(sk-|ghp_|AKIA|password=|secret\s*=)'` → 0.
- ✓ **OWASP spot-check.** The diff moves no data across a trust boundary. It changes two
  `title` attributes, two `aria-label`s, one comment block and one module-level constant pair;
  no handler, no fetch, no payload shape, no auth path. The write the affordance triggers
  (`POST /api/report`) is untouched and was reviewed when it landed.
- ✓ The new test's only network behaviour is *denial*: `Fetch.enable` on `*/api/*` and
  `*media.invalid*` with `Fetch.failRequest(…AddressUnreachable…)`, so the suite cannot reach
  the running server or the internet, and a future accidental real request fails loudly rather
  than passing.

## Provenance & Metadata

- ✓ New plan artefacts carry `type: fix`, `risk: P2`, `context: trust`, `bcps: 2`, `spec:`,
  `tasks:` and `depends_on:` (`e03s03-report-affordance-clarity.md` header); every task in
  `e03s03-tasks.yaml` has its own `verify:` command.
- ✓ Implementation steps cite the evidence that settled them: task 5 names
  `src/services/mediaSuppression.ts:327`, `server.ts:832` and `stripReportedMediaFromPool()` at
  `:871`; §17 of the spec names the line of each affordance (`:947` sheet, `:1318` panel) and
  the measurements section pins `main` at `3fa5e6b`.

## Law of Demeter

- ✓ No new message chains. Both affordances read module-level constants
  (`reportActionLabel`, `reportDisclosure`, `reportConfirmation`) instead of reaching through
  props or a context object.
- ✓ The test reads the exported constants as `mediaViewer.reportDisclosure` — a direct neighbour
  of the module under test — rather than poking at component internals or private state.

## CONVENTIONS.md Compliance

- ✓ All planning output landed in `specs/` (capsule, tasks, ledger, two bug notes, verify bundle);
  the only non-`specs/` prose change is to the existing `docs/media-reporting.md`, which the story
  itself mandated (task 5).
- ✓ No `gh issue create`, no `gh` invocation, no GitHub REST call anywhere in the diff.
- ✓ Named exports only: the three new module exports are named consts; no default export added.
- ✓ **Scope held.** Nothing was refactored opportunistically in a 1,394-line file that is easy to
  wander through. The one file touched outside the stated scope — `docs/media-reporting.md` — is
  scope *because* the story's task 5 is the PRD correction, and the correction was forced by a
  reproducible contradiction between §2/§5.1/§6/§7 and `mediaSuppression.ts`.
- ✓ **Discovered defects, all fixed-or-logged, none waved away as pre-existing:**
  1. PRD claimed a browser-local hide → **fixed in-branch** (docs corrected to match code and the
     user's stated intent, commit `139fdc9`).
  2. `run-story-verify.sh` skips every `status: passing` task → already logged as
     `BUG-2026-11-27T14-08-58Z`; **reproduced on this branch** (3 PASS / 27 SKIP) and the
     reproduction appended to that note rather than re-filed.
  3. `completeness-critic.sh` reads `active_story:` where this repo writes `active_story_id:`, so
     its zero-tag BLOCKER check has never run → **logged** as `BUG-2026-11-27T15-26-00Z`. Not
     fixed here: the script is a vendored bigpowers helper and the fix belongs with the same
     owner as defect 2 (e04 operational gates). Recording it is what keeps the fix-or-log ladder
     honest — logging without a reproducible file would have been the lazy branch.
  4. No client emits the `media_report` signal → logged as `BUG-2026-11-27T13-18-08Z`, out of
     scope for affordance clarity (it is a ranking-loop defect).

## Boy Scout Rule

- ✓ The file is cleaner where I touched it: the three loose string literals the affordances carried
  are now one named constant each, with a comment that records *why* the sentence has to name
  every reader — the reasoning that was missing when the copy drifted from the behaviour.
- ✓ `docs/media-reporting.md` gained the disclosure copy in §4.1 (previously unspecified, which is
  how two different sentences ended up in two slots) and lost four stale scope claims.
- ✓ No dead code, no commented-out blocks, no leftover `exported()` helper — the one helper this
  audit removed is gone, not disabled.
- ✗ → **documented deviation, not mine to pay here:** `RiffleMediaViewer.tsx` is 1,394 lines,
  ~4.6× the 300-line guideline. Splitting the viewer (sheet / failure panel / proxy media /
  report flow) is a real refactor that would put 100+ lines of unrelated movement into a
  copy-clarity diff. Recorded so the next agent sees the debt named, not inherited silently.

## Types and Safety

- ✓ No `any` in the diff. The word appears only in prose (assertion messages, the PRD sentence
  "not served to any reader").
- ✓ No `@ts-ignore`, no `as unknown as`, no `eslint-disable` added — and one of each *removed*
  during this audit. The first draft of the contract read the copy through
  `(mediaViewer as unknown as Record<string, unknown>)[name]`, which (a) bypassed the type system
  and (b) meant a renamed export would only fail at runtime. It now destructures the named exports
  (`tests/mediaReportContract.test.ts:126`), so `npm run typecheck` is the guard.
- ✓ `npm run typecheck` exit 0; `npx eslint tests/mediaReportContract.test.ts` exit 0;
  `npm run lint` 0 errors / 50 pre-existing warnings, unchanged from `main`.

## Test Coverage

- ✓ Every new user-visible claim has a test, and the tests verify behaviour through what the
  reader can observe — rendered text, `title`, `aria-label`, click transitions — not component
  internals.
- ✓ **Proven able to fail, by ordering, not by reading:** written first against unmodified code,
  6 of 7 were red, each naming the specific lie ("…promised the identical consequence", "…claims
  a reason the reader did not give"), and the seventh was the pre-existing one-tap contract that
  must stay green. All 7 green after the change.
- ✓ **This audit found and fixed a real test defect:** the file shared one browser page across
  tests, and the last test asserted the *post-tap* title while relying on an earlier test having
  tapped. Declaration order was the only thing keeping that honest. Fix: the exported-constant
  comparison now runs first against pre-tap copy; the post-tap test states its precondition
  (`assert.match(label, /^Reported$/)`), so if the tap stops happening it fails on its own line
  instead of re-reading pre-tap copy and passing vacuously.
- ✓ Rename-resistant by construction: DOM copy is compared to the imported constant, so re-typing a
  literal in JSX goes red; the regex content checks (`/every reader/i`, the ban on
  `/your feed|only you|this device/i` and `/\bbroken\b|irrelevant|inappropriate/i`) stop the
  constant itself from being quietly softened.
- ✓ F.I.R.S.T: independent (fresh page per file, every external request aborted), fast (2.9 s for
  the file), repeatable (no network), self-validating (message text names the violated contract).
- ✓ Terminal verdict re-captured after the audit fix, single contiguous run: `npm test` exit 0,
  467 run / 463 pass / 0 fail / 4 skip; `npm run test:coverage` still 83.67 % lines against the
  80 % deploy gate.

## SOLID and Heuristics

- ✓ SRP: the viewer still renders media; the new constants hold copy. The contract test file does
  one thing — asserts what the affordance promises.
- Named smells, both accepted deliberately:
  - **Primitive Obsession (G25, partially)** — the contract is expressed as regexes over strings.
    The alternative, a structured `ReportDisclosure` object, is a speculative abstraction over two
    sentences; AGENTS.md asks for the minimum code that solves the problem.
  - **Duplicated Code** — "for every reader while we look for a replacement" appears in both
    constants. Kept as two literals on purpose: they are two different sentences a reader sees at
    two different moments, and `reportDisclosure` is built from `reportActionLabel` so the action
    name cannot drift. A shared fragment template would make the confirmation harder to read in
    review, which is the audience that matters for trust copy.
- ✓ No Mysterious Name, Feature Envy, Data Clumps, Message Chains, Middle Man introduced.

## Code Style

- ✓ No new functions in product code; the test helpers are 3–10 lines each.
- ✓ Names specific and rare: `reportDisclosure` 3 hits in src / 5 in tests, `reportConfirmation`
  3 / 3, `reportActionLabel` 4 / 0 — each well under the "grep returns < 5 hits" bar per layer, and
  each greppable to exactly the affordances that use it.
- ✓ New files under the line cap: `tests/mediaReportContract.test.ts` 231, `reportContract.entry.tsx`
  160, `report-contract.html` 14.
- ✓ Comments explain WHY: the block above the constants records the contradiction between the old
  copy and `mediaSuppression.ts`, and cites the doc sections that forbid a confirmation and reason
  capture.
- ✗ → the 300-line file cap on `RiffleMediaViewer.tsx`, as above (pre-existing, documented).

## Red Flags — rationalizations caught during this story

1. *"P2 means I can skip tests and UAT in verify-work."* Caught: the story's entire deliverable is a
   sentence in a browser, so the P2 shortcut would have skipped the only phase that can see it.
   verify-work ran the P1 phases anyway and the bundle says so.
2. *"Flip the ledger to `status: done` so run-story-verify actually runs the story."* Caught: that
   would violate plan-work 4b to satisfy a buggy gate. Kept `passing`, appended the reproduction to
   the existing bug, and recorded the five exit codes by hand.
3. *"Add `active_story: e03s03` to state.yaml so the critic's zero-tag check turns green."* Caught:
   that is a duplicate key with two spellings for one field — the same drift class as the bug.
   Logged instead.
4. *"The doc says device-local, the code says global; the doc is newer, maybe the code regressed."*
   Checked before believing either: `tests/mediaReporting.test.ts:146` proves the global effect, and
   the user confirmed intent. Corrected the doc.
5. *"A native tooltip can't be screenshotted, so the screenshot pass is enough."* Caught mid-way: a
   screenshot proves layout, not the sentence. The disclosure itself is asserted from the rendered
   DOM and quoted in the verify bundle.
6. *"The `as unknown as` cast is only in a test."* Caught in this audit and removed — tests are where
   silent type escapees hide best.

## Gates (measured on this branch after the audit fix)

| Gate | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0 (0 errors, 50 pre-existing warnings) |
| `npm run build` | exit 0 (vite, 426 ms) |
| `npm test` (terminal verdict, 2026-11-27T16:20:20Z) | exit 0 — 467 / 463 / 0 fail / 4 skip |
| `npm run test:coverage` | 83.67 % lines ≥ 80 % gate |
| story + 5 task verifies | exit 0 each (run by hand; see verify bundle) |
| `scripts/run-story-verify.sh` | exit 0 but 3 PASS / 27 SKIP — the bug above, not a story failure |
| `scripts/check-blind-spots.sh` | exit 0 — 0 HIGH, 6 MEDIUM, 4 LOW, none against this story |
| `scripts/lib/completeness-critic.sh` | BLOCKER=0 WARNING=1 FILLED=1 |
| `scripts/lib/plan-consistency-check.sh` | CRITICAL=0 HIGH=0 |
| cold-start smoke (`:3123`) | /healthz 200, /readyz `{"status":"ready","db":"up"}`, / 200, /api/feed/health healthy, /api/reported-media serving the global store |
| `npx impeccable detect` (file mode) | 0 findings, with the tool's own "regex only … an undercount" caveat; URL scan blocked by a 30 s navigation timeout that reproduces on `main` |

**Verdict: READY.** Every ✗ above is either a pre-existing debt named in place or a defect this
audit fixed in the branch. Next: `request-review` for a fresh-context reviewer, then `respond-review`.

---

# Round 2 - an external reviewer and an independent gate run

Dispatched as agent_team run `r1`: `package:reviewer` (read-only, fresh context, no shared state)
and `package:validator` (shell, independent re-run of the gates). Both outputs are untrusted
evidence; every claim below was re-read in the code before it was acted on.

**Reviewer verdict:** approve with two changes. **Validator verdict:** *Green* - typecheck 0, lint
0 errors / 50 warnings, `npm test` 467 / 463 / 0 / 4, story verify 0, tasks 1-5 verify 0, and zero
occurrences of the three stale promises in `src/` or `docs/`.

| Finding | Severity | Verified in code? | Disposition |
|---|---|---|---|
| **F1** the confirmation promises a global hide the client never confirmed | medium | yes: `mediaSuppression.ts:349-366` has no `res.ok` check and swallows `.catch`; `RiffleMediaViewer.tsx:734` and the sheet path call `setMediaReported(true)` before awaiting; `server.ts:832` rate-limits `/api/report` | **Logged** - `BUG-2026-11-27T17-02-00Z`, with a fix shape. It needs a network-layer change *and* new user-facing wording, which is a product decision, not a copy tweak inside this story |
| **F2** the reason ban was a closed three-word list | medium | yes: a reworded constant such as "it is flagged as spam for every reader" passed all 7 assertions | **Fixed** - the ban covers the documented reason vocabulary and the description shape is pinned as `<action name> - it is ...`. Mutation-proven: applying the reviewer's own example made the test red, message quoting the offending string |
| **F2b** also pin the canonical sentence as a literal in the test | - | no: the capsule explicitly forbids it - "Assertions must not be a second copy of the string" (spec section on Constraints) | **Declined** - a re-typed duplicate drifts with the constant and still passes; the shape assertion is the same guard without the duplication |
| **F3** PRD section 1 still said "for that user" | low | yes: `docs/media-reporting.md:11` | **Fixed** - section 1 now matches sections 2/5.1 and states the shared-pool strip |
| **F4** the disclosure is `title`-only, invisible to touch readers; "while we look" implies the hide ends | low to medium on a mobile-first product | yes: both slots set only `title` (`:965`, `:1336`) | **Logged** - `BUG-2026-11-27T17-03-00Z`; making it visible is a layout change needing an `impeccable` pass, and the wording is the product owner's call |
| **F5** bundle bookkeeping: stale commit list, "two string constants" where three are exported | low | yes | **Fixed** in `specs/verifications/e03s03-verify.yaml` |
| Boy Scout: unused `Film` import in the touched file (the validator flagged it as the only branch-file lint warning) | low | yes, and it is present on `main` too - single occurrence, the import line | **Fixed** - removed; lint warnings 50 -> 49, typecheck still 0 |

The reviewer's answers to Q1/Q3/Q5/Q6 also cleared three things this audit had worried about: no
other user-visible copy in `src/` under-claims the scope (the surviving "this device" strings belong
to bookmarks and genuinely local features); the duplicated `aria-label` does not violate
label-in-name (the accessible name contains the visible label verbatim, and with `aria-label`
present the `title` maps to the accessible description - and the spec correctly avoided inventing
`aria-description`, which is not an attribute); and the failure injection lives entirely inside this
suite's own CDP session, so it cannot mask a fetch failure anywhere else.

**Verdict after Round 2: READY to land.** Two medium defects surfaced by the review are recorded
with reproducible root causes and fix shapes rather than waved off as out of scope, and the one
review request that contradicted the capsule was declined with the reason written down. Gates after
these fixes: typecheck 0, lint 0 errors / 49 warnings, `npm test` exit 0 at 467 / 463 / 0 / 4
(2026-11-27T17:05:14Z), contract suite 7/7.


---

# Round 3 - the land gate went red on a suite this branch never touched

`land-branch.sh` runs `npm test` before it merges. The first attempt stopped there:

```
467 tests / 462 pass / 1 fail
the badge credits the asset actually displayed on the lead-poster rung
  + actual   ''
  - expected 'CC BY-SA 4.0: Antikythera mechanism, image by E. Person'
```

`tests/mediaAttributionContract.test.ts` is e03s02's contract, already on `main`. Three `npm test`
runs immediately before the land were green, and the branch does not import that fixture. The
instinct to reach for is "environmental, re-run it". That instinct is what this section exists to
record, because the failure was real, reproducible, and ours to fix.

**Root cause.** `__e03s02Open()` drove the sheet with two fixed 60 ms sleeps. If a React commit
missed the first sleep, `findPanel()` returned `undefined`, the `if (details)` guard swallowed the
lost Details click without a word, `__e03s02Read()` found no second paragraph and returned
`raw: ''`, and the `before()` hook's `assert.equal(opened, 6)` still passed - because `opened`
counted *mounted sections*, not readable sheets. A broken harness therefore reported success, and
the failure surfaced as an assertion about production attribution.

**Trigger.** `pgrep -f riffle-cdp-profile` found 83 headless-Chromium processes and 11 profile
directories - the oldest about 24 hours old, all leftovers of runs a wall-clock `timeout` killed
before its `after()` hook could call `killChrome()` - plus four stray vite servers, against nine
concurrent test files on ten cores.

**Proof, not plausible-sounding.** Delete the render the sleep stands in for (patch the fixture so
the Details click cannot happen) and run both harnesses:

| Harness | Outcome |
|---|---|
| Fixed `tick(60)` (as shipped on `main`) | `2 pass / 2 fail`, message `actual: '' vs expected: 'CC BY-SA 4.0: ...'` - the land-gate signature, byte for byte |
| Polling (this branch) | all four scenarios fail through the hook: "every mounted run should have its sheet open, Details expanded, and raw attribution painted", after spending the full wait budget (31.7 s) |

Same injected fault; the old harness blamed the product, the new one names the fixture.

**Fix.** `attributionContract.entry.tsx` now waits for the state it is about to read - `settle()` /
`settleFor()`, the pattern `reportContract.entry.tsx` already used - and `__e03s02Open()` returns the
count of runs that actually reached a readable state. `__e03s02Swap()` polls for the swapped credit
instead of sleeping 120 ms, which cut that scenario from 122 ms to 28 ms.

**Verification after the fix.** Repeated `npm test` green; both browser suites green concurrently
(11/11); `npm run test:coverage` exit 0 at 83.68% lines; terminal verdict 2026-11-27T17:50:19Z to
17:51:15Z, exit 0, 467 / 463 / 0 / 4; lint 0 errors / 49 warnings; and `pgrep -f riffle-cdp-profile`
returns 0 after a full run, so the suite cleans up after itself when it is not killed.

**Left as a known gap, written down.** Interrupted browser suites still leak Chromium - a SIGKILL'd
harness cannot reach `after()`. `killChrome()` already signals the whole process group, so a killed
run leaks exactly one browser tree; a `pretest` sweep of stale `riffle-cdp-profile-*` directories
would make the machine self-cleaning, and that belongs to whoever next owns the browser harness.

**Verdict after Round 3: READY to land** - with one honest caveat worth saying out loud: the land
gate was the only thing that caught this, which is precisely the argument for running it instead of
trusting three clean local runs.

## Post-release note — what the story gate covers now

Archiving the capsule took e03's ledgers out of the `specs/epics/*/*.yaml` glob, so
`scripts/run-story-verify.sh` went from `3 PASS / 27 SKIP` to `0 PASS / 0 FAIL / 19 SKIP` and still
exits 0. Recorded in the addendum to BUG-2026-11-27T14-08-58Z. The practical consequence for this
project: the shipped-behaviour net for e03 is the browser contract suites that run in `npm test` and
in CI, not that gate — and an empty sweep from it must never be quoted as evidence.
