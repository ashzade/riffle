# Story e12s03 — Client prefs store + feed wiring

**Epic:** e12-topic-selection-personalization · **Decision record:** ADR-0013 · **Source brief:** `docs/hermes/2026-12-16/03-e12-handoff-briefs.md` (Brief e12s03)
**Depends on:** e12s01 contract
**Type:** feature (client) · **Status:** backlog

## Scope (plan §5.1, §5.3, §5.4)

- `src/services/topicPrefs.ts` — localStorage `riffle:topic_prefs`: load/save/normalize
  (all-picked → unrefined; unknown names ignored; none-left → unrefined), monotonic `version`.
- `feedService` sends `topicFilter`; on prefs change: bump version, `AbortController` aborts
  in-flight request, discard stale responses by version.
- **Suppress all `/api/feed` fetches and impression/seen-id logging while any overlay is open.**
- `FF_TOPIC_ONBOARDING` gate in `src/config/feedConfig.ts`.
- Short-label map (D6) adjacent to `curationConfig.ts` conventions.

## Required reading

plan §5.1/§5.3/§5.4; `src/services/feedService` (or equivalent); `src/services/visitMeta.ts` +
`telemetryService.ts` (persistence + impression patterns); `src/config/feedConfig.ts`.

## Acceptance criteria

- Unit tests pin every staleness rule + the version race (stale response discarded, abort fires,
  no fetch while overlay open).
- No impressions logged for unseen cards.
- Flag off ⇒ zero behavior change.
- typecheck/lint/test green.

## Stop conditions

- No UI (that is e12s04/e12s05); no server changes.
- Prefs shape stays wire-compatible with a future server table.

## Verify

```
npm run typecheck && npm run lint && npm run test
```