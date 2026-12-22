/**
 * Persistent media asset index (docs/media-improvements.md Phase 5.3).
 *
 * Key: QID (fallback: normalized title). Value: ranked list of vetted assets
 * with source, license, score, last-verified, failure/report counts, and
 * impression counts.
 *
 *   - Write path: after each accepted resolution.
 *   - Promotion: an asset with >= N impressions and zero failures/reports
 *     becomes `verified: true`; verified assets are served from the index
 *     without re-running the cascade (they replace manual
 *     VERIFIED_TOPIC_VIDEOS over time — the manual list stays as an override).
 *   - Read path: the resolver checks the index first, falling back to related
 *     QIDs (parent/part-of) so related topics reuse good assets.
 *   - Revalidation: index entries are checked against dead/reported keys on
 *     read (same as the in-memory cache).
 *   - Phase 8: client signals (media_fail / media_report / media_view) are
 *     aggregated here; high-failure assets are demoted and eventually evicted.
 */

import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './paths.js';
import { MediaCandidate, MediaSignalEvent, TopicProfile } from './types.js';
import { getFailedUrls } from './mediaFailureLog.js';
import { isMediaReported } from './reportedMediaStore.js';
import { normalizeTopic } from './mediaQuery.js';
import { isVideoDurationAllowed } from './mediaScoring.js';

const INDEX_FILE = path.resolve(DATA_DIR, 'mediaIndex.json');

export interface IndexedAsset {
  key: string; // canonical asset key (primary url or yt:id)
  source: string;
  tier: 1 | 2 | 3 | 4;
  kind: 'video' | 'image';
  url: string;
  thumbnailUrl?: string;
  youtubeVideoId?: string;
  durationSec?: number;
  title: string;
  license: string;
  attribution: string;
  score: number;
  verified: boolean;
  impressions: number;
  failures: number;
  reports: number;
  strongDwell: number; // Phase 8: count of long-dwell views
  lastVerifiedAt: string;
  lastUsedAt: string;
  relatedQids?: string[];
}

interface IndexEntry {
  qid?: string;
  title: string;
  instanceOf?: string[];
  assets: IndexedAsset[];
}

type MediaIndex = Record<string, IndexEntry>; // key: qid or normalized title

let index: MediaIndex | null = null;
let indexLoadedAt = 0;
let saveTimer: NodeJS.Timeout | null = null;

const PROMOTION_IMPRESSIONS = Number(process.env.MEDIA_INDEX_PROMOTE_IMPRESSIONS || 5);
const EVICTION_FAILURES = Number(process.env.MEDIA_INDEX_EVICT_FAILURES || 5);
const MAX_ASSETS_PER_ENTRY = 8;

function load(): MediaIndex {
  if (index && Date.now() - indexLoadedAt < 5 * 60 * 1000) return index;
  let parsed: MediaIndex;
  try {
    parsed = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf-8'));
  } catch {
    parsed = {};
  }
  index = parsed;
  indexLoadedAt = Date.now();
  return parsed;
}

function scheduleSave(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (!index) return;
    fs.mkdir(path.dirname(INDEX_FILE), { recursive: true }, () => {
      fs.writeFile(INDEX_FILE, JSON.stringify(index), (err) => {
        if (err) console.warn('[MediaIndex] persist failed:', err.message);
      });
    });
  }, 2000);
}

function fallbackIndexKey(title: string): string {
  const norm = normalizeTopic(title);
  const clean = norm.clean.toLowerCase();
  return norm.disambiguator ? `${clean} (${norm.disambiguator.toLowerCase()})` : clean;
}

function entryKey(topic: { qid?: string; title: string }): string {
  return topic.qid || fallbackIndexKey(topic.title);
}

function isAssetDead(a: IndexedAsset, deadUrls: Set<string>): boolean {
  const keys = [a.key, a.url, a.thumbnailUrl, a.youtubeVideoId ? `yt:${a.youtubeVideoId}` : undefined].filter(Boolean) as string[];
  for (const k of keys) {
    if (deadUrls.has(k) || isMediaReported(k)) return true;
  }
  return false;
}

/**
 * Read path: best vetted asset for a topic. Checks the topic's own entry,
 * then related QIDs (parent/part-of). Returns null when nothing is
 * verified-and-alive.
 */
export function lookupIndexedAsset(
  topic: { qid?: string; title: string; instanceOf?: string[] },
  excludeKeys: Iterable<string> = []
): IndexedAsset | null {
  const idx = load();
  const dead = getFailedUrls();
  const exclude = new Set(excludeKeys);

  const keys = [
    topic.qid,
    fallbackIndexKey(topic.title),
    ...(topic.instanceOf || []),
  ].filter(Boolean) as string[];

  let best: IndexedAsset | null = null;
  for (const k of keys) {
    const entry = idx[k];
    if (!entry) continue;
    for (const a of entry.assets) {
      if (!a.verified) continue;
      if (exclude.has(a.key) || exclude.has(a.url) || (a.thumbnailUrl && exclude.has(a.thumbnailUrl))) continue;
      if (isAssetDead(a, dead)) continue;
      // R1 at the index read path (media-video-policy.md): a stored video
      // the cap would reject today (over cap, or duration never recorded —
      // e.g. indexed by the old `?? 0` bug era) is not served. Non-video
      // kinds fail open; the cap may only tighten, never loosen.
      if (!isVideoDurationAllowed(a.kind, a.durationSec)) continue;
      if (!best || a.score > best.score) best = a;
    }
  }
  return best;
}

