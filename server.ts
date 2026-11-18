import dotenv from 'dotenv';
import express from 'express';
import http from 'http';

// Load .env with override so the file's values win over any pre-existing
// shell/deploy env vars (e.g. a stale YOUTUBE_API_KEY that would otherwise
// shadow the valid key and 401 the YouTube channel).
dotenv.config({ override: true, quiet: true });
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import { initMetricsStore, getMetricRecord, getMetricsStats, getEditorialReviewQueue } from './server/metricsStore.js';
import { initUserSignalsStore } from './server/userSignals.js';
import { initAuditLog } from './server/auditLog.js';
import { initAnalyticsStore, getAnalyticsDashboardMetrics } from './server/analyticsStore.js';
import { applyEnvOverrides } from './server/qualityScore.js';
import { applyFeedConfigEnvOverrides, getFeedConfig } from './src/config/feedConfig.js';
import {
  initContentPool,
  refreshContentPool,
  refreshPreNarrated,
  getPoolStats,
  getCardsInPool,
  getCardById,
  getCuratedCardByTitle,
  getOrSelectDailyFeatureTopic,
  getTopicChapters,
  getTopicArchiveLookup,
  getRetiredTopicRecord,
  syncCardsToDatabase,
  reresolveFailedMedia,
  applyIndexedReplacementToCard,
  persistPoolNow,
  upgradeWeakMedia,
  backfillFactMedia,
  stripReportedMediaFromPool,
  meetsMinFacts,
  isVerbatimCard,
  queueLiveTopicUpgrade,
} from './server/contentPool.js';
import {
  refreshSourcedContent,
  getSourcingReviewQueue,
  decideSourcingReview,
} from './server/sourcing/index.js';
import { sharePreviewMiddleware } from './server/share.js';
import { recordMediaFailure } from './server/mediaFailureLog.js';
import { getCachedMedia, setCachedMedia, startCacheEviction, MAX_IMAGE_BYTES, MAX_VIDEO_BYTES } from './server/proxyCache.js';
import { summarizeSourceOutcomes } from './server/sourceOutcomes.js';
import { recordSignal } from './server/mediaIndex.js';
import { extractMediaKeys } from './src/utils/mediaIdentity.js';
import type { MediaSignalEvent } from './server/types.js';
import { logMediaReport } from './server/mediaReportLog.js';
import {
  initReportedMediaStore,
  recordReportedMedia,
  getReportedMediaKeys,
  stripReportedMediaFromCard,
} from './server/reportedMediaStore.js';
import { generateFeed } from './server/feedEngine.js';
import { resolveMediaForCard, type ResolvedMedia } from './server/mediaResolver.js';
import {
  initTelemetryQueue,
  enqueueTelemetryEvent,
  enqueueTelemetryBatch,
  getDepthConversionRate,
} from './server/telemetryQueue.js';
import {
  mintDeviceToken,
  verifyDeviceToken,
  getOrCreateDeviceUser,
} from './server/auth.js';
import { db } from './src/db/index.js';
import { userBookmarks, topics } from './src/db/schema.js';
import { eq, desc, and } from 'drizzle-orm';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Safety net: a stray unhandled rejection or uncaught exception (e.g. a DB
// call made while postgres is unreachable) must log, not kill the dev server.
process.on('unhandledRejection', (reason) => {
  console.error('[Server] Unhandled promise rejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[Server] Uncaught exception:', err);
});
// Ctrl+C: tsx spawns a child node process, so a plain SIGINT can be swallowed
// by the wrapper and leave the real server (and its port) running. Exit hard.
process.on('SIGINT', () => {
  console.log('\n[Server] SIGINT received, shutting down...');
  process.exit(0);
});
process.on('SIGTERM', () => {
  console.log('\n[Server] SIGTERM received, shutting down...');
  process.exit(0);
});

async function startServer() {
  const app = express();
  const portArgIdx = process.argv.indexOf('--port');
  const cliPort = portArgIdx !== -1 && process.argv[portArgIdx + 1] ? Number(process.argv[portArgIdx + 1]) : NaN;
  const PORT = Number.isFinite(cliPort) && cliPort > 0
    ? cliPort
    : (Number(process.env.PORT) === 8080 && process.env.NODE_ENV !== 'production' ? 3000 : (Number(process.env.PORT) || 3000));
  const isProduction = process.env.NODE_ENV === 'production';

  // Initialize recommendation engine subsystems and Cloud SQL telemetry queue
  applyEnvOverrides();
  applyFeedConfigEnvOverrides();
  await initMetricsStore();
  await initUserSignalsStore();
  await initAuditLog();
  await initAnalyticsStore();
  await initReportedMediaStore();
  await initContentPool();
  getOrSelectDailyFeatureTopic().catch((err) => console.warn('[DailyFeature] Initial selection notice:', err));
  initTelemetryQueue();


  // Scheduled 24-hour permanent archive harvest (never evicts older vetted topics)
  const POOL_REFRESH_HOURS = Math.max(0.01, Number(process.env.POOL_REFRESH_INTERVAL_HOURS ?? 24));
  const harvestTimer = setInterval(() => {
    console.log(`[Server] Triggering scheduled ${POOL_REFRESH_HOURS}h permanent archive harvest...`);
    refreshContentPool().catch((err) => console.error('[Pool] scheduled harvest failed:', err?.message || err));
  }, POOL_REFRESH_HOURS * 60 * 60 * 1000);
  harvestTimer.unref();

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
  // tier-4 / text-dominant cards on a bounded, backoff-scheduled daily pass so
  // topics that had no video at ingest get another shot as sources improve.
  const UPGRADE_INTERVAL_HOURS = Math.max(1, Number(process.env.MEDIA_UPGRADE_INTERVAL_HOURS ?? 24));
  const upgradeTimer = setInterval(() => {
    upgradeWeakMedia().catch((err) => console.error('[Pool] scheduled weak-media upgrade failed:', err?.message || err));
  }, UPGRADE_INTERVAL_HOURS * 60 * 60 * 1000);
  upgradeTimer.unref();

  // Fact-media backfill (docs/mixed-media.md §3.3): pool cards harvested
  // before the consecutive-repeat dedupe rule shipped had their per-fact
  // gallery images stripped. Re-imaging them (from the article gallery) runs
  // once shortly after boot and daily thereafter — one parse request per
  // text-only-fact card, so it stays quiet once the pool is topped up.
  setTimeout(() => {
    backfillFactMedia().catch((err) => console.error('[Pool] fact-media backfill failed:', err?.message || err));
  }, 5000);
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

  // Parse raw / string bodies so the SPARQL middleware can forward the query text
  app.use(express.json());
  app.use(express.text({ type: ['application/sparql-query', 'text/plain'] }));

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
  app.get('/api/proxy-image', async (req, res) => {
    const rawUrl = req.query.url as string;
    if (!rawUrl) {
      res.status(400).send('Missing url parameter');
      return;
    }

    let decodedUrl = '';
    let upstreamHost = 'unknown';

    try {
      decodedUrl = decodeURIComponent(rawUrl);
      const parsedUrl = new URL(decodedUrl);
      upstreamHost = parsedUrl.hostname;

      // Only allow standard http / https protocols
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        res.status(400).send('Invalid protocol');
        return;
      }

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
      const upstreamRes = await fetchWithRetry(decodedUrl, {
        headers: {
          'User-Agent': WIKIMEDIA_USER_AGENT,
          'Referer': 'https://en.wikipedia.org/',
          'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        },
      }, 3);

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
  app.post('/api/media/failure', (req, res) => {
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
  app.post('/api/media/signal', (req, res) => {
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

  // API Route: Global blocklist of reported media keys (synced across devices/sessions)
  app.get('/api/reported-media', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ keys: getReportedMediaKeys() });
  });

  // API Route: one-tap user media report (docs/media-reporting.md §4.2 & §7).
  // Records all keys into the permanent global reported-media store (disk + Firestore),
  // immediately strips the reported asset from the live pool so no subsequent refresh
  // or other user sees it, logs to logs/reported_media.log, and triggers background
  // re-resolution for a live non-reported replacement.
  app.post('/api/report', (req, res) => {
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
    enqueueTelemetryEvent({
      deviceId: deviceId || 'anonymous_device',
      cardId: topicId,
      topicId,
      eventType: 'MEDIA_REPORT',
      metadata: { mediaId, mediaUrl },
    });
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
  app.get('/api/proxy-video', async (req, res) => {
    const rawUrl = req.query.url as string;
    if (!rawUrl) {
      res.status(400).send('Missing url parameter');
      return;
    }

    try {
      const decodedUrl = decodeURIComponent(rawUrl);
      const parsedUrl = new URL(decodedUrl);

      // Only allow standard http / https protocols
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        res.status(400).send('Invalid protocol');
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

      const upstreamRes = await fetch(decodedUrl, { headers });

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
  app.all('/api/wikimedia', async (req, res) => {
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
      const upstreamRes = await fetchWithRetry(target.toString(), options);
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

  // API Route: Recommendation / Dynamic Feed Generator (docs/feed.md + V1 Phase 3)
  // Supports both POST /api/feed and GET /api/feed (with deviceId, since, limit, cursor/excludeIds, sharedTopicId/t)
  const handleFeedRequest = async (req: express.Request, res: express.Response) => {
    try {
      await getOrSelectDailyFeatureTopic();
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const query = req.query || {};

      const parseList = (val: unknown): string[] => {
        if (Array.isArray(val)) return val.map(String).filter(Boolean);
        if (typeof val === 'string' && val.trim()) {
          return val.split(',').map((s) => s.trim()).filter(Boolean);
        }
        return [];
      };

      const rawCursor = query.cursor ?? body.cursor;
      const excludeIds = Array.from(
        new Set([
          ...parseList(body.excludeIds),
          ...parseList(query.excludeIds),
          ...parseList(rawCursor),
        ])
      );
      const seenIds = Array.from(
        new Set([...parseList(body.seenIds), ...parseList(query.seenIds)])
      );
      const rawSince = body.since ?? query.since;
      const sinceVal =
        typeof rawSince === 'string' || typeof rawSince === 'number' ? rawSince : undefined;
      const rawShared = body.sharedTopicId ?? body.t ?? query.sharedTopicId ?? query.t;
      const sharedTopicId = typeof rawShared === 'string' && rawShared.trim() ? rawShared.trim() : undefined;

      const feedResult = generateFeed({
        curationType: (body.curationType || query.curationType || 'automatic') as 'automatic' | 'user_theme',
        seenIds,
        excludeIds,
        seenTitles: parseList(body.seenTitles ?? query.seenTitles),
        skippedIds: parseList(body.skippedIds ?? query.skippedIds),
        skippedTitles: parseList(body.skippedTitles ?? query.skippedTitles),
        lastVisitAt: typeof body.lastVisitAt === 'number' ? body.lastVisitAt : undefined,
        since: sinceVal,
        includeTodayFeature: body.includeTodayFeature !== false && query.includeTodayFeature !== 'false',
        sharedTopicId,
        batchSeed:
          typeof body.batchSeed === 'string' || typeof body.batchSeed === 'number'
            ? body.batchSeed
            : typeof query.batchSeed === 'string'
            ? query.batchSeed
            : undefined,
        limit: Number(body.limit ?? query.limit) || 10,
        deviceId:
          typeof body.deviceId === 'string'
            ? body.deviceId
            : typeof query.deviceId === 'string'
            ? query.deviceId
            : undefined,
      });

      res.setHeader('Content-Type', 'application/json');
      res.json(feedResult);
    } catch (err: any) {
      console.error('Feed generation error:', err);
      res.status(500).json({ error: 'Failed to generate recommendation feed', message: err?.message });
    }
  };
  app.post('/api/feed', handleFeedRequest);
  app.get('/api/feed', handleFeedRequest);

  // API Route: Resolve display media (Creative-Commons video / public-domain
  // image) for an arbitrary topic. Used by the client-side discovery fallback
  // (infinite scroll) so live Wikipedia topics get the same media resolution
  // as pool cards, without exposing the YouTube API key to the browser.
  // Accepts: { title, category?, fallbackImageUrl? }
  app.post('/api/media/resolve', async (req, res) => {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    if (!title) {
      res.status(400).json({ error: 'Missing title' });
      return;
    }
    const category = typeof req.body?.category === 'string' ? req.body.category : '';
    const fallbackImageUrl =
      typeof req.body?.fallbackImageUrl === 'string' ? req.body.fallbackImageUrl : undefined;
    const context = typeof req.body?.context === 'string' ? req.body.context : undefined;

    try {
      const media = await resolveMediaForCard(title, category, false, fallbackImageUrl, context, { mode: 'interactive' });
      res.setHeader('Content-Type', 'application/json');
      res.json(media);
    } catch (err: any) {
      console.error('Media resolve error:', err?.message || err);
      res.status(500).json({ error: 'Failed to resolve media' });
    }
  });

  // API Route: Anonymous Device Auto-Authentication Handshake (PRD § 2 & § 3.1)
  app.post('/api/auth/device-handshake', async (req, res) => {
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
  app.post('/api/telemetry/event', (req, res) => {
    const { deviceId, cardId, topicId, eventType, dwellMs, hookViewed3s, sessionId, refShare, metadata } = req.body || {};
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
        hookViewed3s,
        sessionId,
        refShare,
        metadata,
      });
      res.json({ success: true });
    } catch (err: any) {
      console.error('Telemetry event enqueue error:', err);
      res.status(500).json({ error: 'Failed to enqueue event' });
    }
  });

  // API Route: High-Throughput Batch Telemetry Ingestion (PRD § 3.1)
  app.post('/api/telemetry/batch', (req, res) => {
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
  app.get('/api/telemetry/metrics', (_req, res) => {
    res.json(getAnalyticsDashboardMetrics());
  });

  // API Route: User Bookmarks / Saved Depth Collections
  app.get('/api/bookmarks', async (req, res) => {
    const deviceId = (req.query?.deviceId as string) || '';
    if (!deviceId) {
      res.json([]);
      return;
    }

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
      console.error('Failed to fetch bookmarks:', err);
      res.status(500).json({ error: 'Failed to fetch bookmarks' });
    }
  });

  app.post('/api/bookmarks', async (req, res) => {
    const { deviceId, topicId } = req.body || {};
    if (!deviceId || !topicId) {
      res.status(400).json({ error: 'Missing deviceId or topicId' });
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
          await syncCardsToDatabase([poolCard]);
        }
      }

      const existingBookmark = await db
        .select()
        .from(userBookmarks)
        .where(and(eq(userBookmarks.deviceId, deviceId), eq(userBookmarks.topicId, topicId)))
        .limit(1);

      const bookmarkRow =
        existingBookmark[0] ??
        (
          await db
            .insert(userBookmarks)
            .values({
              deviceId,
              topicId,
              savedAt: new Date(),
            })
            .returning()
        )[0];

      // Track conversion event in telemetry
      enqueueTelemetryEvent({
        deviceId,
        topicId,
        eventType: 'TOPIC_SAVE',
      });

      res.json({ success: true, bookmark: bookmarkRow });
    } catch (err: any) {
      console.error('Failed to add bookmark:', err);
      res.status(500).json({ error: 'Failed to bookmark topic' });
    }
  });

  app.delete('/api/bookmarks', async (req, res) => {
    const deviceId = (req.body?.deviceId || req.query?.deviceId || '') as string;
    const topicId = (req.body?.topicId || req.query?.topicId || '') as string;
    if (!deviceId || !topicId) {
      res.status(400).json({ error: 'Missing deviceId or topicId' });
      return;
    }

    try {
      await db
        .delete(userBookmarks)
        .where(and(eq(userBookmarks.deviceId, deviceId), eq(userBookmarks.topicId, topicId)));
      res.json({ success: true });
    } catch (err: any) {
      console.error('Failed to remove bookmark:', err);
      res.status(500).json({ error: 'Failed to remove bookmark' });
    }
  });

  // API Route: Engagement metrics telemetry collector (backward compatibility)
  app.post('/api/metrics/event', (req, res) => {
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

  // API Route: Feed, Pool, & V1 Telemetry Diagnostics Health
  const handleHealthRequest = (_req: express.Request, res: express.Response) => {
    const poolStats = getPoolStats();
    const metricsStats = getMetricsStats();
    const dcr = getDepthConversionRate();
    const v1Telemetry = getAnalyticsDashboardMetrics();
    res.json({
      status: 'healthy',
      pool: poolStats,
      metrics: metricsStats,
      dcr,
      v1Telemetry,
    });
  };
  app.get('/api/feed/health', handleHealthRequest);
  app.get('/api/health', handleHealthRequest);

  // API Route: Rollout feature flags (docs/feed-improvements.md §6). The
  // server is the source of truth; the client syncs this at boot so
  // server-side FF_* env vars govern both halves of each rollout item.
  app.get('/api/flags', (_req, res) => {
    res.json({ flags: getFeedConfig().flags });
  });

  // API Route: Editorial review queue (Section 4 Layer B: high relativeDislike topics)
  app.get('/api/feed/review-queue', (_req, res) => {
    res.json({
      items: getEditorialReviewQueue(),
    });
  });

  // API Route: Trigger background content harvest refresh
  app.post('/api/feed/refresh', async (_req, res) => {
    refreshContentPool().catch((err) => console.error('Harvest error:', err));
    refreshPreNarrated().catch((err) => console.error('Pre-narrated refresh error:', err));
    refreshSourcedContent().catch((err) => console.error('Sourcing refresh error:', err));
    res.json({ status: 'refresh_triggered', message: 'Harvest + pre-narrated + sourcing refresh running in background' });
  });

  // Content Sourcing human review gate (docs/content_sourcing_prd.md §5):
  // review-mode sources (Simple Wikipedia, Cleveland) land here for a human
  // approve/reject decision.
  app.get('/api/sourcing/review-queue', (_req, res) => {
    res.json({ items: getSourcingReviewQueue() });
  });

  app.post('/api/sourcing/review', async (req, res) => {
    const source = typeof req.body?.source === 'string' ? req.body.source.trim() : '';
    const itemId = typeof req.body?.itemId === 'string' ? req.body.itemId.trim() : '';
    const decision = req.body?.decision === 'approve' || req.body?.decision === 'reject' ? req.body.decision : '';
    if (!source || !itemId || !decision) {
      res.status(400).json({ error: 'Missing source, itemId, or decision (approve|reject)' });
      return;
    }
    const result = await decideSourcingReview(source, itemId, decision);
    if (!result.ok) {
      res.status(404).json({ error: result.error ?? 'Could not resolve item' });
      return;
    }
    res.json({ status: decision, cardId: result.card?.id });
  });

  // API Route: Stream ordered article chapters for Keep Reading
  app.get('/api/topics/:id/chapters', async (req, res) => {
    const topicId = (req.params.id || '').trim();
    if (!topicId) {
      res.status(400).json({ error: 'Missing topic id' });
      return;
    }
    const afterParam = req.query.afterIndex ?? req.query.afterSection;
    const afterSection = Math.max(0, Number(afterParam) || 0);
    const limit = Math.max(1, Math.min(5, Number(req.query.limit) || 3));
    try {
      const result = await getTopicChapters(topicId, afterSection, limit);
      if (!result) {
        res.status(404).json({ error: 'Topic not found', topicId });
        return;
      }
      res.json(result);
    } catch (err: any) {
      console.error('Chapters fetch error:', err?.message || err);
      res.status(500).json({ error: 'Failed to load chapters' });
    }
  });

  // API Route: Queue background HTML + AI curation upgrade for a live-discovered topic
  app.post('/api/topics/curate', (req, res) => {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    if (!title) {
      res.status(400).json({ error: 'Missing title' });
      return;
    }
    const category = typeof req.body?.category === 'string' ? req.body.category.trim() : undefined;
    const result = queueLiveTopicUpgrade(title, category);
    res.status(202).json(result);
  });

  // API Route: Fetch a server-upgraded curated deck by title when available
  app.get('/api/topics/curated', (req, res) => {
    const title = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    if (!title) {
      res.status(400).json({ error: 'Missing title' });
      return;
    }
    const rawCard = getCuratedCardByTitle(title);
    if (!rawCard || (!meetsMinFacts(rawCard) && !isVerbatimCard(rawCard))) {
      res.status(404).json({ error: 'Curated topic not ready', title });
      return;
    }
    const { card } = stripReportedMediaFromCard(rawCard);
    res.json({ card });
  });

  // API Route: Resolve a shared deep-link (`/?t=<cardId>`). If the topic was
  // retired or pruned, return a calm archival notice payload + Today's Topic
  // instead of a hard 404.
  app.get('/api/share/topic', async (req, res) => {
    const rawId = req.query.cardId ?? req.query.topicId ?? req.query.t;
    const cardId = typeof rawId === 'string' ? rawId.trim() : '';
    if (!cardId) {
      res.status(400).json({ error: 'Missing cardId' });
      return;
    }
    const lookup = await getTopicArchiveLookup(cardId);
    if (lookup.status === 'active' && !lookup.card.retiredAt && (meetsMinFacts(lookup.card) || isVerbatimCard(lookup.card))) {
      const { card } = stripReportedMediaFromCard(lookup.card);
      res.json({ status: 'active', card });
      return;
    }

    const todayFeature = await getOrSelectDailyFeatureTopic();
    const sanitizedToday = todayFeature ? stripReportedMediaFromCard(todayFeature).card : null;
    const retiredRecord = lookup.status === 'retired' ? lookup.topic : await getRetiredTopicRecord(cardId);

    res.json({
      status: 'retired',
      retired: true,
      cardId,
      title: retiredRecord?.title || (lookup.status === 'active' ? lookup.card.title : null),
      retiredAt: retiredRecord?.retiredAt || null,
      fallbackTodaysTopicId: sanitizedToday?.id || null,
      todayTopic: sanitizedToday,
    });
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
    console.log(`Server running at http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('[Server] Failed to start:', err);
  process.exit(1);
});
