/**
 * Smithsonian Open Access adapter (Tier 4 image, CC0).
 * Migrated from server/mediaResolver.ts (Phase 6.0) — the loose "first row
 * with one token" matcher is tightened per Phase 6.1 #4.
 */

import { MediaCandidate, TopicProfile } from '../types.js';
import { AdapterBudget, fetchJson, keysFor, MediaSourceAdapter } from './index.js';
import { effectiveSearchQuery, nameCoverage, tokenizeTopic } from '../mediaQuery.js';

export const smithsonianAdapter: MediaSourceAdapter = {
  id: 'smithsonian',
  tier: 4,
  kinds: ['image'] as ('video' | 'image')[],
  applies: () => true,
  requiredEnv: ['SMITHSONIAN_API_KEY'],
  rateLimit: { qps: 1 },

  async search(topic: TopicProfile, ctx: AdapterBudget): Promise<MediaCandidate[]> {
    const apiKey = process.env.SMITHSONIAN_API_KEY || process.env.VITE_SMITHSONIAN_API_KEY || '';
    if (!apiKey) return [];

    const query = effectiveSearchQuery(topic);
    const data = await fetchJson(
      `https://api.si.edu/openaccess/api/v1.0/search?api_key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}+AND+online_media_type:Images&rows=4`,
      { signal: ctx.signal, timeoutMs: 8000, userAgent: 'Riffle/1.0 (educational archive viewer)' }
    );
    const rows: any[] = data?.response?.rows || [];
    if (rows.length === 0) return [];

    const out: MediaCandidate[] = [];
    for (const row of rows) {
      const content = row.content?.descriptiveNonRepeating;
      const mediaList = content?.online_media?.media || [];
      const imageItem =
        mediaList.find((m: any) => m.type === 'Images' || m.content?.includes('ids.si.edu')) || mediaList[0];
      const url: string | undefined = imageItem?.content;
      if (!url || !/^https?:\/\//.test(url)) continue;

      const rowTitle = (row.title || content?.title?.content || '').toLowerCase();
      const { coverage, bonus } = nameCoverage(`${row.title || ''} ${content?.title?.content || ''} ${content?.description?.content || ''}`, topic.tokens, topic.disambiguator ? tokenizeTopic(topic.disambiguator) : []);
      // Tightened matcher (Phase 6.1 #4): require real name coverage unless it
      // is the only row (then keep the old single-token behavior as a floor).
      if (coverage < 0.34 && rows.length > 1) continue;
      if (coverage < 0.34 && !topic.tokens.some((t) => rowTitle.includes(t))) continue;

      const dataSource = content?.data_source || row.unitCode || 'Smithsonian Institution';
      out.push({
        source: 'smithsonian',
        tier: 4,
        kind: 'image',
        url,
        thumbnailUrl: url,
        title: row.title || content?.title?.content || topic.clean,
        description: content?.description?.content || undefined,
        license: 'CC0',
        attribution: `${dataSource} · CC0 · via Smithsonian Open Access`,
        features: { relevance: Math.min(1, coverage + bonus), quality: 0.5, visual: 0 },
        provenance: { query, rung: 0, rank: out.length },
        keys: keysFor(url),
      });
    }
    return out;
  },
};
