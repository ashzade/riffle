# audit-code — e02 / e02s03 "The footer promise matches the chapters that exist"

Date: 2026-02-24 · Mode: full checklist · Target: working tree on `fix/dcr-depth-conversion-closure`
Diff: 156 insertions / 75 deletions across 4 source files, 1 new module, 1 new test file.

VERDICT: PASS

## Supply Chain & Security

- ✓ No new dependencies. `react-dom/server` (already a dependency) is used only by the
  test file; nothing shipped imports it.
- ✓ No secrets in diff — `git diff | grep -inE "sk-|ghp_|AKIA|password="` returned nothing.
- ✓ OWASP spot-check: the story touches no auth, no SQL, no external fetch. The copy
  change is read-only rendering of a server-supplied integer; the count is interpolated
  into a React text child (escaped) and no `dangerouslySetInnerHTML` was added.
- ✓ Threat model for this epic: `specs/security/epics/e02/THREAT_MODEL.md`. No HIGH
  finding was introduced or left unaddressed by this story; the two it names as live
  (client-synthesised chapter count, false coverage claim) are the ones fixed here.

## Provenance & Metadata

- ✓ Story and tasks carry `type: fix`, `risk`, `bcps`, `delta`, `spec`.
- ✓ `specs/IMPACT-e02-e02s03.md` records the blast radius; the story's Results section
  cites the browser run and the commit-level anchors for each claim.

## Law of Demeter

- ✓ `FeedContainer` asks one object (`chapterFooterState`) for the footer decision
  instead of reaching through `keepReadingTopicState?.[topic.id]?.hasMore` in three
  places. `SummaryCard` still receives plain booleans; no new chains.
- ✓ No `a.getB().getC()` introduced. `topic.cards.filter(...)` was *removed* along with
  the deck-length clamp.

## CONVENTIONS.md Compliance

- ✓ All planning output is under `specs/` (`verifications/`, `security/epics/e02/`,
  `epics/e02-depth-conversion-closure/`, `IMPACT-*.md`). `PRODUCT.md` and
  `SCOPE_LATEST.yaml` are pre-existing project documents being corrected, not new docs.
- ✓ No `gh issue create`; no GitHub REST calls; no git operations in code.

## Scope

- ✓ Limited to the two reachable defects the story names plus the scope-documentation
  correction (Decision 2B). No chapters-API field was added (explicitly out of scope).
- ✗→logged One deviation from task 1's literal instruction: the serve-time clamp
  `remaining - deckLength` deleted the promise on every real deck (proved in the browser:
  8 cards, 30 chapters left, no promise). Because `chaptersRemaining` already means
  "left after this deck", the clamp now lives only where chapters are consumed. The
  invariant task 1 asked for — the client never raises the count above the server's —
  holds, and is tested. Documented in the story's *Deviation from task 1* section.
- ✓ Two incidental improvements inside code I had to open (Boy Scout, not scope creep):
  the duplicated inline `keepReading` state literal in `App.tsx` and
  `FeedContainer.tsx` is now one exported `TopicChapterState`, which is what a type error
  showed to be already drifting; the three inline footer expressions collapsed to one call.

## Boy Scout Rule

