/**
 * Wikipedia adapter (Tier 4): the article's lead image and its
 * article-embedded media (Phase 3.3).
 *
 * Phase 4 "Lead image handling": the lead image is NOT accepted automatically
 * — it runs through the same visual score as everything else. If it fails
 * (logo/map/portrait for a non-person topic), the best article-embedded or
 * category image wins instead.
 */

import { MediaCandidate, TopicProfile } from '../types.js';
import { AdapterBudget, fetchJson, keysFor, MediaSourceAdapter } from './index.js';
import { normalizeLicense, computeVisualScore, classifyUnsafeMedia } from '../mediaScoring.js';
import { fetchArticleMedia } from '../articleMedia.js';

export const wikipediaAdapter: MediaSourceAdapter = {
  id: 'wikipedia',
  tier: 4,
  kinds: ['image', 'video'] as ('video' | 'image')[],
  applies: () => true,
  rateLimit: { qps: 2 },

  async search(topic: TopicProfile, ctx: AdapterBudget): Promise<MediaCandidate[]> {
    const out: MediaCandidate[] = [];
    const title = topic.disambiguator ? topic.title : topic.clean;

    // 1. Lead image (pageprops) — gated by the visual score, not auto-accepted.
    try {
      const data = await fetchJson(
        `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(title)}&prop=pageimages|imageinfo&piprop=thumbnail&piurlwidth=960&iiprop=url|mime|size|extmetadata&format=json&formatversion=2&redirects=1`,
        { signal: ctx.signal, timeoutMs: 6000 }
      );
      const page = data?.query?.pages?.[0];
      const ii = page?.imageinfo?.[0];
      if (ii?.url) {
        const licenseRaw = ii.extmetadata?.LicenseShortName?.value || '';
        if (!licenseRaw || normalizeLicense(licenseRaw).ok) {
          const artist = (ii.extmetadata?.Artist?.value || '').replace(/<[^>]*>/g, '').trim();
          const c: MediaCandidate = {
            source: 'wikipedia',
            tier: 4,
            kind: 'image',
            url: ii.url,
            thumbnailUrl: ii.thumburl || ii.url,
            width: ii.width,
            height: ii.height,
            title: page?.title || title,
            description: stripTags(ii.extmetadata?.ImageDescription?.value),
            license: licenseRaw || 'Public Domain',
            attribution: artist
              ? `${artist} · ${licenseRaw || 'Public Domain'} · via Wikipedia`
              : `Via Wikipedia · ${licenseRaw || 'Public Domain'}`,
            features: { relevance: 0.6, quality: 0.4, visual: 0 },
            provenance: { query: title, rung: 0, rank: 0 },
            keys: keysFor(ii.url, [ii.thumburl]),
          };
          c.features.visual = computeVisualScore(c);
          // Lead image must pass safety/UI-noise checks and the visual bar (Phase 4).
          if (
            !classifyUnsafeMedia({
              url: c.url,
              title: c.title,
              description: c.description,
              topicTitle: title,
            }) &&
            c.features.visual >= 0.35
          ) {
            out.push(c);
          }
        }
      }
    } catch { /* lead image is best-effort */ }

    // 2. Article-embedded media (Phase 3.3): on-topic by construction, so a
    //    high relevance prior. Videos from the article are tier 1.
    try {
      const items = await fetchArticleMedia(title, { limit: 16, signal: ctx.signal });
      for (const item of items) {
        if (item.type === 'audio') continue;
        const c: MediaCandidate = {
          source: 'wikipedia',
          tier: item.type === 'video' ? 1 : 4,
          kind: item.type === 'video' ? 'video' : 'image',
          url: item.url,
          thumbnailUrl: item.thumbUrl,
          width: item.width,
          height: item.height,
          title: item.filename,
          description: item.caption,
          categories: item.section ? [item.section] : undefined,
          license: item.license,
          attribution: item.artist
            ? `${item.artist} · ${item.license} · via Wikipedia`
            : `Via Wikipedia · ${item.license}`,
          features: { relevance: 0.85, quality: 0.5, visual: 0 },
          provenance: { query: title, rung: 1, rank: out.length },
          keys: keysFor(item.url, [item.thumbUrl]),
        };
        c.features.visual = computeVisualScore(c);
        out.push(c);
      }
    } catch { /* best-effort */ }

    return out;
  },
};

function stripTags(html?: string): string {
  return (html || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}
