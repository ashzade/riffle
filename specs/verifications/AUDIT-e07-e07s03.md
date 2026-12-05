# AUDIT — e07s03 (deck-open telemetry names the input modality; DCR decision recorded)

**Range:** `7cc8001..8a49fc7` on `feat/e07s03-deck-open-modality` — 6 commits, 9 files, +163/−43
**Code surface:** `src/services/telemetryService.ts` (+32/−8: enum, gate, pure seam), `src/components/TopicRow.tsx`
(+17/−6: origin parameter + routing), `src/components/FeedContainer.tsx` (+8/−3: nav-map type + `nav.next('keyboard')`),
`tests/diveDeeperDcr.test.ts` (+19/−8: renegotiated), `tests/deckOpenModality.test.ts` (+73, new)
**Verdict:** PASS
**Date:** 2026-12-05

## Look-here-first (churn)

Per `bp-churn-rank.sh`: `src/components/TopicRow.tsx` (57 commits/90d) and `src/components/FeedContainer.tsx`
(53) are the hot files in this diff and are reviewed first. Both deltas are small: TopicRow's handler gains
an optional `origin` parameter and one seam call; FeedContainer's change is a map-entry type widening plus
one call site inside the ArrowRight branch. The React-event-as-first-argument hazard at pointer call sites is
handled by the pure seam comparing `=== 'keyboard'` — any event object falls through to 'button'.

## Supply chain & security

- ✓ No new dependencies; no external packages proposed (slopcheck by absence, per the spec).
- ✓ No secrets in the diff (`sk-`, `ghp_`, `AKIA` — grep clean).
- ✓ Playwright-core probe ran from `/tmp/e07s03-probe`, never entered the repo.
- ✓ OWASP spot-check: the change is metric vocabulary and an optional parameter — no user data, no new
  network surface, no eval. The telemetry batch endpoint was exercised as-is by the probe.

## Provenance & metadata

- ✓ Conventional Commits; every commit carries a `Story: e07s03` trailer; no Co-authored-by footers.
- ✓ RED/GREEN pairs recorded: `e95c25d` → `45b533c` (contract renegotiated with the enum — same commit
  boundary required by the epic constraint), `96f4039` → `231420d` (routing).
- ✓ Ledger flips only after each task's verify command exited 0.

## The renegotiation point (the story's main risk)

- ✓ `tests/diveDeeperDcr.test.ts` was renegotiated in the SAME change as the enum, not edited after the
  fact: the RED commit precedes the implementation commit, and the test comment carries the decision
  reference (2026-12-05, e07s03) plus the DCR-consequence note (rise attributable to the modality becoming
  countable, first post-ship measurement is the baseline). The 2026-11-25 decision comment in the service
  records the revision rather than being overwritten.
- ✓ The four original trigger values keep their meaning — asserted one-by-one in the renegotiated test.

## Law of Demeter

- ✓ `deckOpenTriggerForAdvance` is a pure function over one primitive; TopicRow never inspects the key
  event, and FeedContainer never inspects the trigger vocabulary — each names its own concern once.
- ✓ The nav map stays a single registration site (pinned by a test); pointer and keyboard share the
  handler, the origin parameter is the only difference.

## CONVENTIONS.md compliance

- ✓ Named exports only; no `any` on public API types (the seam's parameter is `'keyboard' | undefined`).
- ✓ Output files under `specs/`; no root-level docs; `data/` untouched.

## Scope

- ✓ The diff is the story: enum + gate + one pure seam + one routing parameter + two test files.
  `handleFooterPrevFact` and `handleFooterSelectCardIndex` are untouched (prev never records deck-open;
  the epic constraint covers only the advance path).
- ✓ The stale "'button' covers both non-swipe advance paths" comment was replaced, and its removal is
  pinned by the new test — the comment IS the old contract.
- ✓ Negative discipline proven: reverting `nav.next('keyboard')` fails deckOpenModality (3/1); reverting
  the gate to swipe-only fails diveDeeperDcr (5/1); tree restored, both green after.

## Types and safety

- ✓ The origin parameter is optional and narrowly typed; no casts introduced. One `as 'keyboard' | undefined`
  in a TEST asserting the fall-through for non-keyboard values — deliberate, in the test only.
- ✓ Existing deck-navigation tests in the full suite catch a stale channel or a split registration.

## Test coverage

- ✓ F.I.R.S.T: fast (ms), independent, self-checking; the pure seam is behavioural, the wiring is pinned
  at source level per the e09 pattern (no DOM harness in this repo).
- ✓ Headless-Chromium probe 2/2: keyboard-only advance moved the server funnel `deckOpened` 33 → 34 —
  the first observation of the keyboard path lighting the metric — and idle reloads added nothing.
- ✓ `npm run a11y:audit` exit 0 (spec step 5): no unwaived findings; the story changes no geometry.

## SOLID and heuristics

- ✓ Single Responsibility: the service owns the vocabulary and the gate; the components own routing.
- ✓ Open/Closed: a future modality joins by extending the seam's input — no call-site forks.
- ✓ Minimal: no ref channel, no event-bus, no signature churn beyond the one nav-map entry type.

## Red flags

Self-intersection log: the first ledger-flip script silently matched nothing (YAML line-wrap mismatch) and
reported success — caught by counting `status: passing` occurrences (1 expected 3, found 1). Fixed with
exact-text edits and re-verified by count. Also: the probe's second check tolerates +1 because a reload can
re-open a second topic row's deck; the tolerance is recorded in the probe output rather than hidden.

**Verdict: PASS — proceed to release (solo-git land).**