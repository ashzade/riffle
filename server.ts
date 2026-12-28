import dotenv from 'dotenv';
import express from 'express';
import http from 'http';
import fs from 'fs';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import { isPageLoadRequest, limitMessage, LIMIT_POLICIES, resolveTrustProxy, type LimitScope } from './server/rateLimit.js';
import { DATA_DIR } from './server/paths.js';

// Load .env with override so the file's values win over any pre-existing
// shell/deploy env vars (e.g. a stale YOUTUBE_API_KEY that would otherwise
// shadow the valid key and 401 the YouTube channel).
dotenv.config({ override: true, quiet: true });
// `vite` is deliberately NOT imported here. It is a devDependency, and the production image
// installs with `npm ci --omit=dev`, so a module-scope import of it made `tsx server.ts` die with
// ERR_MODULE_NOT_FOUND before a single route was registered: the container never listened on $PORT,
// /healthz never answered, and Render reported the deploy as failed. The dev-only Vite middleware
// is loaded where it is used, below. See tests/runtimeDependencies.test.ts for the guard.
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import { initMetricsStore, getMetricRecord, getMetricsStats, getEditorialReviewQueue } from './server/metricsStore.js';
import { initUserSignalsStore } from './server/userSignals.js';
import { initAuditLog } from './server/auditLog.js';
import { initAnalyticsStore, getAnalyticsDashboardMetrics, flushAnalyticsStore } from './server/analyticsStore.js';
import { applyEnvOverrides } from './server/qualityScore.js';
import { applyFeedConfigEnvOverrides, getFeedConfig } from './src/config/feedConfig.js';
import { startTrendRefresh, getCachedTrendSnapshot } from './server/trendBooster.js';
import { startLiveEditListener, getLiveEditStatus } from './server/liveEditBooster.js';
import { startTrendAggregatorRefresh } from './server/trendAggregator.js';
import {
  initContentPool,
  refreshContentPool,
  refreshPreNarrated,
  getPoolStats,
  getCardsInPool,
  getCardById,
  getCuratedCardByTitle,
  persistCardsToArchive,
  reresolveFailedMedia,
  applyIndexedReplacementToCard,
  persistPoolNow,
  upgradeWeakMedia,
  backfillFactMedia,
  stripReportedMediaFromPool,
  meetsMinFacts,
  queueLiveTopicUpgrade,
  restoreLiveTopicUpgradeQueue,
  ensureChaptersForTopic,
  hydratePoolChapters,
  sweepPoolSafety,
} from './server/contentPool.js';
import { autoImportDeckDocuments } from './server/deckPipeline/index.js';
import { startDeckBuildLoop } from './server/deckPipeline/buildLoop.js';
import {
  checkDeckRevisions,
  loadStaleDeckQueue,
} from './server/deckPipeline/revisionWatcher.js';
import {
  noteServedCardsForMedia,
  noteServedChapters,
  runMediaGapPass,
  getMediaGapStats,
  getMediaCoverageStats,
  restoreMediaGapQueue,
  getQueuedGaps,
  applyChapterMediaEnrichment,
} from './server/mediaGaps.js';
import type { ChapterFill } from './server/mediaGaps.js';
import {
  getMediaGapIntervalMs,
  getPoolSafetySweepMs,
  isMediaChapterMediaEnabled,
  isVideosEnabled,
} from './server/mediaConfig.js';
import { resolveArchiveTopicId } from './server/chapterExtraction.js';
import {
  initArchiveStore,
  getArchiveStore,
  exportArchiveSnapshot,
  currentUtcDateStr,
} from './server/archiveStore.js';
import { refreshSourcedContent } from './server/sourcing/index.js';
import { sharePreviewMiddleware } from './server/share.js';
import { recordMediaFailure } from './server/mediaFailureLog.js';
import { getCachedMedia, setCachedMedia, startCacheEviction, MAX_IMAGE_BYTES, MAX_VIDEO_BYTES } from './server/proxyCache.js';
import { summarizeSourceOutcomes } from './server/sourceOutcomes.js';
import { recordSignal } from './server/mediaIndex.js';
import { extractMediaKeys } from './src/utils/mediaIdentity.js';
import { stripVideoToStill } from './src/utils/mediaSlots.js';
import type { MediaSignalEvent, RiffleCard } from './server/types.js';
import { logMediaReport } from './server/mediaReportLog.js';
import {
  initReportedMediaStore,
  recordReportedMedia,
  getReportedMediaKeys,
  stripReportedMediaFromCard,
} from './server/reportedMediaStore.js';
import { generateFeed, getRankedTopicCatalog, parseTopicFilter } from './server/feedEngine.js';
import {
  hydrateServingCards,
  getServableTopicIds,
  getServableGroupsWithCards,
  getServingCandidates,
  describeServingSet,
} from './server/servingIndex.js';
import { gateLiveTopics } from './server/wikiSafety.js';
import { INTERACTIVE_MEDIA_PRIORITY, resolveMediaForCard, type ResolvedMedia } from './server/mediaResolver.js';
import {
  initTelemetryQueue,
  enqueueTelemetryEvent,
  enqueueTelemetryBatch,
  getDepthConversionRate,
  flushTelemetryQueue,
} from './server/telemetryQueue.js';
import {
  mintDeviceToken,
  verifyDeviceToken,
  getOrCreateDeviceUser,
  assertAuthConfig,
} from './server/auth.js';
import { optionalDeviceAuth, requireDeviceAuth } from './server/authMiddleware.js';
import { requireAdminAuth } from './server/adminMiddleware.js';
import { assertPublicMediaUrl, fetchGuardedChain } from './server/ssrfGuard.js';
import { installGracefulShutdown } from './server/shutdown.js';
import { logger } from './server/logger.js';
import { closePool } from './src/db/index.js';
import * as Sentry from '@sentry/node';
import { db, pool } from './src/db/index.js';
import { userBookmarks, topics } from './src/db/schema.js';
import { eq, and, desc, sql } from 'drizzle-orm';
import { withRelatedTopics } from './server/relatedTopics.js';
import { createEvalRouter } from './server/evalRoutes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// GA: shutdown/error handling is installed in `startServer()` via
// `installGracefulShutdown` (see server/shutdown.ts). The handlers below are
// a development-time safety net for errors that fire before startServer()
// installs the full set.
if (process.env.NODE_ENV !== 'production') {
  process.on('unhandledRejection', (reason) => {
    console.error('[Server] Unhandled promise rejection:', reason);
  });
  process.on('uncaughtException', (err) => {
    console.error('[Server] Uncaught exception:', err);
  });
}

/**
 * Whether the DB layer is active (SQL_HOST configured). Used by /readyz.
 */
function dbEnabledForReadiness(): boolean {
  return Boolean(process.env.SQL_HOST);
}

/**
 * V1 "Dive deeper" (docs/v2/phase_4 task 4): stamp how much of the article
 * remains past the initial deck onto the card's metadata so the client can
 * render the chapter CTA. No-op (0/absent) when the topic has no chapters.
 */
function withChapterMetadata(card: RiffleCard): RiffleCard {
  try {
    const remaining = getArchiveStore().getTopicChapterCount(card.id);
    if (remaining > 0) {
      card.metadata = { ...card.metadata, chaptersRemaining: remaining };
    }
  } catch {
    // Chapter count is best-effort; never block a card on it.
  }
  return card;
}

/**
 * V1 "Dive deeper" (docs/v2/phase_4 task 4): per-chapter media cache for
 * the on-demand enrichment in the chapters route (topic-appropriate,
 * attributed — never a generic image). Null = the cascade found nothing
 * (remembered miss). The media cache persists across server restarts via
 * `data/chapterMedia.json` (shaped identically to the in-memory map), so a
 * previously-missed chapter isn't re-queried forever and a resolved one
 * survives a restart (docs/v2/phase_6 task 3: the enrichment must be
 * cached, not per-request).
 */
const CHAPTER_MEDIA_FILE = path.resolve(DATA_DIR, 'chapterMedia.json');
const CHAPTER_MEDIA_TTL_MS = Math.max(
  60_000,
  Number(process.env.CHAPTER_MEDIA_TTL_MS || 12 * 60 * 60 * 1000)
);
/** How soon a MISS is worth retrying (a miss used to be cached for ever). */
const CHAPTER_MEDIA_MISS_TTL_MS = Math.max(
  60_000,
  Number(process.env.CHAPTER_MEDIA_MISS_TTL_MS || 6 * 60 * 60 * 1000)
);

type ChapterMediaHit = { mediaUrl: string; mediaType: 'video' | 'image'; mediaAttribution: string | null };

function loadChapterMediaCache(): Map<string, { hit: ChapterMediaHit | null; at: number }> {
  const out = new Map<string, { hit: ChapterMediaHit | null; at: number }>();
  try {
    const raw = JSON.parse(fs.readFileSync(CHAPTER_MEDIA_FILE, 'utf-8')) as Record<string, unknown>;
    // v2 shape: { entries: { key: { hit, at } } }. v1 was { key: hit | null }
    // with no timestamp, i.e. a permanent negative cache - those entries are
    // loaded as expired so every previously-missed chapter becomes eligible
    // again.
    const entries = (raw as any)?.entries;
    if (entries && typeof entries === 'object') {
      for (const [k, v] of Object.entries(entries as Record<string, any>)) {
        out.set(k, { hit: (v?.hit ?? null) as ChapterMediaHit | null, at: Number(v?.at) || 0 });
      }
      return out;
    }
    for (const [k, v] of Object.entries(raw)) {
      out.set(k, { hit: (v ?? null) as ChapterMediaHit | null, at: 0 });
    }
  } catch {
    // First run / corrupt file — start empty.
  }
  return out;
}

