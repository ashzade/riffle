# ADR-0016 — Remove the "Dive deeper" chapter feature

Status: Accepted | Date: 2026-12-20 | Story: owner request recorded directly (riffle-ops chat, 2026-12-20; no epic) | Supersedes: — (no prior ADR governs the Dive Deeper feature; this retires the e02-built feature and narrows DCR's converting-event set, exercising ADR-0014's constraint that such a change mirrors the GA module — the `go_deeper_open` gesture is removed with it; ADR-0014 otherwise stands)

## Context — what was true in the repo when this decision was recorded

- **"Dive deeper" is the takeaways-card footer CTA.** `src/components/cards/SummaryCard.tsx:119` renders the "Dive deeper — Next chapter" button (`renderDiveDeeper`, aria-label "Dive deeper — load the next chapter" at `:127`). When chapters remain it owns the thumb-zone footer and the up-next pill yields to a quiet row (`SummaryCard.tsx:64-67`, `:115-117`).
- **It is the sole consumer of the chapter-pagination machinery.** The tap calls `onKeepReading` → App's `handleKeepReading` (`src/App.tsx:1032`), which fetches the next chapter batch and appends it to the deck. The batch comes from `GET /api/topics/:id/chapters` (`server.ts:1156`), which reads `topic_chapters` and enriches media-less chapters. No other client path reads chapters.
- **The tap is the DCR conversion moment.** It emits `GO_DEEPER_OPEN` (`src/services/telemetryService.ts:254` `buildDepthConversionEvent`; recorder `recordGoDeeperOpen` at `:632`), and the server counts `GO_DEEPER_OPEN` into `depthConvertedSessions` (`server/telemetryQueue.ts:370`, inside the six-event conversion set at `:368-377`). `GO_DEEPER_OPEN` is one of the six converting events of the north-star DCR (`PRODUCT.md:20`).
- **The product docs promise the feature.** `PRODUCT.md:18` lists "diving deeper into the chapter deck" among the success modes; `PRODUCT.md:20` lists `GO_DEEPER_OPEN` as a converting event.
- **The feature was built in e02-depth-conversion-closure** (archived epic, `specs/epics/archive/e02-depth-conversion-closure/`): e02s01 made the footer dive deeper the DCR moment, e02s03 the honest chapter promise. Those capsules are historical records of what shipped then.
- **A separate, unrelated gesture shares the "deeper" name.** "Swipe left to go deeper" (IntroCard hint, `src/components/cards/IntroCard.tsx:173`) teaches deck-open navigation — swiping past the hook, measured as the `DECK_OPENED` funnel stage and never credited as depth (`server/telemetryQueue.ts:366`). It is core slide navigation, not this feature.
- **The takeaways card does not depend on chapters.** `getDeckTakeaways` reads `cards` + `featuredQuote` (`src/utils/topicDeck.ts:180`), so removing chapter supply does not affect it.
- **ADR-0014 obligates GA mirroring.** `specs/adr/ADR-0014-ga4-funnel-mirroring.md:39`: "Any future change to the DCR conversion-event set (PRODUCT.md:20) must be mirrored in the GA module or the two funnels drift." The GA module mirrors the three depth gestures including `go_deeper_open` (`ADR-0014:16`; `src/services/gaService.ts:25`).

## Decision

Remove the "Dive deeper" feature: the takeaways-card footer CTA, the chapter-pagination machinery it drives, the server chapter endpoint, and the `GO_DEEPER_OPEN` conversion event. DCR's converting-event set narrows from six events to five. The owner chose this scope on 2026-12-20 (options presented; full feature removal selected over hide-button-only, and a doc+metric update selected over historical-continuity).

**In scope:**

