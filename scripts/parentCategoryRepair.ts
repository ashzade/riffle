/**
 * parentCategory repair — e12s02 Phase A (mechanical) + Phase B (opt-in
 * owner-approved editorial backfill) (ADR-0013, decision D12).
 *
 * Phase A (default, unchanged): mechanical repairs ONLY, on the same serving
 * set the audit measures (pool JSON ∪ servable archive stubs, rebuilt exactly
 * like server/servingIndex.ts buildIndex()). Classification comes from the
 * shared pure module scripts/parentCategoryClassify.ts — the same rules the
 * audit prints — so audit and repair can never drift apart on what is
 * repairable:
 *
 *  - class a (prefix re-add):  bucket `prefix-fixable` → set
 *    metadata.parentCategory = "Category:<name>".
 *  - class b (unrefined normalization): bucket `source-marker` → set
 *    metadata.parentCategory = the card's bare group name (e.g.
 *    HISTORICAL_MYSTERY). Bare group names already exist in production data
 *    (2026-12-16 measurement: CULTURAL_LORE ×19 etc.), so this introduces no
 *    new consumer surface, and it shadows the tags[1] fallback so the junk
 *    marker cannot resurface. Bucket `unrefined` → no-op.
 *  - editorial-candidate → SKIP and listed in the dry-run output.
 *
 * Phase B (opt-in `--map <path>`): the owner-approved editorial mapping
 * table — an external, committed JSON file
 * (scripts/parentCategoryEditorialMap.json, wired to
 * `npm run archive:parent-backfill`) — is validated strictly before any work
 * (a missing, unreadable, or invalid table exits 1 with zero writes), and
 * editorial-candidate members whose (group, parent) exactly hits a map entry
 * are planned as `set-map` (value = the entry's `to`) instead of skipping.
 * Planning lives in the shared pure module
 * scripts/parentCategoryRepairPlan.ts, so the dry-run report and the --apply
 * loop consume ONE deterministic plan. This script still contains NO mapping
 * table of its own (Phase A invariant): the approved table is data, passed
 * explicitly via --map. The D12 owner-approval gate is cleared by that table;
 * without --map the skip behavior is byte-identical to Phase A.
 *
 * Write path: narrow parameterized UPDATE touching ONLY the parentCategory
 * key inside the metadata JSONB (merge, all other keys preserved — the
 * server/archiveStore.ts stampSafetySignals pattern). Self-contained: this
 * script issues its own queries; server/ is not modified.
 *
 * DRY-RUN BY DEFAULT (videoCapPurge pattern). `--apply` writes, and is run by
 * riffle-ops only after reviewing the dry-run — never by the implementation
 * worker.
 *
 * Usage:
 *   npm run archive:parent-repair                    # Phase A dry-run (default)
 *   npm run archive:parent-repair -- --apply         # write (riffle-ops only)
 *   npm run archive:parent-repair -- --max-rows 200  # cap planned updates
 *   npm run archive:parent-backfill                  # Phase B editorial dry-run
 *   npm run archive:parent-backfill -- --apply       # write (riffle-ops only)
 *
 * Exit codes: 0 = clean/no changes (or apply fully succeeded),
 *             10 = drift detected (dry-run planned changes),
 *             1 = apply failure / bad usage / no DB.
 *
 * DB: SQL_POOL_MAX pinned to 2 before the db layer loads (Supavisor caps
 * clients at 15; Render blue-green overlap). Only the DB host ALIAS is
 * printed — never a connection string or credential.
 */
import { config as loadEnv } from 'dotenv';
loadEnv({ quiet: true });

