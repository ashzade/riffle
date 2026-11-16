/**
 * Openverse adapter (Phase 6.1 #1): general CC image net covering Flickr,
 * museum and other CC aggregators. `license` filtered to permissive,
 * `category=photograph` to avoid diagrams. Key optional (rate limits are
 * lower without registration).
 */

import { MediaCandidate, TopicProfile } from '../types.js';
import { AdapterBudget, fetchJson, keysFor, MediaSourceAdapter } from './index.js';
import { normalizeLicense } from '../mediaScoring.js';
import { nameCoverage, tokenizeTopic } from '../mediaQuery.js';

export const openverseAdapter: MediaSourceAdapter = {
  id: 'openverse',
  tier: 4,
  kinds: ['image'] as ('video' | 'image')[],
  applies: () => true, // general source
  requiredEnv: [], // key is optional; without it we simply get a lower rate limit
  rateLimit: { qps: 1, dailyBudget: 200 },

  async search(topic: TopicProfile, ctx: AdapterBudget): Promise<MediaCandidate[]> {
    const apiKey = process.env.OPENVERSE_API_KEY || process.env.VITE_OPENVERSE_API_KEY || '';
    const keyParam = apiKey ? `&api_key=${encodeURIComponent(apiKey)}` : '';
    const query = topic.clean;

    const data = await fetchJson(
      `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&license_type=cc0,by&category=photograph&size=large${keyParam}`,
      { signal: ctx.signal, timeoutMs: 8000, userAgent: 'Riffle/1.0 (educational archive viewer)' }
    );
    const results: any[] = data?.results || [];
    if (results.length === 0) return [];

    const out: MediaCandidate[] = [];
    for (const r of results.slice(0, 10)) {
      const url: string | undefined = r.url;
      const thumb: string | undefined = r.thumbnail || url;
      if (!url || !thumb) continue;
      const lic = normalizeLicense(r.license);
      if (!lic.ok) continue;

      const { coverage, bonus } = nameCoverage(`${r.title || ''} ${r.foreign_landing_url || ''}`, topic.tokens, topic.disambiguator ? tokenizeTopic(topic.disambiguator) : []);
      if (coverage < 0.34) continue; // relevance_name gate

      out.push({
        source: 'openverse',
        tier: 4,
        kind: 'image',
        url,
        thumbnailUrl: thumb,
        width: r.width,
        height: r.height,
        title: r.title || query,
        description: r.description || undefined,
        license: lic.spdx,
        attribution: `${r.creator || 'Unknown artist'} · ${lic.spdx} · via Openverse`,
        features: { relevance: Math.min(1, coverage + bonus), quality: 0.5, visual: 0 },
        provenance: { query, rung: 0, rank: out.length },
        keys: keysFor(url, [thumb]),
      });
    }
    return out;
  },
};
