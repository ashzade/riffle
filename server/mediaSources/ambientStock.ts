/**
 * Phase 4 & 6.1 #8: Ambient stock video clips (Pexels / Pixabay) for
 * `text_dominant` background layers.
 *
 * Open Decision #2: Acceptable ONLY if relevant to the topic and behind
 * `MEDIA_FLAG_AMBIENT_BG`. Never promoted as primary factual topic media.
 */

import { getMediaFlags } from '../mediaConfig.js';
import { computeTokenOverlapCoverage } from '../mediaQuery.js';
import { isMediaReported } from '../reportedMediaStore.js';
import { enqueueAdapterCall, fetchWithTimeout } from './rateLimit.js';
import { AdapterSearchContext, AdapterSearchResult, MediaCandidate, MediaSourceAdapter, TopicProfile } from './types.js';

export const pexelsAmbientAdapter: MediaSourceAdapter = {
  id: 'pexels',
  displayName: 'Pexels Ambient',
  tier: 4,
  kinds: ['video'],
  rateLimit: { qps: 2 },
  requiredEnv: ['PEXELS_API_KEY'],
  applies() {
    return getMediaFlags().ambientBg && Boolean((process.env.PEXELS_API_KEY || '').trim());
  },
  async search(topic: TopicProfile, ctx: AdapterSearchContext): Promise<AdapterSearchResult> {
    const apiKey = (process.env.PEXELS_API_KEY || '').trim();
    if (!apiKey || !getMediaFlags().ambientBg) return { candidates: [], status: 'skipped' };

    const cleanQuery = topic.normalized.clean;
    if (!cleanQuery || topic.normalized.tokens.length === 0) return { candidates: [], status: 'empty' };

    const url = `https://api.pexels.com/videos/search?query=${encodeURIComponent(cleanQuery)}&per_page=5&orientation=landscape`;
    const res = await enqueueAdapterCall('pexels', 2, () =>
      fetchWithTimeout(url, {
        timeoutMs: ctx.budget.timeoutMs,
        parentSignal: ctx.signal,
        headers: { Authorization: apiKey },
        fetchImpl: ctx.fetchImpl,
      })
    );
    if (!res.response) return { candidates: [], status: res.timedOut ? 'timeout' : 'error' };
    if (!res.response.ok) return { candidates: [], status: res.response.status >= 500 ? 'error' : 'empty' };

    const data = await res.response.json().catch(() => null);
    const videos = Array.isArray(data?.videos) ? data.videos : [];
    ctx.traceStep?.setCandidateCount(videos.length);

    const candidates: MediaCandidate[] = [];
    for (let idx = 0; idx < videos.length; idx++) {
      const v = videos[idx];
      const dur = Number(v?.duration) || 0;
      if (dur > 90) continue;

      const files: any[] = Array.isArray(v?.video_files) ? v.video_files : [];
      const hd =
        files.find((f) => f.quality === 'hd' && f.file_type === 'video/mp4' && (Number(f.width) || 0) <= 1280) ||
        files.find((f) => f.file_type === 'video/mp4');
      if (!hd?.link) continue;

      if (ctx.deadUrls.has(hd.link) || isMediaReported(hd.link) || isMediaReported(`pexels:${v.id}`)) {
        ctx.traceStep?.reject('reported', `pexels:${v.id}`);
        continue;
      }

      // Open Decision #2: strictly require topical relevance even for ambient clips
      const slugText = String(v?.url || '').replace(/https?:\/\/[^/]+\/video\//i, '').replace(/[-_/]/g, ' ');
      const tagsText = Array.isArray(v?.tags) ? v.tags.join(' ') : '';
      const cov = computeTokenOverlapCoverage(topic.normalized, `${slugText} ${tagsText}`);
      if (cov.matchedClean === 0) {
        ctx.traceStep?.reject('relevance_name', `pexels:${v.id}`);
        continue;
      }

      const creator = String(v?.user?.name || 'Pexels Contributor');
      candidates.push({
        source: 'pexels',
        tier: 4,
        kind: 'video',
        url: hd.link,
        thumbnailUrl: v?.image,
        width: Number(hd.width) || undefined,
        height: Number(hd.height) || undefined,
        durationSec: dur || undefined,
        title: slugText.trim() || topic.title,
        license: 'PEXELS-AMBIENT',
        spdx: 'PEXELS-AMBIENT',
        attribution: `${creator} · via Pexels (Ambient)`,
        isAmbientOnly: true,
        features: {
          relevance: cov.coverage,
          quality: 0.75,
          visual: 0.78,
        },
        provenance: { query: cleanQuery, rung: 1, rank: idx },
      });
      break;
    }

    return { candidates, status: candidates.length > 0 ? 'hit' : 'empty' };
  },
};

export const pixabayAmbientAdapter: MediaSourceAdapter = {
  id: 'pixabay',
  displayName: 'Pixabay Ambient',
  tier: 4,
  kinds: ['video'],
  rateLimit: { qps: 2 },
  requiredEnv: ['PIXABAY_API_KEY'],
  applies() {
    return getMediaFlags().ambientBg && Boolean((process.env.PIXABAY_API_KEY || '').trim());
  },
  async search(topic: TopicProfile, ctx: AdapterSearchContext): Promise<AdapterSearchResult> {
    const apiKey = (process.env.PIXABAY_API_KEY || '').trim();
    if (!apiKey || !getMediaFlags().ambientBg) return { candidates: [], status: 'skipped' };

    const cleanQuery = topic.normalized.clean;
    if (!cleanQuery || topic.normalized.tokens.length === 0) return { candidates: [], status: 'empty' };

    const url = `https://pixabay.com/api/videos/?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(cleanQuery)}&per_page=5&safesearch=true`;
    const res = await enqueueAdapterCall('pixabay', 2, () =>
      fetchWithTimeout(url, {
        timeoutMs: ctx.budget.timeoutMs,
        parentSignal: ctx.signal,
        fetchImpl: ctx.fetchImpl,
      })
    );
    if (!res.response) return { candidates: [], status: res.timedOut ? 'timeout' : 'error' };
    if (!res.response.ok) return { candidates: [], status: res.response.status >= 500 ? 'error' : 'empty' };

    const data = await res.response.json().catch(() => null);
    const hits = Array.isArray(data?.hits) ? data.hits : [];
    ctx.traceStep?.setCandidateCount(hits.length);

    const candidates: MediaCandidate[] = [];
    for (let idx = 0; idx < hits.length; idx++) {
      const h = hits[idx];
      const dur = Number(h?.duration) || 0;
      if (dur > 90) continue;

      const vidObj = h?.videos?.medium || h?.videos?.small || h?.videos?.large;
      const vidUrl = vidObj?.url;
      if (!vidUrl) continue;

      if (ctx.deadUrls.has(vidUrl) || isMediaReported(vidUrl) || isMediaReported(`pixabay:${h.id}`)) {
        ctx.traceStep?.reject('reported', `pixabay:${h.id}`);
        continue;
      }

      const tagsText = String(h?.tags || '');
      const cov = computeTokenOverlapCoverage(topic.normalized, tagsText);
      if (cov.matchedClean === 0) {
        ctx.traceStep?.reject('relevance_name', `pixabay:${h.id}`);
        continue;
      }

      const creator = String(h?.user || 'Pixabay Contributor');
      candidates.push({
        source: 'pixabay',
        tier: 4,
        kind: 'video',
        url: vidUrl,
        thumbnailUrl: vidObj?.thumbnail,
        width: Number(vidObj?.width) || undefined,
        height: Number(vidObj?.height) || undefined,
        durationSec: dur || undefined,
        title: tagsText || topic.title,
        license: 'PIXABAY-AMBIENT',
        spdx: 'PIXABAY-AMBIENT',
        attribution: `${creator} · via Pixabay (Ambient)`,
        isAmbientOnly: true,
        features: {
          relevance: cov.coverage,
          quality: 0.72,
          visual: 0.76,
        },
        provenance: { query: cleanQuery, rung: 1, rank: idx },
      });
      break;
    }

    return { candidates, status: candidates.length > 0 ? 'hit' : 'empty' };
  },
};

export async function findRelevantAmbientClip(
  topic: TopicProfile,
  ctx: AdapterSearchContext
): Promise<MediaCandidate | null> {
  if (!getMediaFlags().ambientBg) return null;
  for (const adapter of [pexelsAmbientAdapter, pixabayAmbientAdapter]) {
    if (!adapter.applies(topic)) continue;
    const res = await adapter.search(topic, ctx);
    if (res.candidates.length > 0) return res.candidates[0];
  }
  return null;
}
