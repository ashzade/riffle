/**
 * Phase 3.2 & 4: Wikimedia Commons structured + search adapter.
 *
 * Cascade order (highest precision first):
 *  1. Wikidata P10 (video) and P18 (image) filenames from resolved entity
 *  2. Commons structured depicts search: `filetype:video haswbstatement:P180=<QID>`
 *  3. P373 Commons category (and 1 level of subcategories), videos first then images
 *  4. Normalized query ladder (Phase 2) + Featured/Quality/Valued image rung
 */

import { getMediaFlags } from '../mediaConfig.js';
import { computeVisualScore, extractCommonsQualityTags, meetsResolutionFloor } from '../mediaQualityFilters.js';
import { computeTokenOverlapCoverage, normalizeTopic } from '../mediaQuery.js';
import { isMediaReported } from '../reportedMediaStore.js';
import { VideoTranscodeOption } from '../types.js';
import { normalizeLicense } from './license.js';
import { enqueueAdapterCall, fetchWithTimeout } from './rateLimit.js';
import { AdapterSearchContext, AdapterSearchResult, MediaCandidate, MediaSourceAdapter, TopicProfile } from './types.js';

const WIKIMEDIA_USER_AGENT =
  'Riffle/1.0 (Educational Public Domain Archive Viewer; https://wikipedia.org; mailto:contact@riffle.local)';

function stripHtmlTags(html: string): string {
  return (html || '')
    .replace(/\s*{{.*?}}.*?}}/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isVideoPage(info: any): boolean {
  const mime = String(info?.mime || '').toLowerCase();
  const url = String(info?.url || '').split('?')[0].toLowerCase();
  return mime.startsWith('video/') || mime === 'application/ogg' || /\.(webm|mp4|ogv|ogg)$/i.test(url);
}

function buildCommonsVideoTranscodes(info: any): VideoTranscodeOption[] | undefined {
  const derivatives = info?.derivatives;
  if (!Array.isArray(derivatives) || derivatives.length === 0) return undefined;
  const out: VideoTranscodeOption[] = [];
  for (const d of derivatives) {
    if (typeof d?.src !== 'string' || !d.src) continue;
    out.push({
      url: d.src,
      width: Number(d.width) || undefined,
      height: Number(d.height) || undefined,
      mime: typeof d.type === 'string' ? d.type : undefined,
      label: typeof d.shorttitle === 'string' ? d.shorttitle : undefined,
    });
  }
  return out.length > 0 ? out : undefined;
}

function parseCommonsCategories(page: any): string[] {
  const cats: string[] = [];
  if (Array.isArray(page?.categories)) {
    for (const c of page.categories) {
      if (typeof c?.title === 'string') {
        cats.push(c.title.replace(/^Category:/i, ''));
      }
    }
  }
  const metaCats = String(page?.imageinfo?.[0]?.extmetadata?.Categories?.value || '');
  if (metaCats) {
    for (const part of metaCats.split('|')) {
      const clean = part.trim();
      if (clean) cats.push(clean);
    }
  }
  return Array.from(new Set(cats));
}

