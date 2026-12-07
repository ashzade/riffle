# ADR-0005 — Source revision provenance: recorded on pipeline cards; the phase-doc ban is rescoped to archive columns

- **Status:** Accepted
- **Date:** 2026-12-07
- **Story:** C3 ruling from the documentation audit (`docs/hermes/04-documentation-analysis.md` §3, finding C3): the phase guides forbid storing source article revision IDs while `riffle-deck-pipeline.md` §8 mandates them and `v1-gap-audit-and-plan.md` lists their absence as a P0 against vision §6.4. The audit's "likely resolution" — the ban is about archive columns — was flagged "but nobody has written that down." Owner directed the fix 2026-12-07 ("let's fix it"): rescope the guardrails and record the revision app-side.
- **Supersedes:** rescopes the "No Revision Provenance" guardrail in `docs/v2/phases/phase_0_master_index_execution_guide.md` (Global Guardrail #3), `phase_1_permanent_postgresql_archive_schema.md`, `phase_2_content_ingestion_narrative_ordering_strict_safety.md`, and the safety-audit clause in `phase_6_1_000_archive_backfill_testing_end_to_end_qa.md`; corrects the license rationale in `docs/v2/riffle-deck-pipeline.md` §8. Does not amend ADR-0004 or any other guardrail.
- **Method:** every `file:line` read from this repository at commit f80356c on `main`.

## Context

- The pipeline records the article revision in every published document (`docs/v2/riffle-deck-pipeline.md` §8: `revision_id`, `license: "CC BY-SA 4.0"`), and the bridge keys the app card id on it (`docs/v2/riffle-deck-app-bridge.md` §8 mapping: `revision_id + source_url → id (sha256)`; `server/deckPipeline/index.ts:107-112`, pinned by `tests/deckPipeline.test.ts:208-213`).
- The app stores nothing: `RiffleCardMetadata` has no revision field (`server/types.ts:39-117`), and no revision column exists anywhere in the archive schema (`src/db/schema.ts` — zero matches for `revision`). The revision is consumed inside the card-id hash and then discarded.
- Vision §6.4 P0 requires it: "Every topic is built from a specific, recorded version of its source article, so we can always show what a card was based on" (`docs/v2/riffle-new-vision.md:115`); the gap audit records the absence (`docs/v2/v1-gap-audit-and-plan.md:16`).
- The phase guides forbid the opposite (`phase_0:11`, `phase_1:9`, `phase_2:12`, `phase_6_1:10`). The pipeline spec's rationale overstates the law: CC BY-SA 4.0 requires attribution, licence notice, a link, and an indication of changes — not literally a revision ID. The revision's real value is durability: it pins the exact article version credited, so attribution still resolves if the article is later rewritten or deleted, and it makes re-cut semantics explicit (`server/contentPool.ts:536-542`).

## Decision

**Record the source-article revision as card provenance; the "No Revision Provenance" guardrails are rescoped to ban dedicated archive columns and parsing-time leakage — not recorded provenance.**

- The pipeline keeps `revision_id` in every published document (unchanged, `riffle-deck-pipeline.md` §8).
- Imported pipeline cards carry `metadata.sourceRevisionId`, persisted with the card: the content pool JSON and the existing archive `metadata` jsonb (`src/db/schema.ts:48`). No new columns, no migration.
- A reader can reach the exact revision a card was cut from — a small source-version affordance near the existing attribution/source line, linking to the `oldid` permalink. Source clicks never count toward ranking (`phase_0` guardrail #1).
- The app's own sourcing parsers still strip revision IDs from article text; the safety audit's living-person and violence criteria are unchanged.

Applies to: pipeline-built decks — the curated path (`riffle-pipeline` → bridge → content pool).
Does **not** apply to: the mechanical sourcing path, which still records no revision at fetch time (follow-up, below); non-pipeline cards keep today's behaviour.

## Consequences

- Vision §6.4's P0 closes for pipeline decks once the app-side storage lands.
- **Not true yet:** as of 2026-12-07 the app-side storage and the reader-facing affordance are not implemented. The companion implementation (handed off 2026-12-07) lands them and updates the two documents that describe the seam: the bridge §8 mapping table and the gap-audit row (`v1-gap-audit-and-plan.md:16`).
- Re-import pitfall: `deckContentHash` deliberately excludes `revision_id` (`server/deckPipeline/index.ts:122-139`), so existing pool cards match the unchanged fast path (`index.ts:412-429`) forever and would never be stamped — the fast path must require the new field, so each existing card is rebuilt and stamped exactly once.
- The mechanical sourcing path (93 active topics with no stored deck, per the gap audit's November counts — inherited numbers, re-measure with `npm run archive:stats`) still has no recorded source version; closing it means capturing the revision at fetch time — a separate change, not this ADR.

## Alternatives considered

- **Rescope the guardrails only (docs-only):** resolves the doc contradiction but leaves the vision P0 open — the gap audit's "none" stays true. Rejected: the owner directed the full fix.
- **Strip `revision_id` everywhere:** breaks `riffle-deck-pipeline.md` §8 and the version-keyed card ids its tests pin, breaks the re-import semantics `contentPool.ts:536-542` exists to fix, and still fails the vision. Rejected.
- **Dedicated archive column (e.g. `topics.source_revision_id`):** the metadata jsonb (`src/db/schema.ts:48`) already persists card metadata; a column adds migration surface and contradicts the rescoped phase_1 guardrail for no gain. Rejected.
