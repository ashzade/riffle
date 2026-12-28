import fs from 'fs';
import path from 'path';
import {
  RiffleMediaType,
  RiffleMediaTier,
  MediaTrace,
  MediaTraceStep,
  MediaRejectionReason,
  MediaCandidate,
  TopicProfile,
} from './types.js';
import { getFailedUrls } from './mediaFailureLog.js';
import { getMediaGoodEnoughThreshold, isVideosEnabled } from './mediaConfig.js';
import { isMediaReported } from './reportedMediaStore.js';
import { extractMediaKeys } from '../src/utils/mediaIdentity.js';
import { normalizeMediaSlots, stripVideoToStill } from '../src/utils/mediaSlots.js';
import { LOG_DIR } from './paths.js';
import { normalizeTopic, fetchWikipediaAliases } from './mediaQuery.js';
import {
  gateAndScore,
  GatedCandidate,
  isAmbiguousVideoTopic,
  isTrustedCandidate,
  meetsQualityThreshold,
  classifyUnsafeMedia,
  cardFriendlyStartSec,
} from './mediaScoring.js';
import { isVideoJudgeEnabled, judgeVideoCandidates } from './videoJudge.js';
import { resolveEntity } from './wikidataService.js';
import { lookupIndexedAsset, recordResolution } from './mediaIndex.js';
import {
  registerAdapter,
  applicableAdapters,
  isAdapterEnabled,
  runAdapter,
  AdapterBudget,
} from './mediaSources/index.js';
import { commonsAdapter, lookupEntityMedia } from './mediaSources/commons.js';
import { nasaAdapter } from './mediaSources/nasa.js';
import { smithsonianAdapter } from './mediaSources/smithsonian.js';
import { wikipediaAdapter } from './mediaSources/wikipedia.js';
import { youtubeAdapter, youtubeSpendAllowed, YouTubeCandidate } from './mediaSources/youtube.js';
import { pixabayAdapter, pixabaySpendAllowed } from './mediaSources/pixabay.js';
import { youtubeCuratedAdapter } from './mediaSources/youtubeCurated.js';
import { openverseAdapter } from './mediaSources/openverse.js';
import { archiveAdapter } from './mediaSources/archive.js';
import { locAdapter } from './mediaSources/loc.js';
import { museumsAdapter } from './mediaSources/museums.js';
import { europeanaAdapter, esaAdapter, inaturalistAdapter, pexelsAdapter } from './mediaSources/optional.js';

// Re-export for preNarrated.ts (kept at its historical import location).
export { meetsQualityThreshold };

// Register the adapter set (Phase 6.0).
registerAdapter(commonsAdapter);
registerAdapter(nasaAdapter);
registerAdapter(smithsonianAdapter);
registerAdapter(wikipediaAdapter);
registerAdapter(youtubeAdapter);
registerAdapter(pixabayAdapter);
registerAdapter(youtubeCuratedAdapter);
registerAdapter(openverseAdapter);
registerAdapter(archiveAdapter);
registerAdapter(locAdapter);
registerAdapter(museumsAdapter);
registerAdapter(europeanaAdapter);
registerAdapter(esaAdapter);
registerAdapter(inaturalistAdapter);
registerAdapter(pexelsAdapter);

// ---------------------------------------------------------------------------
// Resolution tracing (specs/tech-architecture/media-video-policy.md Phase 0).
// ---------------------------------------------------------------------------

export type ResolutionTrace = MediaTrace;

const RESOLUTION_LOG_FILE = path.resolve(LOG_DIR, 'media_resolution.jsonl');

/** Cap on rejected entries kept per step and on steps kept, for the on-card copy. */
const TRACE_REJECTED_CAP = 12;

/** Returns a compact, JSON-safe copy of a trace suitable for persisting on a card. */
export function truncateTrace(trace: ResolutionTrace): MediaTrace {
  return {
    ...trace,
    steps: trace.steps.map((s) => ({
      ...s,
      rejected: s.rejected.slice(0, TRACE_REJECTED_CAP),
    })),
  };
}

/**
 * Appends one resolution trace to logs/media_resolution.jsonl. Fire-and-forget:
 * a disk error must never affect the resolution result.
 *
 * The single writer for the log: stamps `caller` (which resolution path the
 * line came from) and `pid` (which process wrote it) on every line, so a
 * future analyst can split resolver health from gap-search churn and attribute
 * lines across concurrent instances (BUG-2026-12-11T14-00-00Z).
 */
export function appendResolutionTraceLog(trace: ResolutionTrace, caller: 'resolver' | 'gap-search'): void {
  try {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      caller,
      pid: process.pid,
      ...truncateTrace(trace),
    });
    fs.mkdir(LOG_DIR, { recursive: true }, () => {
      fs.appendFile(RESOLUTION_LOG_FILE, `${line}\n`, (err) => {
        if (err) console.warn('[MediaResolver] Failed to append resolution trace:', err.message);
      });
    });
  } catch {
    // never let logging break resolution
  }
}

function pushStep(trace: ResolutionTrace | undefined, step: MediaTraceStep): void {
  if (!trace) return;
  trace.steps.push(step);
}

function rej(reason: MediaRejectionReason, id: string): { reason: MediaRejectionReason; id: string } {
  return { reason, id: (id || '').slice(0, 120) };
}

