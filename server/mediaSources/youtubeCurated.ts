/**
 * Curated YouTube sources (specs/tech-architecture/media-video-policy.md Phase 5.2).
 *
 * A cheap, first-class YouTube source backed by data/youtubeSources.json:
 *   - `videos`: pre-vetted specific video IDs, served with NO API key
 *     (metadata comes from the JSON + the free i.ytimg.com thumbnail host).
 *   - `channels`: curated educational channels fetched via the cheap
 *     `playlistItems` endpoint (10 units, needs YOUTUBE_API_KEY) for fresh,
 *     always-current content.
 *
 * This runs in the cheap fan-out (before the expensive search): a curated
 * match is high-quality by construction and costs little, so it can satisfy
 * MEDIA_GOOD_ENOUGH and let the resolver skip the 100-unit search.
 */

import fs from 'fs';
import path from 'path';
import { MediaCandidate, TopicProfile } from '../types.js';
import { AdapterBudget, keysFor, MediaSourceAdapter } from './index.js';
import { nameCoverage, tokenizeTopic } from '../mediaQuery.js';
import { DATA_DIR } from '../paths.js';
import { getFailedUrls } from '../mediaFailureLog.js';
import { isMediaReported } from '../reportedMediaStore.js';
import { logger } from '../logger.js';
import { fetchYouTubeJson, enqueueYouTubeCall, getYouTubeConfig, isYouTubeApiPaused, parseYouTubeIsoDuration } from './youtube.js';

const SOURCES_FILE = path.resolve(DATA_DIR, 'youtubeSources.json');

interface CuratedVideo {
  id: string;
  title: string;
  channel: string;
  license: string;
  durationSec?: number;
  topics: string[];
}
interface CuratedChannel {
  name: string;
  channelId: string;
  topics: string[];
}
interface CuratedSources {
  videos: CuratedVideo[];
  channels: CuratedChannel[];
}

let sourcesCache: { at: number; value: CuratedSources } | null = null;
function loadSources(): CuratedSources {
  if (sourcesCache && Date.now() - sourcesCache.at < 30 * 60 * 1000) return sourcesCache.value;
  let value: CuratedSources = { videos: [], channels: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(SOURCES_FILE, 'utf-8'));
    value = {
      videos: Array.isArray(parsed.videos) ? parsed.videos : [],
      channels: Array.isArray(parsed.channels) ? parsed.channels : [],
    };
  } catch {
    value = { videos: [], channels: [] };
  }
  sourcesCache = { at: Date.now(), value };
  return value;
}