const chapterMediaCache = loadChapterMediaCache();
let chapterMediaSaveTimer: NodeJS.Timeout | null = null;
function scheduleChapterMediaSave(): void {
  if (chapterMediaSaveTimer) return; // coalesce bursts into one write
  chapterMediaSaveTimer = setTimeout(() => {
    chapterMediaSaveTimer = null;
    const entries: Record<string, { hit: ChapterMediaHit | null; at: number }> = {};
    chapterMediaCache.forEach((v, k) => (entries[k] = v));
    fs.promises
      .writeFile(CHAPTER_MEDIA_FILE, JSON.stringify({ version: 2, entries }), 'utf-8')
      .catch((err) => console.warn('[Chapters] media cache persist failed:', (err as Error).message));
  }, 2000);
  chapterMediaSaveTimer.unref?.();
}

/** Cost of the last chapter-media fan-out, for the funnel endpoint. */
let lastChapterBatchMs = 0;




/**
 * Boot-time guard for startup dependencies.
 *
 * Everything before `server.listen()` runs while Render is still scanning for
 * an open port, so a single throwing or wedged dependency (Postgres pooler at
 * its client cap, a slow Firestore read) fails the whole deploy instead of
 * starting the app in a degraded mode. Steps wrapped here log and move on.
 */
const BOOT_STEP_TIMEOUT_MS = Math.max(1000, Number(process.env.BOOT_STEP_TIMEOUT_MS) || 45_000);

async function bootStep(label: string, fn: () => Promise<unknown>): Promise<void> {
  const started = Date.now();
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      console.error(`[Boot] ${label} timed out after ${BOOT_STEP_TIMEOUT_MS}ms — continuing.`);
      resolve();
    }, BOOT_STEP_TIMEOUT_MS);
    timer.unref?.();
    fn().then(
      () => {
        clearTimeout(timer);
        console.log(`[Boot] ${label} ready in ${Date.now() - started}ms`);
        resolve();
      },
      (err) => {
        clearTimeout(timer);
        console.error(`[Boot] ${label} failed — continuing without it:`, (err as Error)?.message || err);
        resolve();
      }
    );
  });
}

