# Phase 3: Feed Ranking, Dwell Calibration & Telemetry

## Objective
Align Riffle's feed assembly, ranking algorithm, share endpoints, and telemetry pipeline with V1 product rules: pin **Today's Topic** at slot 0, prioritize **new topics since the user's last visit**, make **active reading dwell time** a primary ranking signal while **removing all ranking/DCR weight from external source clicks**, enforce the variety cap by default, and capture full V1 funnel & quality telemetry.

---

## Global Guardrails for This Phase
- **Zero Ranking Weight on Source Clicks**: Keep tracking raw `source_click` / `wiki_click` only if needed for debugging, or ignore them in scoring—**never** include external source clicks in Depth Conversion Rate (DCR), engagement velocity, or global quality score.
- **Keep Existing Source URLs in API Payloads**: Continue returning `sourceLabel` and `sourceUrl` on topic/card DTOs so the UI's existing `Wiki ↗` links work unchanged.
- **Anonymous Device Identity**: Never require accounts or store PII; key returning-visitor state to anonymous `deviceId` / `since` timestamp.

> **Superseded in part — 2026-12-06, `specs/adr/ADR-0003-ranking-signal-policy.md`.** The
> "Zero Ranking Weight on Source Clicks" guardrail above and task 1's "Strip Source Clicks From
> Scoring & DCR" are superseded for the *quality-score* portion: source clicks now carry a 0.05
> weight in the global quality score only. They remain excluded from DCR and north-star metrics,
> and the exit criteria at the bottom apply to DCR only. The dwell-calibration portion of this
> phase is confirmed, not superseded.

---

## Implementation Tasks

### 1. Re-Calibrate Quality Score & Dwell-Time Weighting
- Locate the topic scoring/ranking module and update the weights:
  - **Add Active Dwell Time**: Replace `weight: 0` on dwell time with calibrated engagement scoring using:
    - `hook_viewed_3s` conversion rate (`dwellMs >= 3000` on Slide 0).
    - Normalized per-card active reading dwell (`clamp(dwellMs, 0, 45000)`).
  - **Combine With Destination Signals**: Weight deck completion rate, `Keep reading` chapter expansions, related-topic trail clicks, bookmarks/saves, and shares alongside Bayesian thumbs-up / thumbs-down dampening.
  - **Strip Source Clicks From Scoring & DCR**: Remove `WIKI_CLICK`, `CITATION_CLICK`, and `SOURCE_CLICK` from DCR formulas and topic quality score calculations.

### 2. Feed Ordering: Today's Topic -> New Since Last Visit -> Personalized + Variety Guard
- Update `/api/feed` (accepting `deviceId`, `since` ISO timestamp, `limit`, `cursor`/`excludeIds`):
  1. **Slot 0 — Daily Featured "Today's Topic"**: Always pin the UTC date's `dailyFeatures` topic first (flagged with `isTodaysTopic: true`), unless the user is landing directly on a shared `?t=<topicId>` link (in which case place the shared topic at Slot 0 and Today's Topic immediately after at Slot 1).
  2. **New Since Last Visit**: When `since` (the returning visitor's `lastVisitAt`) is provided, place active topics with `publishedAt > since` immediately beneath Today's Topic (flagged with `isNewSinceLastVisit: true`).
  3. **Blended Personalized + Wildcard Pool**: Fill remaining slots using the dwell-calibrated quality score + anonymous device tag affinity + exploration wildcards.
  4. **Default Variety Guard**: Enforce `<= 2` consecutive topics from the same category or identical visual media style (`image` vs. `text-only` vs. `video`) **by default** (remove any disabled-by-default feature flags).

### 3. Chapters Endpoint & Share / Retired-Topic Resolution
- **`GET /api/topics/:id/chapters`**:
  - Accepts `afterIndex` (defaulting to the last chapter index in the initial deck) and `limit` (e.g., `3` chapters per batch).
  - Returns `{ chapters: [...], hasMore: boolean }` so the client can paginate cleanly until the source article ends.
- **Share Link Resolution & Open Graph Injection (`/?t=<topicId>&c=<slideIndex>` and `/api/share/topic`)**:
  - When a requested `topicId` is active, inject accurate Open Graph & Twitter card meta tags (`og:title`, `og:description`, `og:image` if verified) and return the topic payload.
  - When a requested `topicId` has `retiredAt != null` or does not exist, return `{ status: 'retired', title, fallbackTodaysTopicId }` with HTTP `200` (not `404`) and safe fallback OG metadata so the client can render the calm archived-topic landing state.

### 4. V1 Funnel & Quality Guardrail Telemetry
- Extend `/api/telemetry` (and batch event ingestion) to record and aggregate:
  - **Topic Funnel**: `impression` -> `hook_viewed_3s` -> `deck_opened` -> `deck_completed` -> `deeper_action` (`keep_reading` | `related_topic` | `saved` | `shared`).
  - **Retention & Loop Metrics**: Anonymous `deviceId` Day-1 / Day-7 return checks, first-visit deck-open rate, and share-landing session depth (`>= 3` topics read after arriving via `?t=`).
  - **Quality Guardrails**: Thumbs-down rate per 1,000 views, media report rate per 1,000 views, and client-reported broken/missing image share.
- Ensure `/api/health` or an internal metrics summary endpoint exposes these aggregated V1 metrics cleanly.

---

## Verification & Exit Criteria
- [ ] Unit tests verify that `source_click` / `wiki_click` events produce **zero** change in topic quality score or DCR.
- [ ] Unit tests verify that high active `dwellMs` and `hook_viewed_3s` measurably boost topic ranking, and that the variety guard never emits 3 consecutive topics of the same category.
- [ ] Integration tests verify `/api/feed` returns Today's Topic at index 0, `publishedAt > since` topics next, and `/api/share/topic` returns `{ status: 'retired' }` gracefully for retired topics.
- [ ] Typecheck and build pass.