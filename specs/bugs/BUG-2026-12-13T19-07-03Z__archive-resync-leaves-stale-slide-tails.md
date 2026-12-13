# BUG-2026-12-13T19-07-03Z — archive re-sync leaves stale slide tails (old facts + an old summary)

**Date:** 2026-12-13
**Severity:** high
**Priority:** P1 (15.1% of decked topics — 83 of 550 active topics — serve duplicate facts and stale takeaway text today; the write path can recur on any re-sync until fixed. Audit: `docs/v2/narrative-arch-audit.md` §2)
**Scope:** `server/archiveStore.ts` (`upsertCards` Postgres slide path), `tests/archiveStore.test.ts` (regression pins)
**Status:** fixed — 2026-12-13, branch fix/archive-stale-slide-tail
**Story:** t_caf1ae31

## Symptom

83 active topics carry summary slides at non-final positions in
`topic_cards` (76 with two summary slides, 6 with three, 1 with a single
summary that is not last). All 83 are inside the servable set (≥5 facts,
active), so readers are served the decks today. 89 summary slides sit at
non-final positions archive-wide; 53 of the 83 affected topics carry exact
duplicate fact bodies across slides.

Canonical example — topic "Jersey Devil" (12 slides): slides 0–8 are a
clean deck (hook, 7 facts, summary at 8). Slides 9–10 are facts whose
bodies exactly duplicate slides 6–7, and slide 11 is a stale summary.
Reader impact via `archiveDeckToCard` (`server/archiveDeck.ts`): affected
topics serve duplicate fact cards near the deck end, and the takeaway is
taken from the LAST summary slide — for these topics, the stale one.
Mid-deck summary slides do not render as cards, so the visible symptoms
are duplicated facts, a longer-than-curated deck, and stale takeaway text.

## Root cause

`ArchiveStore.upsertCards` (`server/archiveStore.ts`) upserts `topic_cards`
with `onConflictDoUpdate` on `(topicId, slideIndex)` and never removes slide
rows beyond the incoming deck's length. When a topic is re-synced with a
SHORTER deck than a previous version (fact counts change between harvests /
curation passes), the upsert overwrites slides 0..N-1 and the rows beyond
survive — the old tail: old facts plus an old summary. The in-memory path
(`this.memorySlides.set(card.id, cardToDeckSlides(card))`) replaces
wholesale and was never affected; only the Postgres path drifts. The write
order itself is sound — `cardToDeckSlides` always emits hook@0 → facts →
summary last, unit-pinned in `tests/archiveStore.test.ts`. The defect
clusters in the early harvest era (76 of 83 are November Wikipedia
harvests, 6 November DYK, 1 December Wikipedia, 0 December DYK) because
that is when re-syncs wrote shorter decks over longer stored ones — but
the write path that allows it was unchanged and could recur on any re-sync.

Reproduced read-only (SELECT-only, `max: 2` pool for Supavisor session
mode) before the fix, 2026-12-13:

```sql
WITH decked AS (
  SELECT t.id, count(*) FILTER (WHERE c.card_type='summary') AS summaries,
    string_agg(c.card_type, ',' ORDER BY c.slide_index) AS types
  FROM topics t JOIN topic_cards c ON c.topic_id = t.id
  WHERE t.retired_at IS NULL GROUP BY t.id)
SELECT count(*) FROM decked
WHERE summaries > 1 OR (summaries = 1 AND types NOT LIKE '%,summary');
-- => 83

SELECT slide_index, card_type, left(coalesce(body,''),60)
FROM topic_cards c JOIN topics t ON t.id=c.topic_id
WHERE t.title='Jersey Devil' ORDER BY slide_index;
-- => 0 hook / 1-7 fact / 8 summary / 9-10 fact (dupes of 6-7) / 11 summary
```

## Fix

A re-sync must leave the stored slide set exactly equal to the incoming
deck's slide set.

1. **`upsertCards` Postgres path** now computes the stored slide counts
   unconditionally (`slideCountsFor` — previously only for `preserveDeck`),
   and after the slide upsert deletes each written topic's
   `topic_cards` rows with `slideIndex` in the stale tail. The deletion
   indices come from a new pure helper:

2. **`staleSlideTailIndices(incomingSlideCount, storedSlideCount)`** —
   exported pure function returning the tail indices `incomingSlideCount
   .. storedSlideCount-1`, or `[]` when the incoming deck covers the
   stored range. `incomingSlideCount = null` models the `preserveDeck`
   skip (nothing written → nothing deleted). `cardToDeckSlides` always
   emits contiguous indices 0..N-1, so the tail is exactly the indices
   `>= ` the incoming deck's slide count.

Guarantees kept:

- `preserveDeck`-skipped topics (`slides = []`) never enter the prune map —
  their stored slides stay untouched, no deletes issued for them.
- Upsert semantics unchanged: idempotent re-runs and the
  retirement-provenance merge (BUG-2026-12-10) are untouched. `topicChapters`
  and every other table are out of scope.

**Not in scope (deliberately not bundled):** the retrofit of the 83
existing stale-tail topics is a pending OWNER decision
(`docs/v2/narrative-arch-audit.md` §4.1). The fix prevents future drift;
the next re-sync of an affected topic cleans its own tail. No batch
production data update was run.

## Verification (RED/GREEN)

The test suite never touches Postgres (`tests/archiveStore.test.ts`
header), so the fix's decision is pinned through the pure helper it uses
on the PG path — same in-repo convention as the existing `cardToDeckSlides`
order pin.

New tests in `tests/archiveStore.test.ts`:

- `re-sync prune — shorter deck marks exactly the stale tail` — 9-slide
  deck over 12 stored slides ⇒ exactly `[9, 10, 11]` (Jersey Devil shape).
- `re-sync prune — equal or longer deck deletes nothing` — 12/12 and 14/12.
- `re-sync prune — preserveDeck skip deletes nothing` — null incoming ⇒ `[]`.
- `re-sync prune — pruned deck satisfies the arch invariants` — simulates
  the stored set after the upsert (incoming 0–8 + surviving stale tail
  9–11), applies the helper's deletions, and asserts hook@0, summary last,
  exactly one summary.

- **GREEN:** targeted `npx tsx --test tests/archiveStore.test.ts` →
  **14 passed, 0 failed** (4 new); `npm run typecheck` clean; `npx eslint`
  on both touched files → 0 problems (repo-wide lint baseline unchanged at
  508 pre-existing problems).

## Notes

- The stale-tail vintage evidence (harvest-era clustering) is in the audit
  §2; this doc records the write-path fix only.
- The owner may still choose the §4.1 retrofit (rebuild the 83 decks from
  current card data) instead of waiting for organic re-syncs; that decision
  does not block this fix.