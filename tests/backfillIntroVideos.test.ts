/**
 * Intro-video backfill selection + run semantics (t_8005c6a8).
 *
 * Hermetic: the script's heavy imports (DB, store, resolver) live behind an
 * injectable deps seam, so every assertion here runs with no network, no DB
 * and no store I/O — the same contract the repo's other tests hold to.
 *
 * Pinned behaviour:
 *   - selection: video slide-0 excluded; tier1 (no media) before tier2
 *     (image-only, --include-image-only); each tier published_at ascending;
 *     --since filter; --limit cap; retired topics excluded; topics with no
 *     slide-0 card are reported (no_slide0_card), never cascaded.
 *   - run: re-check slide-0 before each cascade (idempotency); dry run never
 *     writes; budget exhaustion stops the run cleanly; API/quota/HTTP failure
 *     aborts cleanly; gate-gap reasons aggregate into the summary.
 */
process.env.DATA_DIR = '/tmp/riffle-backfill-test-data';
process.env.LOG_DIR = '/tmp/riffle-backfill-test-logs';

import { strict as assert } from 'node:assert';
import { describe, test } from 'node:test';

// Type-only import — erased at runtime, so importing the script here never
// triggers its CLI wiring.
import type {
  BackfillTopicRow,
  BackfillDeps,
  ResolvedMediaLike,
} from '../scripts/backfillIntroVideos.ts';
import type { SlideMediaWrite } from '../server/archiveStore.ts';

const {
  runBackfill,
  selectBackfillTopics,
  topRejectedGate,
  videoWriteFromResolved,
  formatBackfillSummary,
} = await import('../scripts/backfillIntroVideos.ts');

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function row(over: Partial<BackfillTopicRow> = {}): BackfillTopicRow {
  return {
    topicId: 't1',
    title: 'Topic One',
    category: 'Cat',
    extract: null,
    publishedAt: '2026-01-01T00:00:00.000Z',
    slide0Id: 1,
    mediaUrl: null,
    mediaType: null,
    retiredAt: null,
    ...over,
  };
}

function videoResolved(over: Record<string, unknown> = {}): ResolvedMediaLike {
  return {
    mediaType: 'video',
    mediaTier: 3,
    mediaSource: 'YouTube',
    attribution: 'A channel',
    caption: 'A great clip',
    youtubeVideoId: 'vid123',
    videoThumbnailUrl: 'https://i.ytimg.com/vi/vid123/hqdefault.jpg',
    ...over,
  };
}

function imageResolved(over: Record<string, unknown> = {}): ResolvedMediaLike {
  return {
    mediaType: 'image',
    mediaTier: 2,
    mediaSource: 'Wikimedia',
    mediaUrl: 'https://upload.wikimedia.org/x.jpg',
    ...over,
  };
}

interface DepsBag {
  deps: BackfillDeps;
  lines: Array<Record<string, unknown>>;
  writes: Array<{ topicId: string; write: SlideMediaWrite }>;
  sleeps: number[];
}

function depsFrom(over: {
  rows?: BackfillTopicRow[];
  resolve?: (row: BackfillTopicRow, tier: 1 | 2) => Promise<ResolvedMediaLike>;
  hasSlide0Video?: (topicId: string) => Promise<boolean>;
  attach?: (topicId: string, write: SlideMediaWrite) => Promise<boolean>;
  youtubeRemaining?: () => number;
}): DepsBag {
  const lines: Array<Record<string, unknown>> = [];
  const writes: Array<{ topicId: string; write: SlideMediaWrite }> = [];
  const sleeps: number[] = [];
  const deps: BackfillDeps = {
    listTopics: async () => over.rows ?? [],
    hasSlide0Video: over.hasSlide0Video ?? (async () => false),
    resolve: over.resolve ?? (async () => imageResolved()),
    youtubeRemaining: over.youtubeRemaining ?? (() => 100),
    attach:
      over.attach ??
      (async (topicId, write) => {
        writes.push({ topicId, write });
        return true;
      }),
    emit: (line) => {
      lines.push(line);
    },
    log: () => {},
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  };
  return { deps, lines, writes, sleeps };
}

