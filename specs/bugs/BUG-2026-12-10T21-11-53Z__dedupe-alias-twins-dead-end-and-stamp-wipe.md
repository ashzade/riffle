# BUG-2026-12-10T21-11-53Z — dedupe alias twins dead-end on the retired landing, and re-syncs wipe provenance

**Date:** 2026-12-10
**Severity:** medium
**Priority:** P2
**Scope:** `server/archiveDedupe.ts`, `server/archiveStore.ts`, `server/contentPool.ts`, `server.ts`, `server/share.ts`
**Status:** fixed — 2026-12-10, branch fix/alias-dedupe-twin-redirect
**Story:** fix

## Symptom

Legacy `?t=<slug-id>` share links resolve to the "story has been retired"
landing instead of the story. The standing dedupe pass
(`server/archiveDedupe.ts`) retires the slug-ID alias rows that
`syncCardsToDatabase()` creates for legacy lookups
(`server/contentPool.ts:1768-1780`) within seconds of every harvest batch,
and no code path follows `metadata.retireReason = duplicate_of_<id>` to the
kept topic — the docstring's claim that "shared links to a retired twin still
resolve to the kept topic" (`archiveDedupe.ts:17-19`) is unimplemented.
DB evidence (investigation t_f972a4c1): 522 retired slug rows lifetime; all
18 alias rows created since 2026-12-09 retired 1.4-4s post-create; every
underlying article has an active canonical twin with a full deck.

Two adjacent defects in the same mechanism:

- **Provenance wipe:** both upsert paths overwrite `metadata` wholesale
  (`archiveStore.ts:707`; `contentPool.ts:1753` via `topicValues`), while
  full-pool re-syncs run on every refresh — 450 of 522 retired slug rows
  carry NO retirement stamp. The memory index also resurrects retired rows
  on re-upsert (`upsertCards` replaces the whole row,
  `archiveStore.ts:599-619`).
- **Tie-break risk:** on an nCards tie the dedupe sort falls through to
  `a.id.localeCompare(b.id)` (`archiveDedupe.ts:108-115`) — an
  alphabetically early slug alias could be KEPT and the deck-bearing
  canonical row RETIRED. Not observed in prod, but unenforced.

## Root cause

Dedupe retires alias rows without giving resolution a way to follow the
`duplicate_of_` stamp: `getTopic()` returns `{status:'retired'}` for them
(`archiveStore.ts:827-831`), and the stamp itself is unreachable from the
serving index (`dbRowToArchive` maps `retiredReason` but not `retireReason`;
DB-mode `hydrate()` never fills `metadataById`). Re-sync upserts then erase
whatever stamps survive, and the tie-break has no canonical preference.

## Fix

1. **Twin redirect:** `getTopic` resolves a retired row's
   `retireReason: duplicate_of_<activeId>` to the kept topic (status
   `'active'`, `redirectedFrom` set; cycle-safe; retired/unknown targets keep
   the retired payload). The stamp is made reachable in both serving modes.
   Both share paths (`/api/share/topic`, `server.ts`; OG middleware,
   `server/share.ts`) fetch the deck payload under the RESOLVED id.
   The `archiveDedupe.ts` docstring is corrected to match.
2. **Provenance preservation:** DB conflict sets COALESCE-merge
   `retireReason`/`retiredBy`/`retiredReason` (existing value wins when the
   incoming metadata lacks it) in both upsert paths; the memory index
   preserves retirement state across re-upserts; the merge is an exported
   pure helper.
3. **Tie-break guard:** dedupe prefers ids referenced in `cards.topic_id`
   (canonical) before alphabetical fallback, and never retires a
   deck-bearing row when a 0-card same-key row would be kept.

Out of scope: retro-stamping the 450 historical unstamped rows (the kept-id
mapping was erased; a backfill would need the t_f972a4c1 audit JSONs and is a
separate story).

## Verify

- New tests (memory mode, no Postgres): retired alias id → kept-topic payload
  via `getTopic` (not retired landing), incl. cycle safety; a dedupe stamp
  survives a subsequent full-pool re-upsert; dedupe never retires a row with
  `topic_cards` while a same-key 0-card row would be kept, and the tie-break
  prefers the canonical id over an alphabetically earlier slug twin.
- `npm run typecheck`, `npm run lint`, `npm test` (scripts/run-tests.sh) green.