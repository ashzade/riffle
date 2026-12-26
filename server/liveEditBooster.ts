/**
 * Live Wikimedia edit-activity booster (behind FF_WIKIMEDIA_LIVE_BOOST).
 *
 * Consumes the English Wikipedia recentchange EventStream over SSE and
 * computes a small bounded multiplier for evergreen topics being actively
 * edited right now. A topic qualifies only when >=3 distinct editors have
 * edited it within the last 60 minutes (news = log2(distinct editors)).
 * Pure snapshot/scoring functions are unit-testable offline; the SSE
 * listener is non-blocking and fail-open (null snapshot = trend-only feed).
 *
 * Resume semantics: none verified. Wikimedia EventStreams documentation
 * does not document a Last-Event-ID / resume cursor for this stream (the
 * wire `id:` carries per-topic partition offsets, not a single cursor), so
 * reconnects are live-only: edits during downtime are missed, not replayed.
 */

import fs from 'fs';
import path from 'path';
import { WIKIMEDIA_USER_AGENT } from './wikimediaShared.js';
import { normalizeTopicKey } from './textUtils.js';
import { tokenizeTrendText } from './trendBooster.js';
import { DATA_DIR } from './paths.js';

const LIVE_CACHE_FILE = path.resolve(DATA_DIR, 'liveEditsCache.json');


const STREAM_URL = 'https://stream.wikimedia.org/v2/stream/recentchange';
export const LIVE_EDIT_WINDOW_MS = 60 * 60 * 1000;
export const LIVE_EDIT_MIN_EDITORS = 3;
const MIN_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 30_000;

export interface LiveEditEvent {
  wiki?: string;
  namespace?: number;
  type?: string;
  title?: string;
  user?: string;
  bot?: boolean;
  comment?: string;
  /** Event time in epoch seconds (Wikimedia `timestamp`). */
  timestamp?: number;
}

export interface LiveEntry {
  /** Readable title from the first event seen for this key. */
  title: string;
  editors: Set<string>;
  /** news = log2(distinct editors), 0 below the threshold. */
  news: number;
  /** When the >=threshold condition first held continuously (epoch ms), or null. */
  sustainedSince: number | null;
}

export interface LiveEditSnapshot {
  builtAt: number;
  entries: Map<string, LiveEntry>;
  /** Theme token -> max news among titles carrying that token. */
  tokenNews: Map<string, number>;
}

export interface LiveBoostResult {
  multiplier: number;
  matched: boolean;
  matchedTerm?: string;
}

export interface LiveEditStatus {
  connected: boolean;
  lastEventAt: number | null;
}

let recorded: Array<{ event: LiveEditEvent; at: number }> = [];
let connected = false;
let lastEventAt: number | null = null;
let listenerAbort: AbortController | null = null;
let listenerRunning = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

const REVERT_COMMENT_RE = /\b(reverted|undid|rv\b|undo|rollback)\b/i;

function schedulePersistLiveEdits(): void {
  if (process.env.NODE_TEST_CONTEXT || persistTimer) return;
  persistTimer = setTimeout(async () => {
    persistTimer = null;
    try {
      const cutoff = Date.now() - LIVE_EDIT_WINDOW_MS;
      const fresh = recorded.filter(({ at, event }) => eventTimeMs(event, at) > cutoff).slice(-2000);
      const tmp = `${LIVE_CACHE_FILE}.tmp.${Date.now()}`;
      await fs.promises.writeFile(tmp, JSON.stringify({ savedAt: Date.now(), recorded: fresh }), 'utf-8');
      await fs.promises.rename(tmp, LIVE_CACHE_FILE);
    } catch {
      // Fail-open: live edits cache is best-effort
    }
  }, 5000);
  persistTimer.unref?.();
}

