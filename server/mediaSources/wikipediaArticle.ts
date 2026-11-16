/**
 * Phase 3.3 & Phase 4: Article-embedded media adapter + REST media-list / Action API
 * gallery extractor (`fetchArticleMedia`), plus lead-image visual evaluation.
 */

import { getMediaFlags } from '../mediaConfig.js';
import { computeVisualScore, FILENAME_NOISE_REGEX, isLeadImageInteresting, meetsResolutionFloor } from '../mediaQualityFilters.js';
import { isMediaReported } from '../reportedMediaStore.js';
import { normalizeLicense } from './license.js';
import { enqueueAdapterCall, fetchWithTimeout } from './rateLimit.js';
import { AdapterSearchContext, AdapterSearchResult, MediaCandidate, MediaSourceAdapter, TopicProfile } from './types.js';

const WIKIMEDIA_USER_AGENT =
  'Riffle/1.0 (Educational Public Domain Archive Viewer; https://wikipedia.org; mailto:contact@riffle.local)';

export interface ArticleMediaItem {
  url: string;
  videoUrl?: string;
  thumbnailUrl?: string;
  attribution: string;
  caption: string;
  filename?: string;
  section?: string;
  type: 'image' | 'video' | 'audio';
  showInGallery: boolean;
  width?: number;
  height?: number;
  visualScore: number;
  license: string;
}