function pageToCandidate(
  page: any,
  topic: TopicProfile,
  ctx: AdapterSearchContext,
  provenance: { query: string; rung: number; rank: number; precisionBoost?: number }
): MediaCandidate | null {
  const info = page?.imageinfo?.[0];
  if (!info || !info.url) return null;

  const pageTitle = String(page?.title || '').replace(/^File:/i, '');
  const isVid = isVideoPage(info);
  const kind: 'video' | 'image' = isVid ? 'video' : 'image';

  // Skip pure audio
  const mime = String(info?.mime || '').toLowerCase();
  if (mime.startsWith('audio/')) return null;

  const ext = info.extmetadata || {};
  const rawLicense = ext.LicenseShortName?.value || '';
  const lic = normalizeLicense(rawLicense, ext.LicenseUrl?.value);
  if (rawLicense && !lic.ok) {
    ctx.traceStep?.reject('license', pageTitle);
    return null;
  }

  // Resolution floor (kind-specific: 800x600 image, 640x360 video)
  if (!meetsResolutionFloor(info, kind)) {
    ctx.traceStep?.reject('resolution', pageTitle);
    return null;
  }

  const rawUrl = String(info.url);
  const thumb = String(info.thumburl || rawUrl);
  const primaryUrl = isVid ? rawUrl : thumb;

  if (
    ctx.deadUrls.has(rawUrl) ||
    ctx.deadUrls.has(thumb) ||
    isMediaReported(rawUrl) ||
    isMediaReported(thumb)
  ) {
    ctx.traceStep?.reject(isMediaReported(rawUrl) ? 'reported' : 'dead', pageTitle);
    return null;
  }

  const description = stripHtmlTags(ext.ImageDescription?.value || '');
  const categories = parseCommonsCategories(page);
  const artist = stripHtmlTags(ext.Artist?.value || '');

  // Duration preference for Commons video
  const durationSec = typeof info.duration === 'number' && info.duration > 0 ? Math.round(info.duration) : undefined;
  if (isVid && durationSec && durationSec > 600) {
    ctx.traceStep?.reject('duration', pageTitle);
    return null;
  }

  // Visual interestingness check
  const visual = computeVisualScore({
    url: primaryUrl,
    filename: pageTitle,
    mime,
    width: Number(info.width) || undefined,
    height: Number(info.height) || undefined,
    categories,
    description,
    isPersonTopic: topic.isPersonTopic,
  });

  if (!isVid && !visual.passed) {
    ctx.traceStep?.reject('visual', pageTitle);
    return null;
  }

  const coverage = computeTokenOverlapCoverage(topic.normalized, `${pageTitle} ${description} ${categories.join(' ')}`);
  const baseRelevance = Math.min(1, Math.max(coverage.coverage, provenance.precisionBoost ?? 0));

  // If pure text search (no structured P10/P18/P180/P373 provenance), require at least one clean token match
  if ((provenance.precisionBoost ?? 0) === 0 && coverage.matchedClean === 0 && topic.normalized.tokens.length > 0) {
    ctx.traceStep?.reject('relevance_name', pageTitle);
    return null;
  }

  // Quality score: resolution + Commons Featured/Quality tag + short duration bonus for videos
  const w = Number(info.width) || 0;
  const h = Number(info.height) || 0;
  let quality = w && h ? Math.min(1, 0.55 + Math.min(0.3, (w * h) / 4_000_000)) : 0.55;
  if (extractCommonsQualityTags(categories)) quality = Math.min(1, quality + 0.15);
  if (isVid && durationSec && durationSec <= 90) quality = Math.min(1, quality + 0.15);

  const licenseLabel = lic.ok ? lic.label : 'CC BY-SA';
  const attribution = artist
    ? `${artist}, ${licenseLabel}, via Wikimedia Commons`
    : `${licenseLabel}, via Wikimedia Commons`;

  return {
    source: 'commons',
    tier: isVid ? 1 : 4,
    kind,
    url: primaryUrl,
    thumbnailUrl: thumb,
    videoTranscodes: isVid ? buildCommonsVideoTranscodes(info) : undefined,
    width: w || undefined,
    height: h || undefined,
    durationSec,
    mime,
    title: pageTitle.replace(/\.[a-z0-9]+$/i, ''),
    description: description.slice(0, 240) || undefined,
    categories,
    license: lic.ok ? lic.spdx : 'CC-BY-SA',
    spdx: lic.ok ? lic.spdx : 'CC-BY-SA',
    attribution,
    features: {
      relevance: Number(baseRelevance.toFixed(4)),
      quality: Number(quality.toFixed(4)),
      visual: isVid ? Math.max(0.75, visual.score) : visual.score,
    },
    provenance: {
      query: provenance.query,
      rung: provenance.rung,
      rank: provenance.rank,
    },
  };
}

async function fetchCommonsPages(
  url: string,
  ctx: AdapterSearchContext,
  timeoutMs: number
): Promise<{ pages: any[]; status: 'ok' | 'timeout' | 'error' }> {
  const res = await enqueueAdapterCall('commons', 4, () =>
    fetchWithTimeout(url, {
      timeoutMs,
      parentSignal: ctx.signal,
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
      fetchImpl: ctx.fetchImpl,
    })
  );
  if (!res.response) {
    return { pages: [], status: res.timedOut ? 'timeout' : 'error' };
  }
  if (!res.response.ok) {
    return { pages: [], status: res.response.status >= 500 ? 'error' : 'ok' };
  }
  try {
    const data = await res.response.json();
    const rawPages = data?.query?.pages;
    const pages = Array.isArray(rawPages) ? rawPages : (Object.values(rawPages || {}) as any[]);
    return { pages, status: 'ok' };
  } catch {
    return { pages: [], status: 'error' };
  }
}

