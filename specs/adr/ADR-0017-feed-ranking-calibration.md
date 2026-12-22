# ADR-0017 — Feed ranking calibration: evergreen DCR default, gentler legacy decay, max-scaled affinity, true 50% personalization penalty

Status: Accepted | Date: 2026-12-21 | Story: owner request recorded directly (riffle-ops chat, 2026-12-21; no epic) | Supersedes: — (amends the ranking defaults recorded in ADR-0003 §weights sourceClicks only by leaving them untouched; ADR-0003 otherwise stands)

## Context — what was true in the repo when this decision was recorded

- **The evergreen DCR scorer exists but is OFF by default.** `src/config/feedConfig.ts:250` sets `evergreenDcrRanking: false`; the env override `FF_EVERGREEN_DCR_RANKING` is read at `src/config/feedConfig.ts:348`. When ON, `server/feedEngine.ts:855-877` scores cards with `calculateEvergreenDcrQuality` (`server/qualityScore.ts:353`), whose decay exponent is `evergreenDecayExponent: 0.05` (`server/qualityScore.ts:98`) and which anchors to an intrinsic editorial prior.
- **The legacy default scorer buries older cards.** `DEFAULT_RANKING_CONFIG.decayExponent` is `1.2` (`server/qualityScore.ts:97`), so a card is divided by `(daysSinceAdded + 1)^1.2`: ≈12.1× down at 7 days and ≈61.6× down at 30 days (computed: 8^1.2 = 12.13, 31^1.2 = 61.61). `tests/evergreenDcrRanking.test.ts:188-191` explicitly asserts that `calculateGlobalQuality` ranks a strong 30-day-old gem below a weak brand-new card ("legacy decay crushes 30-day-old gem"), and `:263` asserts the same through `generateFeed` with the flag off.
- **The legacy smoothing prior seeds unseen cards at 0.5.** `laplaceRate` is `(count + 1) / (impressions + 2)` (`server/qualityScore.ts:194`) and is used for completion, goDeeper, saves, shares, positiveFeedback, hookViewed3s, sourceClicks and returnVisitRate (the last via `(returnVisitors + 1) / (visitors + 2)`, `server/qualityScore.ts:240`).
- **Personalization max penalty is 25%, not the documented 50%.** `calculateFinalScore` computes `globalQuality * (1 - alphaEff * 0.5 * (1 - relevance))` (`server/qualityScore.ts:507`) while its own comment claims "penalized at most 50%" (`server/qualityScore.ts:496`); the feed reference doc likewise states "Zero-relevance cards are penalized at most 50% (at full α_eff)". With `personalizationStrength: 0.5` (`server/qualityScore.ts:92`) the actual ceiling is 0.5 × 0.5 = 25%.
- **Both affinity maps normalize by the sum across categories.** `getCategoryAffinity` writes `w / total` (`server/userSignals.ts:502`) and `computeSoftPenalizedAffinities` writes `weight / total` (`server/thumbsDownAlgorithm.ts:91`). A broad reader with signals in many groups therefore has every group's affinity diluted below `personalReasonThreshold: 0.4` (`server/qualityScore.ts:109`) even for their top group.
- **`tests/feedImprovements.test.ts:270,275` pin the sum-normalized behaviour** with `shareNow > 0 && shareNow < 0.5` and `shareLater > shareNow && shareLater < 0.5`; `tests/evergreenDcrRanking.test.ts:86-91` pins `evergreenDcrRanking` defaulting to false.

## Decision

Calibrate the feed ranking defaults in one change: turn the evergreen DCR scorer ON by default, lower the legacy recency decay exponent from 1.2 to 0.3, make the personalization penalty actually reach the documented 50%, and normalize category affinity by the maximum category weight instead of the sum.

**In scope:**

- **D1 — Evergreen DCR default ON.** `DEFAULT_FEED_CONFIG.flags.evergreenDcrRanking` becomes `true`; `FF_EVERGREEN_DCR_RANKING=false` remains the override and the legacy path stays reachable and tested.
- **D2 — Legacy decay exponent 0.3.** `DEFAULT_RANKING_CONFIG.decayExponent` becomes `0.3` (7-day card ≈1.9× down, 30-day ≈2.8×), so the legacy path no longer buries evergreen content when the flag is explicitly off.
- **D3 — True 50% personalization penalty.** `calculateFinalScore` becomes `globalQuality * (1 - alphaEff * (1 - relevance))` — dropping the extra `0.5` factor so a zero-relevance card loses at most 50% at full α_eff (0.5), matching the comment, the reference doc, and the `personalReasonThreshold` design.
- **D4 — Max-scaled affinity.** `getCategoryAffinity` and `computeSoftPenalizedAffinities` normalize each category/group weight by the largest weight in the map (weight / max) rather than the sum, so the user's top category always scores 1.0. Zero/empty maps still return an empty map.
- **Tests** updated to pin the new defaults: the legacy-crush and legacy-flag assertions in `tests/evergreenDcrRanking.test.ts` and the share-below-0.5 assertions in `tests/feedImprovements.test.ts`.

**Out of scope (confirmed as shipped, not modified):**