export function loadLiveEditsFromDisk(now = Date.now()): void {
  try {
    if (!fs.existsSync(LIVE_CACHE_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(LIVE_CACHE_FILE, 'utf-8')) as {
      recorded?: Array<{ event: LiveEditEvent; at: number }>;
    };
    if (!Array.isArray(raw?.recorded)) return;
    const cutoff = now - LIVE_EDIT_WINDOW_MS;
    recorded = raw.recorded.filter(
      (item) => item?.event && isEligibleLiveEdit(item.event) && eventTimeMs(item.event, item.at) > cutoff
    );
  } catch {
    // Ignore corrupt cache and start empty
  }
}

/** Max live multiplier (clamped to [1.0, 2.0]); combined trend×live caps at 2.0 in feedEngine. */
export function getLiveBoostMaxMultiplier(): number {
  const raw = Number(process.env.LIVE_BOOST_MAX_MULTIPLIER);
  if (Number.isFinite(raw)) return Math.max(1, Math.min(2, raw));
  return 1.35;
}

export function isEligibleLiveEdit(event: LiveEditEvent): boolean {
  if (!event || event.wiki !== 'enwiki') return false;
  if (event.namespace !== 0) return false;
  if (event.bot) return false;
  if (event.type !== 'edit' && event.type !== 'new') return false;
  if (!event.title || !event.title.trim()) return false;
  if (!event.user || !event.user.trim()) return false;
  return true;
}

function eventTimeMs(event: LiveEditEvent, fallback: number): number {
  return typeof event.timestamp === 'number' && Number.isFinite(event.timestamp) && event.timestamp > 0
    ? event.timestamp * 1000
    : fallback;
}

function newsFor(editorCount: number): number {
  return editorCount >= LIVE_EDIT_MIN_EDITORS ? Math.log2(editorCount) : 0;
}

function normalizedNews(entry: LiveEntry): number {
  return Math.max(0, Math.min(1, entry.news / 4));
}

/**
 * Pure builder: prunes events older than the 60-minute window (UTC ms
 * arithmetic), then sweeps chronologically tracking per-title distinct
 * editors and when the threshold first held continuously. Events during
 * which the window pruned a title below threshold reset `sustainedSince`.
 */
export function buildLiveEditSnapshot(
  events: Array<{ event: LiveEditEvent; at: number }>,
  now = Date.now()
): LiveEditSnapshot | null {
  const inWindow = events
    .filter(({ event, at }) => isEligibleLiveEdit(event) && now - eventTimeMs(event, at) <= LIVE_EDIT_WINDOW_MS)
    .sort((a, b) => eventTimeMs(a.event, a.at) - eventTimeMs(b.event, b.at));

  const perKey = new Map<string, { title: string; editors: Set<string>; sustainedSince: number | null; seen: Array<{ user: string; at: number }> }>();
  for (const { event, at } of inWindow) {
    const ts = eventTimeMs(event, at);
    const key = normalizeTopicKey(event.title as string);
    if (!key) continue;
    let state = perKey.get(key);
    if (!state) {
      state = { title: (event.title as string).trim(), editors: new Set(), sustainedSince: null, seen: [] };
      perKey.set(key, state);
    }
    state.seen.push({ user: event.user as string, at: ts });
    // Prune this title's events relative to the current event time.
    state.seen = state.seen.filter((s) => ts - s.at <= LIVE_EDIT_WINDOW_MS);
    state.editors = new Set(state.seen.map((s) => s.user));
    if (state.editors.size >= LIVE_EDIT_MIN_EDITORS) {
      if (state.sustainedSince === null) state.sustainedSince = ts;
    } else {
      state.sustainedSince = null;
    }
  }

  const entries = new Map<string, LiveEntry>();
  const tokenNews = new Map<string, number>();
  for (const [key, state] of perKey) {
    // Final prune relative to `now` (events may have aged out since last event).
    const liveSeen = state.seen.filter((s) => now - s.at <= LIVE_EDIT_WINDOW_MS);
    const editors = new Set(liveSeen.map((s) => s.user));
    const baseNews = newsFor(editors.size);
    if (baseNews === 0) continue;
    // Revert-churn dampening: if a large share of edits in the window look like
    // reverts/rollbacks, dampen the news signal so edit wars do not masquerade
    // as genuine curiosity spikes.
    const revertCount = inWindow.filter(
      ({ event }) => normalizeTopicKey(event.title || '') === key && REVERT_COMMENT_RE.test(event.comment || '')
    ).length;
    const totalKeyEdits = Math.max(1, liveSeen.length);
    const revertRatio = revertCount / totalKeyEdits;
    const news = revertRatio >= 0.4 ? baseNews * Math.max(0.25, 1 - revertRatio) : baseNews;
    if (news <= 0) continue;
    const entry: LiveEntry = {
      title: state.title,
      editors,
      news,
      sustainedSince: state.sustainedSince,
    };
    entries.set(key, entry);
    for (const tok of new Set(tokenizeTrendText(state.title.replace(/\([^)]*\)/g, ' ')))) {
      if (news > (tokenNews.get(tok) ?? 0)) tokenNews.set(tok, news);
    }
  }
  return entries.size > 0 ? { builtAt: now, entries, tokenNews } : null;
}

/** Record one raw stream event (filters ineligible ones). */
export function recordLiveEdit(event: LiveEditEvent, now = Date.now()): void {
  lastEventAt = now;
  if (!isEligibleLiveEdit(event)) return;
  recorded.push({ event, at: now });
  const cutoff = now - LIVE_EDIT_WINDOW_MS;
  recorded = recorded.filter(({ at, event: e }) => eventTimeMs(e, at) > cutoff);
  schedulePersistLiveEdits();
}

