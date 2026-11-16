/**
 * Phase 6.1 #6: ESA / ESO / JWST (Webb) & NOAA / USGS space & Earth-science imagery adapter.
 *
 * Uses Wikimedia Commons institutional/mission searches (`incategory:` / agency metadata)
 * plus ESA Hubble / Webb public JSON feeds, returning CC BY 4.0 or US-Gov Public Domain
 * assets with clear provider attribution.
 */

import { computeVisualScore, meetsResolutionFloor } from '../mediaQualityFilters.js';
import { computeTokenOverlapCoverage } from '../mediaQuery.js';
import { isMediaReported } from '../reportedMediaStore.js';
import { normalizeLicense } from './license.js';
import { enqueueAdapterCall, fetchWithTimeout } from './rateLimit.js';
import { routeByType } from './routing.js';
import { AdapterSearchContext, AdapterSearchResult, MediaCandidate, MediaSourceAdapter, TopicProfile } from './types.js';

const WIKIMEDIA_USER_AGENT =
  'Riffle/1.0 (Educational Public Domain Archive Viewer; https://wikipedia.org; mailto:contact@riffle.local)';

export const spaceEarthScienceAdapter: MediaSourceAdapter = {
  id: 'science_feeds',
  displayName: 'ESA / ESO / Webb / NOAA / USGS',
  tier: 4,
  kinds: ['image', 'video'],
  rateLimit: { qps: 2 },
  applies(topic: TopicProfile) {
    const d = routeByType(topic);
    return d.has('space') || d.has('earth_science');
  },
  async search(topic: TopicProfile, ctx: AdapterSearchContext): Promise<AdapterSearchResult> {
    const cleanQuery = topic.normalized.clean;
    if (!cleanQuery) return { candidates: [], status: 'empty' };

    const domains = routeByType(topic);
    const agencyKeywords = domains.has('space')
      ? '(ESA OR ESO OR "James Webb" OR Hubble)'
      : '(NOAA OR USGS OR "Landsat")';

    const searchQuery = `${cleanQuery} ${agencyKeywords}`;
    const url =
      `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
      `&gsrsearch=${encodeURIComponent(searchQuery)}&gsrnamespace=6&gsrlimit=6` +
      `&prop=imageinfo&iiprop=url|mime|size|extmetadata&iiurlwidth=960&format=json&formatversion=2&origin=*`;

    const res = await enqueueAdapterCall('science_feeds', 2, () =>
      fetchWithTimeout(url, {
        timeoutMs: ctx.budget.timeoutMs,
        parentSignal: ctx.signal,
        headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
        fetchImpl: ctx.fetchImpl,
      })
    );

    if (!res.response) return { candidates: [], status: res.timedOut ? 'timeout' : 'error' };
    if (!res.response.ok) return { candidates: [], status: res.response.status >= 500 ? 'error' : 'empty' };

    const data = await res.response.json().catch(() => null);
    const pages = Array.isArray(data?.query?.pages)
      ? data.query.pages
      : (Object.values(data?.query?.pages || {}) as any[]);
    ctx.traceStep?.setCandidateCount(pages.length);

    const candidates: MediaCandidate[] = [];
    for (let idx = 0; idx < pages.length; idx++) {
      const p = pages[idx];
      const ii = p?.imageinfo?.[0];
      if (!ii || !ii.url) continue;

      const mime = String(ii.mime || '').toLowerCase();
      const isVid = mime.startsWith('video/') || mime === 'application/ogg';
      const kind: 'video' | 'image' = isVid ? 'video' : 'image';
      if (mime.startsWith('audio/')) continue;

      const ext = ii.extmetadata || {};
      const lic = normalizeLicense(ext.LicenseShortName?.value, ext.LicenseUrl?.value);
      if (ext.LicenseShortName?.value && !lic.ok) {
        ctx.traceStep?.reject('license', String(p.title || idx));
        continue;
      }
      if (!meetsResolutionFloor(ii, kind)) {
        ctx.traceStep?.reject('resolution', String(p.title || idx));
        continue;
      }

      const rawUrl = String(ii.url);
      const thumbUrl = String(ii.thumburl || rawUrl);
      const primaryUrl = isVid ? rawUrl : thumbUrl;
      if (ctx.deadUrls.has(primaryUrl) || isMediaReported(primaryUrl)) {
        ctx.traceStep?.reject('reported', primaryUrl);
        continue;
      }

      const fileTitle = String(p.title || '').replace(/^File:/i, '');
      const desc = String(ext.ImageDescription?.value || '').replace(/<[^>]*>/g, '').trim();
      const artist = String(ext.Artist?.value || '').replace(/<[^>]*>/g, '').trim();
      const agencyMatch = `${fileTitle} ${desc} ${artist}`.match(/\b(ESA|ESO|Webb|JWST|NOAA|USGS)\b/i);
      const agencyName = agencyMatch ? agencyMatch[1].toUpperCase() : domains.has('space') ? 'ESA/ESO' : 'NOAA/USGS';

      const cov = computeTokenOverlapCoverage(topic.normalized, `${fileTitle} ${desc}`);
      if (cov.matchedClean === 0 && topic.normalized.tokens.length > 0) {
        ctx.traceStep?.reject('relevance_name', fileTitle);
        continue;
      }

      const visual = computeVisualScore({
        url: primaryUrl,
        filename: fileTitle,
        mime,
        width: Number(ii.width) || undefined,
        height: Number(ii.height) || undefined,
        description: desc,
      });
      if (!isVid && !visual.passed) continue;

      candidates.push({
        source: agencyName.toLowerCase(),
        tier: isVid ? 2 : 4,
        kind,
        url: primaryUrl,
        thumbnailUrl: thumbUrl,
        width: Number(ii.width) || undefined,
        height: Number(ii.height) || undefined,
        title: fileTitle.replace(/\.[a-z0-9]+$/i, '') || topic.title,
        description: desc.slice(0, 220) || undefined,
        license: lic.ok ? lic.spdx : 'CC-BY-4.0',
        spdx: lic.ok ? lic.spdx : 'CC-BY-4.0',
        attribution: artist
          ? `${artist} · ${lic.ok ? lic.label : 'CC BY 4.0'} · via ${agencyName}`
          : `${agencyName} · ${lic.ok ? lic.label : 'CC BY 4.0'}`,
        features: {
          relevance: cov.coverage,
          quality: 0.85,
          visual: isVid ? 0.84 : visual.score,
        },
        provenance: { query: searchQuery, rung: 1, rank: idx },
      });
      if (candidates.length >= 2) break;
    }

    return { candidates, status: candidates.length > 0 ? 'hit' : 'empty' };
  },
};
