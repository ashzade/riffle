/**
 * Wikimedia Commons adapter (Tier 1 video / Tier 4 image).
 * Migrated from server/mediaResolver.ts (specs/tech-architecture/media-video-policy.md Phase 6.0)
 * with the Phase 2.1 query ladder and Phase 4 quality-tag rung added.
 */

import { MediaCandidate, TopicProfile } from '../types.js';
import { AdapterBudget, fetchJson, keysFor, MediaSourceAdapter } from './index.js';
import { normalizeLicense, meetsKindFloor } from '../mediaScoring.js';
import { buildQueryLadder, nameCoverage, passesDisambiguatorGate, passesVideoDisambiguatorGate, tokenizeTopic } from '../mediaQuery.js';

const API = 'https://commons.wikimedia.org/w/api.php';

/** R5a (media-video-policy.md §3B): the name-coverage floor for Commons VIDEOS.
 *  Images keep the looser implicit behavior — the fallback ladder depends on
 *  accepting license-clean images. */
export const COMMONS_VIDEO_COVERAGE_GATE = 0.5;

interface CommonsPage {
  title?: string;
  missing?: string;
  imageinfo?: Array<{
    url?: string;
    thumburl?: string;
    mime?: string;
    width?: number;
    height?: number;
    size?: number;
    duration?: number;
    extmetadata?: Record<string, { value?: string }>;
  }>;
  videoinfo?: Array<{
    duration?: number;
  }>;
}

function stripTags(html?: string): string {
  return (html || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * Parses the Commons `Length` extmetadata value into whole seconds.
 * Commons reports video Length as decimal seconds ("1500.24"), but colon
 * clock formats ("25:00", "1:02:03") also occur. Anything malformed is
 * undefined — the shared R1 gate then rejects the video rather than serving
 * a video of unknown length (media-video-policy.md R1/R3).
 */
export function parseCommonsLength(raw?: string | null): number | undefined {
  const s = (raw || '').trim();
  if (!s) return undefined;
  if (/^\d+(\.\d+)?$/.test(s)) {
    const secs = Number(s);
    return Number.isFinite(secs) && secs >= 0 ? Math.floor(secs) : undefined;
  }
  const m = s.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/);
  if (m) {
    // Non-participating capture groups are `undefined` in the match array —
    // drop them so "25:00" (MM:SS) isn't mistaken for a 3-part clock.
    const parts = [m[1], m[2], m[3]].filter((p): p is string => p !== undefined).map(Number);
    const secs = parts.length === 3
      ? parts[0] * 3600 + parts[1] * 60 + parts[2]
      : parts[0] * 60 + parts[1];
    return secs >= 0 ? secs : undefined;
  }
  return undefined;
}

async function searchCommons(
  query: string,
  opts: { fileType?: 'video' | 'image'; limit?: number; incategory?: string },
  ctx: AdapterBudget
): Promise<CommonsPage[]> {
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: `${query} ${opts.fileType ? `filetype:${opts.fileType}` : ''} ${opts.incategory ? `incategory:${opts.incategory}` : ''}`.trim(),
    gsrnamespace: '6',
    gsrlimit: String(opts.limit ?? 10),
    prop: 'imageinfo|videoinfo',
    iiprop: 'url|mime|size|extmetadata',
    viprop: 'url|mime|size|extmetadata',
    iiurlwidth: '960',
    format: 'json',
    origin: '*',
  });
  const data = await fetchJson(`${API}?${params.toString()}`, { signal: ctx.signal, timeoutMs: 8000 });
  return Object.values(data?.query?.pages || {}) as CommonsPage[];
}

/** Direct lookup of known Commons file titles (Phase 3.2: the entity's P18/P10). */
async function searchCommonsByTitles(titles: string[], ctx: AdapterBudget): Promise<CommonsPage[]> {
  const params = new URLSearchParams({
    action: 'query',
    titles: titles.join('|'),
    prop: 'imageinfo|videoinfo',
    iiprop: 'url|mime|size|extmetadata',
    viprop: 'url|mime|size|extmetadata',
    iiurlwidth: '960',
    format: 'json',
    origin: '*',
  });
  const data = await fetchJson(`${API}?${params.toString()}`, { signal: ctx.signal, timeoutMs: 8000 });
  return (Object.values(data?.query?.pages || {}) as CommonsPage[]).filter((p) => !p.missing);
}

