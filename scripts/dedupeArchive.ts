/**
 * Standalone archive dedupe (docs/v2/phase_7).
 *
 * Retires same-title duplicates across the active archive — the same pass
 * the refresh and backfill run automatically, available for manual use:
 *
 *   npm run archive:dedupe
 *
 * Idempotent: with no duplicates it writes nothing.
 */
import { config as loadEnv } from 'dotenv';
loadEnv({ quiet: true });

const { dedupeActiveTopics } = await import('../server/archiveDedupe.ts');

const result = await dedupeActiveTopics({ by: 'phase_7_manual' });
console.log(
  `[Dedupe] done: ${result.groups} duplicate group(s), ${result.retired.length} retired.`
);
process.exit(0);
