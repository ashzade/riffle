/**
 * Optional adapters (Phase 6.1 #5–#8) — each gated behind its own key/flag
 * and cut first if scope pressure hits (risk table).
 */

import { MediaCandidate, TopicProfile } from '../types.js';
import { AdapterBudget, fetchJson, keysFor, MediaSourceAdapter } from './index.js';
import { normalizeLicense } from '../mediaScoring.js';
import { effectiveSearchQuery, nameCoverage, tokenizeTopic } from '../mediaQuery.js';

// ---------------------------------------------------------------------------
// Europeana / DPLA (Phase 6.1 #5): history, culture, European topics.
// ---------------------------------------------------------------------------

export const europeanaAdapter: MediaSourceAdapter = {
  id: 'europeana',
  tier: 4,
  kinds: ['image'] as ('video' | 'image')[],
  applies: (t: TopicProfile) =>
    /european|roman|medieval|war|revolution|empire|ancient|viking|renaissance|greek|egypt|culture|histor/i.test(
      `${t.category} ${t.title}`
    ),
  requiredEnv: ['EUROPEANA_API_KEY'],
  rateLimit: { qps: 1 },

  async search(topic: TopicProfile, ctx: AdapterBudget): Promise<MediaCandidate[]> {
    const key = process.env.EUROPEANA_API_KEY || '';
    const query = effectiveSearchQuery(topic);
    const data = await fetchJson(
      `https://www.europeana.eu/api/v2/records.json?wskey=${encodeURIComponent(key)}&query=${encodeURIComponent(query)}&rights=cc0*%2Cby*&limit=8`,
      { signal: ctx.signal, timeoutMs: 8000, userAgent: 'Riffle/1.0 (educational archive viewer)' }
    );
    const results: any[] = data?.results || [];
    const out: MediaCandidate[] = [];
    for (const r of results) {
      const img = r.aggregations?.iiif_manifest?.[0] || r.aggregations?.file?.[0];
      const url: string | undefined = img?.['@id'] || img?.files?.[0]?.['@id'];
      if (!url || !/^https?:/.test(url)) continue;
      const rights: string = r.rights || '';
      if (!normalizeLicense(rights).ok) continue;
      const { coverage, bonus } = nameCoverage(`${r.title?.[0] || ''} ${r.dc_description?.[0] || ''}`, topic.tokens, topic.disambiguator ? tokenizeTopic(topic.disambiguator) : []);
      if (coverage < 0.34) continue;
      out.push({
        source: 'europeana',
        tier: 4,
        kind: 'image',
        url,
        thumbnailUrl: url,
        title: r.title?.[0] || query,
        license: rights,
        attribution: `${r.title?.[0] || query} · ${rights} · via Europeana`,
        features: { relevance: Math.min(1, coverage + bonus), quality: 0.5, visual: 0 },
        provenance: { query, rung: 0, rank: out.length },
        keys: keysFor(url),
      });
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// ESA / ESO / NOAA Earth-science imagery (Phase 6.1 #6).
// ---------------------------------------------------------------------------

export const esaAdapter: MediaSourceAdapter = {
  id: 'esa',
  tier: 2,
  kinds: ['image', 'video'] as ('video' | 'image')[],
  applies: (t: TopicProfile) =>
    t.instanceOf?.some((q) => ['Q11425', 'Q1124921', 'Q223410', 'Q18841613', 'Q15100', 'Q3043988'].includes(q)) ||
    /\b(space|satellite|rocket|launch|orbit|planet|telescope)\b/i.test(`${t.category} ${t.title}`),
  rateLimit: { qps: 1 },

  async search(topic: TopicProfile, ctx: AdapterBudget): Promise<MediaCandidate[]> {
    // ESA image API (no key required for basic search)
    const query = effectiveSearchQuery(topic);
    const data = await fetchJson(
      `https://images-api.esa.int/api/v1/search/?q=${encodeURIComponent(query)}&size=8`,
      { signal: ctx.signal, timeoutMs: 8000, userAgent: 'Riffle/1.0 (educational archive viewer)' }
    );
    const results: any[] = data?.results || data?.hits || [];
    const out: MediaCandidate[] = [];
    for (const r of results) {
      const url: string | undefined = r['thumbnail'] || r['preview'] || r['url'];
      if (!url || !/^https?:/.test(url)) continue;
      const { coverage, bonus } = nameCoverage(`${r['title'] || ''} ${r['description'] || ''}`, topic.tokens, topic.disambiguator ? tokenizeTopic(topic.disambiguator) : []);
      if (coverage < 0.34) continue;
      out.push({
        source: 'esa',
        tier: 4,
        kind: 'image',
        url,
        thumbnailUrl: url,
        title: r['title'] || query,
        license: 'CC BY 4.0',
        attribution: `ESA · CC BY 4.0`,
        features: { relevance: Math.min(1, coverage + bonus), quality: 0.5, visual: 0 },
        provenance: { query, rung: 0, rank: out.length },
        keys: keysFor(url),
      });
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// iNaturalist / GBIF (Phase 6.1 #7): species & taxa (P31 = taxon).
// Only observations with permissive photo licenses; research-grade preferred.
// ---------------------------------------------------------------------------

export const inaturalistAdapter: MediaSourceAdapter = {
  id: 'inaturalist',
  tier: 4,
  kinds: ['image'] as ('video' | 'image')[],
  applies: (t: TopicProfile) =>
    t.instanceOf?.some((q) => ['Q16621', 'Q179029', 'Q653', 'Q161151'].includes(q)) ||
    /\b(species|animal|bird|plant|fish|insect|mammal|reptile|fungus|taxon)\b/i.test(`${t.category} ${t.title}`),
  rateLimit: { qps: 1 },

  async search(topic: TopicProfile, ctx: AdapterBudget): Promise<MediaCandidate[]> {
    // GBIF occurrence API: no key required for basic use, license filterable.
    const query = effectiveSearchQuery(topic);
    const data = await fetchJson(
      `https://api.gbif.org/v1/occurrence/search?s=${encodeURIComponent(query)}&has_media=true&has_photo=true&offscale=false&rows=8`,
      { signal: ctx.signal, timeoutMs: 8000, userAgent: 'Riffle/1.0 (educational archive viewer)' }
    );
    const results: any[] = data?.results || [];
    const out: MediaCandidate[] = [];
    for (const r of results) {
      const id = r.identifier;
      if (!id) continue;
      // Media is a sub-resource; fetch it for the top candidates only.
      let media: any[] = [];
      try {
        const mediaData = await fetchJson(`https://api.gbif.org/v1/occurrence/${id}/media`, {
          signal: ctx.signal,
          timeoutMs: 6000,
          userAgent: 'Riffle/1.0 (educational archive viewer)',
        });
        media = (mediaData?.results || []).filter((m: any) => m.type === 'STILLIMAGE');
      } catch {
        continue;
      }
      const img = media.find((m: any) => /cc0|cc by/i.test(m.license || '')) || media[0];
      const url: string | undefined = img?.['@id'];
      if (!url || !/^https?:/.test(url)) continue;
      if (img?.license && !normalizeLicense(img.license).ok) continue;
      const { coverage, bonus } = nameCoverage(`${r.scientificName || ''} ${r.species || ''}`, topic.tokens, topic.disambiguator ? tokenizeTopic(topic.disambiguator) : []);
      if (coverage < 0.34) continue;
      out.push({
        source: 'inaturalist',
        tier: 4,
        kind: 'image',
        url,
        thumbnailUrl: url,
        title: r.scientificName || query,
        license: img?.license || 'CC0',
        attribution: `${r.scientificName || query} · ${img?.license || 'CC0'} · via GBIF`,
        features: { relevance: Math.min(1, coverage + bonus), quality: 0.5, visual: 0 },
        provenance: { query, rung: 0, rank: out.length },
        keys: keysFor(url),
      });
      if (out.length >= 3) break;
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// Pexels / Pixabay (Phase 6.1 #8): ambient video for text-dominant cards ONLY.
// Never CC, never topic-relevant — strictly decorative, behind the
// MEDIA_FLAG_AMBIENT_BG flag (open decision answered: "if relevant, yes").
// ---------------------------------------------------------------------------

export const pexelsAdapter: MediaSourceAdapter = {
  id: 'pexels',
  tier: 4,
  kinds: ['video'] as ('video' | 'image')[],
  applies: () => false, // never in the normal cascade — invoked explicitly for ambient backgrounds
  requiredEnv: ['PEXELS_API_KEY'],
  rateLimit: { qps: 1 },

  async search(topic: TopicProfile, ctx: AdapterBudget): Promise<MediaCandidate[]> {
    const key = process.env.PEXELS_API_KEY || '';
    if (!key) return [];
    const query = effectiveSearchQuery(topic);
    const data = await fetchJson(
      `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&per_page=5&size=medium`,
      {
        signal: ctx.signal,
        timeoutMs: 8000,
        userAgent: 'Riffle/1.0 (educational archive viewer)',
        headers: { Authorization: key } as any,
      }
    );
    const results: any[] = data?.videos || [];
    const out: MediaCandidate[] = [];
    for (const v of results) {
      const files: any[] = v.video_files || [];
      const file = files.find((f) => /sd|medium/i.test(f.quality || '')) || files[0];
      const url: string | undefined = file?.link;
      if (!url) continue;
      const { coverage, bonus } = nameCoverage(`${v.url || ''}`, topic.tokens);
      out.push({
        source: 'pexels',
        tier: 4,
        kind: 'video',
        url,
        thumbnailUrl: v.image,
        durationSec: v.duration,
        title: `Ambient: ${query}`,
        license: 'Pexels License (decorative, not CC)',
        attribution: `${v.user?.name || 'Pexels contributor'} · Pexels License · decorative background`,
        features: { relevance: Math.min(1, coverage + bonus), quality: 0.5, visual: 0.8 },
        provenance: { query, rung: 0, rank: out.length },
        keys: keysFor(url, [v.image]),
      });
    }
    return out;
  },
};