async function startServer() {
  const app = express();
  app.set('trust proxy', resolveTrustProxy());
  const portArgIdx = process.argv.indexOf('--port');
  const cliPort = portArgIdx !== -1 && process.argv[portArgIdx + 1] ? Number(process.argv[portArgIdx + 1]) : NaN;
  const PORT = Number.isFinite(cliPort) && cliPort > 0
    ? cliPort
    : (Number(process.env.PORT) === 8080 && process.env.NODE_ENV !== 'production' ? 3000 : (Number(process.env.PORT) || 3000));
  const isProduction = process.env.NODE_ENV === 'production';

  // GA: fail fast if auth is misconfigured in production.
  assertAuthConfig();

  // Initialize recommendation engine subsystems and Cloud SQL telemetry queue
  applyEnvOverrides();
  applyFeedConfigEnvOverrides();
  await bootStep('metrics store', initMetricsStore);
  await bootStep('user signals store', initUserSignalsStore);
  await bootStep('audit log', initAuditLog);
  await bootStep('analytics store', initAnalyticsStore);
  await bootStep('reported media store', initReportedMediaStore);
  await bootStep('content pool', initContentPool);
  // Permanent archive (docs/v2/phase_1): hydrate the in-memory index from
  // Postgres (auto-seeding it from the JSON snapshot when empty), or index the
  // in-memory pool when the DB layer is disabled.
  await bootStep('archive store', () => initArchiveStore(getCardsInPool()));
  // V1 (docs/v2/phase_3 task 2): assign the deterministic daily "Today's
  // Topic" at boot (stable per UTC date, persisted) — the feed engine pins
  // it at slot 0. Candidates are constrained to the current pool so the pick
  // is always servable. Fire-and-forget: a failure must not block server start.
  console.log(`[Feed] ${describeServingSet(getCardsInPool())}`);
  getArchiveStore()
    .getOrAssignDailyFeature(
      currentUtcDateStr(),
      // V1 gap F-01: Today's Topic is picked from everything the feed can
      // actually serve, not just the in-memory pool.
      getServableTopicIds(getCardsInPool())
    )
    .then((t) => {
      if (t) console.log(`[Archive] today's topic: ${t.title} (${t.id})`);
    })
    .catch((err) =>
      console.warn('[Archive] daily feature assignment failed:', err?.message)
    );
  initTelemetryQueue();


  // Scheduled 24-hour pool REFRESH (docs/v2/phase_1: no rotation/eviction —
  // the harvest only adds new topics to the permanent archive).
  const POOL_REFRESH_HOURS = Math.max(0.01, Number(process.env.POOL_REFRESH_INTERVAL_HOURS ?? 24));
  const rotationTimer = setInterval(() => {
    console.log(`[Server] Triggering scheduled ${POOL_REFRESH_HOURS}h pool refresh...`);
    refreshContentPool().catch((err) => console.error('[Pool] scheduled refresh failed:', err?.message || err));
  }, POOL_REFRESH_HOURS * 60 * 60 * 1000);
  rotationTimer.unref();

  if (getFeedConfig().flags.wikimediaTrendBoost) {
    startTrendRefresh();
  }
  if (getFeedConfig().flags.wikimediaLiveBoost) {
    startLiveEditListener();
  }
  if (getFeedConfig().flags.unifiedRanking || getFeedConfig().flags.unifiedRankingShadowMode) {
    startTrendAggregatorRefresh(() => getServingCandidates(getCardsInPool()).map((c) => c.title));
  }

  // Archive JSON snapshot (docs/v2/phase_1): export the permanent archive to
  // data/archive-snapshot.json daily so it is recoverable without Postgres.
  const ARCHIVE_SNAPSHOT_HOURS = Math.max(1, Number(process.env.ARCHIVE_SNAPSHOT_INTERVAL_HOURS ?? 24));
  const archiveSnapshotTimer = setInterval(() => {
    exportArchiveSnapshot(getCardsInPool())
      .then((file) => console.log(`[Archive] JSON snapshot exported: ${file}`))
      .catch((err) => console.error('[Archive] snapshot export failed:', err?.message || err));
  }, ARCHIVE_SNAPSHOT_HOURS * 60 * 60 * 1000);
  archiveSnapshotTimer.unref();

  // V1 vision gap F-03: the pool predates the living-person probes, so a
  // background sweep re-runs the hydrated safety gate over every card without
  // stored signals, stamps what it learns, and drops (and soft-retires) the
  // topics that fail. Fire-and-forget — it is network-bound and must never
  // delay serving the first feed.
  const poolSafetyTick = () => {
    sweepPoolSafety().catch((err) =>
      console.warn('[SafetySweep] pool sweep failed:', (err as Error)?.message || err)
    );
  };
  const safetySweepTimer = setTimeout(poolSafetyTick, 15_000);
  safetySweepTimer.unref();
  // Then on a clock (MEDIA_POOL_SAFETY_SWEEP_HOURS, default daily): a pool card
  // harvested before the living-person probes shipped gains signals only when a
  // sweep runs, and Wikipedia starts emitting `Category:Living people` for a
  // subject at any time. The sweep is a no-op once every card has signals.
  const safetySweepInterval = setInterval(poolSafetyTick, getPoolSafetySweepMs());
  safetySweepInterval.unref();

  // docs/v2/riffle-deck-app-bridge.md: a deck the pipeline published is content, and seeing it
  // in the app should not depend on someone remembering to run a CLI. So the import runs at
  // boot and on a timer. Background, like the sweep above, because a *new* document runs the
  // strict safety gate — network, and it must never delay the first feed. A document the pool
  // already holds verbatim is skipped before the gate, so a steady-state pass is one directory
  // read and a few hashes.
  //
  // On by default in development, off in production: the pipeline's output directory does not
  // ship, and an unattended publish belongs where a human is watching the logs.
  // DECK_AUTOREIMPORT=1 forces it on, =0 forces it off.
  if (
    process.env.DECK_AUTOREIMPORT === '1' ||
    (process.env.DECK_AUTOREIMPORT !== '0' && process.env.NODE_ENV !== 'production')
  ) {
    const deckImportLimit = Math.max(1, Number(process.env.DECK_AUTOREIMPORT_LIMIT ?? 10));
    let deckImportRunning = false;
    const deckImportTick = () => {
      // Overlapping passes would gate the same new deck twice, so a slow pass simply means the
      // next tick is skipped.
      if (deckImportRunning) return;
      deckImportRunning = true;
      autoImportDeckDocuments({ limit: deckImportLimit })
        .then((report) => {
          if (report.added || report.replaced) {
            console.log(`[DeckImport] ${describeServingSet(getCardsInPool())}`);
          }
        })
        .catch((err) => console.warn('[DeckImport] pass failed:', (err as Error)?.message || err))
        .finally(() => {
          deckImportRunning = false;
        });
    };
    const deckImportKick = setTimeout(deckImportTick, 8_000);
    deckImportKick.unref();
    const deckImportMinutes = Number(process.env.DECK_AUTOREIMPORT_INTERVAL_MINUTES ?? 15);
    if (deckImportMinutes > 0) {
      const deckImportTimer = setInterval(deckImportTick, Math.max(1, deckImportMinutes) * 60_000);
      deckImportTimer.unref();
    }

    // ... and the thing worth importing. `riffle loop` curates a fresh pool, builds the topics
    // stage 1 ranks highest, and publishes each one that survives stages 4-8 into the directory
    // the pass above reads. A child process, never a boot step: a pass takes minutes and spends
    // the Gemini meter, and the app serves fine whether or not it is running.
    startDeckBuildLoop();
  }

  // Wikipedia revision watcher: compares stamped pool cards' metadata.sourceRevisionId against
  // Wikipedia's latest revision ID and queues stale decks in DATA_DIR/staleDecksQueue.json.
  // Lightweight read-only MediaWiki queries (1 request per 50 titles); never triggers model calls
  // directly. On by default in dev, opt-in in production (DECK_REVISION_CHECK=1).
  if (
    process.env.DECK_REVISION_CHECK === '1' ||
    (process.env.DECK_REVISION_CHECK !== '0' && process.env.NODE_ENV !== 'production')
  ) {
    const revCheckLimit = Math.max(1, Math.min(2000, Number(process.env.DECK_REVISION_CHECK_LIMIT ?? 500) || 500));
    const revCheckHours = Math.max(1, Number(process.env.DECK_REVISION_CHECK_INTERVAL_HOURS ?? 24) || 24);
    let revCheckRunning = false;
    const revCheckTick = () => {
      if (revCheckRunning) return;
      revCheckRunning = true;
      checkDeckRevisions({ limit: revCheckLimit })
        .then((report) => {
          if (report.staleFound > 0 || report.resolved > 0 || report.errors.length > 0) {
            console.log(
              `[RevisionWatch] checked ${report.checked}: ${report.staleFound} stale ` +
                `(${report.newlyQueued} newly queued), ${report.resolved} resolved, ${report.errors.length} error(s)`
            );
          }
        })
        .catch((err) => console.warn('[RevisionWatch] pass failed:', (err as Error)?.message || err))
        .finally(() => {
          revCheckRunning = false;
        });
    };
    const revCheckKick = setTimeout(revCheckTick, 30_000);
    revCheckKick.unref();
    const revCheckTimer = setInterval(revCheckTick, revCheckHours * 60 * 60 * 1000);
    revCheckTimer.unref();
  }

  // Pre-narrated sources (docs/pre-narrated-sources-plan.md §5): APOD /
  // Wikipedia-DYK rotate on the PRD's 6h cadence, independent of the 24h
  // Wikipedia harvest.
  const PRE_NARRATED_REFRESH_HOURS = Math.max(1, Number(process.env.PRE_NARRATED_REFRESH_HOURS ?? 6));
  const preNarratedTimer = setInterval(() => {
    refreshPreNarrated().catch((err) => console.error('[Pool] scheduled pre-narrated refresh failed:', err?.message || err));
  }, PRE_NARRATED_REFRESH_HOURS * 60 * 60 * 1000);
  preNarratedTimer.unref();

  // Content Sourcing pipeline (docs/content_sourcing_prd.md §5): verbatim
  // passages from Simple Wikipedia + Cleveland Museum of Art (and, once
  // enabled, English Wikipedia). Runs on its own cadence, independent of the
  // 24h Wikipedia harvest; a failed upstream source degrades to zero new items.
  const SOURCING_REFRESH_HOURS = Math.max(1, Number(process.env.SOURCING_REFRESH_HOURS ?? 6));
  const sourcingTimer = setInterval(() => {
    refreshSourcedContent().catch((err) => console.error('[Sourcing] scheduled refresh failed:', err?.message || err));
  }, SOURCING_REFRESH_HOURS * 60 * 60 * 1000);
  sourcingTimer.unref();

  // Weak-media upgrade pass (docs/media-improvements.md Phase 1.2): re-resolve
  // tier-4 / text-dominant cards on a bounded, backoff-scheduled pass so
  // topics that had no video at ingest get another shot as sources improve.
  // Cadence is 6h, not 24h: the pass is cheap when nothing is due (the
  // backoff filter rejects a card before any network call), so a shorter clock
  // mostly costs idle candidates that just became eligible.
  const restoredUpgrades = restoreLiveTopicUpgradeQueue();
  if (restoredUpgrades > 0) console.log(`[Server] ${restoredUpgrades} live topic upgrade(s) survived the restart.`);
  const UPGRADE_INTERVAL_HOURS = Math.max(
    0.25,
    Number(process.env.MEDIA_UPGRADE_INTERVAL_HOURS ?? 6)
  );
  const upgradeTimer = setInterval(() => {
    upgradeWeakMedia().catch((err) => console.error('[Pool] scheduled weak-media upgrade failed:', err?.message || err));
  }, UPGRADE_INTERVAL_HOURS * 60 * 60 * 1000);
  upgradeTimer.unref();

  // Media-gap engine (docs/media-fetching.md): the pool passes above only see
  // the ~100 hot cards, while the feed serves pool + archive decks. This pass
  // fills the archive's empty media slots, is topped up by demand (every batch
  // that ships a media-less deck queues its slots), and runs on a 15-minute
  // clock so a gap the reader just saw is usually filled before the next visit.
  const restoredGaps = restoreMediaGapQueue();
  const mediaGapTick = () => {
    runMediaGapPass({ poolCards: getCardsInPool() }).catch((err) =>
      console.error('[MediaGaps] scheduled pass failed:', (err as Error)?.message || err)
    );
  };
  const mediaGapTimer = setInterval(mediaGapTick, getMediaGapIntervalMs());
  mediaGapTimer.unref();
  // First pass shortly after boot (the archive index must be hydrated first),
  // and only when there is something to do.
  setTimeout(() => {
    mediaGapTick();
  }, 30_000).unref();
  void restoredGaps;

  // Live gap state is exposed with the other media routes below (read-only;
  // the 15-minute clock above is the only way a pass runs).

  // Fact-media backfill (docs/mixed-media.md §3.3): pool cards harvested
  // before the consecutive-repeat dedupe rule shipped had their per-fact
  // gallery images stripped. Re-imaging them (from the article gallery) runs
  // once shortly after boot and daily thereafter — one parse request per
  // text-only-fact card, so it stays quiet once the pool is topped up.
  setTimeout(() => {
    backfillFactMedia().catch((err) => console.error('[Pool] fact-media backfill failed:', err?.message || err));
  }, 5000);
  // Dive-deeper chapters backfill (docs/v2/phase_4 task 4): ensure pool cards
  // loaded from JSON also have their post-deck Wikipedia chapters populated.
  setTimeout(() => {
    hydratePoolChapters().catch((err) => console.warn('[Chapters] boot hydration warning:', err?.message || err));
  }, 4000);
  const factBackfillTimer = setInterval(() => {
    backfillFactMedia().catch((err) => console.error('[Pool] scheduled fact-media backfill failed:', err?.message || err));
  }, UPGRADE_INTERVAL_HOURS * 60 * 60 * 1000);
  factBackfillTimer.unref();

  // Proxy disk-cache eviction (docs/media-improvements.md Phase 7): drop stale
  // cached media entries on a 6h cadence.
  startCacheEviction();

  // Weekly source/tier outcome summary (docs/media-improvements.md Phase 8.3):
  // aggregates the resolution log into per-source hit/timeout rates for a
  // human-in-the-loop review (disable / re-weight underperformers).
  const sourceOutcomesTimer = setInterval(() => {
    summarizeSourceOutcomes().catch((err) => console.error('[SourceOutcomes] weekly summary failed:', err?.message || err));
  }, 24 * 60 * 60 * 1000); // daily refresh of the 7-day window
  sourceOutcomesTimer.unref();

  // ── GA middleware: security headers, compression, rate limiting ──────────
  // Sentry error tracking (GA): initialised only when SENTRY_DSN is set.
  if (process.env.SENTRY_DSN) {
    Sentry.init({
      dsn: process.env.SENTRY_DSN,
      release: process.env.GIT_SHA || undefined,
      environment: process.env.NODE_ENV || 'development',
      tracesSampleRate: 0.1,
    });
    app.use(Sentry.expressErrorHandler());
  }

  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(compression());

  // Global rate limit — protects against basic flooding. Per-route limits below are stricter
  // for expensive/abusable endpoints.
  //
  // `skip` is the whole reason the policy is a module and not a literal: in dev, Vite serves
  // every source module and dependency chunk through this same app, and counting a page load
  // against a request budget 429s the browser for loading the page. Only `/` and `/api/*`
  // are counted.
  // Every number comes from LIMIT_POLICIES (server/rateLimit.ts), where the cost each one
  // protects against is written down next to it.
  const limiter = (scope: LimitScope) => {
    const { max, windowMs } = LIMIT_POLICIES[scope];
    return rateLimit({
      windowMs,
      max,
      standardHeaders: true,
      legacyHeaders: false,
      skip: (req) => isPageLoadRequest(req),
      message: limitMessage(scope, max, windowMs),
    });
  };

  const globalLimiter = limiter('global');
  app.use(globalLimiter);

  // One bucket per kind of cost. Sharing one bucket between a discovery pass and the feed is how
  // a reader ends up with no topics: the pass spends the feed's budget.
  const proxyLimiter = limiter('proxy');
  const feedLimiter = limiter('feed');
  const readLimiter = limiter('read');
  const mediaLimiter = limiter('media');
  const wikimediaLimiter = limiter('wikimedia');
  const eligibilityLimiter = limiter('eligibility');
  const telemetryLimiter = limiter('telemetry');
  const writeLimiter = limiter('write');
  const adminLimiter = limiter('admin');

  // GA: explicit size limits prevent unbounded body buffering (DoS).
  app.use(express.json({ limit: '1mb' }));
  app.use(express.text({ type: ['application/sparql-query', 'text/plain'], limit: '2mb' }));

  // Identifiable User-Agent required by Wikimedia API policy for all outbound requests
  const WIKIMEDIA_USER_AGENT = 'Riffle/1.0 (Educational Public Domain Archive Viewer; https://wikipedia.org; mailto:contact@riffle.local)';
  const fetchWarningTimestamps = new Map<string, number>();

  function formatFetchError(err: unknown): string {
    if (err instanceof Error) {
      const causeCode = (err as Error & { cause?: { code?: string } }).cause?.code;
      return causeCode ? `${err.message} (${causeCode})` : err.message;
    }
    return String(err);
  }

  function warnOnce(key: string, message: string, windowMs = 30000): void {
    const now = Date.now();
    const lastLoggedAt = fetchWarningTimestamps.get(key) || 0;
    if (now - lastLoggedAt < windowMs) return;
    fetchWarningTimestamps.set(key, now);
    console.warn(message);
  }

  async function fetchWithRetry(input: string, init: RequestInit = {}, retries = 1, timeoutMs = 8000): Promise<Response> {
    let lastError: unknown;

    for (let attempt = 0; attempt <= retries; attempt += 1) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const response = await fetch(input, {
          ...init,
          signal: controller.signal,
        });

        // Retry 5xx AND 429: Wikimedia's thumb/CDN edges rate-limit by IP
        // (429) during traffic spikes. Without a server-side backoff the 429
        // passes straight to the browser's <img>, which errors and the card
        // degrades to text-only even though the file is fine. A short backoff
        // usually clears the throttle within the browser's patience window.
        if ((response.status >= 500 || response.status === 429) && attempt < retries) {
          await response.body?.cancel().catch(() => {});
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
          continue;
        }

        return response;
      } catch (err) {
        lastError = err;
        if (attempt >= retries) {
          throw err;
        }
      } finally {
        clearTimeout(timeoutId);
      }
    }

    throw lastError instanceof Error ? lastError : new Error('Unknown fetch failure');
  }

  // Allow-listed Wikimedia/Wikidata hosts the curation middleware may reach
  const WIKIMEDIA_ALLOWED_HOSTS = new Set([
    'en.wikipedia.org',
    'commons.wikimedia.org',
    'www.wikidata.org',
    'query.wikidata.org',
    'api.wikimedia.org',
    'wikimedia.org',
  ]);

  // API Route: Image proxy to reliably stream public-domain images
  // (Wikimedia Commons, NASA, Met Museum, etc.)
  // bypassing iframe referrer restrictions, CORS blocks, and CDN rate limits.
  app.get('/api/proxy-image', proxyLimiter, async (req, res) => {
    const rawUrl = req.query.url as string;
    if (!rawUrl) {
      res.status(400).send('Missing url parameter');
      return;
    }

    let decodedUrl = '';
    let upstreamHost = 'unknown';

    try {
      decodedUrl = decodeURIComponent(rawUrl);

      // GA SSRF guard: host allowlist + private-IP block (see server/ssrfGuard.ts).
      const ssrf = await assertPublicMediaUrl(decodedUrl);
      if (!ssrf.ok || !ssrf.url) {
        res.status(403).send(`Blocked: ${ssrf.reason}`);
        return;
      }
      const parsedUrl = ssrf.url;
      upstreamHost = parsedUrl.hostname;

      // Phase 7: serve from the disk cache on a hit — a repeat view of
      // immutable public-domain media is instant and never re-hits the CDN.
      const cached = await getCachedMedia(decodedUrl);
      if (cached) {
        res.setHeader('Content-Type', cached.contentType);
        res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('X-Proxy-Cache', 'HIT');
        res.send(cached.buffer);
        return;
      }

      // Fetch with Wikipedia & public-domain archive friendly headers.
      // retries=3: Wikimedia throttles (429) by IP under traffic; a couple of
      // backoff retries server-side keep the browser from seeing a transient
      // throttle as a hard image failure.
      // SEC-01 (e04s02): the guard validates a URL; fetch must follow redirects through the same guard.
      // Previously this called fetchWithRetry(decodedUrl, …) with fetch's default `redirect: 'follow'`,
      // so a 302 from an allowlisted host to 169.254.169.254 was fetched unvalidated.
      const guarded = await fetchGuardedChain(decodedUrl, (url) =>
        fetchWithRetry(url, {
          headers: {
            'User-Agent': WIKIMEDIA_USER_AGENT,
            'Referer': 'https://en.wikipedia.org/',
            'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
          },
        }, 3),
      );
      if (!guarded.ok) {
        res.status(403).send(`Blocked: ${guarded.reason}`);
        return;
      }
      const upstreamRes = guarded.response;

      if (!upstreamRes.ok) {
        // Definitive upstream failures (file deleted / moved) are queued in the
        // media-failure log so the pool's re-resolution pass can swap the card
        // to a live replacement. Transient failures (429 throttle, 5xx) are
        // NOT logged — those don't mean the file is gone.
        if (upstreamRes.status === 404 || upstreamRes.status === 410) {
          recordMediaFailure(decodedUrl, 'proxy');
        }
        res.status(upstreamRes.status).send(`Failed upstream image fetch: ${upstreamRes.statusText}`);
        return;
      }

      const contentType = upstreamRes.headers.get('content-type') || 'image/jpeg';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
      res.setHeader('Access-Control-Allow-Origin', '*');

      // fetchWithRetry's timeout only covers the headers; cap the body read
      // too, since a CDN that sends headers then stalls (Wikimedia thumb
      // servers under rate-limiting) would otherwise hang the browser's
      // <img> request — and its loading placeholder — indefinitely.
      let bodyTimer: ReturnType<typeof setTimeout> | undefined;
      const arrayBuffer = await Promise.race([
        upstreamRes.arrayBuffer().finally(() => clearTimeout(bodyTimer)),
        new Promise<never>((_, reject) => {
          bodyTimer = setTimeout(() => {
            upstreamRes.body?.cancel().catch(() => {});
            reject(new Error('Upstream body read timed out'));
          }, 15000);
        }),
      ]);
      res.send(Buffer.from(arrayBuffer));
      setCachedMedia(decodedUrl, Buffer.from(arrayBuffer), contentType, MAX_IMAGE_BYTES);
    } catch (err: any) {
      warnOnce(
        `image-proxy:${upstreamHost}`,
        `Image proxy fetch warning for ${upstreamHost}: ${formatFetchError(err)}`
      );
      res.status(502).send('Error proxying image');
    }
  });

  // API Route: client-reported media failure. The media viewer fires this when
  // BOTH the proxied and the direct URL fail, or when the user taps "Report"
  // on the unavailable fallback. Records the URL as known-dead (the resolver
  // will never re-issue it) and kicks the pool's re-resolution pass so the
  // cached card gets a live replacement promptly instead of waiting for the
  // 24h rotation.
  app.post('/api/media/failure', telemetryLimiter, (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url : '';
    const cardId = typeof req.body?.cardId === 'string' ? req.body.cardId : undefined;
    recordMediaFailure(url, 'client');

    // Phase 7.5 fast path: if the asset index already holds a verified, live
    // replacement for this card's topic, apply it immediately and return it so
    // the client swaps without waiting for the full re-resolution cascade.
    let replacement: ResolvedMedia | null = null;
    if (cardId) {
      const card = getCardById(cardId);
      if (card) replacement = applyIndexedReplacementToCard(card, url);
    }
    if (replacement) {
      persistPoolNow();
      res.json({ ok: true, cardId, replacement });
      return;
    }

    // No indexed replacement — fall back to the full re-resolution pass.
    reresolveFailedMedia().catch((err) => console.error('[MediaFailure] Re-resolution error:', err));
    res.json({ ok: true, cardId: cardId || null });
  });

  // API Route: batched client media-engagement signals (docs/media-improvements.md
  // Phase 8). The media viewer batches media_view (with dwell) / media_complete /
  // media_fail / media_retry / media_report events and posts them here; they are
  // aggregated into the asset index (impressions, dwell, failures) which feeds
  // ranking, demotion, and the upgrade pass's expected-impressions ordering.
  app.post('/api/media/signal', telemetryLimiter, (req, res) => {
    const raw = Array.isArray(req.body?.events) ? req.body.events : req.body?.events ? [req.body.events] : [];
    let processed = 0;
    for (const e of raw) {
      if (!e || typeof e.assetKey !== 'string' || !e.assetKey) continue;
      const keys = extractMediaKeys(e.assetKey);
      if (keys.length === 0) continue;
      try {
        recordSignal(e as MediaSignalEvent, keys);
        processed++;
      } catch {
        /* non-essential telemetry */
      }
    }
    res.json({ ok: true, processed });
  });

  // Beta-ops status views (owner ruling, card t_b1844611, 2026-12-13): four
  // read-only admin-gated GETs stay — `/api/media/gaps`, `/api/media/coverage`,
  // `/api/telemetry/metrics`, and `/api/feed/review-queue` below. They are the
  // documented way to see internal state without database access. Their POST
  // and manual-trigger counterparts were removed as unused (timers and CLIs
  // cover the work). Revisit this decision at beta launch.
  // Audit Fix #2 ([QW2] ← [F3]): these internal/ops GETs sit behind the same
  // ADMIN_API_KEY gate the write paths use — ungated, they exposed internal
  // ops content publicly.
  app.get('/api/media/gaps', requireAdminAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    // `preview` is the queue itself, worst-gap-first — enough to answer "why is
    // this slot still empty" without reading DATA_DIR/mediaGapQueue.json.
    const preview = req.query.preview === '1';
    res.json({
      stats: getMediaGapStats(),
      ...(preview
        ? {
            queue: getQueuedGaps()
              .sort((a, b) => b.priority - a.priority || a.attempts - b.attempts)
              .slice(0, 50)
              .map((t) => ({
                key: t.key,
                kind: t.kind,
                title: t.title,
                priority: t.priority,
                attempts: t.attempts,
                lastAttemptAt: t.lastAttemptAt,
              })),
          }
        : {}),
    });
  });

  // API Route: media coverage gauge across the whole serving set (pool decks +
  // archive decks) — the number the gap engine is trying to move.
  app.get('/api/media/coverage', requireAdminAuth, async (_req, res) => {
    try {
      res.json({
        ...(await getMediaCoverageStats(getCardsInPool())),
        // Cost of the last chapter fan-out (ms), so a slow surface is visible
        // next to the numbers rather than only in the request log.
        chapterBatchMs: lastChapterBatchMs,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error)?.message || 'coverage failed' });
    }
  });

  // API Route: Global blocklist of reported media keys (synced across devices/sessions)
  // Audit Fix #2 deviation (deliberate): this GET stays public — every client
  // fetches it at boot to hydrate the global suppression store
  // (src/services/mediaSuppression.ts), and browsers cannot hold ADMIN_API_KEY.
  // Gating it would break the "reported media never reappears for anyone"
  // guarantee. The payload is key identifiers only (no internal ops content).
  app.get('/api/reported-media', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ keys: getReportedMediaKeys() });
  });

  // API Route: one-tap user media report (docs/media-reporting.md §4.2 & §7).
  // Records all keys into the permanent global reported-media store (disk + Postgres, ADR-0008),
  // immediately strips the reported asset from the live pool so no subsequent refresh
  // or other user sees it, logs to logs/reported_media.log, and triggers background
  // re-resolution for a live non-reported replacement.
  app.post('/api/report', writeLimiter, (req, res) => {
    const rawMediaId = req.body?.mediaId ?? req.body?.media_id;
    const mediaId = typeof rawMediaId === 'string' ? rawMediaId.trim() : '';
    if (!mediaId) {
      res.status(400).json({ error: 'Missing mediaId' });
      return;
    }
    const rawTopicId = req.body?.topicId ?? req.body?.topic;
    const rawSourceUrl = req.body?.sourceUrl ?? req.body?.source_url;
    const rawDeviceId = req.body?.deviceId ?? req.body?.device_id;
    const rawMediaUrl = req.body?.mediaUrl ?? req.body?.media_url;
    const rawMediaKeys = Array.isArray(req.body?.mediaKeys)
      ? req.body.mediaKeys.filter((k: unknown): k is string => typeof k === 'string' && k.trim().length > 0)
      : [];

    const topicId = typeof rawTopicId === 'string' ? rawTopicId : undefined;
    const sourceUrl = typeof rawSourceUrl === 'string' ? rawSourceUrl : undefined;
    const deviceId = typeof rawDeviceId === 'string' ? rawDeviceId : undefined;
    // Only real asset URLs (or yt:<id> canonical ids) go to the failure log —
    // the Wikipedia sourceUrl is not a media file.
    const mediaUrl =
      typeof rawMediaUrl === 'string' && /^https?:\/\//.test(rawMediaUrl)
        ? rawMediaUrl
        : undefined;

    logMediaReport({ mediaId, mediaUrl, topicId, sourceUrl, deviceId });
    const recordedKeys = recordReportedMedia({
      mediaId,
      mediaUrl,
      mediaKeys: rawMediaKeys,
      topicId,
      sourceUrl,
      deviceId,
    });
    for (const key of recordedKeys) {
      if (key.startsWith('http') || key.startsWith('yt:')) {
        recordMediaFailure(key, 'client');
      }
    }
    const { targets } = stripReportedMediaFromPool();
    reresolveFailedMedia(targets).catch((err) =>
      console.error('[MediaReport] Re-resolution error:', err)
    );
    res.json({ ok: true, keys: recordedKeys });
  });

  // API Route: Video streaming proxy supporting HTTP Range requests (HTTP 206 Partial Content)
  // for Wikimedia Commons & NASA video files without CORS or Range header blocks
  app.get('/api/proxy-video', proxyLimiter, async (req, res) => {
    if (!isVideosEnabled()) {
      res.status(410).send('Videos are currently disabled');
      return;
    }
    const rawUrl = req.query.url as string;
    if (!rawUrl) {
      res.status(400).send('Missing url parameter');
      return;
    }

    try {
      const decodedUrl = decodeURIComponent(rawUrl);

      // GA SSRF guard: host allowlist + private-IP block (see server/ssrfGuard.ts).
      const ssrf = await assertPublicMediaUrl(decodedUrl);
      if (!ssrf.ok || !ssrf.url) {
        res.status(403).send(`Blocked: ${ssrf.reason}`);
        return;
      }
      const headers: Record<string, string> = {
        'User-Agent': WIKIMEDIA_USER_AGENT,
        'Accept': 'video/webm,video/ogg,video/mp4,video/*,*/*;q=0.8',
      };

      // Forward client Range header if present (required for scrubbing and video buffers)
      const clientRange = req.headers.range;

      // Phase 7: if the full file is already cached and the client asked for a
      // range, serve that slice from disk instead of re-hitting the CDN.
      if (clientRange) {
        const cached = await getCachedMedia(decodedUrl);
        if (cached) {
          const total = cached.buffer.length;
          const m = /bytes=(\d*)-(\d*)/.exec(clientRange);
          let start = m?.[1] ? parseInt(m[1], 10) : 0;
          let end = m?.[2] ? parseInt(m[2], 10) : total - 1;
          if (isNaN(start)) start = 0;
          if (isNaN(end) || end >= total) end = total - 1;
          if (start > end || start >= total) {
            res.status(416).setHeader('Content-Range', `bytes */${total}`);
            res.end();
            return;
          }
          const slice = cached.buffer.subarray(start, end + 1);
          res.status(206);
          res.setHeader('Content-Type', cached.contentType);
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges');
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
          res.setHeader('Content-Length', String(slice.length));
          res.setHeader('X-Proxy-Cache', 'HIT');
          res.send(slice);
          return;
        }
      }
      if (clientRange) {
        headers['Range'] = clientRange;
      }

      // SEC-01: same per-hop policy as /api/proxy-image (server.ts:652 before this change).
      const guardedVideo = await fetchGuardedChain(decodedUrl, (url) => fetch(url, { headers }));
      if (!guardedVideo.ok) {
        res.status(403).send(`Blocked: ${guardedVideo.reason}`);
        return;
      }
      const upstreamRes = guardedVideo.response;

      res.status(upstreamRes.status);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Range');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges');
      res.setHeader('Accept-Ranges', 'bytes');

      const contentType = upstreamRes.headers.get('content-type') || 'video/mp4';
      res.setHeader('Content-Type', contentType);

      const contentRange = upstreamRes.headers.get('content-range');
      if (contentRange) {
        res.setHeader('Content-Range', contentRange);
      }

      const contentLength = upstreamRes.headers.get('content-length');
      if (contentLength) {
        res.setHeader('Content-Length', contentLength);
      }

      if (!upstreamRes.body) {
        res.end();
        return;
      }

      const reader = upstreamRes.body.getReader();
      let isAborted = false;

      // Phase 7: cache the full body for no-Range fetches (bounded in memory).
      let cachingFull = !clientRange;
      const chunks: Buffer[] = [];
      let accSize = 0;

      req.on('close', () => {
        isAborted = true;
        reader.cancel().catch(() => {});
      });

      while (!isAborted) {
        const { done, value } = await reader.read();
        if (done) break;
        if (cachingFull) {
          accSize += value.byteLength;
          if (accSize <= MAX_VIDEO_BYTES) chunks.push(Buffer.from(value));
          else cachingFull = false; // over budget — stop caching, keep streaming
        }
        const canWrite = res.write(value);
        if (!canWrite && !isAborted) {
          await new Promise((resolve) => res.once('drain', resolve));
        }
      }
      res.end();
      if (cachingFull && upstreamRes.status === 200) {
        setCachedMedia(decodedUrl, Buffer.concat(chunks), contentType, MAX_VIDEO_BYTES);
      }
    } catch (err: any) {
      console.error('Video proxy fetch error:', err?.message || err);
      if (!res.headersSent) {
        res.status(502).send('Error proxying video stream');
      }
    }
  });


  // API Route: Stateless Wikimedia/Wikidata middleware.
  // Forwards a JSON/SPARQL query to an allow-listed Wikimedia endpoint with the
  // policy-required User-Agent, so the browser never speaks to Wikipedia directly.
  // Usage:
  //   GET  /api/wikimedia?url=<encoded endpoint url>   (Action API + REST)
  //   POST /api/wikimedia?url=<encoded sparql endpoint>  body: raw SPARQL query
  app.all('/api/wikimedia', wikimediaLimiter, async (req, res) => {
    const rawUrl = req.query.url as string;
    if (!rawUrl) {
      res.status(400).send('Missing url parameter');
      return;
    }

    let target: URL;
    try {
      target = new URL(decodeURIComponent(rawUrl));
    } catch {
      res.status(400).send('Invalid url parameter');
      return;
    }

    if (target.protocol !== 'https:' && target.protocol !== 'http:') {
      res.status(400).send('Invalid protocol');
      return;
    }

    if (!WIKIMEDIA_ALLOWED_HOSTS.has(target.hostname)) {
      res.status(403).send('Host not allow-listed for Wikimedia middleware');
      return;
    }

    // Wikidata SPARQL requires the query in the POST body and accepts only
    // application/sparql-query body content; everything else is a GET with the
    // query params already present in the target URL.
    const isSparql = target.hostname === 'query.wikidata.org';
    const headers: Record<string, string> = {
      'User-Agent': WIKIMEDIA_USER_AGENT,
      'Accept': isSparql ? 'application/sparql-results+json' : 'application/json',
    };

    let options: RequestInit = { method: 'GET', headers };
    if (isSparql && typeof req.body === 'string' && req.body.length > 0) {
      headers['Content-Type'] = 'application/sparql-query';
      options = { method: 'POST', headers, body: req.body };
    }

    try {
      // SEC-03: this route has its own allowlist (WIKIMEDIA_ALLOWED_HOSTS) but never resolved the
      // hostname, so a record pointing at a private address passed. Reuse this route's allowlist as the
      // per-hop validator so the fix cannot narrow the working set of Wikimedia thumb URLs.
      const guardedWikimedia = await fetchGuardedChain(
        target.toString(),
        (url) => fetchWithRetry(url, options),
        3,
        async (url) => {
          try {
            const u = new URL(url);
            if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, reason: 'Invalid protocol' };
            if (!WIKIMEDIA_ALLOWED_HOSTS.has(u.hostname)) return { ok: false, reason: `Host not allow-listed: ${u.hostname}` };
            return await assertPublicMediaUrl(url);
          } catch {
            return { ok: false, reason: 'Invalid URL' };
          }
        },
      );
      if (!guardedWikimedia.ok) {
        res.status(403).send(`Blocked: ${guardedWikimedia.reason}`);
        return;
      }
      const upstreamRes = guardedWikimedia.response;
      const text = await upstreamRes.text();

      res.status(upstreamRes.status);
      res.setHeader('Access-Control-Allow-Origin', '*');
      // Echo upstream content type so clients can parse (JSON or SPARQL JSON)
      const contentType = upstreamRes.headers.get('content-type') || 'application/json';
      res.setHeader('Content-Type', contentType);
      res.send(text);
    } catch (err: any) {
      warnOnce(
        `wikimedia:${target.hostname}`,
        `Wikimedia middleware fetch warning for ${target.hostname}: ${formatFetchError(err)}`
      );
      res.status(502).send('Error proxying Wikimedia request');
    }
  });

  // API Route: Recommendation / Dynamic Feed Generator (docs/feed.md)
  // Accepts: { curationType?: 'automatic' | 'user_theme', seenIds?: string[], limit?: number }
  // Returns: RiffleCard[] with assigned slotIndexes and narrative category balancing
  app.post('/api/feed', feedLimiter, async (req, res) => {
    try {
      const feedResult = generateFeed({
        curationType: req.body?.curationType || 'automatic',
        seenIds: Array.isArray(req.body?.seenIds) ? req.body.seenIds : [],
        seenTitles: Array.isArray(req.body?.seenTitles) ? req.body.seenTitles : [],
        skippedIds: Array.isArray(req.body?.skippedIds) ? req.body.skippedIds : [],
        skippedTitles: Array.isArray(req.body?.skippedTitles) ? req.body.skippedTitles : [],
        lastVisitAt: typeof req.body?.lastVisitAt === 'number' ? req.body.lastVisitAt : undefined,
        batchSeed:
          typeof req.body?.batchSeed === 'string' || typeof req.body?.batchSeed === 'number'
            ? req.body.batchSeed
            : undefined,
        limit: Number(req.body?.limit) || 10,
        deviceId: typeof req.body?.deviceId === 'string' ? req.body.deviceId : undefined,
        sharedTopicId:
          typeof req.body?.sharedTopicId === 'string' ? req.body.sharedTopicId : undefined,
        // ADR-0013 (plan §5.2): the reader's topic selection — strict canonical
        // matching, applied before scoring; absent or `groups: []` = unfiltered.
        topicFilter: parseTopicFilter(req.body?.topicFilter),
        tailCategories: Array.isArray(req.body?.tailCategories)
          ? req.body.tailCategories.filter((c: unknown): c is string => typeof c === 'string').slice(-5)
          : [],
      });

      // V1 vision gap F-01: the batch may contain permanent-archive topics the
      // pool does not hold. Their stored decks are loaded here — lazily, in
      // one batched query for the returned slots only — so the feed serves the
      // whole archive without shipping it per request. A stub whose deck cannot
      // be rebuilt faithfully is dropped rather than degraded.
      feedResult.cards = await hydrateServingCards(feedResult.cards || []);
      feedResult.stats.returnedCount = feedResult.cards.length;

      // Demand-driven media (docs/media-fetching.md): this batch is what a
      // reader is looking at right now, so any empty media slot in it is the
      // most valuable media we can go and fetch. Queued, never awaited.
      try {
        noteServedCardsForMedia(feedResult.cards);
      } catch {
        /* queueing is best-effort; never affects the response */
      }

      // V1 "Dive deeper" (docs/v2/phase_4 task 4): expose how much of the
      // article remains past the initial deck so the client can render the
      // chapter CTA. (Absent = the initial deck covers the article.)
      // V1 Related Topics rabbit hole (docs/v2/phase_5 task 1): stamp 3–5
      // resolved, valid, non-retired related topics for the end-of-deck list.
      const videosEnabled = isVideosEnabled();
      feedResult.cards = feedResult.cards.map((card) => {
        const enriched = withRelatedTopics(withChapterMetadata(card));
        if (videosEnabled) return enriched;
        return {
          ...stripVideoToStill(enriched),
          facts: (enriched.facts || []).map((fact) => stripVideoToStill(fact)),
        };
      });

      res.setHeader('Content-Type', 'application/json');
      res.json(feedResult);
    } catch (err: any) {
      console.error('Feed generation error:', err);
      res.status(500).json({ error: 'Failed to generate recommendation feed', message: err?.message });
    }
  });

  // API Route (V1 "Dive deeper", docs/v2/phase_4 task 4): the next batch of
  // chapters for a topic — the ordered post-deck sections of the source
  // article (docs/v2/phase_2 task 2 ingestion), paginated by chapterIndex.
  // The first media-less chapter in a batch is enriched on demand via the
  // standard media cascade (topic-appropriate, attributed) and cached so a
  // re-fetch of the same batch never re-hits the stock API.
  app.get('/api/topics/:id/chapters', readLimiter, async (req, res) => {
    const rawTopicId = String(req.params?.id || '');
    if (!rawTopicId) {
      res.status(400).json({ error: 'Missing topic id' });
      return;
    }
    const afterIndex = Number(req.query?.afterIndex ?? -1);
    const limit = Math.min(Math.max(Number(req.query?.limit ?? 10) || 10, 1), 40);
    try {
      const archive = getArchiveStore();
      const topicId = resolveArchiveTopicId(
        rawTopicId,
        (id) => Boolean(archive.getTopic(id) || archive.getTopicChapterCount(id) > 0)
      );

      if (afterIndex < 0 && archive.getTopicChapterCount(topicId) === 0) {
        await ensureChaptersForTopic(topicId);
      }

      const videosEnabled = isVideosEnabled();
      const chapters = archive.getTopicChapters(topicId, afterIndex, limit).map((ch) => {
        const hideVideo = !videosEnabled && ch.mediaType === 'video';
        return {
          chapterIndex: ch.chapterIndex,
          sectionTitle: ch.sectionTitle,
          passages: ch.passages,
          mediaUrl: hideVideo ? null : ch.mediaUrl,
          mediaType: (hideVideo ? null : ch.mediaType) as 'video' | 'image' | 'text_dominant' | null,
          mediaAttribution: hideVideo ? null : ch.mediaAttribution,
        };
      });
      const lastIndex = chapters.length > 0 ? chapters[chapters.length - 1].chapterIndex : afterIndex;
      const hasMore = archive.getTopicChapterCount(topicId, lastIndex) > 0;

      // Enrich the media-less chapters of this batch (docs/media-gap-engine.md).
      // One ranked candidate search for the whole batch — the old shape ran a
      // full cascade per chapter inside the response, and nothing was persisted,
      // so `topic_chapters` held zero media rows. Hits go back to the store; a
      // miss is remembered only for a short window, so a chapter is retried
      // rather than lost.
      const mediaT0 = Date.now();
      const enrichChapters = isMediaChapterMediaEnabled();
      const missing = enrichChapters ? chapters.filter((ch) => !ch.mediaUrl) : [];
      const freshHoles = missing.filter((ch) => {
        const entry = chapterMediaCache.get(`${topicId}:${ch.chapterIndex}`);
        if (!entry) return true;
        const ttl = entry.hit ? CHAPTER_MEDIA_TTL_MS : CHAPTER_MEDIA_MISS_TTL_MS;
        return Date.now() - entry.at >= ttl;
      });
      if (freshHoles.length > 0) {
        const row = archive.getTopic(topicId);
        const topicTitle = row?.topic.title || getCardById(topicId)?.title || '';
        const fills = await applyChapterMediaEnrichment(
          topicTitle,
          row?.topic.category || '',
          freshHoles.map((ch) => ({
            chapterIndex: ch.chapterIndex,
            sectionTitle: ch.sectionTitle,
            passages: ch.passages,
          })),
          { sensitiveSubject: Boolean(row?.topic.contentNote) }
        ).catch(() => new Map<number, ChapterFill>());
        for (const ch of freshHoles) {
          const hit = fills.get(ch.chapterIndex) || null;
          chapterMediaCache.set(`${topicId}:${ch.chapterIndex}`, { hit, at: Date.now() });
          if (!hit) continue;
          ch.mediaUrl = hit.mediaUrl;
          ch.mediaType = hit.mediaType;
          ch.mediaAttribution = hit.mediaAttribution;
          await archive
            .setChapterMedia(topicId, ch.chapterIndex, {
              mediaType: hit.mediaType,
              mediaUrl: hit.mediaUrl,
              mediaAttribution: hit.mediaAttribution,
            })
            .catch(() => {});
        }
        scheduleChapterMediaSave();
      }
      const chapterMediaMs = Date.now() - mediaT0;
      lastChapterBatchMs = Math.max(lastChapterBatchMs, chapterMediaMs);

      // Demand signal (docs/media-fetching.md): the reader is *here*, in the
      // chapters, so queue whatever is still missing. Background fill only.
      try {
        if (enrichChapters) noteServedChapters(
          topicId,
          chapters.filter((ch) => !ch.mediaUrl).map((ch) => ({
            chapterIndex: ch.chapterIndex,
            sectionTitle: ch.sectionTitle,
            passages: ch.passages,
          }))
        );
      } catch {
        /* best effort */
      }

      res.setHeader('Content-Type', 'application/json');
      res.json({ chapters, hasMore });
    } catch (err: any) {
      console.error('Chapters query error:', err);
      res.status(500).json({ error: 'Failed to load chapters', message: err?.message });
    }
  });

  // API Route: Resolve display media (Creative-Commons video / public-domain
  // image) for an arbitrary topic. Used by the client-side discovery fallback
  // (infinite scroll) so live Wikipedia topics get the same media resolution
  // as pool cards, without exposing the YouTube API key to the browser.
  // Accepts: { title, category?, fallbackImageUrl? }
  app.post('/api/media/resolve', mediaLimiter, async (req, res) => {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    if (!title) {
      res.status(400).json({ error: 'Missing title' });
      return;
    }
    const category = typeof req.body?.category === 'string' ? req.body.category : '';
    const fallbackImageUrl =
      typeof req.body?.fallbackImageUrl === 'string' ? req.body.fallbackImageUrl : undefined;
    const context = typeof req.body?.context === 'string' ? req.body.context : undefined;
    const excludeKeys = Array.isArray(req.body?.excludeKeys)
      ? req.body.excludeKeys
          .filter((k: unknown): k is string => typeof k === 'string' && k.trim().length > 0)
          .slice(0, 20)
      : undefined;

    try {
      const media = await resolveMediaForCard(title, category, false, fallbackImageUrl, context, {
        mode: 'interactive',
        youtubePriority: INTERACTIVE_MEDIA_PRIORITY,
        ...(excludeKeys?.length ? { excludeKeys } : {}),
      });
      res.setHeader('Content-Type', 'application/json');
      res.json(media);
    } catch (err: any) {
      console.error('Media resolve error:', err?.message || err);
      res.status(500).json({ error: 'Failed to resolve media' });
    }
  });

  // API Route: Anonymous Device Auto-Authentication Handshake (PRD § 2 & § 3.1)
  app.post('/api/auth/device-handshake', writeLimiter, async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;
      const tokenCandidate = req.body?.deviceToken || bearerToken;

      let deviceId: string | null = null;
      if (tokenCandidate) {
        const decoded = verifyDeviceToken(tokenCandidate);
        if (decoded?.deviceId) {
          deviceId = decoded.deviceId;
        }
      }

      if (!deviceId && req.body?.deviceId && typeof req.body.deviceId === 'string') {
        deviceId = req.body.deviceId.trim();
      }

      if (!deviceId) {
        deviceId = `dev_${crypto.randomUUID()}`;
      }

      const user = await getOrCreateDeviceUser(deviceId);
      const token = mintDeviceToken(deviceId);

      res.json({
        success: true,
        token,
        deviceId,
        user,
      });
    } catch (err: any) {
      console.error('Device handshake error:', err);
      res.status(500).json({ error: 'Failed to complete device handshake' });
    }
  });

  // API Route: High-Throughput Ingestion Queue Event (PRD § 3.1 - 60s batched to Cloud SQL)
  app.post('/api/telemetry/event', telemetryLimiter, (req, res) => {
    const { deviceId, cardId, topicId, eventType, dwellMs, metadata, sessionId, refShare, hookViewed3s } = req.body || {};
    if (!eventType) {
      res.status(400).json({ error: 'Missing eventType parameter' });
      return;
    }

    try {
      enqueueTelemetryEvent({
        deviceId: deviceId || 'anonymous_device',
        cardId,
        topicId,
        eventType,
        dwellMs,
        metadata,
        sessionId,
        refShare,
        hookViewed3s,
      });
      res.json({ success: true });
    } catch (err: any) {
      console.error('Telemetry event enqueue error:', err);
      res.status(500).json({ error: 'Failed to enqueue event' });
    }
  });

  // API Route: High-Throughput Batch Telemetry Ingestion (PRD § 3.1)
  app.post('/api/telemetry/batch', telemetryLimiter, (req, res) => {
    const events = Array.isArray(req.body?.events) ? req.body.events : [];
    if (events.length === 0) {
      res.json({ success: true, count: 0 });
      return;
    }

    try {
      enqueueTelemetryBatch(events);
      res.json({ success: true, count: events.length });
    } catch (err: any) {
      console.error('Telemetry batch enqueue error:', err);
      res.status(500).json({ error: 'Failed to enqueue batch' });
    }
  });

  // API Route: Depth Conversion Rate (DCR) North Star Metric (PRD § 1.1)
  app.get('/api/telemetry/dcr', (_req, res) => {
    res.json(getDepthConversionRate());
  });

  // API Route: Section 5 Analytics & Measurement Diagnostics
  app.get('/api/telemetry/metrics', requireAdminAuth, (_req, res) => {
    res.json(getAnalyticsDashboardMetrics());
  });

  // API Route: User Bookmarks / Saved Depth Collections
  // GA: deviceId is derived from the verified JWT (req.deviceId), never from
  // query/body. Bookmarks are a private, per-device resource.
  app.get('/api/bookmarks', requireDeviceAuth, async (req, res) => {
    const deviceId = req.deviceId!;

    try {
      const records = await db
        .select({
          id: userBookmarks.id,
          deviceId: userBookmarks.deviceId,
          topicId: userBookmarks.topicId,
          createdAt: userBookmarks.createdAt,
          topic: topics,
        })
        .from(userBookmarks)
        .leftJoin(topics, eq(userBookmarks.topicId, topics.id))
        .where(eq(userBookmarks.deviceId, deviceId))
        .orderBy(desc(userBookmarks.createdAt));

      res.json(records);
    } catch (err: any) {
      // V1 audit (Decision 5): database absent/unreachable → clean local-mode
      // no-op. Bookmarks are device-local; never surface a 500 to the client.
      console.warn('Bookmarks DB unavailable — serving local-mode no-op:', err?.message || err);
      res.json([]);
    }
  });

  app.post('/api/bookmarks', requireDeviceAuth, async (req, res) => {
    const deviceId = req.deviceId!;
    const { topicId } = req.body || {};
    if (!topicId) {
      res.status(400).json({ error: 'Missing topicId' });
      return;
    }

    try {
      // Ensure topic exists in topics table before bookmark insert to prevent foreign key violations
      const existing = await db
        .select({ id: topics.id })
        .from(topics)
        .where(eq(topics.id, topicId))
        .limit(1);

      if (existing.length === 0) {
        const poolCard = getCardsInPool().find((c) => c.id === topicId);
        if (poolCard) {
          await persistCardsToArchive([poolCard]);
        }
      }

      // Idempotent save: an existing bookmark for (deviceId, topicId) is
      // returned, never duplicated (docs/v2/phase_5 task 2).
      const prior = await db
        .select({ id: userBookmarks.id, deviceId: userBookmarks.deviceId, topicId: userBookmarks.topicId, createdAt: userBookmarks.createdAt })
        .from(userBookmarks)
        .where(and(eq(userBookmarks.deviceId, deviceId), eq(userBookmarks.topicId, topicId)))
        .limit(1);
      if (prior.length > 0) {
        res.json({ success: true, bookmark: prior[0] });
        return;
      }

      const inserted = await db
        .insert(userBookmarks)
        .values({
          deviceId,
          topicId,
        })
        .returning();

      // Track conversion event in telemetry
      enqueueTelemetryEvent({
        deviceId,
        topicId,
        eventType: 'TOPIC_SAVE',
      });

      res.json({ success: true, bookmark: inserted[0] });
    } catch (err: any) {
      // V1 audit (Decision 5): database absent/unreachable → clean local-mode
      // no-op (the save is already persisted device-side by the client).
      console.warn('Bookmarks DB unavailable — local-mode no-op:', err?.message || err);
      res.json({ success: true, localMode: true });
    }
  });

  // V1 device-only bookmarks (docs/v2/phase_5 task 2): remove a saved topic
  // for this anonymous device.
  app.delete('/api/bookmarks', requireDeviceAuth, async (req, res) => {
    const deviceId = req.deviceId!;
    const { topicId } = req.body || {};
    if (!topicId) {
      res.status(400).json({ error: 'Missing topicId' });
      return;
    }
    try {
      await db
        .delete(userBookmarks)
        .where(and(eq(userBookmarks.deviceId, deviceId), eq(userBookmarks.topicId, topicId)));
      res.json({ success: true, topicId });
    } catch (err: any) {
      // V1 audit (Decision 5): database absent/unreachable → clean local-mode
      // no-op (the removal is already persisted device-side by the client).
      console.warn('Bookmarks DB unavailable — local-mode no-op:', err?.message || err);
      res.json({ success: true, topicId, localMode: true });
    }
  });

  // API Route: Engagement metrics telemetry collector (backward compatibility)
  app.post('/api/metrics/event', telemetryLimiter, (req, res) => {
    const { cardId, event, deviceId, visibleMs } = req.body || {};
    if (!cardId || (event !== 'impression' && event !== 'swipe')) {
      res.status(400).json({ error: 'Invalid payload: cardId and valid event ("impression" | "swipe") required' });
      return;
    }

    try {
      // Route through the telemetry queue so the event flows through the same
      // anti-gaming + per-device + global accounting as the batch path (no
      // double-count). The legacy endpoint stays for backward compatibility.
      enqueueTelemetryEvent({
        deviceId: deviceId || 'anonymous_legacy',
        cardId,
        eventType: event === 'impression' ? 'IMPRESSION' : 'SWIPE',
        dwellMs: typeof visibleMs === 'number' ? visibleMs : undefined,
        metadata: typeof visibleMs === 'number' ? { visibleMs } : undefined,
      });

      res.json({
        success: true,
        cardId,
        event,
        record: getMetricRecord(cardId),
      });
    } catch (err: any) {
      console.error('Metrics recording error:', err);
      res.status(500).json({ error: 'Failed to record metric event' });
    }
  });

  // API Route: Feed & Pool Diagnostics Health
  app.get('/api/feed/health', (_req, res) => {
    const poolStats = getPoolStats();
    const metricsStats = getMetricsStats();
    const archiveStore = getArchiveStore();
    const activeTopics = archiveStore.getActiveTopics().length;
    const targetScale = 1000;
    res.json({
      status: 'healthy',
      pool: poolStats,
      metrics: metricsStats,
      archive: {
        activeTopics,
        totalTopics: archiveStore.size,
        targetScale,
        scaleProgressPct: Number(Math.min(100, (activeTopics / targetScale) * 100).toFixed(1)),
      },
      // Media coverage gauge + the gap engine's live state.
      media: {
        gaps: getMediaGapStats(),
      },
    });
  });

  // API Route: Rollout feature flags (docs/feed-improvements.md §6). The
  // server is the source of truth; the client syncs this at boot so
  // server-side FF_* env vars govern both halves of each rollout item.
  app.get('/api/flags', (_req, res) => {
    res.json({ flags: getFeedConfig().flags });
  });

  // API Route: ADR-0013 D11 / §5.7 — narrative groups the serving set can
  // deliver right now (≥1 card), in taxonomy order. Drives the e12s04 topic
  // picker's data-driven grid (empty groups stay hidden until harvest fills
  // them). Read-only and additive; same class as /api/flags (no auth).
  app.get('/api/topics/serving-groups', readLimiter, (_req, res) => {
    res.json({ groupsWithCards: getServableGroupsWithCards(getCardsInPool()) });
  });

  // API Route: Score-free ranked topic catalog for Topic Picker & LoadingSlide.
  // Returns strictly ordered group and subcategory names (ZERO numeric scores
  // are ever exposed). Uses verified device JWT when present; anonymous/new
  // visitors receive the global trend-led order.
  app.get('/api/topics/ranked-catalog', readLimiter, optionalDeviceAuth, (req, res) => {
    if (!getFeedConfig().flags.unifiedRanking) {
      res.json({ groups: getServableGroupsWithCards(getCardsInPool()), categories: {} });
      return;
    }
    res.json(getRankedTopicCatalog(req.deviceId));
  });

  // API Route: Editorial review queue (Section 4 Layer B: high relativeDislike topics)
  app.get('/api/feed/review-queue', requireAdminAuth, (_req, res) => {
    res.json({
      items: getEditorialReviewQueue(),
    });
  });

  // API Route: Queue background HTML + AI curation upgrade for a live-discovered
  // topic. Admin-gated and kept for manual operator use only (owner ruling,
  // card t_b1844611): the app no longer calls this from the browser.
  app.post('/api/topics/curate', requireAdminAuth, adminLimiter, (req, res) => {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    if (!title) {
      res.status(400).json({ error: 'Missing title' });
      return;
    }
    const category = typeof req.body?.category === 'string' ? req.body.category.trim() : undefined;
    const result = queueLiveTopicUpgrade(title, category);
    res.status(202).json(result);
  });

  // API Route: Stale-deck rebuild queue populated by Wikipedia revision checks (admin-gated).
  app.get('/api/decks/revisions/queue', requireAdminAuth, (_req, res) => {
    const state = loadStaleDeckQueue();
    const counts = {
      pending: 0,
      queued: 0,
      rebuilt: 0,
      failed: 0,
    };
    for (const item of state.items) {
      counts[item.status] += 1;
    }
    res.json({
      lastCheckedAt: state.lastCheckedAt,
      lastSummary: state.lastSummary,
      counts,
      items: state.items,
    });
  });

  // API Route: On-demand check comparing pool cards' sourceRevisionId against Wikipedia's latest
  // revision ID. Queues stale decks for rebuild without firing model calls.
  app.post('/api/decks/revisions/check', requireAdminAuth, adminLimiter, async (req, res) => {
    const rawLimit = req.body?.limit;
    let limit: number | undefined;
    if (rawLimit !== undefined) {
      if (typeof rawLimit !== 'number' || !Number.isFinite(rawLimit) || rawLimit < 1 || rawLimit > 2000) {
        res.status(400).json({ error: 'limit must be a number between 1 and 2000' });
        return;
      }
      limit = Math.floor(rawLimit);
    }
    const rawDryRun = req.body?.dryRun;
    if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
      res.status(400).json({ error: 'dryRun must be a boolean' });
      return;
    }
    try {
      const report = await checkDeckRevisions({
        limit,
        dryRun: rawDryRun === true,
      });
      res.json(report);
    } catch (err) {
      console.error('[RevisionWatch] manual check failed:', (err as Error)?.message || err);
      res.status(502).json({ error: 'Revision check failed' });
    }
  });

  // API Route: V1 audit (Decision 4) — batch eligibility / safety & labeling
  // parity for client-initiated live Wikipedia discovery, so client-fallback
  // topics pass the exact same hard gate (living persons, extreme content,
  // minimum depth), receive the same contentNote advisories, and the same
  // Legend/Myth/Disputed labels as server-side ingestion.
  //
  // Deliberately NOT admin-gated. Its only caller is the browser (`checkTopicsEligibility` in
  // src/services/eligibilityService.ts), and a browser holds no admin key: behind
  // `requireAdminAuth` this answered 503 to every real request, the client read that as "the
  // safety gate is unavailable", failed closed and served no live topics at all. An admin wall on
  // a read-only classifier of public Wikipedia data protects nothing — it only breaks the feature.
  // What it costs is a few batched upstream calls, so that is what the limiter bounds.
  app.post('/api/topics/eligibility', eligibilityLimiter, async (req, res) => {
    const items: unknown[] = Array.isArray(req.body?.topics) ? req.body.topics : [];
    const asked = items.slice(0, 25).map((raw) => {
      const it = (raw ?? {}) as Record<string, unknown>;
      const title = typeof it.title === 'string' ? it.title.trim() : '';
      const text = typeof it.text === 'string' ? it.text : '';
      const categories = Array.isArray(it.categories)
        ? it.categories.filter((c): c is string => typeof c === 'string')
        : undefined;
      const birthYear =
        typeof it.birthYear === 'number' || typeof it.birthYear === 'string' ? it.birthYear : null;
      const deathYear =
        typeof it.deathYear === 'number' || typeof it.deathYear === 'string' ? it.deathYear : null;
      return { title, text, categories, birthYear, deathYear };
    });
    try {
      // V1 vision gap F-03: the client only has a title + summary, and the
      // living-person rule lives in the CATEGORY data — so the endpoint
      // hydrates the signals itself (complete categories via paginated
      // `prop=categories`, a direct `Category:Living people` membership probe,
      // and Wikidata P569/P570 for person-shaped titles) and runs the exact
      // same gate as ingestion. Publication paths fail CLOSED: an ungated
      // live topic must never be published.
      const gated = await gateLiveTopics(asked);
      res.json({ results: gated, verified: true });
    } catch (err: any) {
      console.warn('[Eligibility] Gate failed:', err?.message || err);
      // Fail closed: an errored gate rejects everything it was asked about.
      res.status(503).json({
        error: 'eligibility_gate_unavailable',
        results: asked.map((a) => ({
          title: a.title,
          ok: false,
          reasons: ['eligibility_gate_unavailable'],
          contentNote: null,
          disputeLabel: null,
        })),
        verified: false,
      });
    }
  });

  // API Route: Fetch a server-upgraded curated deck by title when available
  app.get('/api/topics/curated', readLimiter, (req, res) => {
    const title = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    if (!title) {
      res.status(400).json({ error: 'Missing title' });
      return;
    }
    const rawCard = getCuratedCardByTitle(title);
    if (!rawCard || !meetsMinFacts(rawCard)) {
      res.status(404).json({ error: 'Curated topic not ready', title });
      return;
    }
    const { card } = stripReportedMediaFromCard(rawCard);
    res.json({ card });
  });

  // API Route: Resolve a shared deep-link back to its card (docs/riffle-
  // improvements.md §4). The client uses this to reconstruct a topic from a
  // shared `?t=<cardId>` URL. Live pool first; otherwise the permanent
  // archive (docs/v2/phase_1) — a RETIRED topic resolves to a structured
  // `{ status: 'retired', topic }` payload instead of a 404, so shared links
  // never die. 404 only when the id was never in the archive.
  app.get('/api/share/topic', readLimiter, async (req, res) => {
    const cardId = typeof req.query.cardId === 'string' ? req.query.cardId : '';
    if (!cardId) {
      res.status(400).json({ error: 'Missing cardId' });
      return;
    }
    // V1 audit (Decision 3): the 5-fact floor applies to share resolution —
    // the verbatim single-card bypass is retired.
    const rawCard = getCardById(cardId);
    if (rawCard && meetsMinFacts(rawCard)) {
      const { card } = stripReportedMediaFromCard(rawCard);
      res.json({ card: withRelatedTopics(withChapterMetadata(card)), status: 'active' });
      return;
    }

    // Permanent-archive fallback (non-evicting, soft retirement).
    try {
      const archive = getArchiveStore().getTopic(cardId);
      if (archive?.status === 'retired') {
        res.json({ status: 'retired', topic: archive.topic });
        return;
      }
      if (archive?.status === 'active') {
        // A retired duplicate twin resolves to its kept topic; the deck lives
        // under the RESOLVED id — alias ids have no topic_cards rows.
        const archivedCard = await getArchiveStore().getTopicCardPayload(archive.topic.id);
        if (archivedCard && meetsMinFacts(archivedCard)) {
          const { card } = stripReportedMediaFromCard(archivedCard);
          res.json({ card: withRelatedTopics(withChapterMetadata(card)), status: 'active' });
          return;
        }
      }
    } catch (err) {
      console.warn('[Share] Archive topic lookup failed:', (err as Error)?.message || err);
    }

    res.status(404).json({ error: 'Topic not found', cardId });
  });

  // ── GA health & readiness probes ─────────────────────────────────────────
  // Liveness: process is up and the event loop is responsive. Never touches the
  // DB so a hung pool can't get the instance killed in a restart loop.
  // Topic Evaluation Studio API (human curation + Gemini LLM judge)
  app.use('/api/eval', createEvalRouter());

  app.get('/healthz', (_req, res) => {
    res.status(200).json({ status: 'ok', uptime: process.uptime() });
  });

  // Readiness: dependencies are usable. When the DB layer is active we issue a
  // cheap `SELECT 1` so a broken pool reports 503 (traffic pulls the instance
  // out of the load balancer) instead of serving errors.
  app.get('/readyz', async (_req, res) => {
    const trendSnap = getCachedTrendSnapshot();
    const liveStatus = getLiveEditStatus();
    const diagnostics = {
      trends: trendSnap ? { date: trendSnap.date, ageMs: Date.now() - trendSnap.fetchedAt } : null,
      liveEdits: {
        connected: liveStatus.connected,
        lastEventAgeMs: liveStatus.lastEventAt === null ? null : Date.now() - liveStatus.lastEventAt,
      },
    };
    if (!dbEnabledForReadiness()) {
      res.status(200).json({ status: 'ready', db: 'disabled', ...diagnostics });
      return;
    }
    try {
      await db.execute(sql`SELECT 1`);
      res.status(200).json({ status: 'ready', db: 'up', ...diagnostics });
    } catch {
      res.status(503).json({ status: 'not_ready', db: 'down', ...diagnostics });
    }
  });

  const server = http.createServer(app);

  server.on('error', (err: any) => {
    console.error(`[Server] HTTP server error:`, err);
  });

  // Sharing & growth (docs/riffle-improvements.md §4): serve per-topic Open
  // Graph previews for shared `/?t=<cardId>` links. Registered before the static
  // / Vite handlers so it can intercept document requests. No-op in development.
  app.use(sharePreviewMiddleware(path.resolve(__dirname, 'dist', 'index.html'), isProduction));

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    logger.info({ port: PORT }, `Server running at http://0.0.0.0:${PORT}`);
    installGracefulShutdown({
      httpServer: server,
      pool: pool ?? undefined,
      flushes: [async () => { await flushTelemetryQueue(); }, flushAnalyticsStore, closePool],
    });
  });
}

startServer().catch((err) => {
  console.error('[Server] Failed to start:', err);
  process.exit(1);
});
