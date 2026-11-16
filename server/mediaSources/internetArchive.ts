/**
 * Phase 6.1 #2: Internet Archive (`archive.org`) adapter for public-domain / CC
 * video (Prelinger, NASA, Moving Image Archive) and historical photography.
 * Keeps strict relevance gating and prefers short clips <= 90s (<= 600s cap).
 */

import { computeVisualScore } from '../mediaQualityFilters.js';
import { computeTokenOverlapCoverage } from '../mediaQuery.js';
import { isMediaReported } from '../reportedMediaStore.js';
import { normalizeLicense } from './license.js';
import { enqueueAdapterCall, fetchWithTimeout } from './rateLimit.js';
import { routeByType } from './routing.js';
import { AdapterSearchContext, AdapterSearchResult, MediaCandidate, MediaSourceAdapter, TopicProfile } from './types.js';

export const internetArchiveAdapter: MediaSourceAdapter = {
  id: 'internet_archive',
  displayName: 'Internet Archive',
  tier: 2,
  kinds: ['video', 'image'],
  rateLimit: { qps: 2 },
  applies(topic: TopicProfile) {
    const domains = routeByType(topic);
    return domains.has('history_culture') || domains.has('space') || domains.has('earth_science') || domains.has('person');
  },
  async search(topic: TopicProfile, ctx: AdapterSearchContext): Promise<AdapterSearchResult> {
    const cleanQuery = topic.normalized.clean;
    if (!cleanQuery || topic.normalized.tokens.length === 0) {
      return { candidates: [], status: 'empty' };
    }

    const qExpr = `title:(${cleanQuery}) AND mediatype:(movies OR image)`;
    const searchUrl =
      `https://archive.org/advancedsearch.php?q=${encodeURIComponent(qExpr)}` +
      `&fl[]=identifier&fl[]=title&fl[]=description&fl[]=mediatype&fl[]=licenseurl&fl[]=collection&fl[]=creator&fl[]=downloads` +
      `&sort[]=downloads+desc&rows=6&page=1&output=json`;

    const res = await enqueueAdapterCall('internet_archive', 2, () =>
      fetchWithTimeout(searchUrl, {
        timeoutMs: ctx.budget.timeoutMs,
        parentSignal: ctx.signal,
        headers: { 'User-Agent': 'Riffle/1.0 (Educational Archive Viewer)' },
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
    const docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];
    ctx.traceStep?.setCandidateCount(docs.length);

    const candidates: MediaCandidate[] = [];

    for (let idx = 0; idx < Math.min(docs.length, 4); idx++) {
      const doc = docs[idx];
      const identifier = String(doc?.identifier || '').trim();
      if (!identifier) continue;
      const canonicalId = `ia:${identifier.toLowerCase()}`;

      if (ctx.deadUrls.has(canonicalId) || isMediaReported(canonicalId)) {
        ctx.traceStep?.reject('reported', canonicalId);
        continue;
      }

      const itemTitle = String(doc?.title || '');
      const itemDesc = Array.isArray(doc?.description) ? doc.description.join(' ') : String(doc?.description || '');
      const cov = computeTokenOverlapCoverage(topic.normalized, `${itemTitle} ${itemDesc}`);

      const requiredTokens = topic.normalized.tokens.length >= 2 ? 2 : 1;
      if (cov.matchedClean < requiredTokens && !itemTitle.toLowerCase().includes(cleanQuery.toLowerCase())) {
        ctx.traceStep?.reject('relevance_name', canonicalId);
        continue;
      }

      // License check: require explicit permissive URL or Prelinger/NASA public domain collection
      const collections: string[] = Array.isArray(doc?.collection) ? doc.collection : [String(doc?.collection || '')];
      const isTrustedPdCollection = collections.some((c) => /prelinger|nasa|government|smithsonian/i.test(c));
      const lic = normalizeLicense(isTrustedPdCollection && !doc?.licenseurl ? 'Public Domain' : '', doc?.licenseurl);
      if (!lic.ok) {
        ctx.traceStep?.reject('license', canonicalId);
        continue;
      }

      // Fetch metadata to locate direct MP4/WebM or high-res image derivative
      const metaRes = await enqueueAdapterCall('internet_archive', 2, () =>
        fetchWithTimeout(`https://archive.org/metadata/${encodeURIComponent(identifier)}`, {
          timeoutMs: Math.min(ctx.budget.timeoutMs, 3500),
          parentSignal: ctx.signal,
          fetchImpl: ctx.fetchImpl,
        })
      );
      if (!metaRes.response?.ok) continue;
      const meta = await metaRes.response.json().catch(() => null);
      const files: any[] = Array.isArray(meta?.files) ? meta.files : [];

      const creator = String(doc?.creator || meta?.metadata?.creator || 'Internet Archive Contributor').trim();
      const thumbUrl = `https://archive.org/services/img/${encodeURIComponent(identifier)}`;

      if (doc?.mediatype === 'movies') {
        const videoFile =
          files.find((f) => /\.mp4$/i.test(String(f?.name || '')) && !/\.ia\.mp4$/i.test(String(f?.name || ''))) ||
          files.find((f) => /\.(mp4|webm)$/i.test(String(f?.name || '')));
        if (!videoFile?.name) continue;

        const durSec = Number(videoFile?.length) || undefined;
        if (durSec && durSec > 600) {
          ctx.traceStep?.reject('duration', canonicalId);
          continue;
        }

        const videoUrl = `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeURIComponent(videoFile.name)}`;
        if (ctx.deadUrls.has(videoUrl) || isMediaReported(videoUrl)) {
          ctx.traceStep?.reject('reported', canonicalId);
          continue;
        }

        const shortBonus = durSec && durSec <= 90 ? 0.15 : 0;
        candidates.push({
          source: 'internet_archive',
          tier: 2,
          kind: 'video',
          url: videoUrl,
          thumbnailUrl: thumbUrl,
          durationSec: durSec ? Math.round(durSec) : undefined,
          width: Number(videoFile?.width) || undefined,
          height: Number(videoFile?.height) || undefined,
          title: itemTitle || topic.title,
          description: itemDesc.slice(0, 240) || undefined,
          license: lic.spdx,
          spdx: lic.spdx,
          attribution: `${creator} · ${lic.label} · via Internet Archive`,
          features: {
            relevance: cov.coverage,
            quality: Math.min(1, 0.72 + shortBonus),
            visual: 0.8,
          },
          provenance: { query: cleanQuery, rung: 1, rank: idx },
        });
        break;
      } else if (doc?.mediatype === 'image') {
        const imgFile = files.find((f) => /\.(jpg|jpeg|png|webp)$/i.test(String(f?.name || '')) && !/thumb/i.test(String(f?.name || '')));
        if (!imgFile?.name) continue;
        const imgUrl = `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeURIComponent(imgFile.name)}`;
        if (ctx.deadUrls.has(imgUrl) || isMediaReported(imgUrl)) continue;

        const visual = computeVisualScore({
          url: imgUrl,
          filename: imgFile.name,
          description: itemTitle,
          isPersonTopic: topic.isPersonTopic,
        });
        if (!visual.passed) {
          ctx.traceStep?.reject('visual', canonicalId);
          continue;
        }

        candidates.push({
          source: 'internet_archive',
          tier: 4,
          kind: 'image',
          url: imgUrl,
          thumbnailUrl: thumbUrl,
          title: itemTitle || topic.title,
          description: itemDesc.slice(0, 240) || undefined,
          license: lic.spdx,
          spdx: lic.spdx,
          attribution: `${creator} · ${lic.label} · via Internet Archive`,
          features: {
            relevance: cov.coverage,
            quality: 0.72,
            visual: visual.score,
          },
          provenance: { query: cleanQuery, rung: 1, rank: idx },
        });
      }
    }

    return {
      candidates,
      status: candidates.length > 0 ? 'hit' : 'empty',
    };
  },
};
