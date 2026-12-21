/**
 * Over-cap video purge (BUG-2026-12-10T02-29-50Z, media-video-policy.md §6).
 *
 * The e11 duration cap gated INGESTION but never re-checked stored rows: the
 * 2026-12-10 audit found 73 Commons videos over the 10-minute cap still
 * attached to live `topic_cards`, including a 39-minute MMR-vaccine talk on
 * the hook card. This module re-judges stored video slides against the
 * canonical R1 gate and demotes violators through `ArchiveStore.setSlideMedia`
 * — the same write path the gap engine uses, so the topics row, serving index,
 * and deckExtras stay in sync.
 *
 * Demotion is reversible: every change is recorded in the returned log, and
 * re-attaching media later is a plain `setSlideMedia` write.
 *
 * Scope: Commons-hosted rows (`upload.wikimedia.org`), whose durations are
 * resolvable from the Commons API. `yt:` rows are reported but left untouched
 * (the YouTube quality gate re-checks them on its own cadence).
 */

import { WIKIMEDIA_USER_AGENT } from './wikimediaShared.js';

export interface StoredVideoRow {
  id: number;
  topicId: string;
  slideIndex: number;
  mediaUrl: string;
}

export interface VideoDemotion {
  id: number;
  topicId: string;
  slideIndex: number;
  mediaUrl: string;
  /** Resolved duration in seconds, or null when Commons had no parsable size. */
  durationSec: number | null;
  reason: 'over_cap' | 'unknown_duration';
}

const COMMONS_VIDEO_RE =
  /^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\/(?:[0-9a-f]\/[0-9a-f]{2}\/)?(.+)$/i;

/** Commons file name for a stored media URL, or null when not Commons-hosted. */
export function commonsFileName(mediaUrl: string): string | null {
  const m = COMMONS_VIDEO_RE.exec(mediaUrl.split('?')[0]);
  return m ? decodeURIComponent(m[1]) : null;
}

/**
 * Pure decision core: given stored video rows and a resolved-duration lookup,
 * return the rows the R1 gate rejects. A video is allowed only with a KNOWN
 * duration at or below the cap (isVideoDurationAllowed, media-video-policy R1).
 */
export function findOverCapViolations(
  rows: StoredVideoRow[],
  durationFor: (fileName: string) => number | null | undefined,
  capSec: number
): VideoDemotion[] {
  const out: VideoDemotion[] = [];
  for (const row of rows) {
    const fileName = commonsFileName(row.mediaUrl);
    if (!fileName) continue; // yt: rows and other hosts are out of scope
    const durationSec = durationFor(fileName);
    if (durationSec === undefined || durationSec === null) {
      out.push({ ...row, durationSec: null, reason: 'unknown_duration' });
    } else if (durationSec > capSec) {
      out.push({ ...row, durationSec, reason: 'over_cap' });
    }
  }
  return out;
}

/** Commons titles are space/underscore-insensitive; normalize map keys to match. */
export function normalizeTitle(name: string): string {
  return name.replace(/_/g, ' ').trim();
}

/**
 * Batch-resolve Commons video durations via the videoinfo API
 * (prop=videoinfo&viprop=size → `duration` field, in seconds). Keys are
 * title-normalized (spaces, not underscores). Files the API does not report
 * (missing pages, transcoding) are simply absent from the map.
 */
export async function resolveCommonsDurations(
  fileNames: string[],
  fetchImpl: typeof fetch = fetch
): Promise<Map<string, number>> {
  const durations = new Map<string, number>();
  const BATCH = 50;
  for (let i = 0; i < fileNames.length; i += BATCH) {
    const batch = fileNames.slice(i, i + BATCH);
    const url = new URL('https://commons.wikimedia.org/w/api.php');
    url.searchParams.set('action', 'query');
    url.searchParams.set('prop', 'videoinfo');
    url.searchParams.set('viprop', 'size');
    url.searchParams.set('format', 'json');
    url.searchParams.set('formatversion', '2');
    // MediaWiki takes only ONE titles param and pipe-joins within it — repeated
    // params silently keep just the last title (that was the dry-run bug).
    url.searchParams.set('titles', batch.map((n) => `File:${n}`).join('|'));
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
    });
    if (!res.ok) throw new Error(`Commons videoinfo HTTP ${res.status}`);
    const json = (await res.json()) as {
      query?: {
        pages?: Array<{ title?: string; videoinfo?: Array<{ duration?: number }> }>;
      };
    };
    for (const page of json.query?.pages || []) {
      const title = page.title || '';
      const fileName = title.startsWith('File:') ? title.slice(5) : title;
      const seconds = page.videoinfo?.[0]?.duration;
      if (typeof seconds === 'number' && seconds > 0) durations.set(normalizeTitle(fileName), seconds);
    }
    // Politeness: stay well under the API rate limits between batches.
    if (i + BATCH < fileNames.length) await new Promise((r) => setTimeout(r, 500));
  }
  return durations;
}
