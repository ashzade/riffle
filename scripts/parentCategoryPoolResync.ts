/**
 * Pool parentCategory re-sync — kanban t_51c49f97 (code-only follow-up to e12s02).
 *
 * e12s02's normalization (b8e8271) fixed the archive-side parentCategory
 * values, but the runtime pool (data/contentPool.json) still holds pre-fix
 * cards and refreshContentPool only appends — nothing re-syncs it. This tool
 * reads the normalized `parentCategory` from archive rows and updates the
 * `metadata.parentCategory` of the matching pool cards, so serving (which
 * reads pool cards directly — server/feedEngine.ts) agrees with the archive.
 *
 * Matching mirrors server/servingIndex.ts buildIndex(): by `id` first,
 * fallback `normalizeTopicKey(title)` on both sides. ONLY the
 * `parentCategory` field is touched; every other field is preserved. Writes
 * serialize with JSON.stringify(cards, null, 2) — the server's own
 * persistence format (server/contentPool.ts).
 *
 * Default is DRY-RUN (writes nothing): per-card old→new report, totals, the
 * unmatched pool-card list, and the projected post-apply serving canonical
 * (rebuilt the way scripts/parentCategoryAudit.ts measures; the post-apply
 * audit run is the source of truth, the projection is an estimate).
 * --apply saves a timestamped backup next to the pool file BEFORE writing
 * and is idempotent — a second apply plans 0 changes. The archive DB is
 * STRICTLY READ-ONLY for this tool.
 *
 * Usage:
 *   npm run archive:parent-pool-resync                                  # dry-run
 *   DATA_DIR=/path/to/data npm run archive:parent-pool-resync -- --apply
 *
 * SQL_POOL_MAX is pinned to 2 before the db layer loads (Supavisor caps
 * clients at 15; Render blue-green overlap). Only the DB host ALIAS is
 * printed — never a connection string or credential.
 *
 * Exit codes: 0 = report/apply completed, 1 = could not proceed (bad args,
 * missing/unreadable pool file, DB disabled).
 */
import { config as loadEnv } from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { classifyParent, type ParentClass } from './parentCategoryClassify.ts';
import type { RiffleCard } from '../server/types.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------------------
// Pure core — no I/O, no DB, no env reads. tests/parentCategoryPoolResync
// .test.ts calls these directly; none of the CLI machinery below runs on
// import (the entry guard at the bottom of this file).
// ---------------------------------------------------------------------------

/**
 * The archive-row fields this tool reads. ArchiveTopicRow is a superset, so
 * store rows pass structurally without importing the store module here.
 */
export interface ResyncArchiveRow {
  id: string;
  title: string;
  parentCategory?: string | null;
}

export interface PoolResyncChange {
  id: string;
  title: string;
  /** The card's current metadata.parentCategory (null when absent). */
  from: string | null;
  /** The archive row's normalized parentCategory (null when absent). */
  to: string | null;
}

export interface PoolResyncPlan {
  /** Cards whose parentCategory differs from the matched archive row. */
  changes: PoolResyncChange[];
  /** Pool cards with no archive match (id or normalized title) — untouched. */
  unmatched: Array<{ id: string; title: string }>;
}

/**
 * Plan the re-sync: match each pool card to an archive row the way
 * server/servingIndex.ts buildIndex() does (id first, then normalized title
 * key — first row wins on duplicate keys, like buildIndex's dedupe), and
 * report every card whose parentCategory differs from the row's.
 *
 * `normalizeKey` is injected (the CLI passes normalizeTopicKey from
 * server/textUtils.ts) so this stays pure and DB-free for tests.
 */
export function planPoolResync(
  poolCards: readonly RiffleCard[],
  archiveRows: readonly ResyncArchiveRow[],
  normalizeKey: (raw: string) => string
): PoolResyncPlan {
  const byId = new Map<string, ResyncArchiveRow>();
  const byKey = new Map<string, ResyncArchiveRow>();
  for (const row of archiveRows) {
    if (!byId.has(row.id)) byId.set(row.id, row);
    const key = normalizeKey(row.title);
    if (key !== '' && !byKey.has(key)) byKey.set(key, row);
  }
  const changes: PoolResyncChange[] = [];
  const unmatched: PoolResyncPlan['unmatched'] = [];
  for (const card of poolCards) {
    const row = byId.get(card.id) ?? byKey.get(normalizeKey(card.title));
    if (row === undefined) {
      unmatched.push({ id: card.id, title: card.title });
      continue;
    }
    const from = card.metadata?.parentCategory ?? null;
    const to = row.parentCategory ?? null;
    if (from !== to) changes.push({ id: card.id, title: card.title, from, to });
  }
  return { changes, unmatched };
}

/**
 * Apply a plan to the cards: return a new array where every changed card
 * carries the archive row's parentCategory and NOTHING else differs.
 * `to === null` clears the field (the key drops out at serialize time;
 * every reader treats null and absent identically — ?? chains, truthiness,
 * classifyParent's typeof check).
 */
