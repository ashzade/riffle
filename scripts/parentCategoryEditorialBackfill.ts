/**
 * parentCategory editorial backfill — e12s02 Phase B (ADR-0013, decision D12).
 *
 * Owner-approved editorial mapping ONLY. The M1–M9 mapping table (25
 * (group, parent) pairs, 265 cards at the 2026-12-17 measurement) was
 * approved by the owner on 2026-12-17 (kanban card t_c2a1ed0c); the literal
 * allowlist lives in the pure module scripts/parentCategoryEditorialMap.ts
 * and is pinned by tests/parentCategoryEditorialMap.test.ts. THIS SCRIPT IS
 * THE ONLY SANCTIONED WRITE PATH for editorial parentCategory changes — no
 * other script or manual step may write them (D12).
 *
 * Same serving set the audit/repair measure (pool JSON ∪ servable archive
 * stubs, rebuilt exactly like server/servingIndex.ts buildIndex()).
 * Classification comes from the shared pure module
 * scripts/parentCategoryClassify.ts: ONLY `editorial-candidate` members are
 * considered, and only when their (group, parent) exactly matches an
 * approved entry whose target is canonical in the group's DISCOVERY_CATEGORIES
 * (planEditorialMapping enforces both). Everything else — canonical,
 * unrefined, source-marker, prefix-fixable, or an editorial-candidate with no
 * approved mapping — gets NO action; unmapped editorial candidates are listed
 * as "remaining editorial" for the next owner review.
 *
 * Write path: the same narrow parameterized merge UPDATE as the Phase-A
 * repair (server/archiveStore.ts stampSafetySignals pattern), touching ONLY
 * the parentCategory key inside the metadata JSONB:
 * `UPDATE topics SET metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb
 * WHERE id = $1` with ONLY `{ parentCategory: <target> }`. Pool cards with
 * no active archive row are skipped — data/ is NEVER written by this story.
 * Self-contained: this script issues its own queries; server/ is not modified.
 *
 * DRY-RUN BY DEFAULT (videoCapPurge pattern). `--apply` writes, and is run
 * by riffle-ops ONLY after reviewing the dry-run — never by the
 * implementation worker.
 *
 * Usage:
 *   npm run archive:parent-editorial-backfill                     # dry-run (default)
 *   npm run archive:parent-editorial-backfill -- --apply          # write (riffle-ops only)
 *   npm run archive:parent-editorial-backfill -- --max-rows 200   # cap planned updates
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

import { classifyParent, type ParentClass } from './parentCategoryClassify.ts';
import { planEditorialMapping } from './parentCategoryEditorialMap.ts';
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
  console.error('[EditorialBackfill] --max-rows needs a positive integer.');
  process.exit(1);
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
// Serving-set rebuild — mirrors server/servingIndex.ts buildIndex(),
// scripts/parentCategoryAudit.ts and scripts/parentCategoryRepair.ts
// (keep the three in sync).
// ---------------------------------------------------------------------------
interface ServingMember {
  id: string;
  group: string | null;
  parent: string | null;
  from: 'pool' | 'archive';
}

const { pool } = await import('../src/db/index.ts');
if (!pool) {
  console.error('[EditorialBackfill] DB disabled (no SQL_HOST) — the backfill needs the archive in Postgres.');
  process.exit(1);
}
const { getArchiveStore } = await import('../server/archiveStore.ts');
const { evaluateArchiveServability, archiveStubCard } = await import('../server/servingIndex.ts');
const { normalizeTopicKey } = await import('../server/textUtils.ts');

const store = getArchiveStore();
const poolRead = readPoolCards();
await store.hydrate();

const activeRows = store.getActiveTopics();
const activeRowById = new Map(activeRows.map((r) => [r.id, r]));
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
// Classify + plan
// ---------------------------------------------------------------------------
interface PlannedChange {
  id: string;
  group: string | null;
  parent: string | null;
  klass: ParentClass;
  action: 'set-editorial';
  value: string;
  decision: string;
  from: 'pool' | 'archive';
}

interface PairAgg {
  group: string | null;
  parent: string | null;
  count: number;
  klass: ParentClass;
  planned: number;
}

const pairMap = new Map<string, PairAgg>();
const planned: PlannedChange[] = [];
const remainingEditorial = new Map<string, { group: string | null; parent: string | null; count: number }>();
let poolOnlyNoRow = 0;
let noAction = 0;

for (const m of members) {
  const klass = classifyParent({ group: m.group, parent: m.parent });
  const key = `${m.group ?? ''}\u0000${m.parent ?? ''}`;
  const existing = pairMap.get(key);
  if (existing) existing.count += 1;
  else pairMap.set(key, { group: m.group, parent: m.parent, count: 1, klass, planned: 0 });

  // The backfill writes the topics table; a pool card with no active archive
  // row has nowhere to write (data/ is never written by this story).
  if (m.from === 'pool' && !activeRowById.has(m.id)) {
    poolOnlyNoRow += 1;
    continue;
  }

  // D12 scope: ONLY editorial-candidates are considered. Canonical/unrefined
  // need no action; source-marker/prefix-fixable are the Phase-A mechanical
  // repair's job (already applied) — all are no-ops here.
  if (klass !== 'editorial-candidate') {
    noAction += 1;
    continue;
  }

  const plan = planEditorialMapping({ group: m.group, parent: m.parent });
  if (plan === null) {
    const e = remainingEditorial.get(key);
    if (e) e.count += 1;
    else remainingEditorial.set(key, { group: m.group, parent: m.parent, count: 1 });
    continue;
  }
  planned.push({
    id: m.id,
    group: m.group,
    parent: m.parent,
    klass,
    action: 'set-editorial',
    value: plan.value,
    decision: plan.decision,
    from: m.from,
  });
  pairMap.get(key)!.planned += 1;
}

// Deterministic order for review + apply (group, parent, id).
planned.sort(
  (a, b) =>
    (a.group ?? '').localeCompare(b.group ?? '') ||
    (a.parent ?? '').localeCompare(b.parent ?? '') ||
    a.id.localeCompare(b.id)
);
const truncated = planned.length > MAX_ROWS;
const capped = truncated ? planned.slice(0, MAX_ROWS) : planned;
const plannedPairKeys = new Set(planned.map((p) => `${p.group ?? ''}\u0000${p.parent ?? ''}`));

const pairs = [...pairMap.values()].sort(
  (a, b) =>
    b.count - a.count ||
    (a.group ?? '').localeCompare(b.group ?? '') ||
    (a.parent ?? '').localeCompare(b.parent ?? '')
);
const remainingList = [...remainingEditorial.values()].sort((a, b) => b.count - a.count);
const remainingCards = remainingList.reduce((sum, e) => sum + e.count, 0);
const displayParent = (p: string | null): string => (p === null || p.trim() === '' ? '(none)' : p);

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
const generatedAt = new Date().toISOString();
const lines: string[] = [];
lines.push(
  `[EditorialBackfill] parentCategory editorial backfill — e12s02 Phase B (ADR-0013 D12, owner-approved M1–M9) · mode: ${APPLY ? 'APPLY' : 'DRY-RUN (no writes)'} · generated=${generatedAt}`
);
lines.push(`[EditorialBackfill] db host alias: ${dbHostAlias()} · SQL_POOL_MAX=2 (pinned) · maxRows=${MAX_ROWS}${truncated ? ` (TRUNCATED from ${planned.length})` : ''}`);
if (poolRead.exists) {
  lines.push(
    `[EditorialBackfill] pool file: ${POOL_FILE} (mtime ${poolRead.mtime ?? 'unknown'}, ${poolRead.cards.length} cards)` +
      (poolRead.error ? ` · ERROR: ${poolRead.error} — archive-only mode` : '')
  );
} else {
  lines.push(`[EditorialBackfill] pool file: ${POOL_FILE} — ABSENT, degrading to ARCHIVE-ONLY mode`);
}
lines.push(`[EditorialBackfill] serving set: ${members.length} cards (${poolRead.cards.length} pool + ${members.length - poolRead.cards.length} archive-only)`);
lines.push('');
lines.push('[EditorialBackfill] classification table (group | parent | count | class | planned):');
for (const p of pairs) {
  lines.push(
    `  ${(p.group ?? '(none)').padEnd(26)} | ${displayParent(p.parent).padEnd(56)} | ${String(p.count).padStart(4)} | ${p.klass.padEnd(19)} | ${p.planned > 0 ? `${p.planned} planned` : '—'}`
  );
}
lines.push('');
lines.push(
  `[EditorialBackfill] planned changes (owner-approved M1–M9 table): total = ${capped.length}${truncated ? ` (of ${planned.length} planned; ${planned.length - MAX_ROWS} over the --max-rows cap)` : ''} across ${plannedPairKeys.size} approved ${plannedPairKeys.size === 1 ? 'pair' : 'pairs'}`
);
lines.push(`[EditorialBackfill] no action needed (non-editorial classes): ${noAction} · pool-only cards without an archive row (skipped, data/ is never written): ${poolOnlyNoRow}`);
lines.push('');
if (capped.length > 0) {
  lines.push(`[EditorialBackfill] planned changes (first ${Math.min(capped.length, 40)} of ${capped.length}):`);
  for (const p of capped.slice(0, 40)) {
    lines.push(`  ${p.id} | ${(p.group ?? '(none)').padEnd(24)} | ${displayParent(p.parent)} → ${p.value}  [${p.decision}, from ${p.from}]`);
  }
  if (capped.length > 40) lines.push(`  … +${capped.length - 40} more`);
  lines.push('');
}
lines.push(
  `[EditorialBackfill] remaining editorial (unmapped — no approved M1–M9 entry): ${remainingList.length} distinct pairs, ${remainingCards} cards:`
);
for (const e of remainingList) {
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
        console.error(`[EditorialBackfill] FAILED ${p.id}: row vanished between hydrate and apply (rowCount=${res.rowCount})`);
      }
    } catch (err) {
      failed += 1;
      console.error(`[EditorialBackfill] FAILED ${p.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log(`[EditorialBackfill] applied ${applied}/${capped.length} updates (${failed} failed).`);
  await pool!.end();
  process.exit(failed > 0 ? 1 : 0);
}

if (capped.length > 0) {
  console.log('[EditorialBackfill] dry-run: re-run with --apply to write the planned updates (riffle-ops only, after review).');
}
await pool!.end();
process.exit(capped.length > 0 ? 10 : 0);
