/**
 * Phase 6.1 #3: Library of Congress (`loc.gov` JSON API) adapter for historical
 * public-domain photographs and early films.
 * Uses `Library of Congress Archive` as source name (preserving isValidCard compatibility).
 */

import { computeVisualScore } from '../mediaQualityFilters.js';
import { computeTokenOverlapCoverage } from '../mediaQuery.js';
import { isMediaReported } from '../reportedMediaStore.js';
import { normalizeLicense } from './license.js';
import { enqueueAdapterCall, fetchWithTimeout } from './rateLimit.js';
import { routeByType } from './routing.js';
import { AdapterSearchContext, AdapterSearchResult, MediaCandidate, MediaSourceAdapter, TopicProfile } from './types.js';

function isPermissiveLocRights(item: any): boolean {
  const rightsText = [
    ...(Array.isArray(item?.rights) ? item.rights : [item?.rights]),
    item?.rights_advisory,
    item?.access_restricted === false ? 'unrestricted' : '',
  ]
    .filter(Boolean)
    .join(' ');
  if (/rights_restricted|copyright|permission required/i.test(rightsText)) return false;
  if (/no known restrictions|public domain|not restricted/i.test(rightsText)) return true;
  const lic = normalizeLicense(rightsText);
  return lic.ok;
}

export const libraryOfCongressAdapter: MediaSourceAdapter = {
  id: 'library_of_congress',
  displayName: 'Library of Congress Archive',
  tier: 4,
  kinds: ['image'],
  rateLimit: { qps: 2 },
  applies(topic: TopicProfile) {
    const domains = routeByType(topic);
    return domains.has('history_culture') || domains.has('person') || domains.has('place');
  },
  async search(topic: TopicProfile, ctx: AdapterSearchContext): Promise<AdapterSearchResult> {
    const cleanQuery = topic.normalized.clean;
    if (!cleanQuery || topic.normalized.tokens.length === 0) {
      return { candidates: [], status: 'empty' };
    }

    const url = `https://www.loc.gov/photos/?q=${encodeURIComponent(cleanQuery)}&fo=json&c=6`;
    const res = await enqueueAdapterCall('loc', 2, () =>
      fetchWithTimeout(url, {
        timeoutMs: ctx.budget.timeoutMs,
        parentSignal: ctx.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Riffle/1.0 (Educational Archive Viewer)',
        },
        fetchImpl: ctx.fetchImpl,
      })
    );

    if (!res.response) {
      return { candidates: [], status: res.timedOut ? 'timeout' : 'error' };
    }
    if (!res.response.ok) {
      return { candidates: [], status: res.response.status >= 500 ? 'error' : 'empty' };
    }

    const data = await res.response.json().catch(() => null);
    const results = Array.isArray(data?.results) ? data.results : [];
    ctx.traceStep?.setCandidateCount(results.length);

    const candidates: MediaCandidate[] = [];
    for (let idx = 0; idx < results.length; idx++) {
      const item = results[idx];
      if (!isPermissiveLocRights(item)) {
        ctx.traceStep?.reject('license', String(item?.id || idx));
        continue;
      }

      const imageUrls: string[] = Array.isArray(item?.image_url) ? item.image_url : [];
      const bestImg =
        imageUrls.find((u) => /\.(jpg|jpeg|png)$/i.test(u) && !/_150px|thumbnail/i.test(u)) ||
        imageUrls[imageUrls.length - 1];
      if (!bestImg) continue;

      const absImg = bestImg.startsWith('//') ? `https:${bestImg}` : bestImg;
      if (ctx.deadUrls.has(absImg) || isMediaReported(absImg)) {
        ctx.traceStep?.reject('reported', absImg);
        continue;
      }

      const itemTitle = String(item?.title || '');
      const cov = computeTokenOverlapCoverage(topic.normalized, itemTitle);
      if (cov.matchedClean === 0) {
        ctx.traceStep?.reject('relevance_name', itemTitle || absImg);
        continue;
      }

      const visual = computeVisualScore({
        url: absImg,
        description: itemTitle,
        isPersonTopic: topic.isPersonTopic,
      });
      if (!visual.passed) {
        ctx.traceStep?.reject('visual', itemTitle || absImg);
        continue;
      }

      const creator = Array.isArray(item?.contributor) && item.contributor[0]
        ? String(item.contributor[0])
        : 'Library of Congress';

      candidates.push({
        source: 'library_of_congress',
        tier: 4,
        kind: 'image',
        url: absImg,
        thumbnailUrl: absImg,
        title: itemTitle || topic.title,
        license: 'PD',
        spdx: 'PD',
        attribution: `${creator} · No Known Restrictions · via Library of Congress`,
        features: {
          relevance: cov.coverage,
          quality: 0.78,
          visual: visual.score,
        },
        provenance: { query: cleanQuery, rung: 1, rank: idx },
      });
      if (candidates.length >= 2) break;
    }

    return {
      candidates,
      status: candidates.length > 0 ? 'hit' : 'empty',
    };
  },
};