function isMediaDeadOrReported(value?: string | null, deadUrls?: Set<string>): boolean {
  if (!value || typeof value !== 'string') return false;
  if (isMediaReported(value)) return true;
  const failed = deadUrls ?? getFailedUrls();
  if (failed.has(value)) return true;
  for (const key of extractMediaKeys(value)) {
    if (failed.has(key) || isMediaReported(key)) return true;
  }
  return false;
}

export interface ResolvedMedia {
  mediaType: RiffleMediaType;
  mediaTier: RiffleMediaTier;
  mediaSource: string;
  mediaUrl?: string; // Image or poster
  videoUrl?: string; // Direct stream .mp4 / .webm (Tier 1 & 2)
  videoThumbnailUrl?: string;
  youtubeVideoId?: string; // Tier 3 YouTube embed
  /** Phase 4: embed start (seconds) so long videos play an interesting window. */
  youtubeStart?: number;
  attribution?: string;
  caption?: string;
  /** Why a text-dominant card is text-dominant (Phase 1.1). */
  pacingReason?: 'cadence' | 'no_media';
  /** Wikidata entity resolved for this topic (Phase 3) — persisted on the card for reuse. */
  qid?: string;
  instanceOf?: string[];
  /** Resolution trace for this card (Phase 0). */
  trace?: MediaTrace;
}

/**
 * Phase 1.3: 'ingest' (background — generous ~8 s per source) vs
 * 'interactive' (a user is waiting — 4.5 s per source, 5 s overall).
 */
export type ResolveMode = 'ingest' | 'interactive';

/**
 * BUG-2026-12-10T17-08-00Z: the YouTube/Pixabay budget floors reject
 * interactive resolves whose `youtubePriority` is unset (`(undefined ?? 0) <
 * 0.5`), and no caller ever set it — so the /api/media/resolve path could
 * never fetch a video. The interactive entry now passes this priority; the
 * floors' own budget guards (slot caps, cooldowns) still bound spend.
 */
export const INTERACTIVE_MEDIA_PRIORITY = 1;

export interface ResolveOptions {
  mode?: ResolveMode;
  qid?: string;
  instanceOf?: string[];
  commonsCategory?: string;
  youtubePriority?: number;
  pacingReason?: 'cadence' | 'no_media';
  /** Topic covers sensitive violence/atrocity/death — apply strict graphic-media suppression. */
  sensitiveSubject?: boolean;
  /**
   * Asset keys already used elsewhere in this topic's deck. A second slide
   * showing the hook's image is suppressed by the client (mixed-media §53),
   * so gap-filling passes must ask for something different.
   */
  excludeKeys?: string[];
  /** Only consider candidates of these kinds (fact/chapter fills use images). */
  kinds?: ('video' | 'image')[];
  /** Slide text the media should illustrate (fact / chapter fills). */
  contextText?: string;
  /**
   * In-article media (the pool fact cards are assigned from) competing as
   * scored candidates instead of being bypassed by a lead-image shortcut.
   * Seeds pass the same hard gates, scorer, and semantic judge as adapter
   * results, so intro and fact relevance run on one shared pipeline.
   */
  seedCandidates?: MediaCandidate[];
}

/** Phase 2.3: the score at which a cheap-source candidate is "good enough"
 *  that the expensive YouTube search is skipped. Single source of truth is
 *  server/mediaConfig.ts — the old local 0.55 duplicate disagreed with it. */
function mediaGoodEnough(): number {
  return getMediaGoodEnoughThreshold();
}

/** Candidates the caller already spent somewhere else in this deck. */
function dropExcluded<T extends { keys: string[]; kind: 'video' | 'image' }>(
  candidates: T[],
  opts: ResolveOptions
): T[] {
  const exclude = opts.excludeKeys?.length ? new Set(opts.excludeKeys) : null;
  const kinds = opts.kinds?.length ? new Set(opts.kinds) : null;
  if (!exclude && !kinds) return candidates;
  return candidates.filter((c) => {
    if (kinds && !kinds.has(c.kind)) return false;
    if (exclude && c.keys.some((k) => exclude.has(k))) return false;
    return true;
  });
}

/**
 * Video-first selection (specs/tech-architecture/media-video-policy.md): when enabled, a video candidate
 * that clears the preference floor beats ANY image, and the YouTube tier is
 * consulted whenever no cheap video clears the floor — even when a good
 * image exists. The floor keeps the W5 hazard (off-topic footage) out: a
 * video that can't hold the topic loses to a good image. Set
 * `MEDIA_FLAG_VIDEO_FIRST=0` to revert to score-only selection.
 */
function isVideoFirstEnabled(): boolean {
  const raw = (process.env.MEDIA_FLAG_VIDEO_FIRST ?? 'true').trim().toLowerCase();
  return raw !== 'false' && raw !== '0' && raw !== 'no';
}

/** Score floor a video must clear to beat the best image (video-first mode). */
function videoPreferThreshold(): number {
  const raw = process.env.MEDIA_VIDEO_PREFER_THRESHOLD;
  const parsed = raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isFinite(parsed) ? parsed : 0.68;
}

