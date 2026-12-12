/**
 * Intro-video backfill (t_8005c6a8).
 *
 * Repopulates a VIDEO on topic intro cards (slide-0) whose media is missing
 * or only a still, by re-running the SAME media cascade the ingest pipeline
 * uses (resolveMediaForCard -> the gated YouTube adapter and the cheap
 * sources). The historically low-quality `yt:` attachments predate the R1-R10
 * policy; this job re-derives intro videos through the current gates so they
 * cannot recur (see specs/tech-architecture/media-video-policy.md).
 *
 * Usage:
 *   npm run media:backfill -- [--dry-run] [--limit N] [--since YYYY-MM-DD]
 *                             [--include-image-only] [--delay-ms N]
 *   npm run media:backfill:dry
 *
 * Selection (pure, unit-tested in tests/backfillIntroVideos.test.ts):
 *   - retired topics: excluded.
 *   - slide-0 already a video (`yt:<id>` or media_type 'video'): excluded —
 *     re-run is a no-op on those (idempotent).
 *   - tier 1: slide-0 card with NO media. tier 2: slide-0 IMAGE-only, only
 *     with --include-image-only (an image is not a defect; a missing video
 *     upgrade is a quality play, not a gap fix).
 *   - each tier oldest-published first (drain the archive in order);
 *     --since and --limit cap the run (limit counts cascade candidates only).
 *   - topics with no slide-0 card at all: reported as `no_slide0_card` gaps,
 *     never cascaded (deck authoring owns card creation, not media).
 *
 * Quota math (search.list is the expensive call — 100 units of the default
 * 10,000/day quota, shared with live ingest):
 *   - one cascade may spend ONE search.list (100 units); the embeddable
 *     fallback search can double that per topic. videos.list is 1 unit,
 *     channels.list is 1 unit.
 *   - the default --limit 25 caps a run at ~25-50 searches (~2,500-5,000
 *     units). Before EVERY topic the ingest slot budget is checked
 *     (ytSlotRemaining('ingest')); at zero the run stops cleanly and logs
 *     {reason: 'budget_exhausted', attached_so_far, remaining}.
 *   - --delay-ms (default 1500) throttles between topics.
 *
 * Abort semantics (backfillArchive.ts precedent — no retry storms):
 *   - a cascade that throws, or whose trace shows a YouTube quota/rate-limit
 *     or fetch-failure step, aborts the run cleanly with reason `api_error`;
 *     remaining topics are left for the next run.
 *
 * Idempotency: slide-0 is re-checked from the DB immediately before every
 * cascade (the selection query is a snapshot; a concurrent pass may have
 * filled the slot), so re-running the job attaches nothing twice.
 *
 * Outputs: one JSON line per topic on logs/media_backfill.jsonl plus a
 * stdout summary — attached / skipped_has_video / gap reasons (aggregated),
 * provider breakdown, hit rate, budget consumed. Dry run cascades for real
 * but writes NOTHING (no setSlideMedia call).
 *
 * Hermetic tests import the pure functions below; every heavy module
 * (dotenv, DB, store, resolver) is loaded inside main() only.
 */
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

import type { SlideMediaWrite } from '../server/archiveStore.ts';

// ---------------------------------------------------------------------------
// Pure layer (imported by tests — no I/O, no heavy imports)
// ---------------------------------------------------------------------------

/** One archive topic joined to its slide-0 card (nulls = no slide-0 card). */
export interface BackfillTopicRow {
  topicId: string;
  title: string;
  category: string;
  extract: string | null;
  /** ISO-8601; null when the topic has no published_at. */
  publishedAt: string | null;
  slide0Id: number | null;
  mediaUrl: string | null;
  mediaType: string | null;
  /** ISO-8601 when retired (selection excludes those; SQL double-guards). */
  retiredAt: string | null;
}

export type Slide0State = 'no_card' | 'no_media' | 'image_only' | 'video';

/** Pure classification of a slide-0 slot. */
export function slide0State(row: BackfillTopicRow): Slide0State {
  if (row.slide0Id == null) return 'no_card';
  const url = (row.mediaUrl || '').trim();
  if (!url) return 'no_media';
  if (row.mediaType === 'video' || url.startsWith('yt:')) return 'video';
  return 'image_only';
}

