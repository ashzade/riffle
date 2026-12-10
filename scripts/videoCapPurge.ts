/**
 * Over-cap video purge CLI (BUG-2026-12-10T02-29-50Z, media-video-policy.md §6).
 *
 * Re-judges every stored video slide against the R1 duration cap and demotes
 * violators (over-cap OR unknown duration) to text-only via setSlideMedia.
 * Dry-run by default; `--apply` writes.
 *
 * Usage:
 *   npm run archive:video-purge                # report only
 *   npm run archive:video-purge -- --apply     # demote violators
 */
import { config as loadEnv } from 'dotenv';
loadEnv({ quiet: true });

const { pool } = await import('../src/db/index.ts');
const { videoMaxDurationS } = await import('../server/mediaScoring.ts');

if (!pool) {
  console.error('[VideoPurge] DB disabled (no SQL_HOST) — the purge needs Postgres.');
  process.exit(1);
}

const APPLY = process.argv.includes('--apply');
const capSec = videoMaxDurationS();

const { getArchiveStore } = await import('../server/archiveStore.ts');
const {
  commonsFileName,
  findOverCapViolations,
  normalizeTitle,
  resolveCommonsDurations,
} = await import('../server/videoCapPurge.ts');
type StoredVideoRow = import('../server/videoCapPurge.ts').StoredVideoRow;

const rowsRes = await pool.query(
  "SELECT id, topic_id, slide_index, media_url FROM topic_cards WHERE media_type = 'video' ORDER BY topic_id, slide_index"
);
const rows: StoredVideoRow[] = rowsRes.rows.map((r: any) => ({
  id: Number(r.id),
  topicId: String(r.topic_id),
  slideIndex: Number(r.slide_index),
  mediaUrl: String(r.media_url || ''),
}));

const commonsRows = rows.filter((r) => commonsFileName(r.mediaUrl) !== null);
const otherRows = rows.length - commonsRows.length;
console.log(
  `[VideoPurge] ${APPLY ? 'APPLYING' : 'dry-run'} — cap=${capSec}s ` +
    `stored video rows=${rows.length} commons=${commonsRows.length} other-hosts=${otherRows} (skipped)`
);

const fileNames = [...new Set(commonsRows.map((r) => commonsFileName(r.mediaUrl)!))];
console.log(`[VideoPurge] resolving ${fileNames.length} Commons durations…`);
const durations = await resolveCommonsDurations(fileNames);

const violations = findOverCapViolations(commonsRows, (name) => durations.get(normalizeTitle(name)), capSec);

const store = getArchiveStore();
await store.hydrate();

console.log(`[VideoPurge] violators: ${violations.length}`);
for (const v of violations.slice(0, 60)) {
  console.log(
    `  ${v.reason === 'over_cap' ? '✗' : '?'} ${v.topicId} slide ${v.slideIndex} ` +
      `${v.durationSec === null ? 'unknown duration' : `${Math.round(v.durationSec / 60)}min`} — ${v.mediaUrl.slice(0, 90)}`
  );
}
if (violations.length > 60) console.log(`  … +${violations.length - 60} more`);

if (APPLY) {
  let demoted = 0;
  for (const v of violations) {
    const ok = await store.setSlideMedia(v.topicId, v.slideIndex, {
      mediaType: 'none',
      mediaUrl: null,
      mediaAttribution: null,
      mediaSource: null,
    });
    if (ok) demoted += 1;
    else console.error(`[VideoPurge] FAILED to demote ${v.topicId} slide ${v.slideIndex}`);
  }
  console.log(`[VideoPurge] demoted ${demoted}/${violations.length} slides to text-only.`);
} else if (violations.length > 0) {
  console.log('[VideoPurge] re-run with --apply to demote violators.');
}
await pool.end();
process.exit(0);
