/**
 * Pixabay Videos API adapter (Tier 3).
 *
 * A second video-hunt source alongside YouTube (the resolver calls both in
 * parallel when a video is wanted). Pixabay is a stock-footage library:
 *   - free tier: 100 requests/hour, 10,000/day — the HOURLY limit is the
 *     binding one, so we track a rolling hourly window in addition to the
 *     daily budget,
 *   - no CC/standard distinction: the Pixabay Content License is permissive
 *     (free for commercial use, attribution appreciated) — every hit passes
 *     the license gate,
 *   - hits carry no title, only tags — relevance is judged on tags +
 *     description, and popularity (views/downloads/likes) feeds quality.
 *
 * Selective spend mirrors YouTube: only called when a video is wanted and
 * the card is worth it (or the resolution is a background ingest).
 */

import fs from 'fs';
import path from 'path';
import { MediaCandidate, TopicProfile } from '../types.js';
import { AdapterBudget, keysFor, MediaSourceAdapter } from './index.js';
import { DATA_DIR } from '../paths.js';
import { getFailedUrls } from '../mediaFailureLog.js';
import { isMediaReported } from '../reportedMediaStore.js';
import { effectiveSearchQuery, nameCoverage, tokenizeTopic } from '../mediaQuery.js';
import { computeQualityScore } from './youtube.js';

const PX_QUOTA_FILE = path.resolve(DATA_DIR, 'pixabayQuota.json');
const PX_HIT_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const PX_MISS_CACHE_TTL_MS = 2 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Budget: daily counter + rolling hourly window (the free tier's 100/hour is
// the binding constraint, not the 10k/day).
// ---------------------------------------------------------------------------

let pxBudget: { date: string; used: number } | null = null;
let pxHourlyCalls: number[] = [];
let pxCooldownUntil = 0;
function pxBudgetTotal(): number {
  const raw = process.env.PIXABAY_DAILY_BUDGET;
  const parsed = raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(500, Math.round(parsed))) : 80;
}

function pxHourlyLimit(): number {
  const raw = process.env.PIXABAY_HOURLY_LIMIT;
  const parsed = raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isFinite(parsed) ? Math.max(1, Math.min(100, Math.round(parsed))) : 90;
}

function loadPxBudget(): { date: string; used: number } {
  const today = new Date().toISOString().slice(0, 10);
  if (pxBudget?.date === today) return pxBudget;
  try {
    const saved = JSON.parse(fs.readFileSync(PX_QUOTA_FILE, 'utf-8'));
    if (saved?.date === today) {
      pxBudget = { date: today, used: Number(saved.used) || 0 };
      return pxBudget;
    }
  } catch { /* first run or unreadable file */ }
  pxBudget = { date: today, used: 0 };
  return pxBudget;
}

function persistPxBudget(): void {
  const b = loadPxBudget();
  fs.mkdir(path.dirname(PX_QUOTA_FILE), { recursive: true }, () => {
    fs.writeFile(PX_QUOTA_FILE, JSON.stringify(b), (err) => {
      if (err) console.warn('[Pixabay] Failed to persist budget:', err.message);
    });
  });
}

function pruneHourlyWindow(): void {
  const cutoff = Date.now() - 60 * 60 * 1000;
  pxHourlyCalls = pxHourlyCalls.filter((t) => t > cutoff);
}

function pxSlotAvailable(): boolean {
  pruneHourlyWindow();
  if (pxHourlyCalls.length >= pxHourlyLimit()) return false;
  return loadPxBudget().used < pxBudgetTotal();
}

/** Record a call that actually hit the API. */
function consumePxSlot(): void {
  const b = loadPxBudget();
  b.used += 1;
  pxHourlyCalls.push(Date.now());
  persistPxBudget();
}

/**
 * Selective spend (mirrors youtubeSpendAllowed): daily + hourly budget and,
 * in interactive mode, a priority floor so low-value scrolls don't spend.
 */