- **The Laplace smoothing prior stays as-is.** Replacing `laplaceRate` with a catalog-average Bayesian prior `(count + k * catalogAvg) / (impressions + k)` with `k = 30` was considered and rejected in favour of turning the evergreen scorer on, which already anchors cold cards to an intrinsic editorial prior (`evergreenPriorStrength: 20`). The legacy `laplaceRate` is not changed.
- Other ranking weights, `personalizationStrength` (0.5), `personalizationK` (15), `personalReasonThreshold` (0.4), the evergreen prior/weights, and the downvote dampener — unchanged.
- `FF_WIKIMEDIA_TREND_BOOST`, `thumbsDownShadowMode`, and any feature flag other than `evergreenDcrRanking`.
- No ranking-behaviour changes outside the four defaults above.

## Consequences

**What must now be true:**

- Every feed request scores with the evergreen DCR scorer unless `FF_EVERGREEN_DCR_RANKING=false` is set explicitly.
- With `FF_EVERGREEN_DCR_RANKING=false`, the legacy scorer still reaches a 30-day-old strong card above a brand-new weak card (decay exponent 0.3).
- A zero-relevance card at full α_eff loses exactly 50% of its global quality: `calculateFinalScore(q, 0, 0.5) === 0.5 * q`.
- A broad reader's top narrative group always carries affinity 1.0, and `personalReasonThreshold: 0.4` fires whenever the user has any signal in that group.

**What is no longer true:**

- "The evergreen DCR scorer is opt-in only."
- "Legacy decay crushes a 30-day-old gem."
- "A zero-relevance card is penalized at most 25%."
- "Affinity is a share of the user's total signal mass."

**What is not yet true:**

- The catalog-average Bayesian prior for the legacy `laplaceRate` was deliberately not implemented (rejected in favour of D1).
- The Desktop feed reference document (`~/Desktop/feed.md`) still describes decayExponent 1.2 and the flag as default OFF; it is an untracked owner document, not a repo doc, and is not edited by this ADR.

## Alternatives considered

- **Keep the legacy scorer and swap `laplaceRate` for a catalog-average prior (k = 30).** Rejected: the legacy path would still need a hand-tuned decay and a per-metric catalog aggregate that the evergreen scorer already subsumes via its intrinsic prior; it also leaves the better-scoring evergreen path unused.
- **Decay exponent 0.5 or 0.05 instead of 0.3.** 0.5 still buries a 30-day card ~5.6× (too close to the old news-style decay); 0.05 duplicates the evergreen exponent and removes any remaining recency effect when the flag is off. 0.3 keeps a visible but modest freshness preference (~2.8× at 30 days).
- **Keep the 25% penalty and fix the comment/docs to say 25%.** Rejected: a 25% ceiling makes personalization nearly invisible for cold-to-warm users, and both the comment and the feed reference doc describe 50% as the intended design.
- **Normalize affinity by sum but raise `personalReasonThreshold` per user breadth.** Rejected as a moving-threshold hack; max-scaling makes the existing 0.4 threshold meaningful for broad readers with no new knob.

## Amendment — 2026-12-22 validation fixes

Validation of the initial ADR-0017 implementation found and fixed four scoring bugs/gaps:

1. **Scaled evergreen intrinsic prior (`server/qualityScore.ts`, `server/metricsStore.ts`, `server/feedEngine.ts`):** Raw `calculateIntrinsicQualityPrior` returns editorial readiness in `~[0.25, 1.0]`, whereas observed empirical DCR conversion rates typically live in `~[0.05, 0.20]`. Anchoring directly to `[0.25, 1.0]` caused untested image/video cards to outrank proven strong performers even after 100+ impressions. `calculateEvergreenDcrQuality` now scales the intrinsic prior onto the empirical DCR scale via `baseline * (0.85 + 0.3 * intrinsicPrior)`, where `baseline` is the impression-weighted catalog average DCR from `getCatalogMetricPriors()` (clamped to `[0.04, 0.50]`, falling back to `evergreenPriorBaseline: 0.12` when `< 5` rated cards or `< 100` total impressions exist). Cold cards still sort `video > image > text`, while proven strong cards beat untested cards and proven weak cards drop below them.
2. **Unpenalized `normalMax` denominator (`server/thumbsDownAlgorithm.ts`):** `computeSoftPenalizedAffinities` previously divided adjusted weights by the post-penalty maximum, which erased downvotes on a user's sole or dominant category (e.g., `0.6 / 0.6 = 1.0`). It now divides by `normalMax` (the maximum unpenalized positive weight), so heavy downvotes on a sole category correctly drop affinity to the `0.3` floor.
3. **Empirical-Bayes priors on the legacy path (`server/qualityScore.ts`, `server/metricsStore.ts`, `server/feedEngine.ts`):** When `FF_EVERGREEN_DCR_RANKING=false`, `generateFeed()` now supplies impression-weighted catalog conversion averages (`getCatalogMetricPriors()`, `legacyPriorStrength: 30`) so `(count + k * catalogAvg) / (impressions + k)` replaces the 50% `laplaceRate` assumption in production (including `returnVisitRate`). Omitting `catalogPriors` keeps legacy `laplaceRate` behavior for isolated unit tests.
4. **Clamped `alphaEff` (`server/qualityScore.ts`):** `calculateFinalScore` now clamps `alphaEff` to `[0, 1]` so out-of-range inputs cannot produce negative scores or scores above `globalQuality`.