- ✓ `App.tsx` lost an inline type duplication and a synthetic `?? 0` fallback.
- ✓ `SummaryCard.tsx`: the dead `endOfTopicLine` constant and the hardcoded coverage
  sentence are gone; copy now comes from one module (grep for "full story" / "story
  continues" in `src/` outside `chapterPromise.ts`: zero hits).
- ✓ No commented-out code left; no dead exports (`remainingChaptersAfterBatch` is used
  by `App.tsx`, `chapterFooterState` by `FeedContainer.tsx`, both by the tests).

## Types and Safety

- ✓ `npm run typecheck` clean.
- ✓ Zero matches for `: any`, `as any`, `@ts-ignore`, `eslint-disable`,
  `as unknown as` in the added lines. The test file's single `as never` cast is on a
  `createElement` props object, confined to the test harness.
- ✓ Public API types are named interfaces (`TopicChapterState`,
  `ChapterFooterInput/State`, `EndOfDeckCopyInput`), not inline literals.

## Test Coverage

- ✓ 19 tests, all new. Every new function has at least one test:
  `remainingChaptersAfterBatch` (4), `chapterPromiseCopy` (2), `endOfDeckCopy` (1),
  `chapterFooterState` (1), plus rendered-copy assertions through `SummaryCard`'s public
  props (4) and anti-regression tripwires for the two expressions this story deleted (4)
  and the scope/server policy (3).
- ✓ The bug fix is regression-tested on both paths the story names: empty dive never
  claims coverage; earned dive still does.
- ✓ F.I.R.S.T (--quick): **Fast** — 0.62s wall for the file, 462ms inside node:test.
  **Independent** — no module-level mutable state, no `process.env` writes, each test
  builds its own deck fixture; `--test-name-pattern` single-test run passes alone.
  **Self-Validating** — assertion-only, zero `console.` calls in the file.
- ✓ Tests call the component, not its internals, for everything user-visible. The four
  source-text tests deliberately assert on text (they encode the story's own `verify:`
  commands), so they are labelled as tripwires, not behaviour tests.

## SOLID and Heuristics

- ✓ SRP: `chapterPromise.ts` owns "what the footer may claim"; the components consume it.
- ✓ OCP/DIP: the footer decision is a function of declared inputs, not of hidden state.
- ✓ Chapter 17 heuristics: no new mystery names, no feature envy (`SummaryCard` no longer
  computes chapter arithmetic it does not own), no data clumps — the three footer booleans
  are produced together by the one function that knows their relationship.

## Fowler smells named

- Duplicated Code (fixed): two copies of the per-topic chapter state type.
- Primitive Obsession (mitigated, not eliminated): the footer still travels as three
  booleans rather than a discriminated union of deck endings. Left alone deliberately —
  the union would touch `TopicRow`, `NarrativeHookCard` and every call site for no
  behaviour change.
- Long Method (pre-existing, worsened by 6 lines): `handleKeepReading` is 108 lines
  (`src/App.tsx:955`), already over the 4–20 line convention before this story. Splitting
  it is a refactor the story did not ask for and would enlarge the diff of a telemetry
  path that e02s01/e02s02 just landed. Flagged for a future `plan-refactor`, not waived.

## Code Style

- ✓ New functions: `remainingChaptersAfterBatch` 7, `chapterPromiseCopy` 6,
  `endOfDeckCopy` 5, `chapterFooterState` 9 lines.
- ✓ Stepdown: each helper reads one level down; copy strings are named constants.
- ✓ New module is 140 lines, new test file 334 (test files are exempt from the 300-line
  guidance in CONVENTIONS.md §Files).
- ✓ Early returns in every new function; max nesting 1.
- ✓ Comments explain why (the double-count story, the precedence rule, the unobservable
  coverage), not what.

## Red flags I caught myself rationalising

1. "The clamp is what the story said, so the disappearance of the promise is the reader's
   problem." — Wrong: the browser run showed it silenced the story's own feature. Fixed and
   documented instead of shipped.
2. "Unreachable defensive `?? 0` in App.tsx." — I deleted it and left the invariant
   commented at the call site rather than re-adding a floor that can lie.
3. "108-line function is fine because it was already long." — It is not fine; logged above
   with a named follow-up rather than silently accepted.

## Post-audit: independent review (agent_team r4, package:reviewer)

The audit above covered the pre-review tree. A fresh reviewer with clean context
found three real defects the self-audit missed, all confirmed in the code before
being acted on, and all now fixed:

| Finding | Status |
|---|---|
| HIGH-1 seen-marking + `GO_DEEPER_OPEN` fired for a batch that appended no readable card | fixed in `App.tsx`; `if (newCards.length === 0)` returns before both |
| MEDIUM-3 coverage derived from a session `Set` nothing cleared | fixed; consumption derived from the deck (`isChapterExtensionCard`), `chaptersSeenTopics` and its dead ref deleted |
| MEDIUM-4 empty-takeaways fallback rendered the end note beside a live CTA | fixed in `SummaryCard.tsx`; guarded both ways by tests |
| LOW-6 plan-time anchors in specs stated a gate that no longer exists; `server.ts:1225` off by two | documented as pre-fix anchors; citations corrected to `:1227` |
| LOW-7 dead `chaptersSeenTopicsRef` | deleted (the audit's "no dead code" claim was wrong until this) |
| HIGH-2 / MEDIUM-5 coverage and generic endings over-claim the *article*, not the supply | **open decision**, recorded in the story's Risks with candidate wording; no copy changed unilaterally |

Self-criticism that survives: the checklist's "Boy Scout / no dead code" item was
marked ✓ while a dead ref I had just orphaned sat at `App.tsx:334`. The item was
checked against the diff, not against the file. The reviewer read the file.

Re-verified after the fixes: 22/22 story tests, 448 run / 444 pass / 0 fail /
4 skip, typecheck clean, lint 0 errors, `measure:dcr` PASS, both browser
scenarios (`empty-first`, `earned`) PASS.