/** Write path: record an accepted resolution in the index. */
export function recordResolution(topic: TopicProfile, candidate: MediaCandidate, score: number): void {
  const idx = load();
  const key = entryKey({ qid: topic.qid, title: topic.title });
  const entry = idx[key] || { title: topic.clean, assets: [] };
  if (topic.qid) entry.qid = topic.qid;
  entry.instanceOf = topic.instanceOf;

  const now = new Date().toISOString();
  const assetKey = candidate.keys[0] || candidate.url;
  const existing = entry.assets.find((a) => a.key === assetKey);
  if (existing) {
    existing.score = Math.max(existing.score, score);
    existing.lastUsedAt = now;
    existing.lastVerifiedAt = now;
  } else {
    entry.assets.push({
      key: assetKey,
      source: candidate.source,
      tier: candidate.tier,
      kind: candidate.kind,
      url: candidate.url,
      thumbnailUrl: candidate.thumbnailUrl,
      youtubeVideoId: candidate.youtubeVideoId,
      durationSec: candidate.durationSec,
      title: candidate.title,
      license: candidate.license,
      attribution: candidate.attribution,
      score,
      verified: false,
      impressions: 0,
      failures: 0,
      reports: 0,
      strongDwell: 0,
      lastVerifiedAt: now,
      lastUsedAt: now,
      relatedQids: topic.instanceOf,
    });
    entry.assets.sort((a, b) => b.score - a.score);
    entry.assets.splice(MAX_ASSETS_PER_ENTRY); // bound per-entry size
  }

  applyPromotion(entry);
  idx[key] = entry;
  scheduleSave();
}

/** Phase 5.3 promotion + Phase 8 demotion/eviction. */
function applyPromotion(entry: IndexEntry): void {
  for (const a of entry.assets) {
    if (!a.verified && a.impressions >= PROMOTION_IMPRESSIONS && a.failures === 0 && a.reports === 0) {
      a.verified = true;
      a.lastVerifiedAt = new Date().toISOString();
    }
    // Evict assets that keep failing or get reported.
    if (a.failures >= EVICTION_FAILURES || a.reports >= 2) {
      entry.assets.splice(entry.assets.indexOf(a), 1);
    }
  }
}

/**
 * Phase 8 signal ingestion. `assetKey` is the canonical key the client
 * reported (any representation — the caller normalizes via extractMediaKeys).
 * Aggregates counters only; user identifiers are dropped server-side.
 */
export function recordSignal(event: MediaSignalEvent, allKeys: string[]): void {
  const idx = load();
  const dead = getFailedUrls();

  // Find the entry+asset for any of the reported keys.
  // Find the entry+asset for any of the reported keys. An asset may be stored
  // under any of its representations (thumbnail url, yt:<id>, raw id), so match
  // on all of them — the client may send whichever it has.
  const assetMatches = (a: IndexedAsset, key: string): boolean =>
    a.key === key || a.url === key || (a.thumbnailUrl !== undefined && a.thumbnailUrl === key) ||
    (a.youtubeVideoId !== undefined && (key === `yt:${a.youtubeVideoId}` || key === a.youtubeVideoId));

  outer: for (const key of allKeys) {
    for (const entry of Object.values(idx)) {
      const asset = entry.assets.find((a) => assetMatches(a, key));
      if (!asset) continue;

      if (event.type === 'media_view') {
        asset.impressions += 1;
        if ((event.dwellMs || 0) > 8000) asset.strongDwell += 1;
      } else if (event.type === 'media_fail' || event.type === 'media_retry') {
        asset.failures += 1;
      } else if (event.type === 'media_report') {
        asset.reports += 1;
      } else if (event.type === 'media_complete') {
        asset.strongDwell += 1;
      }
      // Demotion: failing assets rank lower and stop being served.
      if (asset.failures > 0) asset.score = Math.max(0, asset.score - 0.1 * asset.failures);
      if (isAssetDead(asset, dead)) {
        entry.assets.splice(entry.assets.indexOf(asset), 1);
      }
      applyPromotion(entry);
      scheduleSave();
      break outer;
    }
  }
}

/** Test helper. */
export function _resetIndexForTesting(): void {
  index = null;
  indexLoadedAt = 0;
}

/**
 * Phase 8.2: a bounded score adjustment for a live-cascade candidate based on
 * its accumulated index history — failing assets are demoted, strong-dwell
 * assets promoted. Returns 0 when the asset has no index history. Applied in
 * gateAndScore so the learning loop shapes live picks, not just index-served
 * ones.
 */
export function getAssetIndexAdjustment(keys: string[]): number {
  if (keys.length === 0) return 0;
  const idx = load();
  const want = new Set(keys);
  let adj = 0;
  for (const entry of Object.values(idx)) {
    for (const a of entry.assets) {
      if (!want.has(a.key) && !want.has(a.url) && !(a.thumbnailUrl && want.has(a.thumbnailUrl))) continue;
      adj += -0.1 * a.failures + 0.05 * Math.min(a.strongDwell, 4);
    }
  }
  return Math.min(0.2, Math.max(-0.3, adj));
}