// Pin the connection budget BEFORE src/db (and anything importing it) loads —
// src/db reads SQL_POOL_MAX at module evaluation. .env does not define it, so
// dotenv (override: true) cannot clobber this.
process.env.SQL_POOL_MAX = '2';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseEditorialMapJson,
  planRepairs,
  type EditorialMapEntry,
  type ServingMember,
} from './parentCategoryRepairPlan.ts';
import type { RiffleCard } from '../server/types.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Same resolution as server/paths.ts, but WITHOUT its mkdir/seed side effects.
// The dry-run writes NOTHING; only --apply touches the database (never data/).
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.resolve(REPO_ROOT, 'data');
const POOL_FILE = path.join(DATA_DIR, 'contentPool.json');

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
const APPLY = argv.includes('--apply');
const maxRowsIdx = argv.indexOf('--max-rows');
const MAX_ROWS = maxRowsIdx === -1 ? 5000 : Number(argv[maxRowsIdx + 1]);
if (!Number.isInteger(MAX_ROWS) || MAX_ROWS < 1) {
  console.error('[ParentRepair] --max-rows needs a positive integer.');
  process.exit(1);
}
const mapIdx = argv.indexOf('--map');
const MAP_PATH = mapIdx === -1 ? null : argv[mapIdx + 1];
if (mapIdx !== -1 && (MAP_PATH == null || MAP_PATH === '' || MAP_PATH.startsWith('--'))) {
  console.error('[ParentRepair] --map needs a path to an editorial map JSON file.');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Editorial map (Phase B, opt-in --map) — strict validation BEFORE any DB
// work. The table is an external, owner-approved, committed JSON file; this
// script contains no mapping table (Phase A invariant). A missing,
// unreadable, or invalid table exits 1 with zero writes.
// ---------------------------------------------------------------------------
let mapEntries: EditorialMapEntry[] | null = null;
if (MAP_PATH !== null) {
  try {
    mapEntries = parseEditorialMapJson(fs.readFileSync(MAP_PATH, 'utf-8'));
  } catch (err) {
    console.error(
      `[ParentRepair] editorial map ${MAP_PATH} rejected — zero writes: ${err instanceof Error ? err.message : String(err)}`
    );
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// DB host alias — never echo a host, connection string, or credential
// ---------------------------------------------------------------------------
function dbHostAlias(): string {
  const host = process.env.SQL_HOST || '';
  if (!host) return 'unset (DB disabled)';
  const pooler = /^aws-0-([a-z0-9-]+)\.pooler\.supabase\.com$/.exec(host);
  if (pooler) return `supabase pooler (${pooler[1]})`;
  const direct = /^db\.([a-z0-9]+)\.supabase\.co$/.exec(host);
  if (direct) return `supabase direct (${direct[1].slice(0, 4)}…)`;
  return `${host.split('.')[0] || 'unknown'}…`;
}

// ---------------------------------------------------------------------------
// Pool JSON — graceful archive-only degradation (same as the audit)
// ---------------------------------------------------------------------------
interface PoolRead {
  cards: RiffleCard[];
  exists: boolean;
  mtime: string | null;
  error: string | null;
}

function isRiffleCardLike(value: unknown): value is RiffleCard {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof (value as { id?: unknown }).id === 'string' &&
      typeof (value as { title?: unknown }).title === 'string'
  );
}

function readPoolCards(): PoolRead {
  try {
    const stat = fs.statSync(POOL_FILE);
    const parsed: unknown = JSON.parse(fs.readFileSync(POOL_FILE, 'utf-8'));
    if (!Array.isArray(parsed)) {
      return { cards: [], exists: true, mtime: stat.mtime.toISOString(), error: 'pool JSON is not an array' };
    }
    return { cards: parsed.filter(isRiffleCardLike), exists: true, mtime: stat.mtime.toISOString(), error: null };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { cards: [], exists: false, mtime: null, error: null };
    return { cards: [], exists: true, mtime: null, error: err instanceof Error ? err.message : String(err) };
  }
}

// ---------------------------------------------------------------------------
// Serving-set rebuild — mirrors server/servingIndex.ts buildIndex() and
// scripts/parentCategoryAudit.ts (keep the two in sync). ServingMember comes
// from the shared planning module.
// ---------------------------------------------------------------------------
const { pool } = await import('../src/db/index.ts');
if (!pool) {
  console.error('[ParentRepair] DB disabled (no SQL_HOST) — the repair needs the archive in Postgres.');
  process.exit(1);
}
const { getArchiveStore } = await import('../server/archiveStore.ts');
const { evaluateArchiveServability, archiveStubCard } = await import('../server/servingIndex.ts');
const { normalizeTopicKey } = await import('../server/textUtils.ts');

const store = getArchiveStore();
const poolRead = readPoolCards();
await store.hydrate();

const activeRows = store.getActiveTopics();
const activeRowIds = new Set(activeRows.map((r) => r.id));
const poolIds = new Set(poolRead.cards.map((c) => c.id));
const poolKeys = new Set(poolRead.cards.map((c) => normalizeTopicKey(c.title)).filter(Boolean));

const members: ServingMember[] = poolRead.cards.map((c) => ({
  id: c.id,
  group: c.metadata?.narrativeGroup ?? null,
  parent: c.metadata?.parentCategory ?? null,
  from: 'pool' as const,
}));

for (const row of activeRows) {
  const gate = evaluateArchiveServability(row);
  if (!gate.servable) continue;
  if (poolIds.has(row.id) || poolKeys.has(normalizeTopicKey(row.title))) continue;
  const stub = archiveStubCard(row);
  members.push({
    id: row.id,
    group: stub.metadata?.narrativeGroup ?? null,
    parent: stub.metadata?.parentCategory ?? null,
    from: 'archive' as const,
  });
}

// ---------------------------------------------------------------------------
// Classify + plan — shared pure core (scripts/parentCategoryRepairPlan.ts),
// so the dry-run report and the --apply loop below consume ONE deterministic
// plan. With --map absent, mapEntries is null and the plan is byte-identical
// to the Phase A planner.
// ---------------------------------------------------------------------------
const { planned, pairMap, editorialSkipped, poolOnlyNoRow, noAction } = planRepairs(
  members,
  activeRowIds,
  mapEntries
);
const truncated = planned.length > MAX_ROWS;
const capped = truncated ? planned.slice(0, MAX_ROWS) : planned;
const classA = capped.filter((p) => p.action === 'reprefix').length;
const classB = capped.filter((p) => p.action === 'set-group').length;
const classMap = capped.filter((p) => p.action === 'set-map').length;

const pairs = [...pairMap.values()].sort(
  (a, b) =>
    b.count - a.count ||
    (a.group ?? '').localeCompare(b.group ?? '') ||
    (a.parent ?? '').localeCompare(b.parent ?? '')
);
const editorialList = [...editorialSkipped.values()].sort((a, b) => b.count - a.count);
const editorialCards = editorialList.reduce((sum, e) => sum + e.count, 0);
const displayParent = (p: string | null): string => (p === null || p.trim() === '' ? '(none)' : p);

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
const generatedAt = new Date().toISOString();
const lines: string[] = [];
lines.push(
  `[ParentRepair] parentCategory ${
    mapEntries !== null ? 'repair — e12s02 Phase A+B editorial backfill (--map)' : 'mechanical repair — e12s02 Phase A'
  } (ADR-0013 D12) · mode: ${APPLY ? 'APPLY' : 'DRY-RUN (no writes)'} · generated=${generatedAt}`
);
lines.push(`[ParentRepair] db host alias: ${dbHostAlias()} · SQL_POOL_MAX=2 (pinned) · maxRows=${MAX_ROWS}${truncated ? ` (TRUNCATED from ${planned.length})` : ''}`);
if (poolRead.exists) {
  lines.push(
    `[ParentRepair] pool file: ${POOL_FILE} (mtime ${poolRead.mtime ?? 'unknown'}, ${poolRead.cards.length} cards)` +
      (poolRead.error ? ` · ERROR: ${poolRead.error} — archive-only mode` : '')
  );
} else {
  lines.push(`[ParentRepair] pool file: ${POOL_FILE} — ABSENT, degrading to ARCHIVE-ONLY mode`);
}
lines.push(`[ParentRepair] serving set: ${members.length} cards (${poolRead.cards.length} pool + ${members.length - poolRead.cards.length} archive-only)`);
if (mapEntries !== null) {
  lines.push('');
  lines.push(
    `[ParentRepair] editorial map: ${MAP_PATH} — ${mapEntries.length} entries validated (owner-approved table; ADR-0013 D12 gate cleared; snapshot counts may drift — drift is reported, never blocking)`
  );
  lines.push('[ParentRepair] editorial map decisions (decision | group | from → to | snapshot cards | planned | status):');
  for (const entry of mapEntries) {
    const plannedCount = pairMap.get(`${entry.group}\u0000${entry.from}`)?.planned ?? 0;
    const snapshot = entry.cards ?? 0;
    const delta = plannedCount - snapshot;
    const status = delta === 0 ? 'match ✓' : `drift ⚠ (${delta > 0 ? '+' : ''}${delta})`;
    lines.push(
      `  ${entry.decision.padEnd(4)} | ${entry.group.padEnd(26)} | ${entry.from} → ${entry.to} | snapshot ${String(snapshot).padStart(4)} | planned ${String(plannedCount).padStart(4)} | ${status}`
    );
  }
}
lines.push('');
lines.push('[ParentRepair] classification table (group | parent | count | class | planned):');
for (const p of pairs) {
  lines.push(
    `  ${(p.group ?? '(none)').padEnd(26)} | ${displayParent(p.parent).padEnd(56)} | ${String(p.count).padStart(4)} | ${p.klass.padEnd(19)} | ${p.planned > 0 ? `${p.planned} planned` : '—'}`
  );
}
lines.push('');
if (mapEntries !== null) {
  lines.push(`[ParentRepair] planned changes: class a (prefix re-add) = ${classA}, class b (source-marker → bare group name) = ${classB}, set-map (owner-approved editorial) = ${classMap}, total = ${capped.length}${truncated ? ` (of ${planned.length} planned; ${planned.length - MAX_ROWS} over the --max-rows cap)` : ''}`);
} else {
  lines.push(`[ParentRepair] planned changes: class a (prefix re-add) = ${classA}, class b (source-marker → bare group name) = ${classB}, total = ${capped.length}${truncated ? ` (of ${planned.length} planned; ${planned.length - MAX_ROWS} over the --max-rows cap)` : ''}`);
}
lines.push(`[ParentRepair] no action needed (canonical/unrefined): ${noAction} · pool-only cards without an archive row (skipped, data/ is never written): ${poolOnlyNoRow}`);
lines.push('');
if (capped.length > 0) {
  lines.push(`[ParentRepair] planned changes (first ${Math.min(capped.length, 40)} of ${capped.length}):`);
  for (const p of capped.slice(0, 40)) {
    lines.push(`  ${p.id} | ${(p.group ?? '(none)').padEnd(24)} | ${displayParent(p.parent)} → ${p.value}  [${p.action}, from ${p.from}]`);
  }
  if (capped.length > 40) lines.push(`  … +${capped.length - 40} more`);
  lines.push('');
}
if (mapEntries !== null) {
  lines.push(
    `[ParentRepair] left group-level per approved table (editorial candidates with no map entry — no M1–M9 decision covers them): ${editorialList.length} distinct pairs, ${editorialCards} cards:`
  );
} else {
  lines.push(
    `[ParentRepair] editorial-candidates SKIPPED (owner-approval gate, D12 — no mapping table exists by design): ${editorialList.length} distinct pairs, ${editorialCards} cards:`
  );
}
for (const e of editorialList) {
  lines.push(`  ${(e.group ?? '(none)').padEnd(26)} | ${displayParent(e.parent).padEnd(56)} | ${e.count}`);
}

const report = lines.join('\n');
console.log(report);

// ---------------------------------------------------------------------------
// Apply — narrow parameterized UPDATE, parentCategory key only (merge).
// ---------------------------------------------------------------------------
if (APPLY) {
  let applied = 0;
  let failed = 0;
  for (const p of capped) {
    try {
      const res = await pool!.query(
        `UPDATE topics SET metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb WHERE id = $1`,
        [p.id, JSON.stringify({ parentCategory: p.value })]
      );
      if (res.rowCount === 1) applied += 1;
      else {
        failed += 1;
        console.error(`[ParentRepair] FAILED ${p.id}: row vanished between hydrate and apply (rowCount=${res.rowCount})`);
      }
    } catch (err) {
      failed += 1;
      console.error(`[ParentRepair] FAILED ${p.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log(`[ParentRepair] applied ${applied}/${capped.length} updates (${failed} failed).`);
  await pool!.end();
  process.exit(failed > 0 ? 1 : 0);
}

if (capped.length > 0) {
  console.log('[ParentRepair] dry-run: re-run with --apply to write the planned updates (riffle-ops only, after review).');
}
await pool!.end();
process.exit(capped.length > 0 ? 10 : 0);