/** Synchronous, zero-I/O accessor for the hot /api/feed path. Null when no topic qualifies. */
export function getCachedLiveSnapshot(now = Date.now()): LiveEditSnapshot | null {
  if (recorded.length === 0) return null;
  return buildLiveEditSnapshot(recorded, now);
}

export function getLiveEditStatus(now = Date.now()): LiveEditStatus {
  void now;
  return { connected, lastEventAt };
}

/**
 * Pure scorer mirroring computeTrendBoost matching (exact title / related
 * topic / >=2 theme tokens), with strength scaled by news = log2(editors).
 * Returns a bounded multiplier in [1.0, maxBoost].
 */
export function computeLiveBoost(
  card: { title: string; relatedTopics?: readonly string[]; metadata?: { categories?: readonly string[]; parentCategory?: string } },
  snapshot: LiveEditSnapshot | null,
  maxBoost = getLiveBoostMaxMultiplier()
): LiveBoostResult {
  if (!snapshot || maxBoost <= 1 || snapshot.entries.size === 0) {
    return { multiplier: 1, matched: false };
  }
  const boostSpan = maxBoost - 1;
  const titleKey = normalizeTopicKey(card.title);
  const exact = titleKey ? snapshot.entries.get(titleKey) : undefined;
  if (exact) {
    const strength = Math.max(0.25, normalizedNews(exact));
    return { multiplier: 1 + boostSpan * strength, matched: true, matchedTerm: card.title };
  }
  for (const rel of card.relatedTopics ?? []) {
    const entry = snapshot.entries.get(normalizeTopicKey(rel));
    if (entry) {
      const strength = Math.max(0.25, normalizedNews(entry) * 0.85);
      return { multiplier: 1 + boostSpan * strength, matched: true, matchedTerm: rel };
    }
  }
  const themeParts = [
    card.title,
    ...(card.metadata?.categories ?? []),
    card.metadata?.parentCategory ?? '',
  ];
  const cardTokens = [...new Set(tokenizeTrendText(themeParts.join(' ')))];
  const matchedTokens = cardTokens
    .filter((tok) => snapshot.tokenNews.has(tok))
    .sort((a, b) => (snapshot.tokenNews.get(b) ?? 0) - (snapshot.tokenNews.get(a) ?? 0));
  if (matchedTokens.length >= 2) {
    const avgNorm =
      (Math.min(1, (snapshot.tokenNews.get(matchedTokens[0]) ?? 0) / 4) +
        Math.min(1, (snapshot.tokenNews.get(matchedTokens[1]) ?? 0) / 4)) /
      2;
    const strength = Math.max(0.25, Math.min(0.75, 0.25 + 0.5 * avgNorm));
    return {
      multiplier: 1 + boostSpan * strength,
      matched: true,
      matchedTerm: `${matchedTokens[0]} ${matchedTokens[1]}`,
    };
  }
  return { multiplier: 1, matched: false };
}

function handleSseChunk(buffer: string, onData: (data: string) => void): string {
  const parts = buffer.split('\n\n');
  const remainder = parts.pop() ?? '';
  for (const part of parts) {
    const dataLines = part.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
    if (dataLines.length > 0) onData(dataLines.join('\n'));
  }
  return remainder;
}

async function consumeStream(signal: AbortSignal): Promise<void> {
  const res = await fetch(STREAM_URL, {
    headers: { 'User-Agent': WIKIMEDIA_USER_AGENT, Accept: 'text/event-stream' },
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  connected = true;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer = handleSseChunk(buffer + decoder.decode(value, { stream: true }), (data) => {
      try {
        recordLiveEdit(JSON.parse(data) as LiveEditEvent);
      } catch {
        // Malformed event: ignore, keep streaming.
      }
    });
  }
}

/** Starts the SSE listener with exponential backoff reconnect. Non-blocking; never throws. */
export function startLiveEditListener(): void {
  if (listenerRunning) return;
  loadLiveEditsFromDisk();
  listenerRunning = true;
  listenerAbort = new AbortController();
  const signal = listenerAbort.signal;
  const run = async () => {
    let backoff = MIN_RECONNECT_MS;
    while (!signal.aborted) {
      try {
        await consumeStream(signal);
      } catch (err) {
        if (signal.aborted) break;
        console.warn('[LiveEdits] stream disconnected, reconnecting:', (err as Error)?.message || err);
      }
      connected = false;
      if (signal.aborted) break;
      await new Promise((resolve) => setTimeout(resolve, backoff));
      backoff = Math.min(backoff * 2, MAX_RECONNECT_MS);
    }
    connected = false;
    listenerRunning = false;
  };
  void run();
}

export function _stopLiveEditListenerForTesting(): void {
  listenerAbort?.abort();
  listenerAbort = null;
  listenerRunning = false;
  connected = false;
}

export function _clearLiveEditStateForTesting(): void {
  recorded = [];
  lastEventAt = null;
  connected = false;
}