/**
 * Runs the Gemini video judge on non-trusted, non-YouTube video candidates
 * (Commons, Internet Archive, NASA, Pixabay). YouTube already judges its own
 * results inside `youtubeAdapter`, so skipping it avoids a duplicate call.
 * For unambiguous topics, fails open when no key is set or the judge is in
 * cooldown. For ambiguous topics (disambiguated or single-token clean names),
 * fails closed by dropping unjudged non-trusted videos so resolution falls
 * back cleanly to a verified image instead of serving a homograph collision.
 */
async function filterUnjudgedVideos(
  candidates: GatedCandidate[],
  profile: TopicProfile
): Promise<GatedCandidate[]> {
  const unjudged = candidates.filter(
    (c) => c.kind === 'video' && c.source !== 'youtube' && !isTrustedCandidate(c)
  );
  if (unjudged.length === 0) return candidates;
  const ambiguous = isAmbiguousVideoTopic(profile);
  if (!isVideoJudgeEnabled()) {
    if (!ambiguous) return candidates;
    const dropSet = new Set(unjudged);
    return candidates.filter((c) => !dropSet.has(c));
  }
  const judgeInput = unjudged.map((c) => ({
    ref: c,
    title: c.title,
    description: c.description,
    durationSec: c.durationSec,
  }));
  const judged = await judgeVideoCandidates(judgeInput, {
    topicTitle: profile.title,
    topicSummary: profile.summary,
  });
  if (judged.fallbackReason && ambiguous) {
    const dropSet = new Set(unjudged);
    return candidates.filter((c) => !dropSet.has(c));
  }
  const keptRefs = new Set(judged.candidates.map((item) => item.ref));
  const dropped = new Set(unjudged.filter((c) => !keptRefs.has(c)));
  const scoreAdjustments = new Map<GatedCandidate, number>();
  for (const item of judged.candidates) {
    const s = judged.scores?.get(item);
    if (s !== undefined) scoreAdjustments.set(item.ref, s);
  }
  if (dropped.size === 0 && scoreAdjustments.size === 0) return candidates;
  const next = candidates
    .filter((c) => !dropped.has(c))
    .map((c) => {
      const s = scoreAdjustments.get(c);
      if (s === undefined) return c;
      return { ...c, judgeScore: s, score: c.score + (s - 0.5) * 0.25 };
    });
  return scoreAdjustments.size > 0 ? next.sort((a, b) => b.score - a.score) : next;
}

// ---------------------------------------------------------------------------
// Curated high-relevance direct public-domain / CC video streams.
// Off-topic entries removed per W5. Kept as a manual OVERRIDE over the
// asset index (Phase 5.3).
// ---------------------------------------------------------------------------

const VERIFIED_TOPIC_VIDEOS: Record<string, {
  keywords: string[];
  videoUrl: string;
  thumbnailUrl: string;
  source: string;
  attribution: string;
  caption?: string;
  tier: RiffleMediaTier;
}> = {
  antikythera: {
    keywords: ['antikythera'],
    videoUrl: 'https://upload.wikimedia.org/wikipedia/commons/c/c5/Lego_Antikythera_Mechanism.webm',
    thumbnailUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/c/c8/Antikythera_Fragment_A_%28Front%29.webp/960px-Antikythera_Fragment_A_%28Front%29.webp',
    source: 'Wikimedia Commons',
    attribution: 'Andrew Carol - Antikythera Mechanism Research Project, CC BY-SA 3.0, via Wikimedia Commons',
    caption: 'The Antikythera Mechanism is the oldest known scientific computer, built in Greece at around 100 BCE.',
    tier: 1,
  },
  // analytical_engine: the curated Babbage Difference Engine.webm was deleted
  // from Commons (copyright removal), so no verified entry — the cascade falls
  // through to live search instead of serving a dead Tier 1 video URL.
  moon: {
    keywords: ['apollo 11', 'lunar landing', 'moon phases', 'lunar libration', 'hypatia'],
    videoUrl: 'https://upload.wikimedia.org/wikipedia/commons/8/87/Moon_Phases_2019_-_Northern_Hemisphere_-_4K.webm',
    thumbnailUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/8/87/Moon_Phases_2019_-_Northern_Hemisphere_-_4K.webm/960px-Moon_Phases_2019_-_Northern_Hemisphere_-_4K.webm.jpg',
    source: 'NASA Scientific Visualization Studio',
    attribution: 'NASA SVS, Public Domain',
    caption: 'This 4K visualization shows the Moon’s phase and libration at hourly intervals throughout 2019, as viewed from the Northern Hemisphere.',
    tier: 2,
  },
};

// ---------------------------------------------------------------------------
// Final-result cache (Phase 1.3: a result whose trace contains a timeout or
// error is NOT cached, so the next attempt re-runs the flaky source instead
// of freezing a degraded answer for 30 minutes).
// ---------------------------------------------------------------------------

const RESOLVED_MEDIA_CACHE_TTL_MS = 30 * 60 * 1000; // 30m
const resolvedMediaCache = new Map<string, { at: number; value: ResolvedMedia }>();

function cacheHasDead(value: ResolvedMedia, isDead: (u?: string | null) => boolean): boolean {
  return (
    isDead(value.mediaUrl) ||
    isDead(value.videoUrl) ||
    isDead(value.videoThumbnailUrl) ||
    (value.youtubeVideoId ? isDead(`yt:${value.youtubeVideoId}`) : false)
  );
}

// ---------------------------------------------------------------------------
// The resolver
// ---------------------------------------------------------------------------