- **Client:** the `renderDiveDeeper` CTA + its loading/error states and the chapter-promise copy line (`SummaryCard.tsx`); the `keepReading` state, `handleKeepReading`, and `keepReadingAdvance` scroll logic (`App.tsx`, `TopicRow.tsx`, `FeedContainer.tsx`); the chapter-promise / end-of-deck chapter copy module (`src/utils/chapterPromise.ts`); the `GO_DEEPER_OPEN` client emitters (`buildDepthConversionEvent`, `recordGoDeeperOpen`) and the `go_deeper_open` GA gesture (`gaService.ts`).
- **Server:** `GET /api/topics/:id/chapters` + the chapter media cache + the `chaptersRemaining` stamping (`server.ts`); `GO_DEEPER_OPEN` from the `depthConvertedSessions` conversion set (`server/telemetryQueue.ts:370`); the GA-module mirror of the removed gesture (the ADR-0014 obligation).
- **Docs:** `PRODUCT.md:18` drops "diving deeper into the chapter deck"; `PRODUCT.md:20` drops `GO_DEEPER_OPEN` (six → five) — shipped with this ADR.
- **Tests** pinning the removed behavior (`tests/diveDeeperDcr.test.ts`, the chapter-honesty cases in `tests/endOfDeckHonesty.test.ts`, the `GO_DEEPER_OPEN` pins in `tests/deckOpenFunnelOnly.test.ts` and `tests/gaService.test.ts`).

**Out of scope — confirmed as shipped, not modified:**

- "Swipe left to go deeper" and its swipe-depth tracking (`go_deeper_swipe_left` tip, the IntroCard hint, `recordGoDeeperComplete` / `GO_DEEPER_COMPLETE`) — core deck navigation, confirmed as shipped, not modified.
- `DEEP_DIVE_EXPAND` (the deep-dive expand gesture) — a distinct conversion event, unchanged.
- The `topic_chapters` table and chapter ingestion (`src/db/schema.ts:100`, the sourcing pipeline) — data layer left in place; dropping it is a separate migration. Only the serving endpoint and the client feature are removed.
- Historical `GO_DEEPER_OPEN` events already persisted in analytics rollups — not rewritten.
- The e02 epic capsules, `docs/AUDIT_*`, and the traceability matrix — historical records of what shipped then; not rewritten.

## Consequences

**What must now be true:**

- No "Dive deeper" button renders on any deck; the takeaways-card footer shows the standard up-next pill, and a deck ends with the generic "You've reached the end of this deck." line (`END_NOTE_GENERIC`).
- `GO_DEEPER_OPEN` is neither emitted by the client nor counted by the server; DCR's converting-event set is five events (`DEEP_DIVE_EXPAND`, `RELATED_TOPIC_CLICK`, `TOPIC_COMPLETE`, `TOPIC_SAVE`, `SHARE`), mirrored in GA without the `go_deeper_open` gesture.
- Tests pin the absence of the CTA and the five-event DCR set; the removed-behavior tests are deleted or rewritten.

**What is no longer true:**

- `PRODUCT.md:18`'s promise "diving deeper into the chapter deck" and `PRODUCT.md:20`'s listing of `GO_DEEPER_OPEN` as a converting event (both corrected with this ADR).
- The e02s01 framing "the footer dive deeper is the moment DCR measures" — historical, not rewritten.

**What is not yet true:**

- The code removal has NOT yet landed. This ADR records the decision and the doc corrections ship with it; the implementing story follows and must land the client/server/test removal before the "must now be true" lines hold. Per ADR-0014's constraint, the GA mirror must land together with the server change.
- The DCR definition change may warrant a metrics-version stamp — the `METRICS_VERSION` / `funnelCountersSpanVersions` precedent (`PRODUCT.md:22`) versioned the deck-open change. The implementing story decides whether DCR rolls over a version boundary or the discontinuity is accepted.

## Alternatives considered

- **Hide the button, keep the chapter machinery + analytics.** Rejected by the owner: it leaves the chapter endpoint, the keep-reading state, and the `GO_DEEPER_OPEN` recorder running for no user-facing benefit, and the DCR set would keep counting an event no live path emits.
- **Keep `GO_DEEPER_OPEN` in the DCR set for historical continuity.** Rejected by the owner: the metric definition is updated instead — DCR becomes the five remaining events. Rollup versioning is the implementing story's call, not a reason to keep a dead event countable.
- **Also drop the `topic_chapters` table and chapter ingestion.** Deferred, not rejected on merit: it is a data-layer migration with sourcing-pipeline blast radius, separate from removing the user-facing feature. The endpoint and client are the feature; the stored chapters are inert data once nothing reads them.