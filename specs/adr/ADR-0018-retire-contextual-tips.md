# ADR-0018 — Retire contextual tips

Status: Accepted | Date: 2026-12-21 | Numbered: 0018, renumbered from drafted 0017 after ADR-0017-feed-ranking-calibration took that slot on main while this record was in flight | Story: owner decision recorded directly (kanban card t_efef14e3, riffle-ops; Option B selected by the owner) | Supersedes: — (no prior ADR governs contextual tips; this retires the built-but-never-shown tip system and narrows PRODUCT.md's onboarding promise. ADR-0006's intro cadence is untouched.)

## Context — what was true in the repo when this decision was recorded

- **The tip system was built but never surfaced.** `src/services/contextualTips.ts` implements the full Section-6 machinery — four tip ids (`help_gesture`, `swipe_next_topic`, `go_deeper_swipe_left`, `feedback_unused`), per-tip show caps, permanent dismissal, localStorage persistence under `riffle:contextual_tips`, and a pure selector `selectContextualTip`. App wires it end to end (`src/App.tsx:374-388` state, `:479` feedback marker, `:528-540` next-only-session unload tracking, `:1018-1029` deck-progress markers, `:1173-1195` topic-view selection, `:1294-1313` handlers) — but **no component renders a tip**. There is no tip UI component anywhere in `src/components/`: the `activeTip` state (`App.tsx:386`) is written but never read in JSX, and `handleDismissTip` (`App.tsx:1309`) is defined but never passed as a prop. The tip UI was never finished, and the owner decided not to finish it.
- **The flag ships off and the env override is unused.** `contextualTips: false` in `DEFAULT_FEED_CONFIG.flags` (`src/config/feedConfig.ts:244`); `selectContextualTip` returns `null` immediately when the flag is off (`contextualTips.ts:144`). `FF_CONTEXTUAL_TIPS` is documented in `.env.example:86` and parsed in `feedConfig.ts:341-342`, but never set in any deployed environment.
- **The telemetry path is tip-exclusive.** The client emits `TIP_SHOWN`/`TIP_DISMISSED` only from the tip selection/dismissal paths (`src/services/telemetryService.ts:569-581`, called at `App.tsx:1192` and `:1312`). The server canonicalizes them (`server/analyticsStore.ts:377-380`), aggregates per-tip buckets (`:553-556`) and per-device before/after gesture adoption (`:622-643`, `tipMatchesGesture` at `:408-424`), and exposes `tipAdoptionMetrics` at `GET /api/telemetry/metrics` (`:848-863`, `:998`). No other event feeds these structures.
- **The product docs promise the feature.** `PRODUCT.md:44` lists "capped contextual tips" among the onboarding capabilities.
- **Adjacent systems share names but not ownership.** "Swipe left to go deeper" (IntroCard hint, `GO_DEEPER_COMPLETE`) is core deck navigation confirmed shipped by ADR-0016 and is not a tip. `HELP_OPENED` telemetry and the FeedContainer help overlay belong to the ADR-0006 intro-cadence rollout, not to tips; only the tip-dismiss side effect of `handleHelpOpened` (`App.tsx:1294-1299`) is in scope here.

## Decision

Retire the contextual-tips feature end to end: delete the tip service, the App state/effects/handlers that drive it, the `contextualTips` feed flag plus its tip-limit config and `FF_CONTEXTUAL_TIPS` env override, and the `TIP_SHOWN`/`TIP_DISMISSED` telemetry path (client emitters, server canonicalization, tip buckets, per-device adoption tracking, and the `tipAdoptionMetrics` output). Do NOT build the tip UI. The owner chose this scope on 2026-12-21 (Option B: retire flag, state, and telemetry; finishing the tip UI was the rejected alternative).

**In scope (lands with this ADR on the same branch):**