const opts = (over: Partial<{ dryRun: boolean; includeImageOnly: boolean; limit: number; delayMs: number; since?: string }> = {}) => ({
  dryRun: false,
  includeImageOnly: false,
  limit: 25,
  delayMs: 0,
  ...over,
});

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

describe('selectBackfillTopics', () => {
  test('excludes topics whose slide-0 already has a video (yt: and mp4 forms)', () => {
    const rows = [
      row({ topicId: 'yt', mediaUrl: 'yt:abc123', mediaType: 'video' }),
      row({ topicId: 'mp4', mediaUrl: 'https://cdn/x.mp4', mediaType: 'video' }),
      row({ topicId: 'empty' }),
    ];
    const sel = selectBackfillTopics(rows, opts());
    assert.deepEqual(
      sel.candidates.map((c) => c.row.topicId),
      ['empty']
    );
    assert.deepEqual(sel.gaps, []);
  });

  test('tier1 (no media) runs before tier2 (image-only), each published ascending', () => {
    const rows = [
      row({ topicId: 'img-old', mediaUrl: 'https://cdn/old.jpg', mediaType: 'image', publishedAt: '2026-02-01T00:00:00.000Z' }),
      row({ topicId: 'newest', publishedAt: '2026-03-01T00:00:00.000Z' }),
      row({ topicId: 'oldest', publishedAt: '2026-01-01T00:00:00.000Z' }),
    ];
    const sel = selectBackfillTopics(rows, opts({ includeImageOnly: true }));
    assert.deepEqual(
      sel.candidates.map((c) => `${c.tier}:${c.row.topicId}`),
      ['1:oldest', '1:newest', '2:img-old']
    );
  });

  test('image-only topics are excluded without --include-image-only', () => {
    const rows = [
      row({ topicId: 'img', mediaUrl: 'https://cdn/x.jpg', mediaType: 'image' }),
      row({ topicId: 'empty' }),
    ];
    const sel = selectBackfillTopics(rows, opts());
    assert.deepEqual(sel.candidates.map((c) => c.row.topicId), ['empty']);
  });

  test('--since filters by published_at', () => {
    const rows = [
      row({ topicId: 'old', publishedAt: '2025-12-31T23:00:00.000Z' }),
      row({ topicId: 'new', publishedAt: '2026-01-02T00:00:00.000Z' }),
    ];
    const sel = selectBackfillTopics(rows, opts({ since: '2026-01-01' }));
    assert.deepEqual(sel.candidates.map((c) => c.row.topicId), ['new']);
  });

  test('--limit caps candidates, oldest first, tier1 before tier2', () => {
    const rows = [
      row({ topicId: 'i1', mediaUrl: 'https://cdn/1.jpg', mediaType: 'image', publishedAt: '2025-06-01T00:00:00.000Z' }),
      row({ topicId: 'n3', publishedAt: '2026-03-01T00:00:00.000Z' }),
      row({ topicId: 'n1', publishedAt: '2026-01-01T00:00:00.000Z' }),
      row({ topicId: 'n2', publishedAt: '2026-02-01T00:00:00.000Z' }),
    ];
    const sel = selectBackfillTopics(rows, opts({ limit: 3, includeImageOnly: true }));
    assert.deepEqual(
      sel.candidates.map((c) => c.row.topicId),
      ['n1', 'n2', 'n3']
    );
  });

  test('retired topics are excluded', () => {
    const rows = [
      row({ topicId: 'retired', retiredAt: '2026-05-01T00:00:00.000Z' }),
      row({ topicId: 'active' }),
    ];
    const sel = selectBackfillTopics(rows, opts());
    assert.deepEqual(sel.candidates.map((c) => c.row.topicId), ['active']);
  });

  test('topics with no slide-0 card are reported as gaps, not candidates', () => {
    const rows = [
      row({ topicId: 'nocard', slide0Id: null, mediaUrl: null, mediaType: null }),
      row({ topicId: 'ok' }),
    ];
    const sel = selectBackfillTopics(rows, opts());
    assert.deepEqual(sel.candidates.map((c) => c.row.topicId), ['ok']);
    assert.deepEqual(sel.gaps.map((r) => r.topicId), ['nocard']);
  });
});

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe('videoWriteFromResolved', () => {
  test('YouTube resolve -> yt:<id> media write', () => {
    const write = videoWriteFromResolved(videoResolved());
    assert.ok(write);
    assert.equal(write?.mediaType, 'video');
    assert.equal(write?.mediaUrl, 'yt:vid123');
    assert.equal(write?.youtubeVideoId, 'vid123');
  });

  test('non-YouTube video URL is kept as-is', () => {
    const write = videoWriteFromResolved(
      videoResolved({ youtubeVideoId: undefined, videoUrl: 'https://cdn.x/x.mp4' })
    );
    assert.equal(write?.mediaUrl, 'https://cdn.x/x.mp4');
  });

  test('image resolutions yield no write', () => {
    assert.equal(videoWriteFromResolved(imageResolved()), null);
  });
});