export const wikimediaCommonsAdapter: MediaSourceAdapter = {
  id: 'commons',
  displayName: 'Wikimedia Commons',
  tier: 1,
  kinds: ['video', 'image'],
  rateLimit: { qps: 4 },
  applies() {
    return true;
  },
  async search(topic: TopicProfile, ctx: AdapterSearchContext): Promise<AdapterSearchResult> {
    const flags = getMediaFlags();
    const candidates: MediaCandidate[] = [];
    const seenUrls = new Set<string>();
    const timeoutMs = ctx.budget.mode === 'ingest' ? Math.max(ctx.budget.timeoutMs, 7500) : ctx.budget.timeoutMs;
    let hadTimeout = false;
    let hadError = false;

    const addPages = (
      pages: any[],
      provenance: { query: string; rung: number; precisionBoost?: number }
    ) => {
      ctx.traceStep?.addCandidateCount(pages.length);
      pages.forEach((p, idx) => {
        const cand = pageToCandidate(p, topic, ctx, { ...provenance, rank: idx });
        if (cand && !seenUrls.has(cand.url)) {
          seenUrls.add(cand.url);
          candidates.push(cand);
        }
      });
    };

    // 1. Direct Wikidata entity P10 (videos) and P18 (images)
    if (flags.wikidata && topic.entity) {
      const entityFiles = [
        ...topic.entity.p10Videos.map((f) => `File:${f.replace(/^File:/i, '')}`),
        ...topic.entity.p18Images.map((f) => `File:${f.replace(/^File:/i, '')}`),
      ].slice(0, 6);

      if (entityFiles.length > 0) {
        const url =
          `https://commons.wikimedia.org/w/api.php?action=query&titles=${encodeURIComponent(entityFiles.join('|'))}` +
          `&prop=imageinfo|categories&iiprop=url|mime|size|extmetadata|derivatives&iiurlwidth=960&cllimit=10&format=json&formatversion=2&origin=*`;
        const { pages, status } = await fetchCommonsPages(url, ctx, timeoutMs);
        if (status === 'timeout') hadTimeout = true;
        if (status === 'error') hadError = true;
        addPages(pages, { query: `${topic.qid}:P10/P18`, rung: 0, precisionBoost: 0.92 });
      }
    }

    // 2. Structured depicts search: filetype:video haswbstatement:P180=<QID>
    if (flags.wikidata && topic.qid) {
      const p180Url =
        `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
        `&gsrsearch=${encodeURIComponent(`filetype:video haswbstatement:P180=${topic.qid}`)}` +
        `&gsrnamespace=6&gsrlimit=6&prop=imageinfo|categories&iiprop=url|mime|size|extmetadata|derivatives&iiurlwidth=960&cllimit=10&format=json&formatversion=2&origin=*`;
      const { pages, status } = await fetchCommonsPages(p180Url, ctx, timeoutMs);
      if (status === 'timeout') hadTimeout = true;
      if (status === 'error') hadError = true;
      addPages(pages, { query: `P180=${topic.qid}`, rung: 1, precisionBoost: 0.95 });
    }

    // 3. P373 Commons category (+ 1 subcategory level if needed), videos then images
    if (flags.wikidata && topic.commonsCategory && !candidates.some((c) => c.kind === 'video')) {
      const catTitle = `Category:${topic.commonsCategory.replace(/^Category:/i, '')}`;
      const catUrl =
        `https://commons.wikimedia.org/w/api.php?action=query&generator=categorymembers` +
        `&gcmtitle=${encodeURIComponent(catTitle)}&gcmtype=file&gcmlimit=12` +
        `&prop=imageinfo|categories&iiprop=url|mime|size|extmetadata|derivatives&iiurlwidth=960&cllimit=10&format=json&formatversion=2&origin=*`;
      const { pages, status } = await fetchCommonsPages(catUrl, ctx, timeoutMs);
      if (status === 'timeout') hadTimeout = true;
      if (status === 'error') hadError = true;
      addPages(pages, { query: catTitle, rung: 2, precisionBoost: 0.85 });

      // One level of subcategory search if no video found yet
      if (!candidates.some((c) => c.kind === 'video')) {
        const subUrl =
          `https://commons.wikimedia.org/w/api.php?action=query&list=categorymembers` +
          `&cmtitle=${encodeURIComponent(catTitle)}&cmtype=subcat&cmlimit=3&format=json&formatversion=2&origin=*`;
        const subRes = await enqueueAdapterCall('commons', 4, () =>
          fetchWithTimeout(subUrl, {
            timeoutMs: Math.min(timeoutMs, 3500),
            parentSignal: ctx.signal,
            headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
            fetchImpl: ctx.fetchImpl,
          })
        );
        if (subRes.response?.ok) {
          const subData = await subRes.response.json().catch(() => null);
          const firstSub = subData?.query?.categorymembers?.[0]?.title;
          if (firstSub) {
            const subFilesUrl =
              `https://commons.wikimedia.org/w/api.php?action=query&generator=categorymembers` +
              `&gcmtitle=${encodeURIComponent(firstSub)}&gcmtype=file&gcmlimit=8` +
              `&prop=imageinfo|categories&iiprop=url|mime|size|extmetadata|derivatives&iiurlwidth=960&cllimit=10&format=json&formatversion=2&origin=*`;
            const subFiles = await fetchCommonsPages(subFilesUrl, ctx, timeoutMs);
            addPages(subFiles.pages, { query: firstSub, rung: 2, precisionBoost: 0.8 });
          }
        }
      }
    }

    // 4. Query ladder for Commons videos (stop at first rung with accepted video)
    const ladder = topic.ladder.length > 0 ? topic.ladder : [{ query: normalizeTopic(topic.title).clean, rung: 1, reason: 'clean' as const }];
    for (const rung of ladder.slice(0, 3)) {
      if (candidates.some((c) => c.kind === 'video')) break;
      const vidUrl =
        `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
        `&gsrsearch=${encodeURIComponent(`${rung.query} filetype:video`)}&gsrnamespace=6&gsrlimit=6` +
        `&prop=imageinfo|categories&iiprop=url|mime|size|extmetadata|derivatives&iiurlwidth=960&cllimit=10&format=json&formatversion=2&origin=*`;
      const { pages, status } = await fetchCommonsPages(vidUrl, ctx, timeoutMs);
      if (status === 'timeout') hadTimeout = true;
      if (status === 'error') hadError = true;
      addPages(pages, { query: rung.query, rung: rung.rung });
    }

    // 5. Query ladder for Commons images + Featured/Quality/Valued tag rung (Phase 4)
    if (candidates.filter((c) => c.kind === 'image').length < 2) {
      const q = ladder[0].query;
      const qualityQuery = `${q} incategory:"Featured_pictures_on_Wikimedia_Commons" OR incategory:"Quality_images" OR incategory:"Valued_images"`;
      const qualityUrl =
        `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
        `&gsrsearch=${encodeURIComponent(qualityQuery)}&gsrnamespace=6&gsrlimit=4` +
        `&prop=imageinfo|categories&iiprop=url|mime|size|extmetadata&iiurlwidth=960&cllimit=10&format=json&formatversion=2&origin=*`;
      const { pages: qPages } = await fetchCommonsPages(qualityUrl, ctx, Math.min(timeoutMs, 4000));
      addPages(qPages, { query: `${q} [quality-tagged]`, rung: 1, precisionBoost: 0.65 });

      if (candidates.length === 0) {
        for (const rung of ladder.slice(0, 2)) {
          const imgUrl =
            `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
            `&gsrsearch=${encodeURIComponent(rung.query)}&gsrnamespace=6&gsrlimit=5` +
            `&prop=imageinfo|categories&iiprop=url|mime|size|extmetadata&iiurlwidth=960&cllimit=10&format=json&formatversion=2&origin=*`;
          const { pages, status } = await fetchCommonsPages(imgUrl, ctx, timeoutMs);
          if (status === 'timeout') hadTimeout = true;
          if (status === 'error') hadError = true;
          addPages(pages, { query: rung.query, rung: rung.rung });
          if (candidates.length > 0) break;
        }
      }
    }

    const status: AdapterSearchResult['status'] =
      candidates.length > 0 ? 'hit' : hadTimeout ? 'timeout' : hadError ? 'error' : 'empty';
    return { candidates, status };
  },
};