export interface SelectedCandidate {
  row: BackfillTopicRow;
  /** 1 = no media (gap fix), 2 = image-only (quality upgrade). */
  tier: 1 | 2;
}

export interface BackfillSelection {
  candidates: SelectedCandidate[];
  /** Topics with no slide-0 card — reported, never cascaded. */
  gaps: BackfillTopicRow[];
}

export interface BackfillSelectOptions {
  includeImageOnly?: boolean;
  since?: string;
  limit: number;
}

/** Deterministic selection: tier1 then tier2, each published_at ascending. */
export function selectBackfillTopics(
  rows: BackfillTopicRow[],
  opts: BackfillSelectOptions
): BackfillSelection {
  const candidates: SelectedCandidate[] = [];
  const gaps: BackfillTopicRow[] = [];
  for (const row of rows) {
    if (row.retiredAt) continue;
    if (opts.since && (!row.publishedAt || row.publishedAt < opts.since)) continue;
    const state = slide0State(row);
    if (state === 'video') continue;
    if (state === 'no_card') {
      gaps.push(row);
      continue;
    }
    if (state === 'no_media') candidates.push({ row, tier: 1 });
    else if (state === 'image_only' && opts.includeImageOnly) candidates.push({ row, tier: 2 });
  }
  const byAge = (a: SelectedCandidate, b: SelectedCandidate) =>
    (a.row.publishedAt ?? '\uffff').localeCompare(b.row.publishedAt ?? '\uffff');
  candidates.sort((a, b) => a.tier - b.tier || byAge(a, b));
  return { candidates: candidates.slice(0, Math.max(0, opts.limit)), gaps };
}

/** Structural view of a ResolvedMedia the run needs (tests pass literals). */
export interface ResolvedMediaLike {
  mediaType: string;
  mediaUrl?: string | null;
  mediaSource?: string | null;
  mediaTier?: 1 | 2 | 3 | 4;
  attribution?: string | null;
  caption?: string | null;
  videoUrl?: string | null;
  youtubeVideoId?: string | null;
  videoThumbnailUrl?: string | null;
  youtubeStart?: number;
  trace?: { steps?: { source?: string; status?: string; rejected?: { id?: string; count?: number }[] }[] } | null;
}

/** Map a cascade result to a slide-0 video write; null when it is not video. */
export function videoWriteFromResolved(r: ResolvedMediaLike): SlideMediaWrite | null {
  if (r.mediaType !== 'video') return null;
  // YouTube identity wins: after the resolver's normalizeMediaSlots pass a
  // YouTube pick carries `yt:<id>` semantics, while a non-YouTube clip keeps
  // its direct URL (same convention as slideMediaFor / the gap engine).
  const mediaUrl = r.youtubeVideoId ? `yt:${r.youtubeVideoId}` : (r.videoUrl || '').trim();
  if (!mediaUrl) return null;
  return {
    mediaType: 'video',
    mediaUrl,
    mediaAttribution: r.attribution ?? null,
    mediaSource: r.mediaSource ?? null,
    mediaTier: r.mediaTier,
    videoThumbnailUrl: r.videoThumbnailUrl ?? undefined,
    youtubeVideoId: r.youtubeVideoId ?? undefined,
    youtubeStart: r.youtubeStart,
  };
}

/** Top rejected gate id across a trace (ties: first-seen wins), else null. */
export function topRejectedGate(trace: ResolvedMediaLike['trace']): string | null {
  const counts = new Map<string, number>();
  for (const step of trace?.steps ?? []) {
    for (const rej of step.rejected ?? []) {
      if (!rej.id) continue;
      counts.set(rej.id, (counts.get(rej.id) ?? 0) + (rej.count ?? 1));
    }
  }
  let best: string | null = null;
  let bestN = 0;
  for (const [id, n] of counts) {
    if (n > bestN) {
      best = id;
      bestN = n;
    }
  }
  return best;
}

