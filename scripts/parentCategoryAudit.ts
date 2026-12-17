/**
 * parentCategory serving-set audit — e12s02 Phase A (ADR-0013, decision D12).
 *
 * Read-only measurement, promoted from docs/hermes/2026-12-16/
 * 01-serving-set-measurement.md (that report was a one-off doc; this is the
 * repo script). Rebuilds the serving set the way server/servingIndex.ts
 * buildIndex() does — pool JSON (data/contentPool.json) ∪ servable archive
 * stubs via evaluateArchiveServability — and classifies every distinct
 * (group, parent) pair with the shared scripts/parentCategoryClassify.ts
 * rules (canonical / unrefined / source-marker / prefix-fixable /
 * editorial-candidate).
 *
 * WRITES NOTHING except the optional --json dump. The mechanical-repair
 * counterpart is scripts/parentCategoryRepair.ts (npm run archive:parent-repair);
 * editorial-candidate pairs are NEVER repaired here or there (owner-approval
 * gate, D12).
 *
 * Usage:
 *   npm run archive:parent-audit                          # human-readable report
 *   npm run archive:parent-audit -- --json audit.json    # + machine-readable dump
 *
 * DB access is READ-ONLY. SQL_POOL_MAX is pinned to 2 before the db layer
 * loads (Supavisor caps clients at 15; Render blue-green overlap). Only the
 * DB host ALIAS is printed — never a connection string or credential.
 *
 * Exit codes: 0 = measurement completed, 1 = could not measure (no DB, bad
 * args). Unlike the repair script, "junk found" is NOT an error here — this
 * is measurement, not a gate.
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
import { NARRATIVE_GROUPS } from '../src/data/curationConfig.ts';
import type { RiffleCard } from '../server/types.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Same resolution as server/paths.ts, but WITHOUT its mkdir/seed side effects —
// this script must never write (the --json path is the only exception).
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.resolve(REPO_ROOT, 'data');
const POOL_FILE = path.join(DATA_DIR, 'contentPool.json');

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
const jsonIdx = argv.indexOf('--json');
if (jsonIdx !== -1 && (jsonIdx + 1 >= argv.length || argv[jsonIdx + 1].startsWith('--'))) {
  console.error('[ParentAudit] --json needs a path argument.');
  process.exit(1);
}
const JSON_OUT = jsonIdx !== -1 ? path.resolve(argv[jsonIdx + 1]) : null;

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
// Pool JSON (hot in-memory pool) — graceful archive-only degradation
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
// Serving-set rebuild — mirrors server/servingIndex.ts buildIndex():
// pool cards ∪ servable archive stubs, deduped by id / normalized title.
// ---------------------------------------------------------------------------
interface ServingMember {
  id: string;
  group: string | null;
  parent: string | null;
  from: 'pool' | 'archive';
}

const { pool } = await import('../src/db/index.ts');
if (!pool) {
  console.error('[ParentAudit] DB disabled (no SQL_HOST) — the audit needs the archive in Postgres.');
  process.exit(1);
}
const { getArchiveStore } = await import('../server/archiveStore.ts');
const { evaluateArchiveServability, archiveStubCard } = await import('../server/servingIndex.ts');
const { normalizeTopicKey } = await import('../server/textUtils.ts');

const store = getArchiveStore();
const poolRead = readPoolCards();
await store.hydrate();

const activeRows = store.getActiveTopics();
const poolIds = new Set(poolRead.cards.map((c) => c.id));
const poolKeys = new Set(poolRead.cards.map((c) => normalizeTopicKey(c.title)).filter(Boolean));

const members: ServingMember[] = poolRead.cards.map((c) => ({
  id: c.id,
  group: c.metadata?.narrativeGroup ?? null,
  // Pool cards carry no tags array; the feed reads metadata.parentCategory
  // directly (server/feedEngine.ts), so that is their effective parent.
  parent: c.metadata?.parentCategory ?? null,
  from: 'pool' as const,
}));

let rejectedNoDeck = 0;
let rejectedSafety = 0;
for (const row of activeRows) {
  const gate = evaluateArchiveServability(row);
  if (!gate.servable) {
    if (gate.reason === 'no_deck') rejectedNoDeck += 1;
    else rejectedSafety += 1;
    continue;
  }
  // The pool already holds the full card — buildIndex skips the stub.
  if (poolIds.has(row.id) || poolKeys.has(normalizeTopicKey(row.title))) continue;
  const stub = archiveStubCard(row);
  members.push({
    id: row.id,
    group: stub.metadata?.narrativeGroup ?? null,
    // archiveStubCard applies the production fallback:
    // parentCategory ?? tags[1] ?? tags[0].
    parent: stub.metadata?.parentCategory ?? null,
    from: 'archive' as const,
  });
}

// ---------------------------------------------------------------------------
// Aggregate: per (group, parent) pair + per group
// ---------------------------------------------------------------------------
interface PairAgg {
  group: string | null;
  parent: string | null;
  count: number;
  klass: ParentClass;
}
const pairMap = new Map<string, PairAgg>();
const groupTotals = new Map<string, { total: number; byClass: Record<ParentClass, number> }>();
const emptyByClass = (): Record<ParentClass, number> => ({
  canonical: 0,
  unrefined: 0,
  'source-marker': 0,
  'prefix-fixable': 0,
  'editorial-candidate': 0,
});
for (const g of NARRATIVE_GROUPS) groupTotals.set(g, { total: 0, byClass: emptyByClass() });

for (const m of members) {
  const klass = classifyParent({ group: m.group, parent: m.parent });
  const key = `${m.group ?? ''}\u0000${m.parent ?? ''}`;
  const existing = pairMap.get(key);
  if (existing) existing.count += 1;
  else pairMap.set(key, { group: m.group, parent: m.parent, count: 1, klass });
  const gKey = m.group ?? '(none)';
  let g = groupTotals.get(gKey);
  if (!g) {
    g = { total: 0, byClass: emptyByClass() };
    groupTotals.set(gKey, g);
  }
  g.total += 1;
  g.byClass[klass] += 1;
}

const pairs = [...pairMap.values()].sort(
  (a, b) => b.count - a.count || (a.group ?? '').localeCompare(b.group ?? '') || (a.parent ?? '').localeCompare(b.parent ?? '')
);
const totalsByClass = emptyByClass();
for (const p of pairs) totalsByClass[p.klass] += p.count;
const editorialPairs = pairs.filter((p) => p.klass === 'editorial-candidate');
const editorialCards = editorialPairs.reduce((sum, p) => sum + p.count, 0);

const displayParent = (p: string | null): string => (p === null || p.trim() === '' ? '(none)' : p);

// ---------------------------------------------------------------------------
// Human-readable report
// ---------------------------------------------------------------------------
const generatedAt = new Date().toISOString();
const lines: string[] = [];
lines.push('[ParentAudit] parentCategory serving-set audit — e12s02 Phase A (ADR-0013 D12)');
lines.push(
  `[ParentAudit] generated=${generatedAt} · db host alias: ${dbHostAlias()} · SQL_POOL_MAX=2 (pinned) · read-only`
);
if (poolRead.exists) {
  lines.push(
    `[ParentAudit] pool file: ${POOL_FILE} (mtime ${poolRead.mtime ?? 'unknown'}, ${poolRead.cards.length} cards)` +
      (poolRead.error ? ` · ERROR: ${poolRead.error} — archive-only mode` : '')
  );
} else {
  lines.push(`[ParentAudit] pool file: ${POOL_FILE} — ABSENT, degrading to ARCHIVE-ONLY mode`);
}
lines.push(
  `[ParentAudit] archive: ${activeRows.length} active rows → ${members.length - poolRead.cards.length} servable archive-only stubs ` +
    `(rejected: ${rejectedNoDeck} deck<5, ${rejectedSafety} safety)`
);
lines.push(
  `[ParentAudit] serving set: ${members.length} cards (${poolRead.cards.length} pool + ${members.length - poolRead.cards.length} archive-only)`
);
lines.push('');
lines.push('[ParentAudit] per-group (canonical coverage = canonical cards / group cards):');
lines.push('  group                          serving  canonical  coverage%  unrefined  source-marker  prefix-fixable  editorial');
for (const [g, stats] of groupTotals) {
  const coverage = stats.total > 0 ? ((stats.byClass.canonical / stats.total) * 100).toFixed(1) : '—';
  lines.push(
    `  ${g.padEnd(30)}${String(stats.total).padStart(7)}${String(stats.byClass.canonical).padStart(10)}${coverage.padStart(10)}` +
      `${String(stats.byClass.unrefined).padStart(11)}${String(stats.byClass['source-marker']).padStart(16)}` +
      `${String(stats.byClass['prefix-fixable']).padStart(15)}${String(stats.byClass['editorial-candidate']).padStart(10)}`
  );
}
lines.push('');
lines.push(
  `[ParentAudit] totals by class: canonical=${totalsByClass.canonical} unrefined=${totalsByClass.unrefined} ` +
    `source-marker=${totalsByClass['source-marker']} prefix-fixable=${totalsByClass['prefix-fixable']} ` +
    `editorial-candidate=${totalsByClass['editorial-candidate']}`
);
lines.push('');
lines.push('[ParentAudit] per-pair appendix (group | parent | count | class):');
for (const p of pairs) {
  lines.push(`  ${(p.group ?? '(none)').padEnd(26)} | ${displayParent(p.parent).padEnd(56)} | ${String(p.count).padStart(4)} | ${p.klass}`);
}
lines.push('');
lines.push(
  `[ParentAudit] editorial-candidates: ${editorialPairs.length} distinct pairs, ${editorialCards} cards — ` +
    'SKIP (owner-approval gate, D12; never repaired by e12s02):'
);
for (const p of editorialPairs) {
  lines.push(`  ${(p.group ?? '(none)').padEnd(26)} | ${displayParent(p.parent).padEnd(56)} | ${p.count}`);
}

const report = lines.join('\n');
console.log(report);

// ---------------------------------------------------------------------------
// Machine-readable dump (before/after comparison lives here)
// ---------------------------------------------------------------------------
if (JSON_OUT) {
  const dump = {
    generatedAt,
    dbHostAlias: dbHostAlias(),
    sqlPoolMax: 2,
    poolFile: {
      path: POOL_FILE,
      exists: poolRead.exists,
      mtime: poolRead.mtime,
      cardCount: poolRead.cards.length,
      error: poolRead.error,
    },
    archive: {
      activeRows: activeRows.length,
      servableStubs: members.length - poolRead.cards.length,
      rejectedNoDeck,
      rejectedSafety,
    },
    servingSet: {
      total: members.length,
      fromPool: poolRead.cards.length,
      archiveOnly: members.length - poolRead.cards.length,
    },
    totalsByClass,
    perGroup: [...groupTotals.entries()].map(([group, stats]) => ({
      group,
      total: stats.total,
      canonical: stats.byClass.canonical,
      coveragePct: stats.total > 0 ? Number(((stats.byClass.canonical / stats.total) * 100).toFixed(1)) : null,
      byClass: stats.byClass,
    })),
    pairs,
    editorialCandidates: editorialPairs.map((p) => ({ group: p.group, parent: p.parent, count: p.count })),
  };
  fs.writeFileSync(JSON_OUT, `${JSON.stringify(dump, null, 2)}\n`, 'utf-8');
  console.log(`[ParentAudit] wrote ${JSON_OUT}`);
}

await pool.end();
process.exit(0);