function pageToCandidate(
  page: CommonsPage,
  topic: TopicProfile,
  kind: 'video' | 'image',
  query: string,
  rung: number,
  rank: number,
  qualityBoost: boolean,
  trusted = false
): MediaCandidate | null {
  const info = page.imageinfo?.[0];
  if (!info?.url) return null;

  const disambTokens = topic.disambiguator ? tokenizeTopic(topic.disambiguator) : [];

  const filename = (page.title || '').replace(/^File:/i, '').replace(/\.[a-z0-9]+$/i, '');
  const licenseRaw = info.extmetadata?.LicenseShortName?.value || '';
  const lic = normalizeLicense(licenseRaw);
  if (!lic.ok) return null;

  const artist = stripTags(info.extmetadata?.Artist?.value);
  const description = stripTags(info.extmetadata?.ImageDescription?.value);
  const categories = (info.extmetadata?.Categories?.value || '')
    .split(/[|,]/)
    .map((s) => s.replace(/<[^>]*>/g, '').trim())
    .filter(Boolean);

  const titleAndCats = `${filename} ${categories.join(' ')}`;
  const coverageText = kind === 'video' && !trusted ? titleAndCats : `${filename} ${description}`;
  const { coverage, bonus, matchedDisamb } = nameCoverage(coverageText, topic.tokens, disambTokens);
  // Relevance is a hard gate for VIDEO (off-topic footage is the main hazard);
  // for images it feeds the score only, preserving the old fallback behavior
  // where the first license-clean image was accepted. `trusted` (the entity's
  // own P18/P10 media) is exempt from the name gate — it is definitionally on-topic.
  if (!trusted && kind === 'video' && coverage < COMMONS_VIDEO_COVERAGE_GATE) return null; // relevance_name gate (R5a)
  // R5b: the disambiguator is a hard requirement for non-trusted Commons
  // media (both videos and images) — an empty-tokenized disambiguator
  // (stopword-only) must not mass-reject.
  if (!trusted) {
    if (kind === 'video') {
      if (!passesVideoDisambiguatorGate(topic.disambiguator, titleAndCats)) return null;
    } else if (!passesDisambiguatorGate(disambTokens, matchedDisamb)) {
      return null;
    }
  }

  const isVideoMime = (info.mime || '').startsWith('video/');
  const isVideoExt = /\.(webm|mp4|ogv|ogg|mov)$/i.test(info.url);
  if (kind === 'video' && !isVideoMime && !isVideoExt) return null;
  if (kind === 'image' && info.mime && !info.mime.startsWith('image/')) return null;

  return {
    source: 'commons',
    tier: kind === 'video' ? 1 : 4,
    kind,
    url: info.url,
    thumbnailUrl: info.thumburl || info.url,
    width: info.width,
    height: info.height,
    // R3: Commons frequently omits extmetadata.Length on valid videos while
    // populating videoinfo[].duration — read videoinfo/imageinfo duration
    // first, falling back to extmetadata.Length. Absent stays undefined →
    // rejected for videos (R1), ignored for images.
    durationSec:
      kind === 'video'
        ? (() => {
            const rawDur = page.videoinfo?.[0]?.duration ?? info.duration;
            if (typeof rawDur === 'number' && Number.isFinite(rawDur) && rawDur >= 0) {
              return Math.floor(rawDur);
            }
            return parseCommonsLength(info.extmetadata?.Length?.value);
          })()
        : undefined,
    title: filename,
    description: description || undefined,
    categories,
    license: lic.spdx,
    attribution: artist
      ? `${artist} · ${licenseRaw || lic.spdx} · via Wikimedia Commons`
      : `Wikimedia Commons · ${licenseRaw || lic.spdx}`,
    features: {
      relevance: Math.min(1, coverage + bonus),
      quality: qualityBoost ? 0.8 : 0.4,
      visual: 0, // filled by computeVisualScore in gateAndScore
    },
    provenance: { query, rung, rank },
    keys: keysFor(info.url, [info.thumburl]),
  };
}

