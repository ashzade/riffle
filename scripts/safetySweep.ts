/**
 * Archive safety sweep CLI (V1 vision gap F-03,
 * docs/v2/v1-gap-audit-and-plan.md F-03).
 *
 * Re-runs the hardened safety gate over EVERY active archive topic and over
 * the JSON content pool, then:
 *   • RETIRES (soft, reversible) topics that fail — living persons, atrocity
 *     content, unverifiable biographies;
 *   • STAMPS the verified signals (complete categories, `Category:Living
 *     people` membership, Wikidata P569/P570) onto the topics that pass, so
 *     the feed can gate them without a network round trip.
 *
 * Nothing stored is deleted: retirement flips `topics.retired_at`, shared
 * `/?t=<id>` links keep resolving to the retired landing, and `--apply` is
 * reversible with `UPDATE topics SET retired_at = NULL` / `archive:restore`.
 *
 * Dry-run by default. Usage:
 *   npm run archive:safety                          # report only
 *   npm run archive:safety -- --apply               # archive rows
 *   npm run archive:safety -- --apply --pool        # archive rows + JSON pool
 *   npm run archive:safety -- --apply --vitality    # + per-person Wikidata check
 *   npm run archive:safety -- --limit 200 --apply
 *   npm run archive:safety -- --titles "Anna Delvey,Bashar al-Assad"
 *   npm run archive:safety -- --apply --restore   # undo sweep false positives
 *   npm run archive:safety -- --apply --restore --restore-unmarked-since 24 \
 *       --titles "John List,Qusay Hussein"        # only THESE unmarked rows
 */
import { config as loadEnv } from 'dotenv';
loadEnv({ quiet: true });

const { pool } = await import('../src/db/index.ts');
const { sweepArchiveSafety, restoreSweepRetirements } = await import('../server/safetySweep.ts');
const { sweepPoolSafety } = await import('../server/contentPool.ts');
const { initContentPool } = await import('../server/contentPool.ts');

if (!pool) {
  console.error('[SafetySweep] DB disabled (no SQL_HOST) — the archive sweep needs Postgres.');
  process.exit(1);
}

const argv = process.argv.slice(2);
const has = (f: string) => argv.includes(f);
const num = (flag: string, fallback: number) => {
  const i = argv.indexOf(flag);
  return i >= 0 ? Math.max(0, Number(argv[i + 1]) || 0) : fallback;
};
const flagValue = (flag: string) => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};
const titles = (flagValue('--titles') || '')
  .split(',')
  .map((t) => t.trim())
  .filter(Boolean);

const APPLY = has('--apply');
const opts = {
  apply: APPLY,
  limit: num('--limit', 0),
  all: has('--all'),
  vitality: has('--vitality'),
  titles: titles.length ? titles : undefined,
};

console.log(
  `[SafetySweep] ${APPLY ? 'APPLYING' : 'dry-run'} — ` +
    `limit=${opts.limit || 'all'} vitality=${opts.vitality ? 'wikidata' : 'categories only'} all=${opts.all}`
);

const { getArchiveStore } = await import('../server/archiveStore.ts');
await getArchiveStore().hydrate();

const archive = await sweepArchiveSafety({
  ...opts,
  onProgress: (done, total) => console.log(`  … archive ${done}/${total} inspected`),
});
console.log(
  `[SafetySweep] archive: inspected=${archive.inspected} ` +
    (APPLY
      ? `retired=${archive.retired.length} stamped=${archive.stamped} `
      : `would retire=${archive.retired.length} would stamp=${archive.stamped} `) +
    `unverified=${archive.unverified}`
);
for (const r of archive.retired.slice(0, 40)) console.log(`  ✗ ${r.title}: ${r.reasons.join(', ')}`);

if (has('--pool')) {
  await initContentPool();
  const poolSweep = await sweepPoolSafety({ persist: APPLY, titles: opts.titles });
  console.log(
    `[SafetySweep] pool: inspected=${poolSweep.inspected} verified=${poolSweep.verified} dropped=${poolSweep.dropped.length}`
  );
  if (poolSweep.dropped.length > 0) {
    // A count tells an operator that something happened; names tell them what to go look at.
    const shown = poolSweep.dropped.slice(0, 12).map((t) => `"${t}"`).join(', ');
    const more = poolSweep.dropped.length - 12;
    console.log(`  stopped serving: ${shown}${more > 0 ? ` (+${more} more)` : ''}`);
  }
}

if (has('--restore')) {
  const unmarkedHours = Number(flagValue('--restore-unmarked-since') || 0);
  const restore = await restoreSweepRetirements({
    apply: APPLY,
    limit: opts.limit || 200,
    includeUnmarkedSince: unmarkedHours || undefined,
    titles: titles.length ? titles : undefined,
  });
  console.log(
    `[SafetySweep] sweep retirements: inspected=${restore.inspected} ` +
      `${APPLY ? 'restored' : 'would restore'}=${restore.restored.length}`
  );
  for (const r of restore.restored.slice(0, 40)) console.log(`  ↩ ${r.title}`);
}

if (!APPLY && (archive.retired.length > 0 || archive.stamped > 0)) {
  console.log('[SafetySweep] re-run with --apply to retire violators and stamp the rest.');
}
process.exit(0);