/**
 * Resolves media for a card with strict topic-specific relevance.
 *
 * Cascade (specs/tech-architecture/media-video-policy.md Phase 2.3 / 6.0):
 *   1. explicit pacing request (text-dominant, optional ambient background)
 *   2. final-result cache (30 m)
 *   3. manual verified topic videos (override)
 *   4. persistent asset index (Phase 5.3 — verified assets, zero API spend)
 *   5. ordered video stages (ADR-0019): Wikimedia Commons video → YouTube
 *      → all other sources (incl. Pixabay, no longer parallel with YouTube)
 *   6. hard gates + cross-tier scoring (server/mediaScoring.ts), per stage
 *   7. winner selection — video-first (default): a video ≥
 *      MEDIA_VIDEO_PREFER_THRESHOLD wins its stage; otherwise the next
 *      stage is consulted, and the best pooled candidate is the fallback.
 *      Legacy: hunt only when the best candidate is below
 *      MEDIA_GOOD_ENOUGH and the card is worth the search units
 *   8. Wikipedia lead image / Commons image fallback
 *   9. text-dominant (pacingReason 'no_media')
 */
export async function resolveMediaForCard(
  title: string,
  category: string,
  isTextDominant = false,
  fallbackImageUrl?: string,
  topicContext?: string,
  opts: ResolveOptions = {}
): Promise<ResolvedMedia> {
  const mode: ResolveMode = opts.mode ?? 'ingest';
  const videosEnabled = isVideosEnabled();
  const effectiveOpts: ResolveOptions = videosEnabled
    ? opts
    : { ...opts, kinds: ['image'] };
  const t0 = Date.now();
  const deadUrls = getFailedUrls();
  const isDead = (u?: string | null): boolean => isMediaDeadOrReported(u, deadUrls);

  // Built up front (cheap + synchronous) so `finish` below can read profile.qid /
  // profile.instanceOf on EVERY path — including the text-dominant short-circuit,
  // which returns before the cascade. (Declared later, it sat in the TDZ for that
  // path → "Cannot access 'profile' before initialization".)
  const profile = buildTopicProfile(title, category, topicContext, opts);

  const trace: ResolutionTrace = {
    title,
    category,
    mode,
    outcome: 'image',
    totalMs: 0,
    steps: [],
  };

  const finish = (resolved: ResolvedMedia): ResolvedMedia => {
    // Slot invariants (src/utils/mediaSlots.ts): a still in the video slot is a
    // poster, not a clip. YouTube assets are indexed by their thumbnail, so the
    // asset-index / candidate paths can hand back `videoUrl = …/hqdefault.jpg`
    // (and drop the video id) — a card the viewer can never play.
    const normalized = normalizeMediaSlots(resolved);
    const result = videosEnabled ? normalized : stripVideoToStill(normalized);
    trace.outcome = result.mediaType;
    trace.finalTier = result.mediaTier;
    trace.finalSource = result.mediaSource;
    trace.totalMs = Date.now() - t0;
    result.trace = truncateTrace(trace);
    result.qid = profile.qid;
    result.instanceOf = profile.instanceOf;
    appendResolutionTraceLog(trace, 'resolver');
    return result;
  };

  // 1. Explicit text-dominant request (no caller currently passes this —
  //    text-only is a resolution fallback, not a pacing decision; the
  //    short-circuit is kept for the API's completeness). It records WHY the
  //    card is text-dominant.
  if (isTextDominant) {
    const pacingReason = opts.pacingReason ?? 'cadence';
    const safeFallback =
      fallbackImageUrl &&
      !isDead(fallbackImageUrl) &&
      !classifyUnsafeMedia({ url: fallbackImageUrl, topicTitle: title, sensitiveSubject: opts.sensitiveSubject })
        ? fallbackImageUrl
        : undefined;
    const result: ResolvedMedia = {
      mediaType: 'text_dominant',
      mediaTier: 4,
      mediaSource: 'Wikipedia',
      mediaUrl: safeFallback,
      attribution: 'Via Wikipedia',
      caption: title,
      pacingReason,
    };

    // Phase 4: optional ambient looping clip for text-dominant cards
    // (Pexels — decorative only, flagged; open decision answered "if
    // relevant, yes").
    if (videosEnabled && (process.env.MEDIA_FLAG_AMBIENT_BG ?? 'false').toLowerCase() !== 'false' && pexelsAdapter) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);
        const candidates = await pexelsAdapter.search(profile, { signal: controller.signal, rungsLeft: 1 });
        clearTimeout(timer);
        const best = candidates
          .filter((c) => !c.keys.some((k) => isDead(k)))
          .sort((a, b) => b.features.relevance - a.features.relevance)[0];
        if (best && best.features.relevance >= 0.34) {
          result.videoUrl = best.url;
          result.videoThumbnailUrl = best.thumbnailUrl;
          result.mediaSource = 'Pexels (ambient)';
          result.attribution = best.attribution;
        }
        pushStep(trace, {
          tier: 4, source: 'pexels', status: best ? 'hit' : 'empty',
          candidates: candidates.length, rejected: [], ms: Date.now() - t0,
        });
      } catch { /* ambient is best-effort */ }
    }

    return finish(result);
  }

  const lowerTitle = title.toLowerCase();

  // 2. Final-result cache (30 m) — only for results that didn't hit a flaky source.
  // GA: the key includes the resolution options that change the result (kinds
  // requested, mode, exclude list, pacing) so two callers asking for the same
  // title under different constraints don't share a wrong cached slot set.
  const kindsKey = (effectiveOpts.kinds || []).slice().sort().join(',');
  const excludeKey = (effectiveOpts.excludeKeys || []).slice().sort().join(',');
  const mediaCacheKey = [
    title.trim().toLowerCase(),
    category.trim().toLowerCase(),
    fallbackImageUrl || '',
    kindsKey,
    videosEnabled ? 'v1' : 'v0',
    effectiveOpts.mode ?? '',
    effectiveOpts.youtubePriority ?? '',
    excludeKey,
    // Seed sets differ per article; fingerprint them so a seeded ingest run
    // never reuses a non-seeded (or other-article) cached resolution.
    effectiveOpts.seedCandidates?.length
      ? `${effectiveOpts.seedCandidates.length}:${effectiveOpts.seedCandidates[0]?.url ?? ''}`
      : '',
  ].join('\u0000');
  const cachedMedia = resolvedMediaCache.get(mediaCacheKey);
  if (cachedMedia && Date.now() - cachedMedia.at < RESOLVED_MEDIA_CACHE_TTL_MS) {
    if (!cacheHasDead(cachedMedia.value, isDead)) {
      return cachedMedia.value;
    }
    resolvedMediaCache.delete(mediaCacheKey);
  }

  const cacheAndReturn = (raw: ResolvedMedia): ResolvedMedia => {
    // Cache the normalized shape: a cache hit returns straight to the caller,
    // past `finish`.
    const normalized = normalizeMediaSlots(raw);
    const resolved = videosEnabled ? normalized : stripVideoToStill(normalized);
    // Phase 1.3: a result whose trace contains a timeout or error is NOT
    // cached, so the next attempt re-runs the flaky source.
    const hadFlakySource = trace.steps.some((s) => s.status === 'timeout' || s.status === 'error');
    if (!hadFlakySource) {
      if (resolvedMediaCache.size > 500) resolvedMediaCache.clear();
      resolvedMediaCache.set(mediaCacheKey, { at: Date.now(), value: resolved });
    }
    return resolved;
  };

  // 3. High-confidence verified topic match (manual override).
  if (videosEnabled) {
    for (const item of Object.values(VERIFIED_TOPIC_VIDEOS)) {
    if (item.keywords.some((kw) => lowerTitle.includes(kw))) {
      if (isDead(item.thumbnailUrl) || isDead(item.videoUrl)) continue;
      if (classifyUnsafeMedia({ url: item.videoUrl, description: item.caption, topicTitle: title, sensitiveSubject: opts.sensitiveSubject })) {
        continue;
      }
      const resolved = cacheAndReturn({
        mediaType: 'video',
        mediaTier: item.tier,
        mediaSource: item.source,
        mediaUrl: item.thumbnailUrl,
        videoUrl: item.videoUrl,
        videoThumbnailUrl: item.thumbnailUrl,
        attribution: item.attribution,
        caption: item.caption,
      });
      return finish(resolved);
    }
  }
  }

  // Alias + entity lookups run in parallel with the cheap fan-out; the entity
  // result is used for the index key and (next time) for routing.
  const aliasPromise = fetchWikipediaAliases(title, new AbortController().signal).catch(() => []);
  const entityPromise = resolveEntity(profile.disambiguator ? profile.title : profile.clean, { force: false }).catch(() => null);

  // 4. Persistent asset index (Phase 5.3): a verified, still-alive asset is
  //    served without spending any source API calls.
  const indexed = lookupIndexedAsset(
    { qid: profile.qid, title: profile.title, instanceOf: profile.instanceOf },
    opts.excludeKeys ?? []
  );
  if (
    indexed &&
    (videosEnabled || indexed.kind !== 'video') &&
    !classifyUnsafeMedia({
      url: indexed.url,
      title: indexed.title,
      topicTitle: title,
      sensitiveSubject: opts.sensitiveSubject,
    })
  ) {
    pushStep(trace, { tier: indexed.tier, source: 'asset_index', status: 'hit', candidates: 1, rejected: [], ms: 0 });
    const resolved = cacheAndReturn({
      mediaType: indexed.kind === 'video' ? 'video' : 'image',
      mediaTier: indexed.tier,
      mediaSource: `${indexed.source} (indexed)`,
      mediaUrl: indexed.thumbnailUrl || indexed.url,
      videoUrl: indexed.kind === 'video' ? indexed.url : undefined,
      videoThumbnailUrl: indexed.thumbnailUrl,
      attribution: indexed.attribution,
      caption: indexed.title,
    });
    // Await the side-lookups so the card's entity fields can be persisted.
    const [aliases, entity] = await Promise.all([aliasPromise, entityPromise]);
    profile.aliases = aliases;
    if (entity) {
      profile.qid = entity.qid;
      profile.instanceOf = entity.instanceOf;
      profile.commonsCategory = entity.commonsCategory;
    }
    return finish(resolved);
  }

  // 5. Ordered video stages (ADR-0019): Wikimedia Commons video first,
  //    then YouTube, then all other sources (incl. Pixabay). A stage wins
  //    only when it clears the video preference floor (video-first) or the
  //    legacy good-enough bar; otherwise the next stage is consulted. The
  //    best pooled candidate is the final fallback in video-first mode.
  const controller = new AbortController();
  const overallDeadline = mode === 'ingest' ? 8000 : 5000;
  const perAdapterTimeout = mode === 'ingest' ? 8000 : 4500;
  const overallTimer = setTimeout(() => controller.abort(), overallDeadline);
  const adapters = applicableAdapters(profile);
  const rungsLeft = mode === 'ingest' ? 3 : 2;
  const ctx: AdapterBudget = { signal: controller.signal, rungsLeft, mode };

  let seedPooled = false;
  const scoreStage = async (results: { step: MediaTraceStep; candidates: MediaCandidate[] }[], extra: MediaCandidate[] = []): Promise<GatedCandidate[]> => {
    const rawCandidates: MediaCandidate[] = [...results.flatMap((r) => r.candidates), ...extra];
    if (opts.seedCandidates?.length && !seedPooled) {
      seedPooled = true;
      rawCandidates.unshift(...opts.seedCandidates);
      pushStep(trace, { tier: 4, source: 'article_gallery', status: 'hit', candidates: opts.seedCandidates.length, rejected: [], ms: 0 });
    }
    return filterUnjudgedVideos(
      dropExcluded(gateAndScore(rawCandidates, profile, { deadUrls, topicTitle: title, sensitiveSubject: opts.sensitiveSubject }), effectiveOpts),
      profile
    );
  };
  const runStage = async (stageAdapters: typeof adapters, timeoutMs = perAdapterTimeout) => {
    const results = await Promise.all(stageAdapters.map((a) => runAdapter(a, profile, { ...ctx, rungsLeft: ctx.rungsLeft }, timeoutMs)));
    for (const r of results) pushStep(trace, r.step);
    return results;
  };
  const goodEnough = mediaGoodEnough();
  const videoFirst = videosEnabled && isVideoFirstEnabled();
  const stageWinner = (scored: GatedCandidate[]): GatedCandidate | undefined => {
    if (videoFirst) {
      const bv = scored.find((c) => c.kind === 'video');
      return bv !== undefined && bv.score >= videoPreferThreshold() ? bv : undefined;
    }
    const b = scored[0];
    return b !== undefined && (b.score >= goodEnough || (videosEnabled && b.kind === 'video')) ? b : undefined;
  };
  const startFor = (c: GatedCandidate): number | undefined => (c.youtubeVideoId ? (c as unknown as YouTubeCandidate)._ytStart : undefined);

  let best: GatedCandidate | undefined;
  let youtubeStart: number | undefined;
  let pooled: GatedCandidate[] = [];
  let commonsBest: GatedCandidate | undefined;

  // Stage 1: Wikimedia Commons (video-first; images pool as fallback).
  const commonsStage = adapters.filter((a) => a.id === 'commons');
  let stage1Extra: MediaCandidate[] = [];
  let stage1Results: { step: MediaTraceStep; candidates: MediaCandidate[] }[] = [];
  if (commonsStage.length > 0 || profile.p18Image || profile.p10Video || profile.depicts?.length || profile.commonsCategory) {
    if (commonsStage.length > 0) stage1Results = await runStage(commonsStage);
    // Structured-data lookups (P18/P10 + depicts) join the Commons stage.
    if (profile.p18Image || profile.p10Video || profile.depicts?.length || profile.commonsCategory) {
      const entityMedia = await lookupEntityMedia(profile, { signal: new AbortController().signal, rungsLeft: 1 }).catch(() => []);
      stage1Extra = entityMedia;
      if (entityMedia.length > 0) pushStep(trace, { tier: 1, source: 'commons_entity', status: 'hit', candidates: entityMedia.length, rejected: [], ms: 0 });
    }
    const scored = await scoreStage(stage1Results, stage1Extra);
    pooled = [...scored];
    commonsBest = scored[0];
    best = stageWinner(scored);
    if (best) youtubeStart = startFor(best);
  }

  // Stage 2: YouTube (search + curated) — consulted whenever Commons did
  // not clear the floor, even when a good Commons image exists.
  if (!best && videosEnabled) {
    const stage2: typeof adapters = [];
    if (youtubeSpendAllowed(mode, opts.youtubePriority)) {
      stage2.push(youtubeAdapter);
    } else {
      pushStep(trace, { tier: 3, source: 'youtube', status: 'skipped', candidates: 0, rejected: [rej('not_gated', 'selective spend')], ms: 0 });
    }
    try { if (isAdapterEnabled(youtubeCuratedAdapter.id) && youtubeCuratedAdapter.applies(profile)) stage2.push(youtubeCuratedAdapter); } catch { /* routing is advisory */ }
    if (stage2.length > 0) {
      const results = await Promise.all(stage2.map((a) => runAdapter(a, profile, { signal: new AbortController().signal, rungsLeft: 1, mode }, 15000)));
      for (const r of results) {
        if (r.step.status === 'error' && r.candidates.length === 0 && r.step.source === 'youtube') r.step.status = 'quota';
        pushStep(trace, r.step);
      }
      const scored = await scoreStage(results);
      pooled = [...pooled, ...scored];
      best = stageWinner(scored);
      if (best) youtubeStart = startFor(best);
    }
  }

  // Stage 3: all other sources, Pixabay last in this stage (no longer
  // parallel with YouTube).
  if (!best) {
    const others = adapters.filter((a) => !['commons', 'youtube', 'youtube_curated', 'pixabay'].includes(a.id));
    const stage3: typeof adapters = [...others];
    if (videosEnabled && pixabaySpendAllowed(mode, opts.youtubePriority)) stage3.push(pixabayAdapter);
    else pushStep(trace, { tier: 3, source: 'pixabay', status: 'skipped', candidates: 0, rejected: [rej('not_gated', videosEnabled ? 'selective spend' : 'videos disabled')], ms: 0 });
    if (stage3.length > 0) {
      const results = await runStage(stage3, 15000);
      const scored = await scoreStage(results);
      pooled = [...pooled, ...scored];
      best = stageWinner(scored);
      if (best) youtubeStart = startFor(best);
    }
  }
  clearTimeout(overallTimer);

  // Await the side-lookups (bounded: they're already racing the stages).
  const [aliases, entity] = await Promise.all([
    Promise.race([aliasPromise, new Promise<string[]>((r) => setTimeout(r, 500, () => r([])))]),
    Promise.race([entityPromise, new Promise<null>((r) => setTimeout(r, 1000, () => r(null)))]),
  ]);
  profile.aliases = aliases;
  if (entity) {
    profile.qid = entity.qid;
    profile.instanceOf = entity.instanceOf;
    profile.commonsCategory = entity.commonsCategory;
    profile.p18Image = entity.p18Image;
    profile.p10Video = entity.p10Video;
    profile.depicts = entity.depicts;
  }

  if (!best && (videoFirst || !videosEnabled) && pooled.length > 0) {
    // No stage cleared the floor: the best pooled candidate wins (it beats
    // the Commons best by construction when it comes from a later stage).
    best = pooled.reduce((a, b) => (b.score > a.score ? b : a), pooled[0]);
    youtubeStart = startFor(best);
  }
  void commonsBest; void goodEnough; void videoFirst;

  if (best) {
    // Write path for the asset index (Phase 5.3).
    try {
      recordResolution(profile, best, best.score);
    } catch { /* index is best-effort */ }

    const resolved = cacheAndReturn({
      mediaType: best.kind === 'video' ? 'video' : 'image',
      mediaTier: best.tier,
      mediaSource: best.source,
      mediaUrl: best.thumbnailUrl || best.url,
      videoUrl: best.kind === 'video' ? best.url : undefined,
      videoThumbnailUrl: best.thumbnailUrl,
      youtubeVideoId: best.youtubeVideoId,
      // R2: any winning YouTube video carries a card-friendly start window —
      // hunt picks bring the adapter's _ytStart; cheap-path picks (curated,
      // whose durations e11s01 guarantees) get the shared rule applied here.
      youtubeStart: youtubeStart ?? (best.youtubeVideoId ? cardFriendlyStartSec(best.durationSec) : undefined),
      attribution: best.attribution,
      caption: best.title,
    });
    return finish(resolved);
  }

  // 8. Fallback: the topic's own Wikipedia lead image (as harvested), or a
  //    last-chance Commons image. The license of a Wikipedia lead image is
  //    not verified here, so the attribution says exactly what is known.
  const safeFallbackUrl =
    fallbackImageUrl &&
    !isDead(fallbackImageUrl) &&
    !classifyUnsafeMedia({
      url: fallbackImageUrl,
      topicTitle: title,
      sensitiveSubject: opts.sensitiveSubject,
    })
      ? fallbackImageUrl
      : undefined;
  let imageUrl = safeFallbackUrl;
  let attribution = 'Via Wikipedia';
  let mediaSource = 'Wikipedia';

  if (!imageUrl) {
    const commons = await runAdapter(commonsAdapter, profile, { signal: new AbortController().signal, rungsLeft: 1 }, perAdapterTimeout);
    pushStep(trace, commons.step);
    const excludeSet = opts.excludeKeys?.length ? new Set(opts.excludeKeys) : null;
    const img = commons.candidates.find(
      (c) =>
        c.kind === 'image' &&
        (!excludeSet || !c.keys.some((k) => excludeSet.has(k))) &&
        !c.keys.some((k) => isDead(k)) &&
        !classifyUnsafeMedia({
          url: c.url,
          title: c.title,
          description: c.description,
          categories: c.categories,
          topicTitle: title,
          sensitiveSubject: opts.sensitiveSubject,
        })
    );
    if (img) {
      imageUrl = img.thumbnailUrl || img.url;
      attribution = img.attribution;
      mediaSource = 'Wikimedia Commons Archive';
    }
  }

  if (imageUrl) {
    const resolved = cacheAndReturn({
      mediaType: 'image',
      mediaTier: 4,
      mediaSource,
      mediaUrl: imageUrl,
      attribution,
      caption: title,
    });
    return finish(resolved);
  }

  // 9. Genuine miss: text-dominant, recorded as 'no_media' (Phase 1.1/1.2).
  const resolved = cacheAndReturn({
    mediaType: 'text_dominant',
    mediaTier: 4,
    mediaSource: 'Wikipedia',
    mediaUrl: undefined,
    attribution: 'Via Wikipedia',
    caption: title,
    pacingReason: 'no_media',
  });
  return finish(resolved);
}

