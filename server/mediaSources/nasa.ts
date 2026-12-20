/**
 * NASA Image & Video Library adapter (Tier 2 video / Tier 4 image).
 *
 * Phase 1.4: the space gate is now a word-boundary regex with the missing
 * terms added and the false-positive stems removed, and Phase 3.5 replaces
 * it with the Wikidata `instanceOf` type set (regex kept as fallback).
 * Phase 1.4 also adds NASA *images* as a tier 4 candidate source.
 */

import { MediaCandidate, TopicProfile } from '../types.js';
import { AdapterBudget, fetchJson, keysFor, MediaSourceAdapter } from './index.js';
import { normalizeLicense } from '../mediaScoring.js';
import { effectiveSearchQuery, nameCoverage, tokenizeTopic } from '../mediaQuery.js';

/**
 * Space-related gate (Phase 1.4). Word boundaries fix the old `mars`-matches
 * "Marsalis" class of false positives; `solar` requires a space context.
 */
const SPACE_REGEX =
  /\b(astronomy|astrophysics|cosmic|cosmos|telescope|supernova|nebula|galaxy|galaxies|apollo|lunar|moon|mars|jupiter|saturn|uranus|neptune|venus|mercury|pluto|asteroid|comet|exoplanet|black hole|hubble|webb|james webb|iss|space station|voyager|astronaut|rocket|shuttle|orbit|satellite|spacecraft|space program|solar (system|eclipse|flare|wind|cycle)|\bsun\b|nasa)\b/i;

/**
 * Phase 3.5: space-related Wikidata types (instanceOf set). When the topic
 * has an entity, this is authoritative; the regex is the fallback for topics
 * without one.
 */
const SPACE_TYPES = new Set([
  'Q11425', // astronomical body
  'Q1124921', // planet
  'Q223410', // star
  'Q18841613', // exoplanet
  'Q15100', // galaxy (also in TYPE_ROUTE)
  'Q3043988', // nebula
  'Q189539', // space program
  'Q11573', // space agency
  'Q41590', // spacecraft
  'Q10862', // satellite
  'Q10570', // space station
  'Q176513', // astronaut
  'Q11447', // rocket
  'Q7009', // comet
  'Q1018', // asteroid
  'Q1268', // moon
  'Q18151', // telescope
]);

export function isSpaceTopic(topic: TopicProfile): boolean {
  if (topic.instanceOf?.some((q) => SPACE_TYPES.has(q))) return true;
  if (topic.instanceOf?.length) return false; // has a type, and it's not space
  return SPACE_REGEX.test(`${topic.category} ${topic.title}`);
}

/** Generic words that must never alone make a NASA hit "relevant". */
const NASA_STOPWORDS = new Set([
  'earth', 'climate', 'change', 'crust', 'depth', 'descent', 'borehole', 'drill',
  'kilometer', 'rock', 'sample', 'ocean', 'trench', 'sea', 'space', 'orbit',
  'science', 'study', 'flight', 'view', 'mission', 'observation', 'global',
  'system', 'research', 'world', 'exploration', 'center', 'goddard', 'nasa',
  'laboratory', 'test', 'surface', 'anomaly', 'mystery', 'event', 'history',
  'discovery', 'ancient', 'structure',
]);

const API = 'https://images-api.nasa.gov/search';

export const nasaAdapter: MediaSourceAdapter = {
  id: 'nasa',
  tier: 2,
  kinds: ['video', 'image'] as ('video' | 'image')[],
  applies: (topic: TopicProfile) => isSpaceTopic(topic),
  rateLimit: { qps: 2 },

  async search(topic: TopicProfile, ctx: AdapterBudget): Promise<MediaCandidate[]> {
    const query = effectiveSearchQuery(topic);
    const data = await fetchJson(
      `${API}?q=${encodeURIComponent(query)}&media_type=video,image`,
      { signal: ctx.signal, timeoutMs: 8000 }
    );
    const items: any[] = data?.collection?.items || [];
    if (items.length === 0) return [];

    const searchTokens = topic.tokens.filter((w) => w.length > 3 && !NASA_STOPWORDS.has(w));
    if (searchTokens.length === 0) return [];

    const out: MediaCandidate[] = [];
    for (const item of items.slice(0, 6)) {
      const mediaType: string = item.data?.[0]?.media_type || '';
      const kind: 'video' | 'image' = mediaType === 'video' ? 'video' : 'image';
      const itemTitle: string = item.data?.[0]?.title || '';
      const hasRelevance = searchTokens.some((tok) => itemTitle.toLowerCase().includes(tok));
      if (!hasRelevance) continue; // relevance_name gate

      const collectionHref: string | undefined = item.href;
      if (!collectionHref) continue;

      let assetList: string[] = [];
      try {
        assetList = await fetchJson(collectionHref, { signal: ctx.signal, timeoutMs: 8000 });
      } catch {
        continue;
      }

      let url: string | undefined;
      if (kind === 'video') {
        url =
          assetList.find((u) => u.endsWith('~medium.mp4')) ||
          assetList.find((u) => u.endsWith('~orig.mp4')) ||
          assetList.find((u) => u.endsWith('.mp4'));
      } else {
        url =
          assetList.find((u) => u.endsWith('~orig.jpg')) ||
          assetList.find((u) => u.endsWith('~medium.jpg')) ||
          assetList.find((u) => /\.(jpe?g|png)(\?|$)/i.test(u));
      }
      if (!url) continue;
      if (url.startsWith('http://')) url = url.replace('http://', 'https://');

      const thumb = item.links?.find((l: any) => l.rel === 'preview')?.href;
      const creator = item.data?.[0]?.secondary_creator || 'NASA';
      const { coverage, bonus } = nameCoverage(`${itemTitle} ${item.data?.[0]?.description || ''}`, topic.tokens, topic.disambiguator ? tokenizeTopic(topic.disambiguator) : []);

      out.push({
        source: 'nasa',
        tier: kind === 'video' ? 2 : 4,
        kind,
        url,
        thumbnailUrl: thumb,
        title: itemTitle,
        description: item.data?.[0]?.description || undefined,
        license: 'Public Domain',
        attribution: `${creator} · Public Domain · via NASA Image & Video Library`,
        features: { relevance: Math.min(1, coverage + bonus), quality: 0.6, visual: 0 },
        provenance: { query, rung: 0, rank: out.length },
        keys: keysFor(url, thumb ? [thumb] : []),
      });
    }
    return out;
  },
};