export function pixabaySpendAllowed(mode: 'ingest' | 'interactive', youtubePriority?: number): boolean {
  if (Date.now() < pxCooldownUntil) return false;
  if (!pxSlotAvailable()) return false;
  const floorRaw = process.env.PIXABAY_PRIORITY_FLOOR || process.env.YOUTUBE_PRIORITY_FLOOR || '0.5';
  const floor = Number(floorRaw);
  if (mode === 'interactive' && (youtubePriority ?? 0) < floor) return false;
  return true;
}

const SPECIFIC_INCIDENT_TITLE_RE =
  /\b(?:flight|mission|expedition|operation|hurricane|cyclone|typhoon|earthquake|tsunami|apollo|soyuz|uss|hms|rms|mv|ss|pan\s+am|route|highway)\b/i;

/**
 * True when a title names a specific numbered event or historical incident
 * (e.g. "Pan Am Flight 7", "Apollo 13", "2012 phenomenon") where stock
 * footage libraries return misleading generic clips.
 */
export function isSpecificIncidentOrNumberedTitle(title: string): boolean {
  const trimmed = (title || '').trim();
  if (!trimmed) return false;
  return /\d/.test(trimmed) || SPECIFIC_INCIDENT_TITLE_RE.test(trimmed);
}

// ---------------------------------------------------------------------------
// API fetch with bounded 429 cooldown (the hourly limit surfaces as 429).
// ---------------------------------------------------------------------------

async function fetchPixabayJson(url: string): Promise<{ data: any; status: 'ok' | 'rate_limited' | 'error' | 'timeout' }> {
  if (Date.now() < pxCooldownUntil) return { data: null, status: 'rate_limited' };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  let res: Response;
  try {
    res = await fetch(url, { signal: controller.signal });
  } catch (err: any) {
    clearTimeout(timeout);
    return { data: null, status: err?.name === 'AbortError' ? 'timeout' : 'error' };
  }
  clearTimeout(timeout);

  if (res.status === 429) {
    pxCooldownUntil = Date.now() + 60 * 1000;
    console.warn('[Pixabay] rate-limited (429, hourly limit); pausing calls for 60s.');
    return { data: null, status: 'rate_limited' };
  }
  if (!res.ok) {
    console.warn(`[Pixabay] API response (${res.status}): ${res.statusText}`);
    return { data: null, status: 'error' };
  }
  return { data: await res.json(), status: 'ok' };
}

// ---------------------------------------------------------------------------
// Result cache (true empties only — timeouts/429s are never cached as misses)
// ---------------------------------------------------------------------------

const pxResultCache = new Map<string, { at: number; value: MediaCandidate[]; wasTrueEmpty: boolean }>();

// ---------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------

