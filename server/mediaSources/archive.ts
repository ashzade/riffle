/**
 * Internet Archive adapter (Phase 6.1 #2): public-domain / CC video and
 * images for history, events, science/tech, culture.
 *
 * Metadata is noisy, so the strict relevance gate stays and short clips are
 * favored. For videos we resolve the best direct derivative (MP4/WebM) via
 * the metadata endpoint for the top candidates only (bounded fan-out).
 */

import { MediaCandidate, TopicProfile } from '../types.js';
import { AdapterBudget, fetchJson, keysFor, MediaSourceAdapter } from './index.js';
import { effectiveSearchQuery, nameCoverage, tokenizeTopic } from '../mediaQuery.js';

const PD_LICENSES = /(public domain|cc0|cc by|pdm|no restrictions)/i;

/**
 * Parses an Internet Archive metadata `length` value (per-file seconds, as a
 * string in most rows) into whole seconds. Anything malformed is undefined —
 * the shared R1 gate then rejects the video rather than serving a video of
 * unknown length (media-video-policy.md R1/R3).
 */
export function parseArchiveLength(raw?: string | number | null): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  const s = String(raw).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return undefined;
  const secs = Number(s);
  return Number.isFinite(secs) && secs >= 0 ? Math.floor(secs) : undefined;
}

export const archiveAdapter: MediaSourceAdapter = {
  id: 'archive',
  tier: 2,
  kinds: ['video', 'image'] as ('video' | 'image')[],
  applies: (t: TopicProfile) =>
    /histor|event|war|revolution|explor|century|19[0-9]{2}|20[0-9]{2}|documentar|culture|science|technology/i.test(
      `${t.category} ${t.title}`
    ),
  rateLimit: { qps: 1 },

  async search(topic: TopicProfile, ctx: AdapterBudget): Promise<MediaCandidate[]> {
    const query = effectiveSearchQuery(topic);
    // Videos: restrict to the Prelinger collection (~2,000+ digitized ephemeral/
    // industrial/educational films, 1920s–1980s) — searching all of archive.org
    // for movies returns noise. Images still search the whole archive.
    const data = await fetchJson(
      `https://archive.org/advancedsearch.php?q=${encodeURIComponent(`(${query}) AND ((mediatype:movies AND collection:prelinger) OR mediatype:images)`)}` +
        `&fl[]=identifier&fl[]=title&fl[]=licenseurl&fl[]=mediatype&rows=12&page=1&output=json`,
      { signal: ctx.signal, timeoutMs: 8000, userAgent: 'Riffle/1.0 (educational archive viewer)' }
    );
    const docs: any[] = data?.docs || [];
    if (docs.length === 0) return [];

    const out: MediaCandidate[] = [];
    for (const d of docs) {
      const license = Array.isArray(d.licenseurl) ? d.licenseurl.join(' ') : String(d.licenseurl || '');
      if (license && !PD_LICENSES.test(license)) continue; // license gate
      const title = Array.isArray(d.title) ? d.title.join(' ') : String(d.title || '');
      if (!title) continue;

      const { coverage, bonus } = nameCoverage(title, topic.tokens, topic.disambiguator ? tokenizeTopic(topic.disambiguator) : []);
      if (coverage < 0.5) continue; // strict relevance gate (noisy metadata)

      const isVideo = d.mediatype === 'movies';
      const thumb = `https://archive.org/services/img/${d.identifier}`;

      let url: string;
      let durationSec: number | undefined;
      if (isVideo) {
        // Resolve the best direct derivative for the top candidates only.
        url = `https://archive.org/download/${d.identifier}`;
        try {
          const meta = await fetchJson(`https://archive.org/metadata/${d.identifier}`, {
            signal: ctx.signal,
            timeoutMs: 6000,
            userAgent: 'Riffle/1.0 (educational archive viewer)',
          });
          const files: any[] = meta?.files || [];
          const pick =
            files.find((f) => /webm/i.test(f.format || '') && /720|480/i.test(f.name || '')) ||
            files.find((f) => /mp4/i.test(f.format || '') && /720|480/i.test(f.name || '')) ||
            files.find((f) => /webm/i.test(f.format || '')) ||
            files.find((f) => /mp4/i.test(f.format || ''));
          if (pick?.name) url = `https://archive.org/download/${d.identifier}/${encodeURIComponent(pick.name)}`;
          // R3: the metadata fetch already carries per-file `length` — use it
          // so the shared R1 gate can reject films of unknown/over-cap length.
          durationSec = parseArchiveLength(pick?.length ?? pick?.original);
        } catch {
          continue; // can't get a playable stream — skip this candidate
        }
      } else {
        url = `https://archive.org/download/${d.identifier}`;
      }

      out.push({
        source: 'archive',
        tier: isVideo ? 2 : 4,
        kind: isVideo ? 'video' : 'image',
        url,
        thumbnailUrl: thumb,
        durationSec,
        title,
        description: 'Internet Archive',
        license: license || 'Public Domain',
        attribution: `${title} · ${license || 'Public Domain'} · via Internet Archive`,
        features: { relevance: Math.min(1, coverage + bonus), quality: 0.4, visual: 0 },
        provenance: { query, rung: 0, rank: out.length },
        keys: [`archive:${d.identifier}`, ...keysFor(url, [thumb])],
      });
      if (out.length >= 4) break;
    }
    return out;
  },
};