export function applyPlannedParents(
  cards: readonly RiffleCard[],
  changes: readonly PoolResyncChange[]
): RiffleCard[] {
  const targetById = new Map(changes.map((c) => [c.id, c.to]));
  return cards.map((card) => {
    const next = targetById.get(card.id);
    if (next === undefined) return card;
    return { ...card, metadata: { ...card.metadata, parentCategory: next ?? undefined } };
  });
}

/**
 * Write the pool file the way the server persists it (JSON.stringify(cards,
 * null, 2) — server/contentPool.ts), AFTER saving a timestamped backup next
 * to the target. Returns the backup path. The caller must have verified the
 * target exists.
 */
export function writePoolWithBackup(
  poolFile: string,
  cards: readonly RiffleCard[],
  stamp: string = `${new Date().toISOString().slice(0, 19).replace(/:/g, '')}Z`
): string {
  const backupPath = `${poolFile}.bak-${stamp}`;
  fs.copyFileSync(poolFile, backupPath);
  fs.writeFileSync(poolFile, JSON.stringify(cards, null, 2), 'utf-8');
  return backupPath;
}

// ---------------------------------------------------------------------------
// CLI entry — runs ONLY when this file is the invoked module, so tests can
// import the pure core above without any of the side effects below.
// ---------------------------------------------------------------------------

function invokedAsMain(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && fileURLToPath(import.meta.url) === path.resolve(entry);
}

