# Security Review — branch `fix/dcr-depth-conversion-closure`

**Date:** 2026-11-26 · **Reviewed range:** `main`…`e2a8cea` (12 commits) · **Mode:** full-diff read, not a scanner
**Verdict:** no HIGH finding at confidence ≥ 8. Landing is not blocked. This record does **not** substitute for
`e04s02`, which remains the standing review of the media proxy and the auth surface.

## What the diff actually is

Six source files, three test files, the rest specs:

| File | Change | Surface |
|---|---|---|
| `src/utils/chapterPromise.ts` | new pure module: remaining-chapter arithmetic + copy | none — no I/O |
| `src/App.tsx` | dive-deeper state transitions; emit `GO_DEEPER_OPEN` only after readable slides | telemetry timing |
| `src/components/FeedContainer.tsx` | derives the footer from the deck (`isChapterExtensionCard`) | render logic |
| `src/components/TopicRow.tsx`, `SummaryCard.tsx` | copy wiring through the module | render logic |
| `src/services/telemetryService.ts` | `buildDepthConversionEvent` / `buildDeckOpenEvent` builders | telemetry payload shape |

No new route, no new SQL, no new external fetch, no deserialization of a shape the app did not already read.

## Checks run against the diff

- **Injection sinks.** `dangerouslySetInnerHTML`, `innerHTML`, `eval`, `document.write` — absent from every file the
  diff touches. Chapter passages stay plain strings; `chapterCards.ts` requires `typeof passage.text === 'string'`
  before a passage becomes a card.
- **Secrets and PII in the payload.** The two builders carry `cardId`, `topicId`, `eventType`, and metadata
  `{ pool, isResurfaced, isFirstVisit, isFirstTopic }` — deck-scoped booleans and opaque ids, nothing user-derived.
  Both are typed `Omit<ClientQueuedEvent, 'deviceId'>`, so a call site cannot set the device identity: that stays
  attached by the existing transport. `definedFields` drops undefined keys, so the wire never carries a placeholder.
- **Logging.** No `console.*` or logger call added; the branch adds no new field to any log line.
- **Auth.** Untouched — no token, cookie, or header handling in the diff.

## Known trust boundary (pre-existing, not introduced here)

`DCR` is computed from `GO_DEEPER_OPEN` (`server/analyticsStore.ts:319`, `server/telemetryQueue.ts:98`), and that
event is emitted by the client. A modified client can therefore inflate depth conversion regardless of how honestly
the app behaves — `measure:dcr` proves the *honest* client converts exactly once per real chapter fetch and that a
swipe converts nothing, but it cannot make a client-side signal tamper-proof. Server-side gating of the conversion
moment is a separate decision and is not in e01–e04's scope. This branch moves the emit closer to the truth (after
readable slides land); it does not change who is trusted.

## Residual, deferred on purpose

- `e04s02` — media proxy and auth review, still `backlog`. Until it runs, this file covers only the diff above.
- `specs/security/epics/e02/THREAT_MODEL.md` — the epic-level threat model for this epic's claims (honest copy as a
  trust asset, DCR boundary).
