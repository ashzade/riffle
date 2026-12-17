# Brief — e12s02 Phase A: parentCategory audit + mechanical repair scripts

**Decision (one line):** ADR-0013 (`specs/adr/ADR-0013-topic-selection-personalization.md`), decision **D12** — mechanical repairs need no adjudication; the editorial mapping table needs owner approval before any backfill. This story implements measurement + mechanical repair ONLY. No editorial mapping, no backfill.

**You are the implementation worker.** riffle-ops (the dispatcher) reviews your dry-run output, lands the code, and runs the production `--apply` step separately. Do not land, do not apply.

## Worktree facts

- Work in: `/Users/ashzade/Projects/riffle/.worktrees/t_c2a1ed0c`
- Branch: `riffle/t_c2a1ed0c-e12s02-parentcategory-normalization-meas` (based on main @ `adb91d3`)
- `node_modules`, `.env`, `data/` are read-only symlinks to the primary checkout — never write through them.
- **Tree-state stop:** at start, `git status` must be clean (except the ignored symlinks) and HEAD must be on the feature branch. If not: stop, report, do nothing.
- A sibling story (e12s01, server-side feed filtering) runs in parallel in `.worktrees/t_9d4630c6`. Do not touch it, the primary checkout, or any other worktree. Do not edit anything under `server/` or `src/` (that is the sibling's surface; your work is `scripts/`, `tests/`, `package.json` only).

## Required reading (in order — these files are the spec; do not inline-guess beyond them)

1. `specs/epics/e12-topic-selection-personalization/e12s02-parentcategory-normalization.md` — the story.
2. `docs/hermes/2026-12-16/01-serving-set-measurement.md` — the measurement report. **Its appendix IS the worklist.** Note §"Recommended next actions" and the Fix class table.
3. `docs/onboarding-topic-selection-plan.md` §5.1–5.2 — especially: "non-canonical parents never match refined picks (by design); they remain reachable via group-level selection."
4. `scripts/videoCapPurge.ts` — house pattern: dry-run default, `--apply` gate, `store.hydrate()`, maxRows cap, exit codes (0 clean, 10 drift, 1 apply failure).
5. `src/data/curationConfig.ts` — `DISCOVERY_CATEGORIES` (canonical taxonomy, 9 groups) + `NarrativeGroup` enum. This is the ONLY source of canonical names.
6. `server/archiveStore.ts` — hydration (~line 526: `parentCategory` is read from `metadata` JSONB — it is NOT a drizzle column), tags construction (~lines 224–230: `tags = [narrativeGroup, parentCategory, focusTag]`), and the narrow metadata-merge UPDATE pattern (~line 1238). `server/servingIndex.ts` `archiveStubCard()` (~line 153): effective parent = `parentCategory ?? tags[1] ?? tags[0]`.

## Deliverable 1 — `scripts/parentCategoryAudit.ts` + npm script `archive:parent-audit`

Read-only measurement, promoted from the report (the report was a one-off doc; this is the repo script).

- Rebuild the serving set the way `buildIndex()` does: pool JSON (`data/contentPool.json`) + archive stubs via `evaluateArchiveServability` (hydrate `ArchiveStore`). `SQL_POOL_MAX=2` for any remote DB (Supavisor caps clients at 15; Render blue-green overlap).
- If the pool JSON is absent, degrade gracefully to archive-only mode and say so in the output.
- Effective parent per card = `parentCategory ?? tags[1] ?? tags[0]` (the report's formula).
- Classify every distinct `(group, parent)` pair into EXACTLY these buckets (evaluation order matters):
  1. `canonical` — parent ∈ `DISCOVERY_CATEGORIES[group]` → no action.
  2. `unrefined` — parent is a bare `NarrativeGroup` enum name, or parent is null/empty → already group-level; no action. Do NOT count as junk.
  3. `source-marker` — parent ∈ hardcoded allowlist: `Wikipedia DYK`, `Wiki`, `Historical Archive`, `Notable Historical Figures`, `Historical Economics`, `Global Exploration`, `Ancient Engineering`, `Extreme Earth`, `Cosmic Anomalies`, `Historical Enigmas` → mechanical repair (see Deliverable 2).
  4. `prefix-fixable` — `Category:<parent>` ∈ `DISCOVERY_CATEGORIES[card's group]` → mechanical repair (see Deliverable 2).
  5. `editorial-candidate` — everything else: cross-group canonical or prefix-strippable names (e.g. `Category:Impostors` on BIOGRAPHICAL_INTRIGUE, prefix-stripped `Cryptids` on SCIENTIFIC_PHENOMENON), non-taxonomy categories (`Category:Pseudoscience`, `Category:Fringe physics`, ARG variants, article-title parents, …). **SKIP — never repaired by this story.**
- Output (stdout, human-readable): headline totals (serving-set size, per-group), canonical coverage % per group, the full per-pair appendix table (same columns as the report: group | parent | count | class), an `editorial-candidates` section with counts, the SQL host ALIAS only (never a full connection string or credential), timestamp, and pool-file mtime/count.
- `--json <path>` flag: machine-readable dump of the same data (this is how before/after gets compared).
- The script must be re-runnable and write NOTHING (no DB writes, no files except the explicit `--json` path).

## Deliverable 2 — `scripts/parentCategoryRepair.ts` + npm script `archive:parent-repair`

Mechanical repairs only. Dry-run by default; `--apply` writes (videoCapPurge pattern).

- Share the classifier with the audit script — extract it into `scripts/parentCategoryClassify.ts` (pure module, no I/O) so both scripts and the tests use one implementation. Flat file in `scripts/` matching house style.
- Class `a` (prefix re-add): bucket `prefix-fixable` → set `metadata.parentCategory = "Category:<name>"`. Expected shape from the 2026-12-16 report: `Historical mysteries` ×66 (HISTORICAL_MYSTERY), `Archaeological mysteries` ×22, `Accidental discoveries` ×6, `Obsolete scientific theories` ×1 (SCIENTIFIC_PHENOMENON), any prefix-stripped `Feral children` variants on BIOGRAPHICAL_INTRIGUE. Counts will have drifted (pool grows daily) — that is expected; classify from live data, not the report.
- Class `b` (unrefined normalization): bucket `source-marker` → set `metadata.parentCategory` = the card's bare group name (e.g. `HISTORICAL_MYSTERY`). Rationale: §5.2 group-level-only reachability; bare group names already exist in the data (CULTURAL_LORE ×19 etc.), so this introduces no new consumer surface; it also shadows the `tags[1]` fallback so the junk marker cannot resurface. Bucket `unrefined` → no-op.
- Everything in `editorial-candidate` → SKIP and list in the dry-run output (owner-approval gate). **Do not implement any mapping table, not even a commented-out one.**
- Write path: narrow parameterized `UPDATE topics SET metadata = ... WHERE id = ...` touching ONLY the `parentCategory` key inside the metadata JSONB (merge, preserve all other keys — follow the ~line 1238 pattern). Self-contained pg client in the script (do NOT add methods to `server/archiveStore.ts` — zero edits under `server/`). `SQL_POOL_MAX=2`. maxRows cap (default 5000, `--max-rows` override).
- Dry-run prints the full classification table + planned-change counts per class + DB host alias. Exit codes: 0 = clean/no changes, 10 = drift detected (changes planned), 1 = apply failure.
- Consumer check (report in your final message, not code): grep consumers of `parentCategory` (`server/relatedTopics.ts`, `server/thumbsDownAlgorithm.ts`, `server/userSignals.ts` `getCategoryAffinity`, `server/preNarrated.ts`) and confirm a bare-group-name parent value cannot change behavior — these values already exist in production data today, so risk is bounded. State what you found.

## Deliverable 3 — tests

`tests/parentCategoryClassify.test.ts` (node:test via tsx, follow existing tests/ conventions, isolated DATA_DIR): pure classifier + repair-decision function. Cases: canonical no-op; prefix-fixable-in-group → repair with exact new value; source-marker → bare group name; bare group name → no-op; null/empty → unrefined no-op; cross-group canonical and prefix-strippable → editorial skip; non-taxonomy category → editorial skip; article-title-looking value → editorial skip; case sensitivity of `Category:` prefix.

## Hard constraints

- **Never run `archive:parent-repair --apply`.** Audit is read-only; repair dry-run must not write. riffle-ops runs apply after review.
- No writes to `data/` (the symlink is read-only in spirit; pool JSON is ephemeral on Render anyway).
- No edits under `server/` or `src/` — scripts/, tests/, package.json only.
- DB reads: `SQL_POOL_MAX=2`. Report host alias only; never echo credentials or connection strings anywhere (output, commits, messages).
- If the brief is silent on a question: choose the most conservative option (skip/no-op) and report it. Never invent scope.

## Verification (run all in the worktree; record exact results)

1. `npm run typecheck && npm run lint && npm test` — full suite (there is no `preflight`).
2. `npm run archive:parent-audit --json audit.json > audit-dryrun.txt 2>&1` — save both files in the worktree root (untracked; riffle-ops reads them).
3. `npm run archive:parent-repair > repair-dryrun.txt 2>&1` — save.
4. Sanity-check dry-run numbers against the 2026-12-16 report (e.g. ~66 `Historical mysteries`, ~179 `Wikipedia DYK`, ~196 `Category:Pseudoscience`); note drift and explain it.
5. Parallel-session hazard recipe: if `npm test` fails with CDP port collisions ("a browser we didn't launch is already listening on CDP port", "could not inspect the page over CDP") or a `pixabayQuota.json` parse error under a shared DATA_DIR, that is environmental (sibling suite running) — re-run the failed file in isolation (`rm -f /tmp/riffle-test-data/pixabayQuota.json`, isolated DATA_DIR). Do not "fix" code for these.

## Commit + handoff protocol

- Conventional commits on the feature branch; EVERY commit carries a `Story: t_c2a1ed0c` trailer. No `Co-authored-by:` footers (the land script rejects them).
- Do NOT run `scripts/land-branch.sh` — riffle-ops lands from the primary root after review.
- Leave the worktree clean: nothing uncommitted except `audit-dryrun.txt`, `audit.json`, `repair-dryrun.txt` (untracked, expected).
- Final message must report: commit SHAs, verification results (exact commands + pass/fail), dry-run summary (counts per class), DB host alias, consumer-check findings, and any deviation from this brief + why.