function stripTags(html: string): string {
  return (html || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

function fileTitleFromUrl(rawUrl: string): string {
  try {
    const clean = decodeURIComponent(rawUrl.split('?')[0]);
    const parts = clean.split('/').filter(Boolean);
    const thumbIdx = parts.indexOf('thumb');
    const name = thumbIdx >= 0 && parts.length >= 2 ? parts[parts.length - 2] : parts[parts.length - 1];
    return (name || '').replace(/^\d+px-/, '').replace(/\.[a-z0-9]+$/i, '');
  } catch {
    return '';
  }
}

/**
 * Phase 3.3: Fetches article-embedded media via Wikimedia REST `media-list`
 * endpoint first, falling back to Action API `prop=images` + `imageinfo`.
 */
export async function fetchArticleMedia(
  pageTitle: string,
  options: {
    excludeUrl?: string;
    limit?: number;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    deadUrls?: Set<string>;
  } = {}
): Promise<ArticleMediaItem[]> {
  const limit = options.limit ?? 14;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 4500;
  const deadUrls = options.deadUrls;
  const flags = getMediaFlags();

  const itemsOut: ArticleMediaItem[] = [];
  const seenFilenames = new Set<string>();

  const isDeadOrReported = (u?: string) =>
    Boolean(u && (isMediaReported(u) || (deadUrls && deadUrls.has(u))));

  // 1. Try Wikipedia REST media-list (returns section headings + captions + video/image items)
  if (flags.articleMedia) {
    try {
      const restUrl = `https://en.wikipedia.org/api/rest_v1/page/media-list/${encodeURIComponent(pageTitle)}`;
      const res = await enqueueAdapterCall('wikipedia_rest', 6, () =>
        fetchWithTimeout(restUrl, {
          timeoutMs,
          headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
          fetchImpl,
        })
      );
      if (res.response?.ok) {
        const data = await res.response.json().catch(() => null);
        const list = Array.isArray(data?.items) ? data.items : [];
        const fileTitlesToVerify: string[] = [];
        const metaByTitle = new Map<string, { section?: string; caption?: string; showInGallery: boolean; type: 'image' | 'video' | 'audio'; src?: string }>();

        for (const item of list) {
          const type: 'image' | 'video' | 'audio' =
            item?.type === 'video' ? 'video' : item?.type === 'audio' ? 'audio' : 'image';
          if (type === 'audio') continue;
          if (item?.showInGallery === false && type !== 'video') continue;

          const rawTitle = String(item?.title || '');
          const cleanName = rawTitle.replace(/^File:/i, '').trim();
          if (!cleanName || FILENAME_NOISE_REGEX.test(cleanName)) continue;

          const srcsetBest = Array.isArray(item?.srcset) && item.srcset.length > 0
            ? item.srcset[item.srcset.length - 1]?.src
            : item?.original?.source || item?.src;
          const absSrc = typeof srcsetBest === 'string' && srcsetBest.startsWith('//')
            ? `https:${srcsetBest}`
            : srcsetBest;

          const fileKey = `File:${cleanName}`;
          if (!metaByTitle.has(fileKey)) {
            metaByTitle.set(fileKey, {
              section: typeof item?.section_id === 'number' || typeof item?.section === 'string'
                ? String(item?.section || '')
                : undefined,
              caption: stripTags(item?.caption?.text || item?.caption?.html || ''),
              showInGallery: item?.showInGallery !== false,
              type,
              src: absSrc,
            });
            fileTitlesToVerify.push(fileKey);
          }
          if (fileTitlesToVerify.length >= limit * 2) break;
        }

        if (fileTitlesToVerify.length > 0) {
          const infoUrl =
            `https://commons.wikimedia.org/w/api.php?action=query&titles=${encodeURIComponent(fileTitlesToVerify.join('|'))}` +
            `&prop=imageinfo|categories&iiurlwidth=960&iiprop=url|mime|size|extmetadata&cllimit=8&format=json&formatversion=2&origin=*`;
          const infoRes = await enqueueAdapterCall('commons', 4, () =>
            fetchWithTimeout(infoUrl, {
              timeoutMs,
              headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
              fetchImpl,
            })
          );
          if (infoRes.response?.ok) {
            const infoData = await infoRes.response.json().catch(() => null);
            for (const p of infoData?.query?.pages || []) {
              const ii = p?.imageinfo?.[0];
              if (!ii) continue;
              const pageFileTitle = String(p.title || '');
              const meta = metaByTitle.get(pageFileTitle) || metaByTitle.get(pageFileTitle.replace(/\s+/g, '_'));

              const mime = String(ii.mime || '').toLowerCase();
              const isVid = mime.startsWith('video/') || mime === 'application/ogg' || /\.(webm|mp4|ogv|ogg)$/i.test(String(ii.url || ''));
              const kind: 'video' | 'image' = isVid ? 'video' : 'image';
              if (mime.startsWith('audio/')) continue;

              const rawLicense = ii.extmetadata?.LicenseShortName?.value || '';
              const lic = normalizeLicense(rawLicense, ii.extmetadata?.LicenseUrl?.value);
              if (rawLicense && !lic.ok) continue;

              const primaryUrl = isVid ? ii.url : (ii.thumburl || ii.url);
              const thumbUrl = ii.thumburl || ii.url;
              if (!primaryUrl || primaryUrl === options.excludeUrl || isDeadOrReported(primaryUrl) || isDeadOrReported(thumbUrl)) {
                continue;
              }
              if (!meetsResolutionFloor(ii, kind)) continue;

              const fname = pageFileTitle.replace(/^File:/i, '').replace(/\.[a-z0-9]+$/i, '');
              const visual = computeVisualScore({
                url: primaryUrl,
                filename: fname,
                mime,
                width: Number(ii.width) || undefined,
                height: Number(ii.height) || undefined,
                description: meta?.caption || stripTags(ii.extmetadata?.ImageDescription?.value || ''),
              });
              if (!isVid && !visual.passed) continue;

              const artist = stripTags(ii.extmetadata?.Artist?.value || '');
              const desc = meta?.caption || stripTags(ii.extmetadata?.ImageDescription?.value || '');
              const licenseLabel = lic.ok ? lic.label : 'Public Domain';
              const normName = fname.toLowerCase();
              if (seenFilenames.has(normName)) continue;
              seenFilenames.add(normName);

              itemsOut.push({
                url: thumbUrl,
                videoUrl: isVid ? ii.url : undefined,
                thumbnailUrl: thumbUrl,
                attribution: artist
                  ? `${artist} · ${licenseLabel} · via Wikimedia Commons`
                  : `Wikimedia Commons / ${licenseLabel}`,
                caption: desc.slice(0, 180) || fname,
                filename: fname,
                section: meta?.section,
                type: kind,
                showInGallery: meta?.showInGallery ?? true,
                width: Number(ii.width) || undefined,
                height: Number(ii.height) || undefined,
                visualScore: isVid ? Math.max(0.8, visual.score) : visual.score,
                license: lic.ok ? lic.spdx : 'PD',
              });
              if (itemsOut.length >= limit) break;
            }
          }
        }
      }
    } catch {
      // Fall back to Action API below
    }
  }

  if (itemsOut.length >= limit) return itemsOut;

  // 2. Action API fallback (prop=images + prop=imageinfo) — always preserves legacy behavior & fills gaps
  try {
    const imagesUrl =
      `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(pageTitle)}` +
      `&prop=images&imlimit=${limit * 3}&format=json&formatversion=2&origin=*`;
    const res = await enqueueAdapterCall('wikipedia', 6, () =>
      fetchWithTimeout(imagesUrl, {
        timeoutMs,
        headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
        fetchImpl,
      })
    );
    if (!res.response?.ok) return itemsOut;
    const data = await res.response.json();

    const titles: string[] = (data?.query?.pages?.[0]?.images || [])
      .map((im: { title: string }) => im.title)
      .filter((t: string) => /^File:/i.test(t) && !FILENAME_NOISE_REGEX.test(t))
      .slice(0, limit * 3);
    if (titles.length === 0) return itemsOut;

    const infoUrl =
      `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(titles.join('|'))}` +
      `&prop=imageinfo&iiurlwidth=960&iiprop=url|mime|size|extmetadata&format=json&formatversion=2&origin=*`;
    const infoRes = await enqueueAdapterCall('wikipedia', 6, () =>
      fetchWithTimeout(infoUrl, {
        timeoutMs,
        headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
        fetchImpl,
      })
    );
    if (!infoRes.response?.ok) return itemsOut;
    const infoData = await infoRes.response.json();

    for (const p of infoData?.query?.pages || []) {
      const ii = p.imageinfo?.[0];
      if (!ii) continue;
      const mime = String(ii.mime || '').toLowerCase();
      const isVid = mime.startsWith('video/') || mime === 'application/ogg';
      if (!isVid && mime && !mime.startsWith('image/')) continue;

      const rawLicense = ii.extmetadata?.LicenseShortName?.value || '';
      const lic = normalizeLicense(rawLicense, ii.extmetadata?.LicenseUrl?.value);
      if (rawLicense && !lic.ok) continue;

      const url: string | undefined = ii.thumburl || ii.url;
      if (!url || url === options.excludeUrl || isDeadOrReported(url) || isDeadOrReported(ii.url)) continue;
      if (!meetsResolutionFloor(ii, isVid ? 'video' : 'image')) continue;

      const fname = String(p.title || '').replace(/^File:/i, '').replace(/\.[a-z0-9]+$/i, '');
      const normName = fname.toLowerCase();
      if (seenFilenames.has(normName)) continue;

      const artist = stripTags(ii.extmetadata?.Artist?.value || '');
      const desc = stripTags(ii.extmetadata?.ImageDescription?.value || '');
      const visual = computeVisualScore({
        url,
        filename: fname,
        mime,
        width: Number(ii.width) || undefined,
        height: Number(ii.height) || undefined,
        description: desc,
      });
      if (!isVid && !visual.passed) continue;

      seenFilenames.add(normName);
      const licenseLabel = lic.ok ? lic.label : 'Public Domain';
      itemsOut.push({
        url,
        videoUrl: isVid ? ii.url : undefined,
        thumbnailUrl: url,
        attribution: artist
          ? `${artist} · ${licenseLabel} · via Wikimedia Commons`
          : `Wikimedia Commons / ${licenseLabel}`,
        caption: desc.slice(0, 180) || fname,
        filename: fname,
        type: isVid ? 'video' : 'image',
        showInGallery: true,
        width: Number(ii.width) || undefined,
        height: Number(ii.height) || undefined,
        visualScore: isVid ? Math.max(0.8, visual.score) : visual.score,
        license: lic.ok ? lic.spdx : 'PD',
      });
      if (itemsOut.length >= limit) break;
    }
  } catch {
    // Return any REST items collected
  }

  return itemsOut;
}

/**
 * Adapter providing Tier 1 article-embedded videos & Tier 4 visual-checked article / lead images.
 */
export const wikipediaArticleAdapter: MediaSourceAdapter = {
  id: 'wikipedia_article',
  displayName: 'Wikipedia Article Media',
  tier: 4,
  kinds: ['video', 'image'],
  rateLimit: { qps: 5 },
  applies() {
    return true;
  },
  async search(topic: TopicProfile, ctx: AdapterSearchContext): Promise<AdapterSearchResult> {
    const candidates: MediaCandidate[] = [];
    const flags = getMediaFlags();

    // 1. Evaluate Wikipedia lead image if provided
    if (topic.fallbackImageUrl && !ctx.deadUrls.has(topic.fallbackImageUrl) && !isMediaReported(topic.fallbackImageUrl)) {
      const leadFilename = fileTitleFromUrl(topic.fallbackImageUrl);
      const visual = computeVisualScore({
        url: topic.fallbackImageUrl,
        filename: leadFilename,
        isPersonTopic: topic.isPersonTopic,
      });

      if (isLeadImageInteresting({ url: topic.fallbackImageUrl, filename: leadFilename, isPersonTopic: topic.isPersonTopic })) {
        candidates.push({
          source: 'wikipedia',
          tier: 4,
          kind: 'image',
          url: topic.fallbackImageUrl,
          title: topic.title,
          license: 'WIKIPEDIA-LEAD',
          spdx: 'WIKIPEDIA-LEAD',
          attribution: 'Via Wikipedia',
          features: {
            relevance: 0.85,
            quality: 0.65,
            visual: visual.score,
          },
          provenance: { query: topic.title, rung: 1, rank: 0 },
        });
      } else {
        ctx.traceStep?.reject('visual', leadFilename || 'lead_image');
      }
    }

    // 2. Fetch article-embedded media (videos become Tier 1, high-visual photos compete as Tier 4)
    if (flags.articleMedia) {
      const items = await fetchArticleMedia(topic.title, {
        limit: 8,
        fetchImpl: ctx.fetchImpl,
        timeoutMs: ctx.budget.timeoutMs,
        deadUrls: ctx.deadUrls,
      });
      ctx.traceStep?.addCandidateCount(items.length);

      items.forEach((item, idx) => {
        if (item.type === 'video' && item.videoUrl) {
          candidates.push({
            source: 'wikipedia_article',
            tier: 1,
            kind: 'video',
            url: item.videoUrl,
            thumbnailUrl: item.thumbnailUrl || item.url,
            width: item.width,
            height: item.height,
            title: item.caption || item.filename || topic.title,
            description: item.caption,
            license: item.license,
            spdx: item.license,
            attribution: item.attribution,
            features: {
              relevance: 0.92, // embedded directly in article by construction
              quality: 0.8,
              visual: Math.max(0.82, item.visualScore),
            },
            provenance: { query: topic.title, rung: 1, rank: idx },
          });
        } else if (item.type === 'image') {
          candidates.push({
            source: 'wikipedia_article',
            tier: 4,
            kind: 'image',
            url: item.url,
            thumbnailUrl: item.url,
            width: item.width,
            height: item.height,
            title: item.caption || item.filename || topic.title,
            description: item.caption,
            license: item.license,
            spdx: item.license,
            attribution: item.attribution,
            features: {
              relevance: 0.88,
              quality: item.width && item.height ? Math.min(1, 0.65 + (item.width * item.height) / 4_000_000) : 0.7,
              visual: item.visualScore,
            },
            provenance: { query: topic.title, rung: 1, rank: idx + 1 },
          });
        }
      });
    }

    return {
      candidates,
      status: candidates.length > 0 ? 'hit' : 'empty',
    };
  },
};