function tokenize(text: string): string[] {
  return (text || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
}

/** Keyword overlap between the topic and a curated entry's topics. */
function matchScore(topic: TopicProfile, entryTopics: string[]): number {
  const topicTokens = new Set([...tokenize(topic.clean || topic.title || ''), ...tokenize((topic.summary || '').slice(0, 200))]);
  if (topicTokens.size === 0) return 0;
  let matched = 0;
  for (const t of entryTopics || []) {
    for (const wt of tokenize(t)) if (topicTokens.has(wt)) { matched++; break; }
  }
  return matched / Math.max(1, (entryTopics || []).length);
}

function isUsableVideoId(id: string): boolean {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(id);
}

export const youtubeCuratedAdapter: MediaSourceAdapter = {
  id: 'youtube_curated',
  tier: 3,
  kinds: ['video'],
  applies: (topic) => {
    const s = loadSources();
    // Apply when the topic plausibly matches a curated entry, or when channels
    // exist (cheap to probe). Never applies if the file is empty.
    if (s.videos.length === 0 && s.channels.length === 0) return false;
    const best = Math.max(
      ...s.videos.map((v) => matchScore(topic, v.topics)),
      ...s.channels.map((c) => matchScore(topic, c.topics)),
      0,
    );
    return best >= 0.2;
  },
  rateLimit: { qps: 1 },
  requiredEnv: undefined, // the no-key video path always works; channels need the key

  async search(topic: TopicProfile, _ctx: AdapterBudget): Promise<MediaCandidate[]> {
    const cfg = getYouTubeConfig();
    const sources = loadSources();
    const dead = getFailedUrls();
    const topicTokens = topic.tokens;
    const disambigTokens = topic.disambiguator ? tokenizeTopic(topic.disambiguator) : [];
    const out: MediaCandidate[] = [];
    const seen = new Set<string>();

    const pushCandidate = (c: MediaCandidate) => {
      const k = c.youtubeVideoId || c.url;
      if (seen.has(k)) return;
      if (c.keys.some((key) => dead.has(key) || isMediaReported(key))) return;
      seen.add(k);
      out.push(c);
    };

    // 1) Curated videos — no API key.
    for (const v of sources.videos) {
      if (!isUsableVideoId(v.id)) continue;
      if (matchScore(topic, v.topics) < 0.2) continue;
      // R3/strict R1 (media-video-policy.md): a curated entry must declare its
      // duration. The old `?? 0` default let undeclared entries sail through
      // the cap check as 0-second videos.
      if (!Number.isFinite(v.durationSec) || (v.durationSec as number) < 0) {
        logger.warn({ source: 'youtube_curated', videoId: v.id }, 'curated video missing durationSec — rejected');
        continue;
      }
      const durationSec = v.durationSec as number;
      if (durationSec > cfg.maxDurationS) continue;
      const thumbnail = `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`;
      const { coverage } = nameCoverage(`${v.title} ${v.channel}`, topicTokens, disambigTokens);
      pushCandidate({
        source: 'youtube_curated',
        tier: 3,
        kind: 'video',
        url: thumbnail,
        thumbnailUrl: thumbnail,
        durationSec,
        title: v.title,
        description: `Curated · ${v.channel}`,
        license: v.license || 'YouTube embed (curated)',
        attribution: `${v.channel} · curated`,
        features: { relevance: Math.max(coverage, 0.6), quality: 0.8, visual: 0.5 },
        provenance: { query: topic.clean || topic.title, rung: 0, rank: 0 },
        keys: keysFor(thumbnail, [`yt:${v.id}`]),
        youtubeVideoId: v.id,
      });
    }

    // 2) Curated channels — cheap playlistItems (needs the API key).
    const apiKey = (process.env.YOUTUBE_API_KEY || process.env.VITE_YOUTUBE_API_KEY || '').trim().replace(/^['"]|['"]$/g, '');
    if (apiKey && apiKey !== 'MY_YOUTUBE_API_KEY' && apiKey.length >= 10 && !isYouTubeApiPaused()) {
      for (const ch of sources.channels) {
        if (isYouTubeApiPaused()) break;
        if (!ch.channelId || matchScore(topic, ch.topics) < 0.2) continue;
        // uploads playlist = "UU" + the 22 chars after the "UC" prefix.
        const uploads = ch.channelId.startsWith('UC') ? `UU${ch.channelId.slice(2)}` : ch.channelId;
        const url = `https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails,snippet&maxResults=25&playlistId=${encodeURIComponent(uploads)}&key=${apiKey}`;
        const { data, status } = await enqueueYouTubeCall(() => fetchYouTubeJson(url, `playlist:${ch.name}`));
        if (status !== 'ok' || !data) continue; // quota/rate-limited/error: skip, not a miss
        // playlistItems carries NO duration field — the old code parsed the
        // (never-present) contentDetails.videoDuration/duration as ISO-8601,
        // got Infinity, and rejected every curated-channel video. Exact
        // durations come from one videos.list call (1 quota unit for up to
        // 50 ids); strict R1 rejects anything whose duration stays unknown.
        const itemsById = new Map<string, { title: string; thumbnail: string }>();
        for (const item of data.items || []) {
          const videoId: string | undefined = item.contentDetails?.videoId || item.snippet?.resourceId?.videoId;
          if (!videoId || !isUsableVideoId(videoId)) continue;
          itemsById.set(videoId, {
            title: item.snippet?.title || '',
            thumbnail: item.snippet?.thumbnails?.high?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          });
        }
        const ids = [...itemsById.keys()];
        const durationById = new Map<string, number>();
        if (ids.length > 0) {
          const durUrl = `https://www.googleapis.com/youtube/v3/videos?part=contentDetails&maxResults=50&id=${encodeURIComponent(ids.join(','))}&key=${apiKey}`;
          const { data: vd, status: vdStatus } = await enqueueYouTubeCall(() => fetchYouTubeJson(durUrl, `durations:${ch.name}`));
          if (vdStatus === 'ok' && vd) {
            for (const v of vd.items || []) {
              const sec = parseYouTubeIsoDuration(v.contentDetails?.duration || '');
              if (Number.isFinite(sec)) durationById.set(String(v.id), sec);
            }
          }
        }
        for (const [videoId, meta] of itemsById) {
          const durationSec = durationById.get(videoId);
          if (durationSec === undefined || durationSec < cfg.minDurationS || durationSec > cfg.maxDurationS) continue;
          const { coverage } = nameCoverage(`${meta.title} ${ch.name}`, topicTokens, disambigTokens);
          if (coverage < cfg.minRelevance) continue;
          pushCandidate({
            source: 'youtube_curated',
            tier: 3,
            kind: 'video',
            url: meta.thumbnail,
            thumbnailUrl: meta.thumbnail,
            durationSec,
            title: meta.title,
            description: `From ${ch.name}`,
            license: 'YouTube embed (non-CC)',
            attribution: `${ch.name} · curated channel`,
            features: { relevance: coverage, quality: 0.7, visual: 0.5 },
            provenance: { query: topic.clean || topic.title, rung: 0, rank: 0 },
            keys: keysFor(meta.thumbnail, [`yt:${videoId}`]),
            youtubeVideoId: videoId,
          });
        }
      }
    }

    return out;
  },
};
