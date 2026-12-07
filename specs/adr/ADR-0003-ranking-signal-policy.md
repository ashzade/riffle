# ADR-0003 — Ranking signal policy: keep calibrated dwell, add small source-click weight

Status: Accepted | Date: 2026-12-06 | Story: owner ruling (no epic; product decision recorded directly) | Supersedes: — (amends the dwell commitment in `PRODUCT.md` §Positioning and the source-click guardrail in the phase 3 plan)

## Context — what was true in the repo when this decision was recorded

Two canonical-doc commitments contradicted shipped behavior and each other:

- `PRODUCT.md:30` and `specs/product/VISION_LATEST.yaml:12` committed to "**zero** ranking weight on dwell time" — while `server/qualityScore.ts:74` ships `dwell: 0.2`, the second-largest weight in `DEFAULT_RANKING_CONFIG`. The shipped dwell is already *calibrated active reading*: gated on a 3-second hook view and clamped to 45 s (`server/qualityScore.ts:166-171`, `calculateActiveDwellEngagement`), so idle tabs and accidental impressions cannot inflate it. The phase 3 plan that introduced it (`docs/v2/phases/phase_3_feed_ranking_dwell_calibration_telemetry.md`, task 1) never amended the docs, and the contradiction survived until audit.
- The same phase 3 plan (guardrail `:9`, task 1 `:23`, exit criteria `:50`) forbade external source clicks in the quality score, and the code enforces it (`server/qualityScore.ts:14`, `:168-169` — "V1 rule: zero ranking weight on source clicks"). The client already emits the events (`src/services/telemetryService.ts:425-431` `recordWikiClick`/`recordSourceClick`; UI call sites include `src/components/SummaryCard.tsx:250`, `src/components/media/RiffleMediaViewer.tsx:954`), so the data exists and is unused for ranking.
- Owner ruling, 2026-12-06: keep dwell as a ranking signal at its current calibrated weight; give source clicks a small weight (0.05) **in the quality score only**; DCR and all north-star metrics unchanged.

## Decision

External source clicks (`WIKI_CLICK`, `SOURCE_CLICK`, `CITATION_CLICK`) carry a positive ranking weight of **0.05** in the global quality score, while remaining excluded from DCR and every analytics north-star metric; dwell time remains a ranking signal at its existing calibrated weight (0.2, hook-gated + 45 s clamp).

**In scope:**

- `RankingConfig` / `DEFAULT_RANKING_CONFIG` weights in `server/qualityScore.ts` and the `calculateGlobalQuality` scoring path — wherever the global quality score feeds ranking.
- Source-click aggregation into per-card metric records (`CardMetricRecord`), gated through the same per-event dedup / daily caps (`shouldCountEvent`) as existing signals.
- Amended `PRODUCT.md` §Positioning and `specs/product/VISION_LATEST.yaml` ethics (landed with this ADR).
- Tests pinning: (a) source-click events move the quality score by the expected 0.05-weighted amount, (b) DCR output is unchanged by source clicks, (c) dwell behavior is unchanged.

**Out of scope:**

- The DCR definition and its converting-event list (`PRODUCT.md:20`, `server/telemetryQueue.ts:339-347`) — unchanged.
- The dwell calibration mechanism (`calculateActiveDwellEngagement`, `MAX_DWELL_MS = 45_000`) — confirmed, not modified.
- Client instrumentation — events are already emitted; no new telemetry surface.
- The north-star metric (DCR) and analytics rollups.

## Consequences

**What must now be true:**

- The quality score gives a small positive signal to cards whose readers click through to sources; the feed can rank genuinely enriching topics slightly higher.
- The canonical docs describe the policy actually shipped: dwell = calibrated active reading (not zero), source clicks = small quality weight excluded from DCR.

**What is no longer true:**

- The phase 3 guardrail "never include external source clicks in … global quality score" (`docs/v2/phases/phase_3_...md:9`) and its exit criterion (`:50`) are superseded for the quality-score portion; they remain true for DCR.
- The "zero weight on dwell time" commitment in `PRODUCT.md:30` / `VISION_LATEST.yaml:12` is replaced: dwell is weighted, but only as calibrated active reading. The underlying brand commitment — never optimizing for raw time-in-app — is preserved; idle time still scores zero.

**What is not yet true (this ADR is a decision, not a claim of conformance):**

- The code still gives source clicks zero weight until the implementation lands; the "V1 rule" comments at `server/qualityScore.ts:14`, `:168-169` stay accurate until that change and must be updated in the same change.
- The 0.05 weight is a ruling, not an empirically tuned number; revisit if DCR or deck-open rate degrades after landing.
- Weights are additive, so adding 0.05 slightly shifts the effective share of the other signals; tests pinning absolute score values may need re-pinning.

## Alternatives considered

- **Keep zero weight on source clicks (phase 3 guardrail).** Rejected: click-through to a source is real evidence of learning value; the owner ruled to credit it — at small weight, so outbound behavior never outranks in-app depth.
- **Count source clicks toward DCR.** Rejected: DCR must stay a pure in-app depth measure; `PRODUCT.md:18` ("depth we cannot vouch for") remains true where it matters — the north-star metric.
- **Zero out dwell to honor the old docs literally.** Rejected: the shipped dwell is already idle-safe (3 s hook gate, 45 s clamp); the docs were wrong about what the product does, so the docs were amended instead.
- **A larger source-click weight (≥ 0.1).** Rejected: at that scale ranking would start rewarding outbound behavior over learning inside the product.