/** A YouTube quota / rate-limit / fetch-failure step means "stop the run". */
export function traceHasQuotaFailure(trace: ResolvedMediaLike['trace']): boolean {
  return (trace?.steps ?? []).some(
    (s) =>
      s.source === 'youtube' &&
      (s.status === 'quota' || s.status === 'error' || s.status === 'timeout')
  );
}

/** Provider bucket for an attached media URL (coverage-report convention). */
export function providerForMediaUrl(mediaUrl: string): string {
  if (mediaUrl.startsWith('yt:')) return 'youtube';
  if (/upload\.wikimedia\.org|wikimedia/i.test(mediaUrl)) return 'wikimedia';
  if (/pixabay/i.test(mediaUrl)) return 'pixabay';
  return 'other';
}

// ---------------------------------------------------------------------------
// Runner (deps-injected; tests drive this with in-memory fakes)
// ---------------------------------------------------------------------------

export interface BackfillRunOptions {
  dryRun: boolean;
  includeImageOnly: boolean;
  limit: number;
  delayMs: number;
  since?: string;
}

export interface BackfillDeps {
  listTopics(): Promise<BackfillTopicRow[]>;
  /** Re-check straight from the store — the selection query is a snapshot. */
  hasSlide0Video(topicId: string): Promise<boolean>;
  resolve(row: BackfillTopicRow, tier: 1 | 2): Promise<ResolvedMediaLike>;
  youtubeRemaining(): number;
  attach(topicId: string, write: SlideMediaWrite): Promise<boolean>;
  /** One JSON line per topic (logs/media_backfill.jsonl in production). */
  emit(line: Record<string, unknown>): void;
  log(line: string): void;
  sleep(ms: number): Promise<void>;
}

export interface BackfillSummary {
  dryRun: boolean;
  stopped?: 'budget_exhausted' | 'api_error';
  /** Topics that ran a cascade. */
  processed: number;
  attached: number;
  skippedHasVideo: number;
  cascadeRuns: number;
  gapReasons: Record<string, number>;
  providers: Record<string, number>;
  budgetStart: number;
  budgetRemaining: number;
  budgetConsumed: number;
  hitRatePct: number;
}

export async function runBackfill(
  opts: BackfillRunOptions,
  deps: BackfillDeps
): Promise<BackfillSummary> {
  const selection = selectBackfillTopics(await deps.listTopics(), {
    includeImageOnly: opts.includeImageOnly,
    since: opts.since,
    limit: opts.limit,
  });
  const summary: BackfillSummary = {
    dryRun: opts.dryRun,
    processed: 0,
    attached: 0,
    skippedHasVideo: 0,
    cascadeRuns: 0,
    gapReasons: {},
    providers: {},
    budgetStart: deps.youtubeRemaining(),
    budgetRemaining: 0,
    budgetConsumed: 0,
    hitRatePct: 0,
  };
  const bumpGap = (reason: string): void => {
    summary.gapReasons[reason] = (summary.gapReasons[reason] ?? 0) + 1;
  };

  // No slide-0 card: report and move on — deck authoring owns card creation.
  for (const row of selection.gaps) {
    deps.emit({ topic_id: row.topicId, title: row.title, outcome: 'gap', reason: 'no_slide0_card' });
    bumpGap('no_slide0_card');
  }

  for (let i = 0; i < selection.candidates.length; i++) {
    const { row, tier } = selection.candidates[i];

    if (deps.youtubeRemaining() <= 0) {
      deps.emit({ topic_id: row.topicId, title: row.title, outcome: 'gap', reason: 'budget_exhausted' });
      bumpGap('budget_exhausted');
      deps.log(
        JSON.stringify({ reason: 'budget_exhausted', attached_so_far: summary.attached, remaining: 0 })
      );
      summary.stopped = 'budget_exhausted';
      break;
    }

    // Idempotency: re-check the live slot — another pass may have filled it.
    if (await deps.hasSlide0Video(row.topicId)) {
      deps.emit({ topic_id: row.topicId, title: row.title, outcome: 'skipped_has_video' });
      summary.skippedHasVideo++;
      continue;
    }

    summary.processed++;
    summary.cascadeRuns++;
    let resolved: ResolvedMediaLike;
    try {
      resolved = await deps.resolve(row, tier);
    } catch {
      // Thrown cascade failure: abort cleanly (backfillArchive precedent).
      deps.emit({ topic_id: row.topicId, title: row.title, outcome: 'gap', reason: 'api_error' });
      bumpGap('api_error');
      summary.stopped = 'api_error';
      break;
    }
    if (traceHasQuotaFailure(resolved.trace)) {
      deps.emit({ topic_id: row.topicId, title: row.title, outcome: 'gap', reason: 'api_error' });
      bumpGap('api_error');
      summary.stopped = 'api_error';
      break;
    }

    const write = videoWriteFromResolved(resolved);
    if (write) {
      const provider = resolved.youtubeVideoId
        ? 'youtube'
        : providerForMediaUrl(write.mediaUrl ?? '');
      deps.emit({
        topic_id: row.topicId,
        title: row.title,
        outcome: 'attached',
        provider,
        video_id: resolved.youtubeVideoId ?? null,
        video_title: resolved.caption ?? null,
      });
      summary.attached++;
      summary.providers[provider] = (summary.providers[provider] ?? 0) + 1;
      if (!opts.dryRun) await deps.attach(row.topicId, write);
    } else {
      const gate = topRejectedGate(resolved.trace);
      const reason = gate ? `gates_rejected:${gate}` : 'no_video_candidate';
      deps.emit({ topic_id: row.topicId, title: row.title, outcome: 'gap', reason });
      bumpGap(reason);
    }

    if (i < selection.candidates.length - 1) await deps.sleep(opts.delayMs);
  }

  summary.budgetRemaining = deps.youtubeRemaining();
  summary.budgetConsumed = Math.max(0, summary.budgetStart - summary.budgetRemaining);
  summary.hitRatePct =
    summary.cascadeRuns === 0 ? 0 : Math.round((100 * summary.attached) / summary.cascadeRuns);
  return summary;
}

