/**
 * Openverse adapter (Phase 6.1 #1): general CC image net covering Flickr,
 * museum and other CC aggregators. `license` filtered to permissive (cc0/by),
 * `category=photograph` to avoid diagrams.
 *
 * Auth tiers (highest first):
 *   1. OPENVERSE_CLIENT_ID + OPENVERSE_CLIENT_SECRET → official
 *      @openverse/api-client with OAuth client-credentials (Bearer token,
 *      auto-refreshed by the client) → authenticated rate limit.
 *   2. OPENVERSE_API_KEY (the client ID) as `api_key` query param →
 *      registered-but-unauthenticated rate limit.
 *   3. Anonymous → lowest rate limit.
 *
 * The official client does not accept an AbortSignal, so the authenticated
 * path races its request against a local timeout (throws AbortError so the
 * resolver records a `timeout` trace step).
 */

import { OpenverseClient } from '../vendor/openverse-api-client/index.js';
import { MediaCandidate, TopicProfile } from '../types.js';
import { AdapterBudget, fetchJson, keysFor, MediaSourceAdapter } from './index.js';
import { normalizeLicense } from '../mediaScoring.js';
import { effectiveSearchQuery, nameCoverage, passesDisambiguatorGate, tokenizeTopic } from '../mediaQuery.js';

const OPENVERSE_USER_AGENT = 'Riffle/1.0 (educational archive viewer)';

let cachedClient: ReturnType<typeof OpenverseClient> | null = null;
let cachedFor = '';

/** Lazily create (and cache) the authenticated client when credentials exist. */
function authClient(): ReturnType<typeof OpenverseClient> | null {
  const clientId = process.env.OPENVERSE_CLIENT_ID || '';
  const clientSecret = process.env.OPENVERSE_CLIENT_SECRET || '';
  if (!clientId || !clientSecret) return null;
  const forKey = `${clientId}:${clientSecret}`;
  if (!cachedClient || cachedFor !== forKey) {
    // Pin the .org base: the client's default (.engineering) does not serve
    // the OAuth token endpoint (405), so auth would silently fall back to anon.
    cachedClient = OpenverseClient({
      baseUrl: 'https://api.openverse.org/',
      credentials: { clientId, clientSecret },
    });
    cachedFor = forKey;
  }
  return cachedClient;
}

/**
 * Search Openverse images. Returns the parsed API body (`results` array
 * inside). Throws on HTTP error or timeout.
 */
async function searchImages(query: string, signal: AbortSignal, timeoutMs: number): Promise<any> {
  const client = authClient();
  if (client) {
    const timeoutErr: any = new Error('timeout');
    timeoutErr.name = 'AbortError';
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const res = await Promise.race([
        client('GET v1/images/', {
          params: { q: query, license: 'cc0,by', category: 'photograph', size: 'large' },
          headers: { 'User-Agent': OPENVERSE_USER_AGENT },
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(timeoutErr), timeoutMs);
        }),
      ]);
      if (res.meta.status >= 400) throw new Error(`HTTP ${res.meta.status}`);
      return res.body;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  // Fallback: legacy api_key query param (registered) or anonymous.
  const apiKey = process.env.OPENVERSE_API_KEY || process.env.VITE_OPENVERSE_API_KEY || '';
  const keyParam = apiKey ? `&api_key=${encodeURIComponent(apiKey)}` : '';
  return fetchJson(
    `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&license=cc0,by&category=photograph&size=large${keyParam}`,
    { signal, timeoutMs, userAgent: OPENVERSE_USER_AGENT }
  );
}

export const openverseAdapter: MediaSourceAdapter = {
  id: 'openverse',
  tier: 4,
  kinds: ['image'] as ('video' | 'image')[],
  applies: () => true, // general source
  requiredEnv: [], // key is optional; without it we simply get a lower rate limit
  // Throttle adapts to the auth tier actually in effect. Authenticated
  // Openverse allows 100 req/min + 10k req/day → qps 1.5 (=90/min) stays
  // under the burst limit. Anonymous is only 20/min → qps 0.3 (=18/min).
  // dailyBudget documents the API ceiling; it is not enforced locally — the
  // API's own 429s are the backstop.
  get rateLimit() {
    const authed =
      Boolean(process.env.OPENVERSE_CLIENT_ID) && Boolean(process.env.OPENVERSE_CLIENT_SECRET);
    return { qps: authed ? 1.5 : 0.3, dailyBudget: authed ? 10000 : 200 };
  },

  async search(topic: TopicProfile, ctx: AdapterBudget): Promise<MediaCandidate[]> {
    const query = effectiveSearchQuery(topic);
    const data = await searchImages(query, ctx.signal, 8000);
    const results: any[] = data?.results || [];
    if (results.length === 0) return [];

    const disambTokens = topic.disambiguator ? tokenizeTopic(topic.disambiguator) : [];
    const out: MediaCandidate[] = [];
    for (const r of results.slice(0, 10)) {
      const url: string | undefined = r.url;
      const thumb: string | undefined = r.thumbnail || url;
      if (!url || !thumb) continue;
      const lic = normalizeLicense(r.license);
      if (!lic.ok) continue;

      const tags: string[] = Array.isArray(r.tags)
        ? r.tags
            .map((t: any) => (typeof t === 'string' ? t : String(t?.name || '')).trim())
            .filter(Boolean)
        : [];
      const haystack = `${r.title || ''} ${r.description || ''} ${tags.join(' ')}`;
      const { coverage, bonus, matchedDisamb } = nameCoverage(haystack, topic.tokens, disambTokens);
      if (coverage < 0.5) continue; // strict relevance_name gate (noisy aggregator metadata)
      if (!passesDisambiguatorGate(disambTokens, matchedDisamb)) continue;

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
        categories: tags.length > 0 ? tags : undefined,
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
