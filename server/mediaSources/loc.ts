/**
 * Library of Congress adapter (Phase 6.1 #3): public-domain photographs and
 * early film for US/world history, people, places, events.
 */

import { MediaCandidate, TopicProfile } from '../types.js';
import { AdapterBudget, fetchJson, keysFor, MediaSourceAdapter } from './index.js';
import { effectiveSearchQuery, nameCoverage, tokenizeTopic } from '../mediaQuery.js';

const LOC_PD = /(public domain|no known restrictions|cc0)/i;

export const locAdapter: MediaSourceAdapter = {
  id: 'loc',
  tier: 4,
  kinds: ['image', 'video'] as ('video' | 'image')[],
  applies: (t: TopicProfile) =>
    /histor|war|civil|revolution|explor|president|congress|century|19[0-9]{2}|20[0-9]{2}|america|us\b|united states/i.test(
      `${t.category} ${t.title}`
    ),
  rateLimit: { qps: 1 },

  async search(topic: TopicProfile, ctx: AdapterBudget): Promise<MediaCandidate[]> {
    const query = effectiveSearchQuery(topic);
    const data = await fetchJson(
      `https://www.loc.gov/collections/?fa=subject%3A%22${encodeURIComponent(query)}%22&fo=json&sp=1`,
      { signal: ctx.signal, timeoutMs: 8000, userAgent: 'Riffle/1.0 (educational archive viewer)' }
    );
    const items: any[] = data?.items || [];
    if (items.length === 0) return [];

    const out: MediaCandidate[] = [];
    for (const item of items.slice(0, 8)) {
      const rights: string = item['@rights'] || item.rights || '';
      if (rights && !LOC_PD.test(rights)) continue; // public-domain items only

      const title: string = item['@title'] || item.title || '';
      const { coverage, bonus } = nameCoverage(`${title} ${item['@description'] || ''}`, topic.tokens, topic.disambiguator ? tokenizeTopic(topic.disambiguator) : []);
      if (coverage < 0.34) continue;

      const serviceFiles: any[] = item['@files']?.[0]?.file || item.files?.[0]?.file || [];
      const imgFile =
        serviceFiles.find((f: any) => f['@format'] && /image/i.test(f['@format'])) ||
        serviceFiles.find((f: any) => f['@id'] && /\.(jpe?g|tiff|jp2)(\?|$)/i.test(f['@id']));
      if (!imgFile?.['@id']) continue;

      const url = imgFile['@id'].startsWith('http')
        ? imgFile['@id']
        : `https://www.loc.gov${imgFile['@id']}`;

      out.push({
        source: 'loc',
        tier: 4,
        kind: 'image',
        url,
        thumbnailUrl: url,
        title: title || query,
        license: 'Public Domain',
        attribution: `Library of Congress · Public Domain`,
        features: { relevance: Math.min(1, coverage + bonus), quality: 0.5, visual: 0 },
        provenance: { query, rung: 0, rank: out.length },
        keys: keysFor(url),
      });
    }
    return out;
  },
};