- **Client:** `src/services/contextualTips.ts` (deleted); the tip imports, `tipState`/`tipStateRef`/`tipSessionRef`/`activeTip` state, the next-only-session `beforeunload` effect, the tip markers in `handleFactIndexChange`, the tip selection block in `handleActiveTopicChange`, `handleHelpOpened` (tip-only body), and `handleDismissTip` (dead) in `src/App.tsx`; `contextualTips` from `FeedFeatureFlags`, the six `tip*` limit fields and `TIP_*` constants, and the `FF_CONTEXTUAL_TIPS` override in `src/config/feedConfig.ts`; `recordTipShown`/`recordTipDismissed` and the two event types in `src/services/telemetryService.ts`.
- **Server:** `TIP_SHOWN`/`TIP_DISMISSED` from the `RawTelemetryEvent` union (`server/telemetryQueue.ts`); from `server/analyticsStore.ts`: the `tip_shown`/`tip_dismissed` canonical cases and `DEFAULT_EVENT_COUNTS` entries, `tipId` extraction and bucket updates, `ensureTipBucket`/`tipMatchesGesture`/`TipAnalyticsBucket`, the `tipStats` persisted field (interface, default, load), the per-device `tipShownAt`/`tipAdoption` tracking and `DeviceCohortRecord` fields, and the `tipAdoptionMetrics` computation and metrics-output field.
- **Docs/config:** `PRODUCT.md:44` drops "capped contextual tips"; `.env.example` drops the `FF_CONTEXTUAL_TIPS` line.

**Out of scope — confirmed as shipped, not modified:**

- The intro card, swipe-right help overlay, and `HELP_OPENED`/`GESTURE_USED` telemetry (ADR-0006) — the help gesture itself is unaffected; only the tip's side effect on `handleHelpOpened` is removed.
- FeedContainer's optional `onHelpOpened` prop — it becomes consumer-less but is a generic component hook, kept to avoid widening the card's scope; reported as a leftover.
- `NEXT_TOPIC_SWIPE`/`gestureConfig` — still consumed by IntroCard.
- Historical `TIP_SHOWN`/`TIP_DISMISSED` counts already persisted in analytics — `loadAnalytics` spreads `parsed.eventCounts` over the defaults, so past counts keep surfacing; nothing is rewritten. The `tipStats` blob in persisted files is no longer loaded or exposed (inert data, like ADR-0016's `topic_chapters`).
- Historical design/audit docs mentioning tips (`docs/hermes/*`, `docs/v2/phases/*`, `public/assets/aistudio/*`, ADR-0006) — historical records of what was planned then; not rewritten (ADR-0016 precedent).
- `METRICS_VERSION` — no bump. The removed signals are auxiliary adoption counters, not part of any versioned metric definition (the DCR converting-event set or `deckOpenRate`); their absence creates no definitional discontinuity in a versioned metric, unlike the deck-open change that motivated `METRICS_VERSION = 2`.

## Consequences

**What must now be true (lands with this ADR):**

- No contextual-tips code remains: no service module, no tip state or effects in App, no flag/config/env override, and `TIP_SHOWN`/`TIP_DISMISSED` are neither emitted by the client nor canonicalized or aggregated by the server.
- `GET /api/flags` no longer carries `contextualTips`; `GET /api/telemetry/metrics` no longer carries `tipAdoptionMetrics`.
- `PRODUCT.md`'s onboarding capability list no longer promises contextual tips.
- Rendered UI is unchanged: the tip UI never rendered (no component consumed `activeTip`), so this removal has no visual surface to verify.

**What is no longer true:**

- `PRODUCT.md:44`'s "capped contextual tips" promise and `.env.example:86`'s `FF_CONTEXTUAL_TIPS` knob (both corrected with this ADR).
- The Section-6 tip caps documented in code comments (`tipMaxShows` ≤ 2 per tip, 1 per session, never on first topic, Slide 0 only) — the selector they governed is gone.

**What is not yet true:** nothing — unlike ADR-0016 (recorded ahead of its implementation), this ADR's removal lands in the same story.

## Alternatives considered

- **Option A — finish the tip UI** (build the tip banner, wire dismissal, keep the machinery). Rejected by the owner: the feature never shipped, the flag ships off by default with no environment setting it on, and there is no user-demand evidence; finishing it would add UI surface and telemetry for an unproven feature against the "friction is the enemy of the first second" principle (PRODUCT.md).
- **Keep the service and flag, remove only the telemetry.** Rejected: it leaves dead state and effects running — localStorage writes, a `beforeunload` listener, and per-topic-view selector computation — for a feature that renders nothing.
- **Keep the server aggregation for historical continuity.** Rejected for the same reason ADR-0016 rejected keeping `GO_DEEPER_OPEN` countable: a dead event with no live producer is not a reason to keep its rollup machinery; persisted history is preserved anyway via the `eventCounts` spread.
