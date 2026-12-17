# Story e12s02 — parentCategory normalization (data story, parallel-safe)

**Epic:** e12-topic-selection-personalization · **Decision record:** ADR-0013 (D12) · **Source brief:** `docs/hermes/2026-12-16/03-e12-handoff-briefs.md` (Brief e12s02)
**Depends on:** #0 docs land — can run parallel to e12s01 (data-only)
**Type:** data/ops · **Status:** backlog

## Scope (plan §5.1 rules + measurement appendix)

- Promote the serving-set measurement (`docs/hermes/2026-12-16/01-serving-set-measurement.md`) to a repo script — npm-run, dry-run-first pattern per the `scripts/videoCapPurge.ts` precedent.
- Mechanical repairs (no ruling needed):
  - prefix re-add: `Historical mysteries` → `Category:Historical mysteries`, plus `Archaeological mysteries`, `Cryptids`, `Obsolete scientific theories` variants;
  - source-marker parents (`Wikipedia DYK` ×179 etc.) → no topic affinity, group-level only;
  - bare group names → unrefined.
- **Proposed editorial mapping table** for owner approval (STOP for approval before any backfill):
  - `Category:Pseudoscience` ×196;
  - `Category:Impostors` ×27 cross-group (canonical home CRIME_AND_DECEPTION);
  - ARG names ×4 → `Category:Alternate reality games`;
  - article-title parents (~20 singletons) → drop or map.
- Archive backfill only after owner approval; before/after re-measurement.

## Required reading

measurement report (the appendix IS the worklist); `server/archiveStore.ts`; `archiveStubCard()` fallback in `server/servingIndex.ts`.

## Acceptance criteria

- Measurement script lives in the repo; mechanical repairs applied and verified by re-measurement.
- Editorial mapping table presented to owner (STOP for approval before backfill).
- After backfill, the canonical coverage report shows improvement.
- Existing archive behaviors (share routes, topic pages) unaffected — tests green.

## Stop conditions

- **Never run backfill without the owner-approved mapping table.**
- Dry-run default; no writes to `data/` outside the approved backfill path.

## Verify

```
npm run <measurement-script> -- --dry-run
npm run typecheck && npm run lint && npm run test
```