export const commonsAdapter: MediaSourceAdapter = {
  id: 'commons',
  tier: 1,
  kinds: ['video', 'image'] as ('video' | 'image')[],
  applies: () => true, // general source — routed for everything
  rateLimit: { qps: 2 },

  async search(topic: TopicProfile, ctx: AdapterBudget): Promise<MediaCandidate[]> {
    const ladder = buildQueryLadder(
      { clean: topic.clean, disambiguator: topic.disambiguator, tokens: topic.tokens, aliases: topic.aliases },
      { alias: topic.aliases[0], parent: topic.commonsCategory, maxRungs: 2 }
    );

    const out: MediaCandidate[] = [];

    // R7 (media-video-policy.md §3B): when the entity has a Commons category,
    // scope the FIRST video query with incategory: before the plain ladder.
    // Guarded by rungsLeft > 1 — the resolver's image-fallback call comes in
    // with rungsLeft: 1 and must keep its only rung for the image ladder.
    if (topic.commonsCategory && ctx.rungsLeft > 1) {
      ctx.rungsLeft -= 1;
      const scopedQuery = ladder[0];
      const incategory = topic.commonsCategory.replace(/^Category:/i, '');
      const scopedPages = await searchCommons(scopedQuery, { fileType: 'video', limit: 8, incategory }, ctx).catch(() => []);
      scopedPages.forEach((p, i) => {
        const c = pageToCandidate(p, topic, 'video', scopedQuery, -2, i, false);
        if (c) out.push(c);
      });
    }

    for (let rung = 0; rung < ladder.length && ctx.rungsLeft > 0 && out.length === 0; rung++) {
      const query = ladder[rung];
      ctx.rungsLeft -= 1;
      const [videoPages, imagePages] = await Promise.all([
        searchCommons(query, { fileType: 'video', limit: 8 }, ctx).catch(() => []),
        searchCommons(query, { limit: 10 }, ctx).catch(() => []),
      ]);
      videoPages.forEach((p, i) => {
        const c = pageToCandidate(p, topic, 'video', query, rung, i, false);
        if (c) out.push(c);
      });
      imagePages.forEach((p, i) => {
        const c = pageToCandidate(p, topic, 'image', query, rung, i, false);
        if (c) out.push(c);
      });
      if (out.length > 0) break; // stop at the first rung that yields candidates
    }

    // Phase 4 "Quality tags": a separate rung for Featured/Quality/Valued
    // images — a boost, never a hard requirement.
    if (ctx.rungsLeft > 0 && out.every((c) => c.kind === 'video')) {
      ctx.rungsLeft -= 1;
      const query = ladder[0];
      const featured = await searchCommons(
        `${query} incategory:Featured pictures`,
        { limit: 5 },
        ctx
      ).catch(() => []);
      featured.forEach((p, i) => {
        const c = pageToCandidate(p, topic, 'image', query, 9, i, true);
        if (c) out.push(c);
      });
    }

    return out;
  },
};

/**
 * Structured-data media lookup (Phase 3.2). Called by the resolver AFTER the
 * Wikidata entity is known (it runs in parallel with the query-ladder fan-out,
 * so the adapter's own search() can't see the entity yet). Two parts:
 *   1. Direct lookup of the entity's own P18 (image) / P10 (video) — the
 *      highest-precision media available; relevance is trusted (exempt from
 *      the name gate) because it is definitionally the subject's media.
 *   2. A structured search rung using `depicts` (P180) labels and/or the
 *      entity's Commons category (incategory:) — a boost, never a hard req.
 */
export async function lookupEntityMedia(
  topic: TopicProfile,
  ctx: AdapterBudget
): Promise<MediaCandidate[]> {
  const out: MediaCandidate[] = [];

  // 1. The entity's own media.
  const titles: string[] = [];
  if (topic.p18Image) titles.push(`File:${topic.p18Image}`);
  if (topic.p10Video) titles.push(`File:${topic.p10Video}`);
  if (titles.length > 0) {
    const pages = await searchCommonsByTitles(titles, ctx).catch(() => []);
    pages.forEach((p, i) => {
      const info0 = p.imageinfo?.[0];
      const isVideo = (info0?.mime || '').startsWith('video/');
      // R6 (media-video-policy.md §3B): a P10 VIDEO is not a privileged winner.
      // Unknown or below-floor dimensions are rejected here (adapter-side, like
      // R3): the candidate carries no `trusted` flag downstream and the shared
      // floor fails open for all kinds (mediaScoring.ts meetsKindFloor).
      if (isVideo && !meetsKindFloor('video', info0?.width, info0?.height)) return;
      if (isVideo && !(Number(info0?.width) > 0 && Number(info0?.height) > 0)) return;
      const c = pageToCandidate(p, topic, isVideo ? 'video' : 'image', 'entity', -1, i, true, true);
      if (c) {
        // R6: only the P18 image keeps forced relevance; P10 videos must clear
        // the video-prefer floor on computed score.
        if (!isVideo) c.features.relevance = 1; // the entity's own image
        out.push(c);
      }
    });
  }

  // 2. Structured depicts / category rung.
  if (ctx.rungsLeft > 0 && (topic.depicts?.length || topic.commonsCategory)) {
    ctx.rungsLeft -= 1;
    const query = topic.depicts?.length ? `${topic.depicts[0]} ${topic.clean}` : topic.clean;
    const incategory = topic.commonsCategory?.replace(/^Category:/i, '');
    const pages = await searchCommons(query, { incategory, limit: 8 }, ctx).catch(() => []);
    pages.forEach((p, i) => {
      const c = pageToCandidate(p, topic, 'image', query, 8, i, false);
      if (c) out.push(c);
    });
  }

  return out;
}
