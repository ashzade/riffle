# Riffle: Implementation Plan — `feed-improvements.md` Addendum

Implements `docs/feed-improvements.md` ("Riffle: Revisions to `implementation_plan.md`").

> **All phases implemented (Phase 0–3).** `tsc --noEmit` clean, `vite build`
> passes, 88/88 tests (17 files). Every user-visible change is flag-gated
> (all flags default off = today's behavior); live smoke tests passed for the
> pool engine, skip resurfacing, dislike shadow mode, and the W3.1 dashboards.

**Status of the base plan:** the document being amended ("Smart Intro Cadence &
Fresh-First Feed with Skipped Topic Resurfacing") is **not in the repo** — none of
its mechanisms (`shouldShowIntro`, skipped-topic resurfacing, fresh-feed cache,
help gesture) exist in code or docs. Where the addendum references base-plan
behavior, this plan reconstructs it explicitly and marks those items **[base]**.
Where the addendum replaces base behavior, only the replacement is built.

**Global rules (from the addendum, applied to every work item):**
- **No new pills, badges, chips, or status dots.** All new labels/hints are
  unboxed text, matching the existing `feedReason` slot on `NarrativeHookCard`.
- **Every threshold is a named constant** in a single config module
  (`server/feedConfig.ts` + `src/config/feedConfig.ts` mirror), overridable via
  env vars, so values tune without code changes.

---

## Current-state audit

| Addendum section | What exists today | Gap |
| :--- | :--- | :--- |
| §1 24h resurfacing | Client sends `seenIds`/`seenTitles`; server excludes **all** seen cards, never resurfaces. No `skippedIds`, no cooldown, no `lastSeenAt` per card | Full build (skip store, cooldown, resurface cap, retirement) |
| §2 14-day intro | `IntroCard` renders **unconditionally** (FeedContainer L364). No `introSeenAt`/`lastVisitAt` gating | Full build (cadence gate + deep-link bypass) |
| §3 No undo | `FeedbackButtons` has no undo toast — already compliant | Verify only (add regression test) |
| §4 Thumbs-down algorithm | Down-vote = `negativeFeedback` counter → global quality weight `-0.15` + category affinity subtraction. No personal mute, no vote weighting, no Bayesian smoothing | Full build (Layers A + B, shadow mode) |
| §5 Pools & variety | Two implicit partitions: Wildcard (~20%) + cold-start (20%). Stochastic `pickCategoryDiverse` (Math.random). No anchor/new/skipped/matched pools, no media-type variety rule, placement non-deterministic | Rebuild Partition & Blend step |
| §6 Tips / metrics / rollout | Telemetry has `gesture_used`, `gesture_error`, `onboarding_completed`, `feed_reason_*`, dwell. No tip system, no feature flags, no pool attribution, no return-rate metrics | Full build |
| §7 Help gesture | **`?` button already absent** from `TopicCardFooter`. No help overlay, no swipe-right-on-Slide-0 handler, no keyboard/AT path | Build gesture + overlay + a11y + hint (button removal is a no-op) |
| — Fresh-feed cache **[base]** | None; every back-nav refetch can reshuffle | Full build (client batch cache) |
| — Testing | **No test runner** in `package.json` | Add vitest (dev dep) + `test` script |

---

## Phase 0 — Foundations (no user-visible change) ✅ Implemented

> **Status: complete.** `tsc --noEmit` clean, `vite build` passes, 16/16 tests
> green (`npm test`), live smoke test confirms `GET /api/flags` serves all-off
> defaults and `FF_*` env vars toggle flags (verified `FF_POOLS=on FF_TIPS=true`).

### W0.1 — Config module
- `server/feedConfig.ts`: all named constants with env overrides:
  - `RESURFACE_COOLDOWN_MS = 24h`, `RESURFACE_MAX_APPEARANCES = 2`
  - `INTRO_RETURN_DAYS = 14`
  - Pools: `ANCHOR_SLOTS=[1]`, `NEW_ARRIVALS_MAX=2`, `NEW_ARRIVALS_MAX_AGE_DAYS=14`, `SKIPPED_SLOTS=[4,8]`, `WILDCARD_MAX=2`, `PROBATION_FRACTION=0.05`
  - Dislike: `DISLIKE_PRIOR_K=30`, `DAMPENER_GAMMA=0.6`, `DAMPENER_FLOOR=0.25`, `RECENCY_HALF_LIFE_DAYS=90`, `AFFINITY_PENALTY_HALF_LIFE_DAYS=30`, `AFFINITY_PENALTY_FLOOR=0.3`, `ANCHOR_EXCLUDE={relativeDislike:2, impressions:50}`, `REVIEW_QUEUE={relativeDislike:2.5, impressions:100}`, `PROBATION_RELAX=1.5`
  - Variety: `MAX_CONSECUTIVE_CATEGORY=2`, `MAX_CONSECUTIVE_MEDIA_TYPE=2`
  - Session dampening: `DAMPEN_SLOTS=10`, `DAMPEN_SHARED_TAG_THRESHOLD=2`
  - Tips: `TIP_MAX_SHOWN=2`, `TIP_MAX_PER_SESSION=1` + per-tip trigger thresholds
- `src/config/feedConfig.ts`: client-side mirror (intro cadence, tips, gesture
  thresholds `dx > 45px`).
- Env-var reader pattern reuses `applyEnvOverrides()` from `qualityScore.ts`.

### W0.2 — Feature flags
- `server/featureFlags.ts`: `FF_INTRO_CADENCE`, `FF_FRESH_CACHE`, `FF_POOLS`,
  `FF_THUMBS_DOWN_SHADOW`, `FF_THUMBS_DOWN`, `FF_TIPS`, `FF_HELP_GESTURE`,
  `FF_DOWN_REASON_PROMPT` (default off). Env-driven (`FF_<NAME>=on`), plus
  `GET /api/flags` so the client mirrors server state in one place.
  All five rollout items from §6 map 1:1 to these flags.

### W0.3 — Test runner
- Add `vitest` (dev dep) + `"test": "vitest run"` script. (Flag: if you prefer
  zero new deps, `node --test` + tsx works too — vitest recommended for
  ergonomics with the existing ESM/tsx setup.)
- New test dirs: `server/__tests__/`, `src/__tests__/`.

### W0.4 — Telemetry plumbing
- `metricsStore.ts`: add `meaningfulImpressions` counter (new event
  `impressionMeaningful`) — **§4.1 "count only meaningful impressions"**: the
  client sends it only when the hook card was visible ≥ 1s (dwell observer in
  `FeedContainer`/`telemetryService` already measures dwell; gate the impression
  dispatch on ≥1s visibility). Legacy `impressions` counter stays for
  backward-compat reads.
- `telemetryService.ts`: add `recordTipShown/recordTipDismissed`,
  `recordHelpGestureUsed`, `recordIntroDismissed`; extend `recordGestureUsed`
  payloads with per-session counters.

---

## Phase 1 — Client state & gestures ✅ Implemented

> **Status: complete.** `tsc --noEmit` clean, `vite build` passes, 60/60 tests,
> live smoke test verified: skip cooldown (in-cooldown excluded / elapsed
> re-admitted) and mute→clear cycle via `/api/telemetry/batch` + `/api/feed`.
> All behavior is flag-gated (`FF_INTRO_CADENCE`, `FF_FRESH_CACHE`,
> `FF_TIPS`, `FF_HELP_GESTURE`, `FF_THUMBS_DOWN`) — flags off = today's
> behavior exactly.

### W1.1 — Intro cadence (§2) **[base + revision]**
- `src/services/introState.ts` (new): localStorage `riffle:intro`
  `{ introSeenAt, lastVisitAt }` (lastVisitAt updated on every app load).
- `shouldShowIntro()`: `!introSeenAt || now - lastVisitAt >= INTRO_RETURN_DAYS`
  (14 days). `?t=` deep links bypass (App already special-cases deep links).
- `FeedContainer`: render `IntroCard` conditionally (flag `FF_INTRO_CADENCE`).
  CTA click records `introSeenAt` + `onboarding_completed` (existing event).
- Copy: no 7-day references exist in code; intro copy unchanged except the
  help-gesture line from W1.5.

### W1.2 — Seen vs skipped classification (§1) **[base + revision]**
- `src/services/topicProgress.ts`: extend `TopicProgress` with
  `skippedAt?: string`, `resurfaceCount: number`.
- Classification on topic exit (App/FeedContainer): a topic is **skipped**
  when `lastIndex <= 1` (hook + ≤1 fact) and not completed, saved, shared, or
  feedback-voted; otherwise **seen/engaged**.
- `feedService.fetchRecommendationFeed` sends `skippedIds` (with lastSeenAt)
  alongside `seenIds`; completed/engaged ids go in `seenIds` only and are never
  resurfaced.

### W1.3 — Fresh-feed cache **[base]**
- `src/services/feedCache.ts` (new): cache the last delivered 10-topic batch in
  localStorage (`riffle:feed_cache`, keyed by deviceId). Back/forward
  navigation reuses the cached batch — no refetch, no reshuffle. Eviction:
  thumbs-down mutes the card out of cache; a new session fetches fresh.
  Flag `FF_FRESH_CACHE`.

### W1.4 — Thumbs-down: personal mute, no undo (§3, §4 Layer A)
- Verify no undo toast exists (it doesn't) — add a regression test.
- New `POST /api/feedback/mute` (server `muteStore.ts`, `data/mutes.json`:
  `Map<deviceId, Set<cardId>>`, debounced-atomic-write like the other stores).
  On thumbs-down: permanent personal mute; server excludes mutes from **all**
  pools including resurfacing; client evicts from fresh-feed cache (W1.3) and
  the skipped pool.
- **Soft tag penalty** (server, `userSignals.ts`): store `negativeFeedbackAt`
  timestamps per record; in `getCategoryAffinity`, decay each down-vote's
  penalty with 30-day half-life, floored at 0.3× the category's normal weight
  (a single thumbs-down can never remove a category).
- **Session dampening** (server): on `negativeFeedback`, record the downvoted
  cardId in the device's skip store; `feedEngine` down-ranks candidates sharing
  ≥2 tags with it for the next 10 served slots (per-device slot counter).
- Optional prompt (flag `FF_DOWN_REASON_PROMPT`, **default off**): after
  thumbs-down, unboxed dismissible text — "Not for me" → `fitFactor = 0.25`,
  "Inaccurate or low quality" → `1.0`; no answer → default weights. Ship
  algorithm first; enable only if data shows noise.

### W1.5 — Help gesture + overlay (§7) **[base + revision]**
- `?` button: already removed from `TopicCardFooter` — **no-op**, add a
  regression test asserting no `?` control in the footer.
- `FeedContainer`: on `activeFactIndex === 0`, a deliberate right swipe
  (`dx > 45px`, horizontally dominant) opens help instead of
  `GESTURE_ERROR('right')`. (Flag `FF_HELP_GESTURE`.)
- New `src/components/HelpOverlay.tsx`: slides in from the left; closes via
  swipe-left, an in-overlay "Back to topic" control, or `Escape`; restores the
  exact topic and slide index.
- Accessibility (required — no visible button):
  - Keyboard: `?` or `H` opens help; `ArrowRight` on Slide 0 (desktop) too.
  - Visually hidden, focusable "How Riffle works" button (no visible chrome).
  - Pointer devices: horizontal drag equivalent on desktop.
- Copy: intro + help text now describe the gesture — "Swipe right on a
  topic's first card for help."
- The help-gesture tip from W1.6 **ships with this** (hidden gesture needs the
  hint).

### W1.6 — Contextual tips (§6)
- `src/services/tipService.ts` (new): localStorage `tipsShown:
  { [tipId]: { count, dismissed } }` + per-session and lifetime gesture counts
  (fed by `telemetryService` records).
- Rules: each tip ≤ 2 shows, dismissal permanent, ≤ 1 tip per session, never on
  the first topic of a session.
- `src/components/TipLine.tsx`: small unboxed dismissible text (no pills).
- Tips:
  - `help_gesture`: first 3 repeat visits, Slide 0, "Swipe right for help";
    stops once the gesture is used once.
  - `next_only`: 3 sessions of tapping Next with zero swipes → "Swipe up for a
    new topic".
  - `go_deeper`: 3 completed topics with no swipe-left → "Swipe left to go
    deeper".
  - `feedback`: 5 topics with no feedback action → one-line note on how
    Save / More-or-Less shape the feed.
- Flag `FF_TIPS`.

---

## Phase 2 — Server feed engine ✅ Implemented

> **Status: complete.** `tsc --noEmit` clean, `vite build` passes, 82/82 tests
> (15 files). All of Phase 2 is flag-gated behind `FF_POOLS` (off = today's
> behavior); the dislike ledger is always recorded but only affects ranking in
> shadow mode (`FF_THUMBS_DOWN_SHADOW`) or live (`FF_THUMBS_DOWN`).
> Live smoke test: pool tags + Slot-1 anchor + unboxed reasons, deterministic
> placement per (deviceId, batchIndex), no 3-in-a-row category runs, 25h-old
> skip resurfaces (pool `skipped`), fresh skip excluded via the server ledger,
> shadow `newGlobalQuality` logged, review queue in `/api/feed/health`.

### W2.1 — Skip store & 24h resurfacing (§1)
- `server/skipStore.ts` (new, `data/skips.json`):
  `Map<deviceId, Map<cardId, { lastSeenAt, skippedAt, resurfaceCount, skippedSessionId }>>`.
- `FeedRequest` gains `skippedIds`, `sessionId`, `lastVisitAt`.
- `feedEngine` eligibility:
  - Skipped card is eligible only if `now - lastSeenAt >= RESURFACE_COOLDOWN_MS`
    **and** `resurfaceCount < 2` **and** `skippedSessionId !== sessionId`
    (never in the same session it was skipped).
  - Serving a resurfaced card increments `resurfaceCount`; at 2 the topic is
    retired from the skipped pool (deleted).
- Acceptance: skipped at 10:00 → absent from every `/api/feed` response before
  10:00 next day; retired after two resurfaces.

### W2.2 — Five-pool Partition & Blend (§5)
Replace the current wildcard/cold-start partitioning (flag `FF_POOLS`):

| Pool | Slots | Definition | `feedReason` (unboxed) |
| :--- | :--- | :--- | :--- |
| Anchor | 1 (Slot 1) | Fresh, unseen, high quality, matches recent interests, passes dislike exclusion (W2.3) | none, or "Because you explored X" |
| New arrivals | ≤ 2 | `addedAt > lastVisitAt` and age ≤ 14 days | "New since your last visit" |
| Skipped (resurfaced) | ≤ 2 (Slots 4, 8) | W2.1 rules | "Skipped earlier — still curious?" |
| Wildcard | ≤ 2 | Unseen, quality above median, user affinity below median | "Something different" |
| Matched fresh | remainder | Unseen, ranked by interest match × quality | none |

- Empty pool → its slots fall back to matched fresh.
- User has seen most of the catalogue → shift slots toward new arrivals and
  skipped.
- Completed topics are never used to fill a batch.
- `FeedDecisionRecord` + card `metadata` gain `pool: 'anchor'|'new'|'skipped'|'wildcard'|'matched'` for §6 metrics.

### W2.3 — Thumbs-down global algorithm (§4 Layer B)
- `server/dislikeStore.ts` (new, `data/dislikes.json`): per-card vote ledger
  `{ deviceId, weight, fitFactor, ts }` + per-card `weightedDown` rollup;
  per-device down-rate stats; catalogue-wide `μ` (weighted dislike rate over
  `meaningfulImpressions`).
- Vote weight at record time: `w = voterReliability × fitFactor × recency`
  - `voterReliability = 1 / (1 + max(0, userDownRate / catalogDownRate - 2))`
  - `fitFactor = 1.0`, or `0.5` if the voter's category affinity was below
    their median at vote time (0.25 if the optional prompt answered
    "Not for me")
  - `recency = 0.5 ^ (ageDays / 90)` — recomputed at read time so topics
    recover; one vote per user per topic (cap).
- `qualityScore.ts`:
  - `dislikeRate = (weightedDown + k·μ) / (meaningfulImpressions + k)`,
    `k = 30`; `relativeDislike = dislikeRate / μ`.
  - `dampener = max(DAMPENER_FLOOR, 1 / (1 + γ·max(0, relativeDislike − 1)))`,
    `γ = 0.6`, floor `0.25`.
  - `globalQuality = baseQuality × dampener` (topics at/below catalogue average
    are untouched).
- `feedEngine`:
  - **Anchor exclusion:** exclude from the Slot 1 bracket when
    `relativeDislike >= 2 && impressions >= 50` (still eligible later).
  - **Probation:** reserve ~5% of mid-feed slots for penalized topics
    (`relativeDislike > 1`) so they keep collecting evidence; dampener
    relaxes automatically when `relativeDislike < 1.5` (the formula does this
    via the 90-day decay — no extra code).
  - **Review queue:** `relativeDislike >= 2.5 && impressions >= 100` →
    `server/reviewQueue.ts` (JSON file + surfaced in `/api/feed/health` and
    logged). *(Flag: tell me if you'd rather have this in the analytics DB.)*
- **Shadow mode first** (flag `FF_THUMBS_DOWN_SHADOW`): compute the new scores,
  log them beside current scores in the audit trail
  (`FeedDecisionRecord` + `newGlobalQuality`), no ranking effect. Promote to
  `FF_THUMBS_DOWN` once the shadow data looks sane.
- Implementation notes (as built): μ is computed across the **whole content
  pool** (denominator = every card's meaningful impressions — counting only
  downed cards would inflate the average); `voterReliability` is neutral (1.0)
  until a device has ≥ 5 recorded feedbacks (the ratio is meaningless on a
  handful of votes); the review queue lives in `dislikeStore` (in-memory +
  `data/reviewQueue.json`) and is surfaced in `/api/feed/health`.

### W2.4 — Variety rules + deterministic placement (§5)
- Max 2 consecutive topics from the same category; max 2 consecutive with the
  same dominant media type (video / image / text-led) — i.e., never 3 in a row.
- **Determinism:** replace `Math.random()` in `pickCategoryDiverse` with a
  seeded PRNG (mulberry32) seeded from `(deviceId, batchRequestIndex)` so a
  batch's placement is stable; the client fresh-feed cache (W1.3) guarantees
  Back/forward never reshuffles a delivered batch.

---

## Phase 3 — Metrics & rollout ✅ Implemented

> **Status: complete.** `tsc --noEmit` clean, `vite build` passes, 88/88 tests
> (17 files). W3.1 metrics are always-on (no flag — they only record).
> W3.2 is operational: the rollout sequence below, driven by the existing
> `FF_*` env overrides.

### W3.1 — Telemetry & dashboards (§6)
Extend `analyticsStore.ts` + `GET /api/telemetry/metrics` (and
`/api/feed/health`) with:
- D1 / D7 / D30 return rate (from per-device `firstVisitAt`/`lastVisitAt` —
  add `firstVisitAt` to `UserSignalRecord`).
- Intro dismissal rate; help-gesture usage.
- Gesture adoption before/after each tip (tip events carry a session id).
- Skip rate on resurfaced cards vs first-time cards (pool attribution, W2.2).
- Completion and Go Deeper rate **by pool**.
- Thumbs-down rate by pool (guard against annoying repeats).
- Share of topics under dampening; recovery rate (dampener crossing back under
  the probation threshold).

### W3.2 — Rollout order
1. `FF_INTRO_CADENCE` + help gesture (`FF_HELP_GESTURE` + `FF_TIPS` help tip)
2. `FF_FRESH_CACHE`
3. `FF_POOLS` (pools + variety + 24h resurfacing)
4. `FF_THUMBS_DOWN_SHADOW` → observe → `FF_THUMBS_DOWN`
5. `FF_TIPS` (remaining tips)

Each compared against current behavior via the §6 metrics.

**As built (W3.1):**
- `GET /api/telemetry/metrics` gains: `rates.d30ReturnRate`/`d30EligibleDevices`,
  `rates.introDismissalRate`, `rates.helpGestureUsageRate`/`helpGestureUsed`,
  `poolOutcomes` (per-pool views / completion / skip / thumbs-down rates —
  the client attaches `metadata.pool` to every card-scoped event via a
  cardId→pool registry in `telemetryService`, populated on feed load), and
  `tipAdoption` (per-tip shown / dismissed / sessions-with-tip / gesture
  adoption before-vs-after, via per-session gesture snapshots).
- New `TOPIC_SKIP` telemetry event (sent by App when a topic exit is
  classified as skipped) — the pool skip-rate numerator.
- `GET /api/feed/health` gains `dislikes` (tracked cards, dampened count +
  share, recovered count + rate) beside the existing `reviewQueue`.
- D1/D7/D30 reuse the existing per-device `firstSeenDay`/`activeDays` cohort
  records in `analyticsStore` (no `UserSignalRecord.firstVisitAt` needed).

---

## Tests (Definition of Done)

- **Thumbs-down formulas** (`server/__tests__/dislike.test.ts`): fixed inputs
  for `voterReliability`, `fitFactor`, `recency`, Bayesian smoothing
  (`k=30`), dampener (`γ=0.6`, floor 0.25), anchor exclusion, probation
  relaxation, review-queue trigger. All parameters injected, not hardcoded.
  - <30 impressions ⇒ only slight penalty regardless of vote count.
  - Heavy downvoter ⇒ measurably smaller global effect.
  - Penalized topic recovers as 90-day decay applies.
- **Cooldown** (`skipStore.test.ts`): 10:00 skip → excluded until next-day
  10:00; same-session exclusion; retirement after 2 resurfaces.
- **Pool composition** (`feedEngine.test.ts`): slot counts, fallbacks,
  catalogue-exhaustion shift, no completed repeats, reason strings.
- **Variety/determinism**: no 3-consecutive same category or media type; same
  seed ⇒ same placement.
- **Tip caps** (`tipService.test.ts`): ≤2 per tip, permanent dismissal, ≤1 per
  session, never first topic.
- **Intro cadence**: 14-day boundary, deep-link bypass.
- **No-pill audit**: grep-style test asserting no new pill/badge class usage in
  the diff (manual checklist in PR description).

---

## Open questions (need your call)

1. **Test runner** — ✅ resolved: vitest (in use; `vitest.config.ts` +
   `vitest.setup.ts`).
2. **Review queue surface** — ✅ resolved: JSON file + `/api/feed/health`
   (the default). Say the word if you'd rather have it in the analytics DB.
3. **`?t=` deep-link bypass of intro** — ✅ confirmed: deep links resolve via
   `/api/share/topic` and bypass the feed (and its cache) entirely.
4. **Base-plan doc** — ⏳ still open: do you have the original "Smart Intro
   Cadence & Fresh-First Feed" plan? If so, drop it in `docs/` and I'll
   reconcile; otherwise this plan's **[base]** reconstructions stand.

## PR description template (per Definition of Done)

List each addendum section (§1–§7): implemented / deferred, the feature flag
and its default, and every configurable threshold with its default value
(pull from `feedConfig.ts` — single source of truth).

---

## Suggested implementation order & rough effort

| # | Work item | Phase | Est. |
| :--- | :--- | :--- | :--- |
| W0.1–W0.4 | Config, flags, test runner, telemetry plumbing | 0 | S |
| W1.1 | Intro cadence | 1 | S |
| W1.2 + W2.1 | Skip classification + 24h resurfacing | 1+2 | M |
| W1.3 | Fresh-feed cache | 1 | S |
| W1.4 | Mute + soft tag penalty + session dampening | 1+2 | M |
| W1.5 | Help gesture + overlay + a11y | 1 | M |
| W1.6 | Tip system | 1 | M |
| W2.2 | Five-pool engine + reasons | 2 | L |
| W2.3 | Dislike algorithm + shadow mode | 2 | L |
| W2.4 | Variety rules + deterministic placement | 2 | M |
| W3.1–W3.2 | Metrics dashboards + rollout | 3 | M |