/** Stdout summary: counts, hit rate, gap histogram, provider + budget lines. */
export function formatBackfillSummary(s: BackfillSummary): string {
  const lines: string[] = ['=== intro-video backfill summary ==='];
  if (s.dryRun) lines.push('DRY RUN — cascade ran, no writes performed');
  if (s.stopped) lines.push(`stopped: ${s.stopped}`);
  lines.push(
    `topics    cascaded=${s.cascadeRuns}  skippedHasVideo=${s.skippedHasVideo}  gaps=${Object.values(s.gapReasons).reduce((a, b) => a + b, 0)}`
  );
  lines.push(
    `attached  ${s.attached}  hit rate ${s.hitRatePct}% of cascaded topics`
  );
  const gaps = Object.entries(s.gapReasons)
    .map(([k, n]) => `${k}=${n}`)
    .join('  ');
  lines.push(`gaps      ${gaps || '(none)'}`);
  const providers = Object.entries(s.providers)
    .map(([k, n]) => `${k}=${n}`)
    .join('  ');
  lines.push(`providers ${providers || '(none)'}`);
  lines.push(
    `budget    consumed=${s.budgetConsumed}  remaining=${s.budgetRemaining} (ingest slot)`
  );
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// CLI wiring (heavy imports live here — tests never reach this code)
// ---------------------------------------------------------------------------

export interface CliOptions extends BackfillRunOptions {}

export function parseCliArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    dryRun: false,
    includeImageOnly: false,
    limit: 25,
    delayMs: 1500,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--include-image-only') opts.includeImageOnly = true;
    else if (a === '--limit' && argv[i + 1]) opts.limit = Math.max(0, Number(argv[++i]) || 0);
    else if (a === '--since' && argv[i + 1]) opts.since = argv[++i];
    else if (a === '--delay-ms' && argv[i + 1]) opts.delayMs = Math.max(0, Number(argv[++i]) || 0);
  }
  return opts;
}

