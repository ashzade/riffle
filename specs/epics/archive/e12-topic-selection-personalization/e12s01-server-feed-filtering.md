# Story e12s01 — Server-side feed filtering by topic

**Epic:** e12-topic-selection-personalization · **Decision record:** ADR-0013 · **Source brief:** `docs/hermes/2026-12-16/03-e12-handoff-briefs.md` (Brief e12s01)
**Depends on:** #0 docs land (ADR-0013 + this capsule landed)
**Type:** feature (server) · **Status:** backlog

## Scope (plan §5.2, §5.7)

- `topicFilter?: { groups: NarrativeGroup[]; categories?: Partial<Record<NarrativeGroup, string[]>> }` on `FeedRequest` (`server/types.ts`).
- Filter **before scoring** in the serving path (`server.ts` /api/feed → `server/feedEngine.ts` / `server/servingIndex.ts`).
- Group match on `metadata.narrativeGroup`; refined picks match the effective parent category (same `parentCategory ?? tags[1] ?? tags[0]` fallback as `archiveStubCard()`) against canonical names only.
- D4 bypass: deep-link/share-pin always render; Today's Topic respects the filter; `?topic=` clicks not enforced.
- Cadence relaxation for filtered feeds: Row 0 keys off served cards; exhaustion replaces Row-0 re-entry.
- Cache/batch keys include a topicFilter fingerprint.
- Exhaustion end-state data for e12s05.

## Required reading

plan §5.2/§5.7; `docs/hermes/2026-12-16/01-serving-set-measurement.md`; `server.ts` /api/feed route; `server/feedEngine.ts`; `server/servingIndex.ts`; `server/types.ts`.

## Acceptance criteria

- Filtered requests return only matching cards. Tests cover: group-level filter, refined filter, D4 bypass ×3, cache-key isolation, stale-filter response impossible.
- Unfiltered behavior is byte-identical to today.
- `npm run typecheck && npm run lint && npm run test` green.

## Stop conditions

- Do not touch `evaluateArchiveServability` or ranking/scoring.
- Do not normalize data here (that is e12s02).

## Verify

```
npm run typecheck && npm run lint && npm run test
```