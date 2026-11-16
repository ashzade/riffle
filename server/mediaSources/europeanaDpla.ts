/**
 * Phase 6.1 #5: Europeana (`EUROPEANA_API_KEY`) & DPLA (`DPLA_API_KEY`) adapters.
 * Routed to history, culture, art, and European topics; skips silently when keys unset.
 */

import { computeVisualScore } from '../mediaQualityFilters.js';
import { computeTokenOverlapCoverage } from '../mediaQuery.js';
import { isMediaReported } from '../reportedMediaStore.js';
import { normalizeLicense } from './license.js';
import { enqueueAdapterCall, fetchWithTimeout } from './rateLimit.js';
import { routeByType } from './routing.js';
import { AdapterSearchContext, AdapterSearchResult, MediaCandidate, MediaSourceAdapter, TopicProfile } from './types.js';

export const europeanaAdapter: MediaSourceAdapter = {
  id: 'europeana',
  displayName: 'Europeana',
  tier: 4,
  kinds: ['image'],
  rateLimit: { qps: 2 },
  requiredEnv: ['EUROPEANA_API_KEY'],
  applies(topic: TopicProfile) {
    if (!(process.env.EUROPEANA_API_KEY || '').trim()) return false;
    const d = routeByType(topic);
    return d.has('history_culture') || d.has('art') || d.has('person') || d.has('place');
  },
  async search(topic: TopicProfile, ctx: AdapterSearchContext): Promise<AdapterSearchResult> {
    const apiKey = (process.env.EUROPEANA_API_KEY || '').trim();
    if (!apiKey) return { candidates: [], status: 'skipped' };

    const cleanQuery = topic.normalized.clean;
    if (!cleanQuery) return { candidates: [], status: 'empty' };

    const url =
      `https://api.europeana.eu/record/v2/search.json?wskey=${encodeURIComponent(apiKey)}` +
      `&query=${encodeURIComponent(cleanQuery)}&qf=TYPE:IMAGE&reusability=open&media=true&rows=6`;
    const res = await enqueueAdapterCall('europeana', 2, () =>
      fetchWithTimeout(url, {
        timeoutMs: ctx.budget.timeoutMs,
        parentSignal: ctx.signal,
        fetchImpl: ctx.fetchImpl,
      })
    );
    if (!res.response) return { candidates: [], status: res.timedOut ? 'timeout' : 'error' };
    if (!res.response.ok) return { candidates: [], status: res.response.status >= 500 ? 'error' : 'empty' };

    const data = await res.response.json().catch(() => null);
    const items = Array.isArray(data?.items) ? data.items : [];
    ctx.traceStep?.setCandidateCount(items.length);

    const candidates: MediaCandidate[] = [];
    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      const rightsUrl = Array.isArray(item?.rights) ? item.rights[0] : item?.rights;
      const lic = normalizeLicense('', rightsUrl);
      if (!lic.ok) {
        ctx.traceStep?.reject('license', String(item?.id || idx));
        continue;
      }

      const imgUrl = Array.isArray(item?.edmIsShownBy)
        ? item.edmIsShownBy[0]
        : Array.isArray(item?.edmPreview)
          ? item.edmPreview[0]
          : undefined;
      if (!imgUrl) continue;
      if (ctx.deadUrls.has(imgUrl) || isMediaReported(imgUrl)) {
        ctx.traceStep?.reject('reported', imgUrl);
        continue;
      }

      const itemTitle = Array.isArray(item?.title) ? String(item.title[0] || '') : String(item?.title || '');
      const cov = computeTokenOverlapCoverage(topic.normalized, itemTitle);
      if (cov.matchedClean === 0 && topic.normalized.tokens.length > 0) {
        ctx.traceStep?.reject('relevance_name', itemTitle || imgUrl);
        continue;
      }

      const visual = computeVisualScore({ url: imgUrl, description: itemTitle, isPersonTopic: topic.isPersonTopic });
      if (!visual.passed) continue;

      const provider = Array.isArray(item?.dataProvider) ? item.dataProvider[0] : 'Europeana Archive';
      candidates.push({
        source: 'europeana',
        tier: 4,
        kind: 'image',
        url: imgUrl,
        thumbnailUrl: Array.isArray(item?.edmPreview) ? item.edmPreview[0] : imgUrl,
        title: itemTitle || topic.title,
        license: lic.spdx,
        spdx: lic.spdx,
        attribution: `${provider} · ${lic.label} · via Europeana`,
        features: {
          relevance: cov.coverage,
          quality: 0.75,
          visual: visual.score,
        },
        provenance: { query: cleanQuery, rung: 1, rank: idx },
      });
      if (candidates.length >= 2) break;
    }

    return { candidates, status: candidates.length > 0 ? 'hit' : 'empty' };
  },
};