async function main(): Promise<void> {
  loadEnv({ quiet: true });

  // Pin the connection budget BEFORE src/db (and anything importing it) loads —
  // src/db reads SQL_POOL_MAX at module evaluation. .env does not define it, so
  // dotenv (override: true) cannot clobber this.
  process.env.SQL_POOL_MAX = '2';

  const argv = process.argv.slice(2);
  const APPLY = argv.includes('--apply');
  const unknown = argv.filter((a) => a !== '--apply');
  if (unknown.length > 0) {
    console.error(`[ParentPoolResync] unknown argument(s): ${unknown.join(' ')} — only --apply is supported.`);
    process.exit(1);
  }

  // Same resolution as server/paths.ts, but WITHOUT its mkdir/seed side effects.
  const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.resolve(REPO_ROOT, 'data');
  const POOL_FILE = path.join(DATA_DIR, 'contentPool.json');

  // DB host alias — never echo a host, connection string, or credential.
  function dbHostAlias(): string {
    const host = process.env.SQL_HOST || '';
    if (!host) return 'unset (DB disabled)';
    const pooler = /^aws-0-([a-z0-9-]+)\.pooler\.supabase\.com$/.exec(host);
    if (pooler) return `supabase pooler (${pooler[1]})`;
    const direct = /^db\.([a-z0-9]+)\.supabase\.co$/.exec(host);
    if (direct) return `supabase direct (${direct[1].slice(0, 4)}…)`;
    return `${host.split('.')[0] || 'unknown'}…`;
  }

  // Pool JSON — this tool's ONLY write target, so unlike the audit/repair
  // scripts there is no archive-only degradation: a missing or malformed
  // pool fails loudly with zero writes rather than resyncing nothing.
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(POOL_FILE, 'utf-8'));
  } catch (err) {
    console.error(
      `[ParentPoolResync] cannot read pool file ${POOL_FILE}: ${err instanceof Error ? err.message : String(err)}`
    );
    process.exit(1);
  }
  if (!Array.isArray(parsed)) {
    console.error(`[ParentPoolResync] pool file ${POOL_FILE} is not a JSON array — refusing to run.`);
    process.exit(1);
  }
  const isCardLike = (value: unknown): value is RiffleCard =>
    Boolean(
      value &&
        typeof value === 'object' &&
        typeof (value as { id?: unknown }).id === 'string' &&
        typeof (value as { title?: unknown }).title === 'string'
    );
  const poolCards: RiffleCard[] = parsed.filter(isCardLike);
  if (poolCards.length !== parsed.length) {
    console.error(
      `[ParentPoolResync] pool file ${POOL_FILE} contains ${parsed.length - poolCards.length} entries that are not cards — refusing to run (a write would drop them).`
    );
    process.exit(1);
  }
  const stat = fs.statSync(POOL_FILE);

  const { pool } = await import('../src/db/index.ts');
  if (!pool) {
    console.error('[ParentPoolResync] DB disabled (no SQL_HOST) — the re-sync needs the archive in Postgres.');
    process.exit(1);
  }
  const { getArchiveStore } = await import('../server/archiveStore.ts');
  const { evaluateArchiveServability, archiveStubCard } = await import('../server/servingIndex.ts');
  const { normalizeTopicKey } = await import('../server/textUtils.ts');

  const store = getArchiveStore();
  await store.hydrate();
  const activeRows = store.getActiveTopics();

  const plan = planPoolResync(poolCards, activeRows, normalizeTopicKey);
  const projected = applyPlannedParents(poolCards, plan.changes);

  // Projected serving basis — mirrors scripts/parentCategoryAudit.ts:
  // pool cards ∪ servable archive-only stubs via evaluateArchiveServability,
  // deduped by id / normalized title, each member classified with the shared
  // scripts/parentCategoryClassify.ts rules. Pool cards carry the PROPOSED
  // parents; the post-apply audit run is the source of truth.
  const emptyByClass = (): Record<ParentClass, number> => ({
    canonical: 0,
    unrefined: 0,
    'source-marker': 0,
    'prefix-fixable': 0,
    'editorial-candidate': 0,
  });
  const projectServing = (cards: RiffleCard[]): { total: number; byClass: Record<ParentClass, number> } => {
    const poolIds = new Set(cards.map((c) => c.id));
    const poolKeys = new Set(cards.map((c) => normalizeTopicKey(c.title)).filter(Boolean));
    const members: Array<{ group: string | null; parent: string | null }> = cards.map((c) => ({
      group: c.metadata?.narrativeGroup ?? null,
      // Pool cards carry no tags array; the feed reads metadata.parentCategory
      // directly (server/feedEngine.ts), so that is their effective parent.
      parent: c.metadata?.parentCategory ?? null,
    }));
    for (const row of activeRows) {
      const gate = evaluateArchiveServability(row);
      if (!gate.servable) continue;
      // The pool already holds the full card — buildIndex skips the stub.
      if (poolIds.has(row.id) || poolKeys.has(normalizeTopicKey(row.title))) continue;
      const stub = archiveStubCard(row);
      members.push({
        group: stub.metadata?.narrativeGroup ?? null,
        // archiveStubCard applies the production fallback:
        // parentCategory ?? tags[1] ?? tags[0].
        parent: stub.metadata?.parentCategory ?? null,
      });
    }
    const byClass = emptyByClass();
    for (const m of members) byClass[classifyParent({ group: m.group, parent: m.parent })] += 1;
    return { total: members.length, byClass };
  };
  const fmtTotals = (p: { total: number; byClass: Record<ParentClass, number> }): string =>
    `total=${p.total} canonical=${p.byClass.canonical} unrefined=${p.byClass.unrefined} ` +
    `source-marker=${p.byClass['source-marker']} prefix-fixable=${p.byClass['prefix-fixable']} ` +
    `editorial-candidate=${p.byClass['editorial-candidate']}`;

  const displayParent = (p: string | null): string => (p === null || p.trim() === '' ? '(none)' : p);
  const generatedAt = new Date().toISOString();
  const lines: string[] = [];
  lines.push(
    `[ParentPoolResync] pool parentCategory re-sync — kanban t_51c49f97 · mode: ${
      APPLY ? 'APPLY' : 'DRY-RUN (no writes)'
    } · generated=${generatedAt}`
  );
  lines.push(
    `[ParentPoolResync] db host alias: ${dbHostAlias()} · SQL_POOL_MAX=2 (pinned) · archive strictly read-only`
  );
  lines.push(`[ParentPoolResync] pool file: ${POOL_FILE} (mtime ${stat.mtime.toISOString()}, ${poolCards.length} cards)`);
  lines.push(`[ParentPoolResync] archive: ${activeRows.length} active rows`);
  lines.push('');
  lines.push(
    `[ParentPoolResync] planned parentCategory updates (${plan.changes.length} of ${poolCards.length} pool cards), old → new:`
  );
  for (const c of plan.changes) {
    lines.push(`  ${c.id} | ${c.title} | ${displayParent(c.from)} → ${displayParent(c.to)}`);
  }
  if (plan.changes.length === 0) lines.push('  (none — every pool card already matches its archive row)');
  lines.push('');
  lines.push(
    `[ParentPoolResync] totals: cards-changed=${plan.changes.length} · unmatched=${plan.unmatched.length} · already-in-sync=${
      poolCards.length - plan.changes.length - plan.unmatched.length
    }`
  );
  lines.push(`[ParentPoolResync] unmatched pool cards (no archive match — left untouched): ${plan.unmatched.length}`);
  for (const u of plan.unmatched) lines.push(`  ${u.id} | ${u.title}`);
  lines.push('');
  lines.push(`[ParentPoolResync] projected serving set BEFORE resync (sanity baseline): ${fmtTotals(projectServing(poolCards))}`);
  lines.push(
    `[ParentPoolResync] projected serving set AFTER apply (estimate — the post-apply audit run is the source of truth): ${fmtTotals(
      projectServing(projected)
    )}`
  );

  console.log(lines.join('\n'));

  if (!APPLY) {
    if (plan.changes.length > 0) {
      console.log(
        '[ParentPoolResync] dry-run: re-run with --apply to write (a timestamped backup is saved next to the pool file first).'
      );
    }
    await pool.end();
    process.exit(0);
  }

  if (plan.changes.length === 0) {
    console.log('[ParentPoolResync] apply: 0 changes — pool already in sync; nothing written, no backup.');
    await pool.end();
    process.exit(0);
  }

  const backupPath = writePoolWithBackup(POOL_FILE, projected);
  console.log(`[ParentPoolResync] backup: ${backupPath}`);
  console.log(
    `[ParentPoolResync] wrote ${plan.changes.length} parentCategory updates to ${POOL_FILE} (JSON.stringify(cards, null, 2) — the server's persistence format).`
  );
  await pool.end();
  process.exit(0);
}

if (invokedAsMain()) {
  await main();
}