/**
 * Intro-video coverage report (BUG-2026-12-10T16-35-00Z verify step).
 *
 *   npm run media:coverage [-- --since 2026-12-01]
 *
 * Prints the per-topic intro-video (slide-0) picture that the lexical
 * category-gate bug made invisible — what /api/media/coverage does not show:
 *
 *   - total topics vs topics with an intro video vs topics with NO video
 *   - provider share of intro videos (youtube / wikimedia / pixabay / other)
 *   - topics with intro video but no YouTube video
 *   - topics with no slide-0 card at all
 *   - --since <date>: only topics published at/after the date (DB mode)
 *
 * Data source: Postgres (topics + topic_cards slide_index=0). When the DB is
 * unreachable or disabled, falls back to DATA_DIR/contentPool.json (one hook
 * card per topic; --since is unavailable there). READ-ONLY — never mutates.
 */
import { config as loadEnv } from 'dotenv';
loadEnv({ quiet: true });

import fs from 'fs';
import path from 'path';

const { DATA_DIR } = await import('../server/paths.ts');

interface Args {
  since?: string;
}
const args: Args = {};
for (let i = 0; i < process.argv.length; i++) {
  if (process.argv[i] === '--since' && process.argv[i + 1]) args.since = process.argv[++i];
}

/** Intro-video provider buckets. `none` = no slide-0 media; `image` = still only. */
type Provider = 'youtube' | 'wikimedia' | 'pixabay' | 'other' | 'image' | 'none';

interface Row {
  provider: Provider;
  isVideo: boolean;
  /** False only when the topic has no slide-0 card at all (DB mode). */
  hasSlide0: boolean;
}

function providerOf(mediaUrl: string | null | undefined): Provider {
  if (!mediaUrl) return 'none';
  if (mediaUrl.startsWith('yt:')) return 'youtube';
  if (/upload\.wikimedia\.org|wikimedia/i.test(mediaUrl)) return 'wikimedia';
  if (/pixabay/i.test(mediaUrl)) return 'pixabay';
  return 'other';
}

function report(rows: Row[], scopeLabel: string): void {
  const total = rows.length;
  const withMedia = rows.filter((r) => r.provider !== 'none');
  const videos = rows.filter((r) => r.isVideo);
  const yt = rows.filter((r) => r.provider === 'youtube');
  const videoNoYt = videos.filter((r) => r.provider !== 'youtube');
  const noSlide0Card = rows.filter((r) => !r.hasSlide0);
  const noMedia = rows.filter((r) => r.provider === 'none');
  const pct = (n: number) => (total === 0 ? '0.0%' : `${((100 * n) / total).toFixed(1)}%`);

  console.log('=== Riffle intro-video coverage (slide-0 media) ===');
  console.log(`scope     ${scopeLabel}`);
  console.log(`topics    total=${total}`);
  console.log(`media     withMedia=${withMedia.length} (${pct(withMedia.length)})  noSlide0Media=${noMedia.length} (${pct(noMedia.length)})  noSlide0Card=${noSlide0Card.length}`);
  console.log(`videos    introVideo=${videos.length} (${pct(videos.length)})  youtube=${yt.length} (${pct(yt.length)})  video-but-no-youtube=${videoNoYt.length}`);
  const share = new Map<Provider, number>();
  for (const r of rows) share.set(r.provider, (share.get(r.provider) ?? 0) + 1);
  console.log(`providers ${[...share.entries()].map(([k, n]) => `${k}=${n}`).join('  ')}`);
}

/** Postgres mode: one row per active topic, joined to its slide-0 card. */
async function dbMode(): Promise<boolean> {
  const { pool } = await import('../src/db/index.ts');
  if (!pool) {
    console.log('[coverage] DB disabled (no SQL_HOST) — falling back to data/contentPool.json.');
    return false;
  }
  const sinceFilter = args.since ? 'AND t.published_at >= $1::timestamptz' : '';
  const params = args.since ? [args.since] : [];
  let rows: Record<string, unknown>[];
  try {
    const res = await pool.query(
      `SELECT c.id AS slide0_id, c.media_url, c.media_type
       FROM topics t
       LEFT JOIN topic_cards c ON c.topic_id = t.id AND c.slide_index = 0
       WHERE t.retired_at IS NULL ${sinceFilter}`,
      params
    );
    rows = res.rows as Record<string, unknown>[];
  } catch (err) {
    console.log(`[coverage] DB query failed (${(err as Error).message}) — falling back to data/contentPool.json.`);
    return false;
  }
  report(
    rows.map((r) => {
      const mediaUrl = (r.media_url as string | null) ?? null;
      const mediaType = (r.media_type as string | null) ?? null;
      const provider = providerOf(mediaUrl);
      const isVideo = provider === 'youtube' || mediaType === 'video';
      return { provider, isVideo, hasSlide0: r.slide0_id != null };
    }),
    `archive (Postgres)${args.since ? `, since=${args.since}` : ''}`
  );
  return true;
}

/** Fallback: the JSON content pool (hook card per topic, no timestamps). */
function jsonMode(): void {
  const file = path.resolve(DATA_DIR, 'contentPool.json');
  if (!fs.existsSync(file)) {
    console.error(`[coverage] No DB and no pool file at ${file} — nothing to report.`);
    process.exit(1);
  }
  const cards = JSON.parse(fs.readFileSync(file, 'utf-8')) as Array<Record<string, unknown>>;
  if (args.since) console.log('[coverage] notice: --since is unsupported in JSON pool mode — reporting ALL topics.');
  report(
    cards.map((c) => {
      const ytId = typeof c.youtubeVideoId === 'string' ? c.youtubeVideoId : '';
      const provider: Provider = ytId ? 'youtube' : providerOf((c.videoUrl as string | undefined) ?? (c.imageUrl as string | undefined) ?? null);
      const isVideo = provider === 'youtube' || c.mediaType === 'video';
      return { provider, isVideo, hasSlide0: true };
    }),
    'content pool (data/contentPool.json)'
  );
}

if (!(await dbMode())) jsonMode();
process.exit(0);