async function main(): Promise<number> {
  const { config: loadEnv } = await import('dotenv');
  loadEnv({ quiet: true });

  const opts = parseCliArgs(process.argv.slice(2));

  const { pool } = await import('../src/db/index.ts');
  if (!pool) {
    console.error('[backfill] DB disabled (no SQL_HOST) — nothing to backfill.');
    return 1;
  }

  const { LOG_DIR } = await import('../server/paths.ts');
  const { getArchiveStore } = await import('../server/archiveStore.ts');
  const { resolveMediaForCard } = await import('../server/mediaResolver.ts');
  const { ytSlotRemaining } = await import('../server/mediaSources/youtube.ts');

  const apiKey = (process.env.YOUTUBE_API_KEY || process.env.VITE_YOUTUBE_API_KEY || '')
    .trim()
    .replace(/^['"]|['"]$/g, '');
  if (!apiKey || apiKey === 'MY_YOUTUBE_API_KEY' || apiKey.length < 10) {
    console.error('[backfill] no usable YOUTUBE_API_KEY — the cascade would attach nothing from YouTube.');
    return 1;
  }

  const store = getArchiveStore();
  await store.hydrate();

  const jsonl = path.join(LOG_DIR, 'media_backfill.jsonl');
  fs.mkdirSync(LOG_DIR, { recursive: true });

  const deps: BackfillDeps = {
    listTopics: async () => {
      const res = await pool.query(
        `SELECT t.id AS topic_id, t.title, t.category, t.extract,
                t.published_at, t.retired_at,
                c.id AS slide0_id, c.media_url, c.media_type
         FROM topics t
         LEFT JOIN topic_cards c ON c.topic_id = t.id AND c.slide_index = 0
         WHERE t.retired_at IS NULL
         ORDER BY t.published_at ASC`
      );
      return (res.rows as Record<string, unknown>[]).map((r) => ({
        topicId: String(r.topic_id),
        title: String(r.title ?? ''),
        category: String(r.category ?? ''),
        extract: (r.extract as string | null) ?? null,
        publishedAt: r.published_at ? new Date(r.published_at as string).toISOString() : null,
        slide0Id: r.slide0_id == null ? null : Number(r.slide0_id),
        mediaUrl: (r.media_url as string | null) ?? null,
        mediaType: (r.media_type as string | null) ?? null,
        retiredAt: r.retired_at ? new Date(r.retired_at as string).toISOString() : null,
      }));
    },
    hasSlide0Video: async (topicId) => {
      const res = await pool.query(
        `SELECT media_url, media_type FROM topic_cards
         WHERE topic_id = $1 AND slide_index = 0`,
        [topicId]
      );
      const row = (res.rows as Record<string, unknown>[])[0];
      if (!row) return false;
      return slide0State({
        topicId,
        title: '',
        category: '',
        extract: null,
        publishedAt: null,
        retiredAt: null,
        slide0Id: 0,
        mediaUrl: (row.media_url as string | null) ?? null,
        mediaType: (row.media_type as string | null) ?? null,
      }) === 'video';
    },
    resolve: (row, tier) =>
      resolveMediaForCard(
        row.title,
        row.category,
        false,
        // Tier 2 keeps the existing image as fallback while a video is found.
        tier === 2 && row.mediaUrl && !row.mediaUrl.startsWith('yt:')
          ? row.mediaUrl
          : undefined,
        row.extract ?? undefined,
        { mode: 'ingest' }
      ),
    youtubeRemaining: () => ytSlotRemaining('ingest'),
    attach: (topicId, write) => store.setSlideMedia(topicId, 0, write),
    emit: (line) => {
      fs.appendFileSync(jsonl, `${JSON.stringify(line)}\n`);
    },
    log: (line) => console.log(line),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };

  console.log(
    `[backfill] starting: dryRun=${opts.dryRun} limit=${opts.limit} includeImageOnly=${opts.includeImageOnly}` +
      `${opts.since ? ` since=${opts.since}` : ''} delayMs=${opts.delayMs} -> ${jsonl}`
  );
  const summary = await runBackfill(opts, deps);
  console.log(formatBackfillSummary(summary));
  // A clean stop (budget/api_error) is an expected outcome, not a failure.
  return 0;
}

const invokedDirectly =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error('[backfill] failed:', err);
      process.exit(1);
    });
}