export const pixabayAdapter: MediaSourceAdapter = {
  id: 'pixabay',
  tier: 3,
  kinds: ['video'] as ('video' | 'image')[],
  applies: () => true, // called conditionally by the resolver, never in the cheap fan-out
  conditional: true,
  rateLimit: { qps: 5 }, // 200 ms spacing — politeness only; the hourly window is the real cap
  requiredEnv: ['PIXABAY_API_KEY'],

  async search(topic: TopicProfile, ctx: AdapterBudget): Promise<MediaCandidate[]> {
    const apiKey = (process.env.PIXABAY_API_KEY || '').trim().replace(/^['"]|['"]$/g, '');
    if (!apiKey || apiKey.length < 8) return [];
    if (!pixabaySpendAllowed(ctx.mode ?? 'ingest', topic.youtubePriority)) return [];

    // Stock-footage libraries almost never contain specific disambiguated
    // entities (e.g. "Aurora (aircraft)") or specific numbered/named incidents
    // (e.g. "Pan Am Flight 7") and instead return generic stock clips. Skip
    // Pixabay so Wikipedia/Commons/YouTube or the article image win cleanly.
    const disambTokens = topic.disambiguator ? tokenizeTopic(topic.disambiguator) : [];
    if (disambTokens.length > 0) return [];
    if (isSpecificIncidentOrNumberedTitle(topic.title)) return [];

    const cleanTitle = effectiveSearchQuery(topic) || topic.title;
    const cacheKey = `${cleanTitle}\u0000${topic.summary ? 'ctx' : 'plain'}`;
    const deadUrls = getFailedUrls();
    const cached = pxResultCache.get(cacheKey);
    if (cached && Date.now() - cached.at < (cached.value.length > 0 ? PX_HIT_CACHE_TTL_MS : PX_MISS_CACHE_TTL_MS)) {
      return cached.value.filter((c) => !c.keys.some((k) => deadUrls.has(k) || isMediaReported(k)));
    }

    const minDurationS = Number(process.env.PIXABAY_MIN_DURATION_S || 30);
    const maxDurationS = Number(process.env.PIXABAY_MAX_DURATION_S || 600);
    const minRelevance = Number(process.env.PIXABAY_MIN_RELEVANCE || 0.75);
    const perPage = 20;

    const url =
      `https://pixabay.com/api/videos/?key=${encodeURIComponent(apiKey)}` +
      `&q=${encodeURIComponent(cleanTitle)}&per_page=${perPage}&safesearch=true`;
    const { data, status } = await fetchPixabayJson(url);
    // Count every call that actually hit the API (a local cooldown skip doesn't).
    if (status !== 'rate_limited') consumePxSlot();
    if (!data) return []; // timeout/429/5xx: NOT a miss

    const hits: any[] = data.hits || [];
    const candidates: MediaCandidate[] = [];
    for (let idx = 0; idx < hits.length; idx++) {
      const hit = hits[idx];
      const id = hit?.id;
      if (!id) continue;
      if (isMediaReported(`pixabay:${id}`) || deadUrls.has(`pixabay:${id}`)) continue;

      // Stock-library safety: keep only clean, non-low-quality clips.
      if (hit.isGRated === false || hit.isLowQuality === true) continue;

      const durationSec = Number(hit.duration);
      if (!Number.isFinite(durationSec) || durationSec <= 0) continue;
      if (durationSec > maxDurationS) continue;

      const text = `${hit.name || ''} ${hit.tags || ''} ${hit.description || ''}`;
      const { coverage } = nameCoverage(text, topic.tokens, disambTokens);
      if (coverage < minRelevance) continue;
      // Only multi-token strong matches may waive the 30s floor: on 1-token
      // titles (e.g. "Aurora"), any tangentially tagged clip hits coverage=1.
      const strongMultiToken = topic.tokens.length >= 2 && coverage >= 0.8;
      if (durationSec < minDurationS && !strongMultiToken) continue;

      const views = Number(hit.views) || 0;
      const likes = Number(hit.likes) || 0;
      const quality = computeQualityScore(views, likes);

      const medium = hit.videos?.medium || hit.videos?.small || hit.videos?.large;
      if (!medium?.url) continue;

      const categories = String(hit.tags || '')
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

      const relevance = Math.min(coverage, 1);
      candidates.push({
        source: 'pixabay',
        tier: 3,
        kind: 'video',
        url: medium.url,
        thumbnailUrl: medium.thumbnail || undefined,
        width: medium.width,
        height: medium.height,
        durationSec,
        title: (hit.name || hit.tags || cleanTitle).slice(0, 120),
        description: (hit.description || hit.tags || '').slice(0, 500),
        categories: categories.length > 0 ? categories : undefined,
        license: 'Pixabay Content License',
        attribution: `Pixabay / ${hit.user || 'unknown'}`,
        features: { relevance, quality, visual: 0.5 },
        provenance: { query: cleanTitle, rung: 0, rank: idx },
        keys: keysFor(medium.url, [`pixabay:${id}`]),
      });
    }

    if (pxResultCache.size > 500) pxResultCache.clear();
    pxResultCache.set(cacheKey, { at: Date.now(), value: candidates, wasTrueEmpty: hits.length === 0 });
    return candidates;
  },
};
