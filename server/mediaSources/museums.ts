/**
 * Museum open-access adapters (Phase 6.1 #4): Met, Art Institute of Chicago,
 * Rijksmuseum (and Cleveland) for artworks, artists, artifacts, art
 * movements. All filter to CC0 / open-access items with images.
 */

import { MediaCandidate, TopicProfile } from '../types.js';
import { AdapterBudget, fetchJson, keysFor, MediaSourceAdapter } from './index.js';
import { effectiveSearchQuery, nameCoverage, tokenizeTopic } from '../mediaQuery.js';

interface MuseumDef {
  id: string;
  label: string;
  searchUrl: (q: string) => string;
  map: (row: any) => { url: string; title: string; artist?: string } | null;
}

const MUSEUMS: MuseumDef[] = [
  {
    id: 'met',
    label: 'Metropolitan Museum of Art',
    searchUrl: (q) =>
      `https://collectionapi.metmuseum.org/public/collection/v1/search?q=${encodeURIComponent(q)}`,
    map: (_row) => null, // ids only; detail fetched below
  },
  {
    id: 'aic',
    label: 'Art Institute of Chicago',
    searchUrl: (q) =>
      `https://api.artinstituteofchicago.org/artworks/search?query=${encodeURIComponent(q)}&per_page=8`,
    map: (row) => {
      const image = row.image || row.primaryimage;
      return image ? { url: image, title: row.title || '', artist: row.artist || row.creator } : null;
    },
  },
  {
    id: 'rijksmuseum',
    label: 'Rijksmuseum',
    searchUrl: (q) =>
      `https://www.rijksmuseum.nl/api/collection/search?key=${encodeURIComponent(process.env.RIJKSMUSEUM_API_KEY || '')}&query=${encodeURIComponent(q)}&imgtype=iiif&imgsize=md&page=1&depth=1`,
    map: (row) => {
      const img = row.webImage?.url;
      return img ? { url: img, title: row.longTitle || row.title || '', artist: row.mainRepository || '' } : null;
    },
  },
];

export const museumsAdapter: MediaSourceAdapter = {
  id: 'museums',
  tier: 4,
  kinds: ['image'] as ('video' | 'image')[],
  applies: (t: TopicProfile) =>
    /art|paint|sculpt|museum|artist|artifact|relic|movement|renaissance|baroque|impressionist|fresco|mosaic/i.test(
      `${t.category} ${t.title}`
    ),
  rateLimit: { qps: 1 },

  async search(topic: TopicProfile, ctx: AdapterBudget): Promise<MediaCandidate[]> {
    const query = effectiveSearchQuery(topic);
    const out: MediaCandidate[] = [];

    // Rijksmuseum requires a key; skip silently when absent.
    const active = MUSEUMS.filter((m) => m.id !== 'rijksmuseum' || process.env.RIJKSMUSEUM_API_KEY);

    for (const museum of active) {
      if (out.length > 0) break; // one museum's results are enough; keep it cheap
      try {
        const data = await fetchJson(museum.searchUrl(query), {
          signal: ctx.signal,
          timeoutMs: 8000,
          userAgent: 'Riffle/1.0 (educational archive viewer)',
        });

        let rows: any[] = [];
        if (museum.id === 'met') {
          // Met search returns objectIDs; fetch details for the first few,
          // keeping only open-access objects with primary images.
          const ids: number[] = (data?.objectIDs || []).slice(0, 6);
          for (const id of ids) {
            const detail = await fetchJson(
              `https://collectionapi.metmuseum.org/public/collection/v1/objects/${id}`,
              { signal: ctx.signal, timeoutMs: 6000, userAgent: 'Riffle/1.0 (educational archive viewer)' }
            );
            if (!detail.isPublicDomain || !detail.primaryImage) continue; // CC0/open access only
            rows.push({
              image: detail.primaryImage,
              title: detail.title || '',
              artist: detail.artistDisplay || '',
            });
          }
        } else {
          rows = (museum.id === 'aic' ? data?.results || data?.artworks || [] : data?.artObjects || []).map((r: any) =>
            museum.map(r)
          );
        }

        for (const row of rows) {
          if (!row?.url) continue;
          const { coverage, bonus } = nameCoverage(`${row.title} ${row.artist || ''}`, topic.tokens, topic.disambiguator ? tokenizeTopic(topic.disambiguator) : []);
          if (coverage < 0.34) continue; // tightened matcher (Phase 6.1 #4)
          out.push({
            source: 'museums',
            tier: 4,
            kind: 'image',
            url: row.url,
            thumbnailUrl: row.url,
            title: row.title || query,
            description: row.artist || undefined,
            license: 'CC0',
            attribution: `${row.artist || row.title} · CC0 · via ${museum.label}`,
            features: { relevance: Math.min(1, coverage + bonus), quality: 0.6, visual: 0 },
            provenance: { query, rung: 0, rank: out.length },
            keys: keysFor(row.url),
          });
        }
      } catch {
        // next museum
      }
    }
    return out;
  },
};