export const dplaAdapter: MediaSourceAdapter = {
  id: 'dpla',
  displayName: 'DPLA',
  tier: 4,
  kinds: ['image'],
  rateLimit: { qps: 2 },
  requiredEnv: ['DPLA_API_KEY'],
  applies(topic: TopicProfile) {
    if (!(process.env.DPLA_API_KEY || '').trim()) return false;
    const d = routeByType(topic);
    return d.has('history_culture') || d.has('person') || d.has('place');
  },
  async search(topic: TopicProfile, ctx: AdapterSearchContext): Promise<AdapterSearchResult> {
    const apiKey = (process.env.DPLA_API_KEY || '').trim();
    if (!apiKey) return { candidates: [], status: 'skipped' };

    const cleanQuery = topic.normalized.clean;
    if (!cleanQuery) return { candidates: [], status: 'empty' };

    const url =
      `https://api.dp.la/v2/items?q=${encodeURIComponent(cleanQuery)}` +
      `&sourceResource.type=image&page_size=6&api_key=${encodeURIComponent(apiKey)}`;
    const res = await enqueueAdapterCall('dpla', 2, () =>
      fetchWithTimeout(url, {
        timeoutMs: ctx.budget.timeoutMs,
        parentSignal: ctx.signal,
        fetchImpl: ctx.fetchImpl,
      })
    );
    if (!res.response) return { candidates: [], status: res.timedOut ? 'timeout' : 'error' };
    if (!res.response.ok) return { candidates: [], status: res.response.status >= 500 ? 'error' : 'empty' };

    const data = await res.response.json().catch(() => null);
    const docs = Array.isArray(data?.docs) ? data.docs : [];
    ctx.traceStep?.setCandidateCount(docs.length);

    const candidates: MediaCandidate[] = [];
    for (let idx = 0; idx < docs.length; idx++) {
      const doc = docs[idx];
      const rightsUri = doc?.rights || doc?.sourceResource?.rights;
      const lic = normalizeLicense(typeof rightsUri === 'string' ? rightsUri : '', typeof rightsUri === 'string' ? rightsUri : '');
      if (!lic.ok) {
        ctx.traceStep?.reject('license', String(doc?.id || idx));
        continue;
      }

      const imgUrl = doc?.object;
      if (!imgUrl || typeof imgUrl !== 'string') continue;
      if (ctx.deadUrls.has(imgUrl) || isMediaReported(imgUrl)) {
        ctx.traceStep?.reject('reported', imgUrl);
        continue;
      }

      const rawTitle = doc?.sourceResource?.title;
      const itemTitle = Array.isArray(rawTitle) ? String(rawTitle[0] || '') : String(rawTitle || '');
      const cov = computeTokenOverlapCoverage(topic.normalized, itemTitle);
      if (cov.matchedClean === 0 && topic.normalized.tokens.length > 0) {
        ctx.traceStep?.reject('relevance_name', itemTitle || imgUrl);
        continue;
      }

      const visual = computeVisualScore({ url: imgUrl, description: itemTitle, isPersonTopic: topic.isPersonTopic });
      if (!visual.passed) continue;

      const provider = doc?.provider?.name || 'DPLA Archive';
      candidates.push({
        source: 'dpla',
        tier: 4,
        kind: 'image',
        url: imgUrl,
        thumbnailUrl: imgUrl,
        title: itemTitle || topic.title,
        license: lic.spdx,
        spdx: lic.spdx,
        attribution: `${provider} · ${lic.label} · via DPLA`,
        features: {
          relevance: cov.coverage,
          quality: 0.72,
          visual: visual.score,
        },
        provenance: { query: cleanQuery, rung: 1, rank: idx },
      });
      if (candidates.length >= 2) break;
    }

    return { candidates, status: candidates.length > 0 ? 'hit' : 'empty' };
  },
};