describe('topRejectedGate', () => {
  test('counts rejections across trace steps and returns the top gate id', () => {
    const gate = topRejectedGate({
      steps: [
        {
          source: 'youtube',
          status: 'empty',
          rejected: [
            { reason: 'min_views', id: 'min_views', count: 3 },
            { reason: 'video_too_short', id: 'video_too_short' },
          ],
        },
        { source: 'wikimedia', status: 'empty', rejected: [{ reason: 'x', id: 'min_views' }] },
      ],
    } as never);
    assert.equal(gate, 'min_views');
  });

  test('no rejections -> null', () => {
    assert.equal(topRejectedGate({ steps: [] } as never), null);
  });
});

// ---------------------------------------------------------------------------
// Run semantics
// ---------------------------------------------------------------------------

describe('runBackfill', () => {
  test('dry run cascades but never writes', async () => {
    const bag = depsFrom({
      rows: [row({ topicId: 't1' })],
      resolve: async () => videoResolved(),
    });
    const summary = await runBackfill(opts({ dryRun: true }), bag.deps);
    assert.equal(summary.dryRun, true);
    assert.equal(summary.attached, 1);
    assert.equal(bag.writes.length, 0);
    const attachedLine = bag.lines.find((l) => l.outcome === 'attached');
    assert.ok(attachedLine);
    assert.equal(attachedLine?.provider, 'youtube');
    assert.equal(attachedLine?.video_id, 'vid123');
  });

  test('re-running after an attach skips the topic (idempotent)', async () => {
    const attached = new Set<string>();
    const bag = depsFrom({
      rows: [row({ topicId: 't1' })],
      resolve: async () => videoResolved(),
      hasSlide0Video: async (topicId) => attached.has(topicId),
      attach: async (topicId, write) => {
        attached.add(topicId);
        bag.writes.push({ topicId, write });
        return true;
      },
    });
    const first = await runBackfill(opts(), bag.deps);
    assert.equal(first.attached, 1);
    const second = await runBackfill(opts(), bag.deps);
    assert.equal(second.attached, 0);
    assert.equal(second.skippedHasVideo, 1);
    assert.equal(bag.writes.length, 1);
    assert.ok(bag.lines.some((l) => l.outcome === 'skipped_has_video'));
  });

  test('cascade with no video aggregates the gap reason', async () => {
    const bag = depsFrom({
      rows: [row({ topicId: 't1' }), row({ topicId: 't2', title: 'Topic Two' })],
      resolve: async () => imageResolved(),
    });
    const summary = await runBackfill(opts(), bag.deps);
    assert.equal(summary.gapReasons['no_video_candidate'], 2);
    assert.equal(summary.attached, 0);
    assert.ok(bag.lines.every((l) => l.reason === 'no_video_candidate'));
  });

  test('gate rejections aggregate as gates_rejected:<top-gate-id>', async () => {
    const bag = depsFrom({
      rows: [row({ topicId: 't1' })],
      resolve: async () =>
        videoResolved({
          youtubeVideoId: undefined,
          trace: {
            steps: [
              {
                source: 'youtube',
                status: 'empty',
                rejected: [
                  { reason: 'min_views', id: 'min_views', count: 2 },
                  { reason: 'video_too_short', id: 'video_too_short' },
                ],
              },
            ],
          },
        }),
    });
    const summary = await runBackfill(opts(), bag.deps);
    assert.equal(summary.gapReasons['gates_rejected:min_views'], 1);
    assert.equal(bag.lines[0]?.reason, 'gates_rejected:min_views');
  });

  test('no slide-0 card is reported, never cascaded', async () => {
    let cascades = 0;
    const bag = depsFrom({
      rows: [row({ topicId: 'nocard', slide0Id: null, mediaUrl: null, mediaType: null })],
      resolve: async () => {
        cascades++;
        return videoResolved();
      },
    });
    const summary = await runBackfill(opts(), bag.deps);
    assert.equal(cascades, 0);
    assert.equal(summary.gapReasons['no_slide0_card'], 1);
    assert.equal(bag.lines[0]?.reason, 'no_slide0_card');
  });

  test('budget exhaustion stops the run cleanly and logs the stop', async () => {
    // Budget starts at zero: nothing cascades, the run stops on the first
    // topic and says so (gap line + a logged stop line).
    const bag2 = depsFrom({
      rows: [row({ topicId: 'a' }), row({ topicId: 'b' })],
      resolve: async () => videoResolved(),
      youtubeRemaining: () => 0,
    });
    const logged2: string[] = [];
    const summary2 = await runBackfill(opts(), {
      ...bag2.deps,
      log: (line) => logged2.push(line),
    });
    assert.equal(summary2.stopped, 'budget_exhausted');
    assert.equal(summary2.processed, 0);
    assert.equal(summary2.attached, 0);
    assert.equal(bag2.lines[0]?.reason, 'budget_exhausted');
    assert.ok(logged2.some((l) => l.includes('budget_exhausted')));
  });

  test('quota trace aborts the run without processing further topics', async () => {
    const bag = depsFrom({
      rows: [row({ topicId: 't1' }), row({ topicId: 't2' })],
      resolve: async () =>
        videoResolved({
          youtubeVideoId: undefined,
          trace: { steps: [{ source: 'youtube', status: 'quota' }] },
        }),
    });
    const summary = await runBackfill(opts(), bag.deps);
    assert.equal(summary.stopped, 'api_error');
    assert.equal(summary.cascadeRuns, 1);
    assert.equal(bag.lines[0]?.reason, 'api_error');
  });

  test('a thrown cascade failure aborts cleanly (no retry storm)', async () => {
    let calls = 0;
    const bag = depsFrom({
      rows: [row({ topicId: 't1' }), row({ topicId: 't2' })],
      resolve: async () => {
        calls++;
        throw new Error('network down');
      },
    });
    const summary = await runBackfill(opts(), bag.deps);
    assert.equal(summary.stopped, 'api_error');
    assert.equal(calls, 1);
    assert.equal(bag.lines[0]?.reason, 'api_error');
  });

  test('throttles between cascades with --delay-ms', async () => {
    const bag = depsFrom({
      rows: [row({ topicId: 't1' }), row({ topicId: 't2' })],
      resolve: async () => videoResolved(),
    });
    await runBackfill(opts({ delayMs: 1500 }), bag.deps);
    assert.ok(bag.sleeps.length >= 1);
    assert.ok(bag.sleeps.every((ms) => ms === 1500));
  });
});

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

describe('formatBackfillSummary', () => {
  test('reports hit rate, attached count and the gap histogram', () => {
    const summary = {
      dryRun: true,
      processed: 10,
      attached: 4,
      skippedHasVideo: 2,
      cascadeRuns: 8,
      gapReasons: { 'gates_rejected:min_views': 3, no_video_candidate: 1, no_slide0_card: 1 },
      providers: { youtube: 4 },
      budgetStart: 500,
      budgetRemaining: 480,
      budgetConsumed: 20,
      hitRatePct: 50,
    };
    const text = formatBackfillSummary(summary as never);
    assert.match(text, /50(\.0)?%|hit/i);
    assert.match(text, /gates_rejected:min_views/);
    assert.match(text, /no_slide0_card/);
    assert.match(text, /DRY RUN/i);
  });
});