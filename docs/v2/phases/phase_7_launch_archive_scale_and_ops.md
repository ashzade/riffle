# Phase 7 — Launch Archive: Scale to 1,000+, Durable Dedupe & Ops

**Predecessor:** phase 6 (backfill CLI + idempotent ingest + snapshot).
**Vision anchor:** §6.2 Scale — "Launch with at least about 1,000 launch-ready topics"; the archive only grows.

## Context

Phase 6 left the archive at ~305 active topics with a working, idempotent
backfill. Two things blocked "launch-ready":

1. **Dedupe was a one-off.** The archive has *three* writers (6h pool
   refresh, 6h pre-narrated refresh, backfill CLI), each snapshotting the
   archive's title set at start. Two writers ingesting the same article
   under different id schemes race: both pass the title check before either
   commits. The first wave produced 12 duplicate groups (backfill's
   `<slug>` ids vs the refresh's hash ids, published within the same second).
2. **No standing health answer.** "Is the archive launch-ready?" had no
   one-command answer (size, decks, hygiene, safety, mix).

## Deliverables

### 1. Durable dedupe — `server/archiveDedupe.ts`

`dedupeActiveTopics({ by })`:

- groups **active** topics by `normalizeTopicKey(title)` — the *app's*
  dedupe key (article-stripping), so "The X" / "x!" are one group,
- keeps the richest row per group: deck slides → chapters → quality score →
  oldest → id,
- retires the twins: `retired_at = now()` + `metadata.retireReason =
  'duplicate_of_<keptId>'` (same provenance convention as phase 6's
  cleanup). Retired topics stay queryable — shared links never 404.
- re-hydrates the in-memory index so the running process stops serving twins.
- idempotent: no duplicates ⇒ no writes.

**Wired into every ingestion path** (the fix for the race, not just the
aftermath):

| Writer | Hook |
| :--- | :--- |
| 6h pool harvest | `persistCardsToArchive(newCards).then(() => dedupeArchiveAfterSync('harvest'))` |
| 6h pre-narrated refresh | `…('pre_narrated')` |
| backfill CLI | pre-run pass (after `hydrate()`) + post-run pass (after graph refresh) |
| manual | `npm run archive:dedupe` |

Verified live in this phase: the server's 17:26 refresh retired a
backfill twin automatically within seconds of its harvest — the exact
failure phase 6 had to clean up by hand.

### 2. Archive health report — `scripts/archiveStats.ts`

`npm run archive:stats` → one screen:

- **size** total / active / retired + distance to the 1,000 floor,
- **decks** topics with slides, full 7+ slide decks (% of active),
- **depth** chapters, related-topic graph (3+), dispute labels,
- **hygiene** duplicate-title groups under `normalizeTopicKey`,
- **safety** active titles/extracts through the Phase 2 hard gate
  (violence/atrocity/death, living persons). Flag-only — never
  auto-retires, so a false positive gets human review. Invariant: 0.
- **mix** top-8 category distribution.

Phase-7 review found one flag ("Sture Bergwall" — the Thomas Quick
false-confession story; the lead text trips `violence_text`). The strict
guardrail (master index #2: zero violence/atrocity/death topics, *no*
content-note exceptions) wins: retired with
`retireReason: 'safety_review_violence_text'`.

> **Superseded note — 2026-12-07, `specs/adr/ADR-0004-sensitive-subject-content-note-tier.md`.** This retirement was justified solely by master-index guardrail #2 ("no content-note exceptions"), which ADR-0004 supersedes. Under the standing two-tier policy the topic is eligible with a content note; whether to restore it is a pending owner content call. If restored, use `archiveStore.restoreTopic(id)` (`server/archiveStore.ts:1143`) — `archive:safety --restore` only covers sweep retirements (`server/safetySweep.ts:134`).

### 3. Typecheck debt from the V1 media refactor

The branch was not typecheck-clean when the phase started (17 errors in the
V1 media subsystem — lost helpers in `mediaQuery`, missing routing shims in
`wikidataService`, missing media types). Restored, usage-derived:

- `tokenizeNormalized(text, { minLen })`, `computeTokenOverlapCoverage(topic, text)`
  → `server/mediaQuery.ts`
- `EARTH_SCIENCE_QIDS`, `isSpaceEntity / isArtEntity / isTaxonEntity /
  isPersonEntity`, `WikidataEntityInfo` → `server/wikidataService.ts`
- `VideoTranscodeOption`, `MediaResolutionStatus`, `ResolutionTraceStep` →
  `server/types.ts`; `'visual'` added to `MediaRejectionReason`.

`tsc --noEmit` is green again — the phase guardrail is back in force.

### 4. Sustained backfill

The backfill CLI is unchanged in shape (offset rotation + title dedupe +
`preserveDeck`); scale is driven by repeated runs:

```
npm run archive:backfill -- --limit 50 --offset <N>   # rotate 0, 4, 8, …
```

Each run: ~300 candidate titles (themed search + random feed) → batched
metadata → full acceptance pipeline → 7+ slide decks + chapters → graph +
dispute labels → JSON snapshot → post-run dedupe. Rate-limit etiquette is
unchanged (batched calls, 250/300 ms pacing, clean abort on 403/429).

Two robustness fixes surfaced by the sustained runs in this phase:

- **offset rotation wraps** — `--offset` values beyond the plan length
  previously crashed (zero themes selected); they now continue the rotation
  from `offset % plan length`.
- **chapter writes retry once** — 50-topic bursts hit transient pooler
  failures on `topic_chapters` upserts while deck writes landed (47/55
  topics lost chapter coverage on the first 50-run); the upsert is
  idempotent, so one retry with 500 ms backoff is safe. Decks remain the
  hard guarantee; chapters stay best-effort.

## Exit criteria

- [x] `npm run tsc` / `lint` green (17 pre-existing errors fixed)
- [x] `npm test` green (131 pass)
- [x] `npm run build` green
- [x] hygiene: 0 duplicate-title groups, and the dedupe hook now *maintains* it
- [x] safety: 0 classifier violations in the active archive
- [x] backfill runs cleanly (ingest + dedupe + snapshot + stats verified)
- [ ] archive ≥ 1,000 active — sustained by repeated backfill runs; the CLI,
      the dedupe hooks and the stats command make this a matter of run count,
      not new code. Phase-7 state: **373 active** (from 305 at phase start;
      273 full-deck, 115 with chapters, 279 with 3+ related, 0 dupe groups,
      0 safety flags). Per-50-run acceptance runs 0–50 depending on which
      theme slices the offset lands on (strict gates reject most: living
      persons, violence, insufficient depth).