/**
 * One cascade, many ranked answers (specs/tech-architecture/media-video-policy.md).
 *
 * `resolveMediaForCard()` collapses the cascade into a single winner, which is
 * what the hook card needs — but a deck has 5–10 fact slides, and calling it
 * once per slide would multiply the upstream spend by the deck size. This
 * returns the gated + ranked candidate LIST instead, so a gap-filling pass
 * spends one fan-out per topic and hands each empty slide a DISTINCT asset
 * (the client suppresses a fact slide that repeats the hook's image).
 *
 * Same hard gates, same scoring, same trace log as the resolver.
 */
export async function searchMediaCandidates(
  title: string,
  category: string,
  opts: ResolveOptions & { includeExpensive?: boolean } = {},
  limit = 8
): Promise<{ candidates: GatedCandidate[]; profile: TopicProfile; trace: ResolutionTrace }> {
  const mode: ResolveMode = opts.mode ?? 'ingest';
  const videosEnabled = isVideosEnabled();
  const effectiveOpts: ResolveOptions = videosEnabled
    ? opts
    : { ...opts, kinds: ['image'] };
  const t0 = Date.now();
  const deadUrls = getFailedUrls();
  const profile = buildTopicProfile(title, category, opts.contextText, opts);
  const trace: ResolutionTrace = {
    title,
    category,
    mode,
    outcome: 'image',
    totalMs: 0,
    steps: [],
  };

  const controller = new AbortController();
  const overallDeadline = mode === 'ingest' ? 8000 : 5000;
  const perAdapterTimeout = mode === 'ingest' ? 8000 : 4500;
  const timer = setTimeout(() => controller.abort(), overallDeadline);
  const rungsLeft = mode === 'ingest' ? 3 : 2;

  const entityPromise = resolveEntity(profile.disambiguator ? profile.title : profile.clean, { force: false }).catch(() => null);
  const adapters = applicableAdapters(profile);
  const results = await Promise.all(
    adapters.map((a) =>
      runAdapter(a, profile, { signal: controller.signal, rungsLeft, mode }, perAdapterTimeout)
    )
  );

  // Structured-data lookups once the entity is known (P18/P10 + depicts).
  const entity = await Promise.race([
    entityPromise,
    new Promise<null>((r) => setTimeout(r, 1200, () => r(null))),
  ]);
  if (entity) {
    profile.qid = entity.qid;
    profile.instanceOf = entity.instanceOf;
    profile.commonsCategory = entity.commonsCategory;
    profile.p18Image = entity.p18Image;
    profile.p10Video = entity.p10Video;
    profile.depicts = entity.depicts;
  }
  if (profile.p18Image || profile.p10Video || profile.depicts?.length || profile.commonsCategory) {
    const entityMedia = await lookupEntityMedia(profile, { signal: controller.signal, rungsLeft: 1 }).catch(() => []);
    if (entityMedia.length > 0) {
      results.push({
        step: {
          tier: 1,
          source: 'commons_entity',
          status: 'hit',
          candidates: entityMedia.length,
          rejected: [],
          ms: 0,
        },
        candidates: entityMedia,
      });
    }
  }

  // Optional expensive tier (only when the caller wants footage for this deck).
  if (videosEnabled && opts.includeExpensive) {
    if (youtubeSpendAllowed(mode, opts.youtubePriority)) {
      results.push(
        await runAdapter(youtubeAdapter, profile, { signal: new AbortController().signal, rungsLeft: 1, mode }, 15000)
      );
    }
    if (pixabaySpendAllowed(mode, opts.youtubePriority)) {
      results.push(
        await runAdapter(pixabayAdapter, profile, { signal: new AbortController().signal, rungsLeft: 1, mode }, 15000)
      );
    }
  }
  clearTimeout(timer);

  for (const r of results) pushStep(trace, r.step);

  const gated = (
    await filterUnjudgedVideos(
      dropExcluded(
        gateAndScore(results.flatMap((r) => r.candidates), profile, {
          deadUrls,
          topicTitle: title,
          sensitiveSubject: opts.sensitiveSubject,
        }),
        effectiveOpts
      ),
      profile
    )
  ).slice(0, Math.max(1, limit));

  trace.outcome = gated.length > 0 ? (gated[0].kind === 'video' ? 'video' : 'image') : 'text_dominant';
  trace.finalTier = gated[0]?.tier;
  trace.finalSource = gated[0]?.source;
  trace.totalMs = Date.now() - t0;
  appendResolutionTraceLog(trace, 'gap-search');

  return { candidates: gated, profile, trace };
}

/**
 * Builds the TopicProfile (Phase 2.1 / 3 / 6): normalized query ladder
 * inputs, aliases (filled by the caller after the parallel lookup), and the
 * Wikidata entity when already persisted on the card.
 */
function buildTopicProfile(
  title: string,
  category: string,
  topicContext: string | undefined,
  opts: ResolveOptions
): TopicProfile {
  const norm = normalizeTopic(title);
  return {
    title,
    category,
    clean: norm.clean,
    disambiguator: norm.disambiguator,
    tokens: norm.tokens,
    aliases: norm.aliases,
    summary: topicContext,
    qid: opts.qid,
    instanceOf: opts.instanceOf,
    commonsCategory: opts.commonsCategory,
    youtubePriority: opts.youtubePriority,
  };
}
