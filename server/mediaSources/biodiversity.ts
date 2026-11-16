/**
 * Phase 6.1 #7: Biodiversity adapters (iNaturalist + GBIF) for species & taxon topics.
 * Requires research-grade observations and permissive licenses (CC0, CC-BY, CC-BY-SA).
 */

import { computeVisualScore } from '../mediaQualityFilters.js';
import { computeTokenOverlapCoverage } from '../mediaQuery.js';
import { isMediaReported } from '../reportedMediaStore.js';
import { normalizeLicense } from './license.js';
import { enqueueAdapterCall, fetchWithTimeout } from './rateLimit.js';
import { routeByType } from './routing.js';
import { AdapterSearchContext, AdapterSearchResult, MediaCandidate, MediaSourceAdapter, TopicProfile } from './types.js';

function isTaxonTopic(topic: TopicProfile): boolean {
  return routeByType(topic).has('taxon');
}

export const inaturalistAdapter: MediaSourceAdapter = {
  id: 'inaturalist',
  displayName: 'iNaturalist',
  tier: 4,
  kinds: ['image'],
  rateLimit: { qps: 2 },
  applies: isTaxonTopic,
  async search(topic: TopicProfile, ctx: AdapterSearchContext): Promise<AdapterSearchResult> {
    const cleanQuery = topic.normalized.clean;
    if (!cleanQuery) return { candidates: [], status: 'empty' };

    const url =
      `https://api.inaturalist.org/v1/observations?q=${encodeURIComponent(cleanQuery)}` +
      `&quality_grade=research&photos=true&photo_license=cc0,cc-by,cc-by-sa&per_page=5&order_by=votes`;
    const res = await enqueueAdapterCall('inaturalist', 2, () =>
      fetchWithTimeout(url, {
        timeoutMs: ctx.budget.timeoutMs,
        parentSignal: ctx.signal,
        headers: { Accept: 'application/json', 'User-Agent': 'Riffle/1.0' },
        fetchImpl: ctx.fetchImpl,
      })
    );
    if (!res.response) return { candidates: [], status: res.timedOut ? 'timeout' : 'error' };
    if (!res.response.ok) return { candidates: [], status: res.response.status >= 500 ? 'error' : 'empty' };

    const data = await res.response.json().catch(() => null);
    const observations = Array.isArray(data?.results) ? data.results : [];
    ctx.traceStep?.setCandidateCount(observations.length);

    const candidates: MediaCandidate[] = [];
    for (let idx = 0; idx < observations.length; idx++) {
      const obs = observations[idx];
      const photo = Array.isArray(obs?.photos) ? obs.photos[0] : undefined;
      if (!photo?.url) continue;

      const lic = normalizeLicense(photo?.license_code);
      if (!lic.ok) {
        ctx.traceStep?.reject('license', `inat:${photo?.id || idx}`);
        continue;
      }

      const largeUrl = String(photo.url).replace('/square.', '/large.').replace('/medium.', '/large.');
      if (ctx.deadUrls.has(largeUrl) || isMediaReported(largeUrl) || isMediaReported(`inat:${photo?.id}`)) {
        ctx.traceStep?.reject('reported', `inat:${photo?.id}`);
        continue;
      }

      const taxonName = String(obs?.taxon?.preferred_common_name || obs?.taxon?.name || obs?.species_guess || '');
      const sciName = String(obs?.taxon?.name || '');
      const cov = computeTokenOverlapCoverage(topic.normalized, `${taxonName} ${sciName}`);
      if (cov.matchedClean === 0 && topic.normalized.tokens.length > 0) {
        ctx.traceStep?.reject('relevance_name', taxonName || largeUrl);
        continue;
      }

      const origW = Number(photo?.original_dimensions?.width) || undefined;
      const origH = Number(photo?.original_dimensions?.height) || undefined;
      const visual = computeVisualScore({ url: largeUrl, width: origW, height: origH, description: taxonName });
      if (!visual.passed) continue;

      const observer = String(obs?.user?.name || obs?.user?.login || 'iNaturalist Observer');
      candidates.push({
        source: 'inaturalist',
        tier: 4,
        kind: 'image',
        url: largeUrl,
        thumbnailUrl: largeUrl,
        width: origW,
        height: origH,
        title: taxonName || topic.title,
        license: lic.spdx,
        spdx: lic.spdx,
        attribution: `${observer} · ${lic.label} · via iNaturalist`,
        features: {
          relevance: cov.coverage,
          quality: 0.82,
          visual: visual.score,
        },
        provenance: { query: cleanQuery, rung: 1, rank: idx },
      });
      if (candidates.length >= 2) break;
    }

    return { candidates, status: candidates.length > 0 ? 'hit' : 'empty' };
  },
};

