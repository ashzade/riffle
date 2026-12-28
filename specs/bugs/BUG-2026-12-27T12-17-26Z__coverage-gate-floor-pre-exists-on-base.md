# BUG-2026-12-27T12-17-26Z — Coverage gate floor (<80% lines) pre-exists on base; restore by testing, not by lowering the threshold

**Date:** 2026-12-27
**Severity:** high
**Priority:** P1
**Scope:** `tests/` (new `*Coverage.test.ts` files), `package.json` (`test:coverage`, `--test-coverage-lines=80` unchanged)
**Status:** fixed — 2026-12-27 (Story: t_ae9ef923)
**Story:** t_ae9ef923

## Symptom

CI 52080914974 was green on the Accessibility audit (first green a11y after
lands `45a8868c` and earlier) but "Test with coverage gate" failed:
`npm run test:coverage` exited 1 with global line coverage 73.80% while the
tally was green (tests=1279 pass=1276 fail=0 skipped=3).

## Root cause

Coverage debt predates the story's lands. Measured locally with the same
command:

| Tree | Exit | Line coverage | Tally |
|---|---|---|---|
| Base `271992b3` (pre-story) | 1 | 74.79% | 1279 / 1275 pass / **1 fail** (feedAuditGate) |
| `main` at `45a8868c` | 1 | 75.55% | 1279 / 1276 / 0 |

The story's lands actually *raised* coverage slightly (the failing gate test
passing again) and never touched the covered surface. The floor had been
unreachable since before the story began; the a11y fixes merely unmasked it
as the last red gate.

## Fix

No threshold change. Restored the gate by adding tests for previously
uncovered pure/DI seams (all network stubbed, throwaway `DATA_DIR`s, no
source files modified):

- `tests/sentenceChunkCoverage.test.ts` — `src/utils/sentenceChunk.ts` 68.8% → 94.6%
- `tests/sourcingSourcesCoverage.test.ts` — `server/sourcing/sources.ts` 21.9% → 94.5%
- `tests/preNarratedCoverage.test.ts` — `server/preNarrated.ts` 42.7% → 86.6%
- `tests/contentPoolFetchCoverage.test.ts` — `fetchPageGallery` / `fetchBatchTopicMetadata` / `fetchArticleHtml` in `server/contentPool.ts`
- `tests/contentPoolHelpersCoverage.test.ts` — `galleryFromArticleMedia`, `galleryToSeedCandidates`, `assignFactMedia`, `reorderFactsToSourceOrder`, `validateLlmFacts`, `cleanCard`, `generateCardId`
- `tests/trendAggregatorCoverage.test.ts` — `server/trendAggregator.ts` 66.0% → 92.9%
- `tests/mediaSuppressionCoverage.test.ts` — `src/services/mediaSuppression.ts` 68.7% → 95.7%
- `tests/userSignalsCoverage.test.ts` — `server/userSignals.ts` 79.8% → 98.5%
- `tests/mediaGapsCoverage.test.ts` — `server/mediaGaps.ts` 76.7% → 93.2% (with existing tests)
- `tests/mediaQualityFiltersCoverage.test.ts` — `server/mediaQualityFilters.ts` 58.5% → 98.3%
- `tests/smallModulesCoverage.test.ts` — `server/mediaSources/{loc,optional,smithsonian,wikipedia}.ts`, `server/share.ts`, `server/archiveDedupe.ts`, `src/services/topicCatalog.ts`
- `tests/contentPoolWikipediaCardCoverage.test.ts` — `fetchWikipediaCard` (~1099–1507)
- `tests/contentPoolInitCoverage.test.ts` — `initContentPool` / `buildSeedCards` (~1700–1845, ~803–929)

Result: `npm run test:coverage` exits 0 at **80.17% lines** (1624 tests, 1621 pass, 0 fail, 3 skipped); lint 0 errors, typecheck clean, `npm run a11y:audit` exit 0. Threshold unchanged at 80.

Remaining intentionally untested surface (documented in the test files):
DOM-only `src/utils/share.ts` image/share entry points, the Postgres write
path in `archiveDedupe.ts`, live network fill paths in `mediaGaps.ts`, and
`harvestPreNarrated` (live Wikimedia/Wikidata hydration).

## Addendum — 2026-12-28 (Story: t_ae9ef923, final increment)

Rebasing the coverage branch onto `origin/main` `b1c5c5aa` exposed five
failures in a local `npm run test:coverage` run. All five reproduced on the
clean base `b1c5c5aa` (and the hook failures also on pre-rebase base
`860ca39f`), so none came from the seeding-isolation commits:

- `tests/hookMediaParity.test.ts` (3 tests): a developer `.env` with
  `ENABLE_AI_SNIPPET_CURATION` + `AI_CURATION_LOCAL_URL` flipped
  `fetchWikipediaCard` onto the LLM-error deterministic fallback, which
  rejected the fixture on the 3-act arc. Without `.env` all six tests pass.
  Fix: pin the deterministic pipeline in the test file by clearing the AI
  env keys at module scope and restoring them in an `after()` hook. No
  assertion changed.
- `tests/motionPolicy.test.ts` (1 test): `IntroCard.tsx`'s comment named
  the reduced-motion media feature literally, which the policy test counts
  as a second naming site. Fix: reworded the comment to "reduced motion";
  the runtime check still goes through `useReducedMotion` only.

The gate threshold (`--test-coverage-lines=80`) is unchanged.

A second local-only run then surfaced one more pre-existing failure (also
present on clean base `b1c5c5aa`): `tests/feedAuditGate.test.ts` control 28
no longer matched `IntroCard.tsx` after that file's rewrite changed the
principle chip's class string. Fix: repointed the control's `old`/`new` at
the current exact string, preserving the down-shift mutation. Final local
`npm run test:coverage` after all three fixes: exit 0, 81.69% lines.
