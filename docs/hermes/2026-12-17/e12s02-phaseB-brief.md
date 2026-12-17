# e12s02 Phase B brief — owner-approved editorial backfill (`--map` mode)

**Card:** t_c2a1ed0c · **Story trailer:** `Story: t_c2a1ed0c` · **Epic:** e12 · **Gate:** ADR-0013 D12 — **CLEARED**

## Approval record

- Owner approved the M1–M9 editorial mapping table **as-is** (full table, no edits): ashzade, kanban card t_c2a1ed0c comment, 2026-12-17 13:01 EST ("Approved"), following the table posted in card comment 143 and committed at `docs/hermes/2026-12-17/e12s02-editorial-mapping-table.md` (landed `128656b`).
- Approved scope: **265 cards** across **25 (group, parent) pairs** gain a canonical subtopic parent; **135 cards** across 35 pairs **stay group-level, untouched**.
- Machine-readable encoding, committed alongside this brief: `scripts/parentCategoryEditorialMap.json`. **The (group, from) pairs are the approval authority.** The `cards` fields are the 2026-12-17 audit snapshot (audit-after.json, `2026-12-17T17:58:15.405Z`) for dry-run reporting only — live counts may drift as the archive changes; drift is reported, never blocking.

## Phase A context — landed, do not modify

`128656b` on main: `scripts/parentCategoryClassify.ts` (shared classifier), `scripts/parentCategoryAudit.ts` (`npm run archive:parent-audit`, read-only), `scripts/parentCategoryRepair.ts` (`npm run archive:parent-repair`, dry-run default, `--apply` gated, `--max-rows`), plus tests. Mechanical repairs are applied to prod (287/287; canonical 228→324). Editorial candidates are deliberately skipped — the repair script contains **no mapping table by design**; that invariant is preserved here (the table is an external, owner-approved, committed file passed explicitly via `--map`).

## Task — extend the repair script with an opt-in `--map` mode

1. **CLI:** new flag `--map <path>`, parsed alongside `--apply` / `--max-rows`. Without the flag, behavior must be byte-identical to Phase A. `--map` pointing at a missing/unreadable/invalid file → exit 1, zero writes.
2. **Map validation (strict, fail loudly before any write):** JSON object; `mappings` is an array; each entry requires `decision` (non-empty string), `group` (non-empty string), `from` (non-empty string), `to` (string starting with `Category:`); optional `cards` (non-negative integer); unknown keys in an entry → error; duplicate `(group, from)` pairs → error. No group-scoped canonical validation of `to` — the approved table intentionally includes targets that are canonical in another group (e.g. M3); name-existence was verified when the table was authored.
3. **Planning:** in the member loop, where Phase A does `if (plan.action === 'skip')` (editorial-candidate): with `--map` active and `(group, parent)` hitting a map entry, plan `{action: 'set-map', value: <to>}` instead of skipping. Unmapped editorial pairs still skip — relabel that output section "left group-level per approved table". Mechanical classes (`reprefix` / `set-group`) are unaffected by `--map`. Pool-only cards with no active archive row: unchanged from Phase A (counted, never written).
4. **Dry-run output:** per-decision table — decision id, group, `from` → `to`, snapshot cards (from the map), planned (live), match ✓ / drift ⚠ — then the existing summary sections. Apply path: the same parameterized merge-UPDATE, deterministic `(group, parent, id)` order, `--max-rows` cap applies.
5. **npm script:** add `"archive:parent-backfill"` mirroring the existing `archive:parent-repair` definition in `package.json`, pre-wired with `--map scripts/parentCategoryEditorialMap.json` (dry-run by default; `-- --apply` to write). No other package.json changes.
6. **Status housekeeping (one line each):** `specs/epics/e12-topic-selection-personalization/e12s02-parentcategory-normalization.md` `**Status:** backlog` → `done`; `specs/epics/e12-topic-selection-personalization/epic.yaml` e12s02 `status: backlog` → `status: done`.

## Acceptance

- `npm run typecheck`, `npm run lint`, `npm test` all green; **existing tests pass unmodified** (default-mode invariant).
- New tests (node:test via tsx, matching the existing `tests/parentCategory*` style): map validation failures (bad JSON, missing field, non-`Category:` target, duplicate pair, unknown key); mapped pair → `set-map` planned with the mapped value; unmapped editorial pair → still skipped; mechanical classes unaffected when `--map` is active; dry-run/apply parity.
- `npm run archive:parent-backfill` (dry-run, live DB) plans exactly the 25 mapped pairs and reports planned-vs-snapshot counts per decision.
- **riffle-ops only:** reviews the dry-run, then runs `--apply` itself (same pattern as Phase A mechanical apply).

## Stop conditions (pi)

- **Never run `--apply` in any mode. Never write to the database or `data/`.** Dry-run against the live DB is allowed and expected (read-only).
- No server-code changes (`server/**` untouched). Conventional Commits, each with trailer `Story: t_c2a1ed0c`.
- Work in this worktree (`/Users/ashzade/Projects/riffle/.worktrees/t_c2a1ed0c`, branch already checked out; `.env` + `node_modules` are symlinked and ready).