export const gbifAdapter: MediaSourceAdapter = {
  id: 'gbif',
  displayName: 'GBIF',
  tier: 4,
  kinds: ['image'],
  rateLimit: { qps: 2 },
  applies: isTaxonTopic,
  async search(topic: TopicProfile, ctx: AdapterSearchContext): Promise<AdapterSearchResult> {
    const cleanQuery = topic.normalized.clean;
    if (!cleanQuery) return { candidates: [], status: 'empty' };

    const url = `https://api.gbif.org/v1/occurrence/search?q=${encodeURIComponent(cleanQuery)}&mediaType=StillImage&limit=5`;
    const res = await enqueueAdapterCall('gbif', 2, () =>
      fetchWithTimeout(url, {
        timeoutMs: ctx.budget.timeoutMs,
        parentSignal: ctx.signal,
        fetchImpl: ctx.fetchImpl,
      })
    );
    if (!res.response) return { candidates: [], status: res.timedOut ? 'timeout' : 'error' };
    if (!res.response.ok) return { candidates: [], status: res.response.status >= 500 ? 'error' : 'empty' };

    const data = await res.response.json().catch(() => null);
    const records = Array.isArray(data?.results) ? data.results : [];
    ctx.traceStep?.setCandidateCount(records.length);

    const candidates: MediaCandidate[] = [];
    for (let idx = 0; idx < records.length; idx++) {
      const rec = records[idx];
      const media = Array.isArray(rec?.media) ? rec.media[0] : undefined;
      const imgUrl = media?.identifier;
      if (!imgUrl || typeof imgUrl !== 'string') continue;

      const lic = normalizeLicense(media?.license || rec?.license);
      if (!lic.ok) {
        ctx.traceStep?.reject('license', `gbif:${rec?.key || idx}`);
        continue;
      }
      if (ctx.deadUrls.has(imgUrl) || isMediaReported(imgUrl)) {
        ctx.traceStep?.reject('reported', imgUrl);
        continue;
      }

      const speciesName = String(rec?.vernacularName || rec?.species || rec?.scientificName || '');
      const cov = computeTokenOverlapCoverage(topic.normalized, speciesName);
      if (cov.matchedClean === 0 && topic.normalized.tokens.length > 0) {
        ctx.traceStep?.reject('relevance_name', speciesName || imgUrl);
        continue;
      }

      const visual = computeVisualScore({ url: imgUrl, description: speciesName });
      if (!visual.passed) continue;

      const creator = String(media?.creator || rec?.institutionCode || 'GBIF Contributor');
      candidates.push({
        source: 'gbif',
        tier: 4,
        kind: 'image',
        url: imgUrl,
        thumbnailUrl: imgUrl,
        title: speciesName || topic.title,
        license: lic.spdx,
        spdx: lic.spdx,
        attribution: `${creator} · ${lic.label} · via GBIF`,
        features: {
          relevance: cov.coverage,
          quality: 0.74,
          visual: visual.score,
        },
        provenance: { query: cleanQuery, rung: 1, rank: idx },
      });
      if (candidates.length >= 2) break;
    }

    return { candidates, status: candidates.length > 0 ? 'hit' : 'empty' };
  },
};
