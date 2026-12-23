/**
 * Revision watcher for pipeline-sourced decks (ADR-0005 follow-up).
 *
 * Compares each pool card's recorded `metadata.sourceRevisionId` against Wikipedia's
 * current latest revision ID via the MediaWiki API (`action=query&prop=revisions&rvprop=ids`),
 * batching up to 50 titles per origin in a single read-only request.
 *
 * Detected stale decks are persisted to `DATA_DIR/staleDecksQueue.json` so operators (or a
 * budgeted pipeline runner) can rebuild them explicitly without silently triggering ~140 model
 * calls per edited article. Once a card in the pool carries the new revision (or a newer one),
 * its queue entry is automatically marked `rebuilt`.
 */

import fs from 'fs';
import path from 'path';

import { DATA_DIR } from '../paths.js';
import { getCardsInPool } from '../contentPool.js';
import { WIKIMEDIA_USER_AGENT, fetchWikimedia } from '../wikimediaShared.js';
import type { RiffleCard } from '../types.js';

const WIKIPEDIA_HOST = /^([a-z0-9-]+\.)*wikipedia\.org$/i;
const DIGITS_ONLY = /^\d+$/;
const MEDIAWIKI_BATCH_SIZE = 50;
const FETCH_TIMEOUT_MS = 15_000;

export type StaleDeckStatus = 'pending' | 'queued' | 'rebuilt' | 'failed';

export interface StaleDeckEntry {
  cardId: string;
  title: string;
  sourceUrl: string;
  wikiOrigin: string;
  wikiTitle: string;
  currentRevisionId: string;
  latestRevisionId: string;
  detectedAt: string;
  updatedAt: string;
  status: StaleDeckStatus;
  attempts: number;
  lastError?: string;
}

export interface StaleDeckQueueState {
  lastCheckedAt: string | null;
  lastSummary: {
    checked: number;
    staleFound: number;
    resolved: number;
    skipped: number;
    errors: number;
  } | null;
  items: StaleDeckEntry[];
}

export interface ParsedWikipediaSource {
  origin: string;
  title: string;
  canonicalUrl: string;
}

export interface RevisionCheckOptions {
  /** Override the pool cards to inspect (defaults to `getCardsInPool()`). */
  cards?: RiffleCard[];
  /** Override queue file location (defaults to `staleDeckQueuePath()`). */
  queuePath?: string;
  /** Maximum number of stamped cards to check in one pass (default 500, clamped 1..2000). */
  limit?: number;
  /** When true, computes the report without writing `staleDecksQueue.json`. */
  dryRun?: boolean;
  /** Injectable fetch implementation for tests. */
  fetcher?: typeof fetch;
  /** Optional clock override for deterministic tests. */
  now?: () => Date;
}

export interface RevisionCheckReport {
  checkedAt: string;
  dryRun: boolean;
  checked: number;
  upToDate: number;
  staleFound: number;
  newlyQueued: number;
  resolved: number;
  skipped: number;
  errors: string[];
  stale: StaleDeckEntry[];
  queuePath: string;
}

export function staleDeckQueuePath(): string {
  return path.join(DATA_DIR, 'staleDecksQueue.json');
}

/**
 * Strictly validates a card's Wikipedia URL before any outbound MediaWiki API request.
 * Only `https:` URLs on `*.wikipedia.org` with a `/wiki/<title>` path and no embedded
 * credentials are accepted.
 */
export function parseWikipediaSource(sourceUrl: string | undefined): ParsedWikipediaSource | null {
  if (!sourceUrl || typeof sourceUrl !== 'string') return null;
  let parsed: URL;
  try {
    parsed = new URL(sourceUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== '443') return null;
  if (!WIKIPEDIA_HOST.test(parsed.hostname)) return null;
  if (!parsed.pathname.startsWith('/wiki/')) return null;

  const rawTitle = parsed.pathname.slice('/wiki/'.length);
  if (!rawTitle) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawTitle);
  } catch {
    return null;
  }
  const title = decoded.replace(/_/g, ' ').trim();
  if (!title) return null;

  const origin = `https://${parsed.hostname.toLowerCase()}`;
  return {
    origin,
    title,
    canonicalUrl: `${origin}/wiki/${encodeURIComponent(title.replace(/ /g, '_')).replace(/%2F/g, '/')}`,
  };
}

/**
 * Returns true only when both IDs are positive-digit Wikipedia revision IDs and `latest > current`.
 */
export function isNewerRevision(currentRevisionId: string | undefined, latestRevisionId: string | undefined): boolean {
  if (!currentRevisionId || !latestRevisionId) return false;
  const current = currentRevisionId.trim();
  const latest = latestRevisionId.trim();
  if (!DIGITS_ONLY.test(current) || !DIGITS_ONLY.test(latest)) return false;
  return BigInt(latest) > BigInt(current);
}

function emptyQueueState(): StaleDeckQueueState {
  return {
    lastCheckedAt: null,
    lastSummary: null,
    items: [],
  };
}

export function loadStaleDeckQueue(queuePath: string = staleDeckQueuePath()): StaleDeckQueueState {
  if (!fs.existsSync(queuePath)) return emptyQueueState();
  try {
    const raw = JSON.parse(fs.readFileSync(queuePath, 'utf-8')) as Partial<StaleDeckQueueState>;
    if (!raw || !Array.isArray(raw.items)) return emptyQueueState();
    return {
      lastCheckedAt: typeof raw.lastCheckedAt === 'string' ? raw.lastCheckedAt : null,
      lastSummary: raw.lastSummary ?? null,
      items: raw.items.filter(
        (item): item is StaleDeckEntry =>
          Boolean(
            item &&
              typeof item.cardId === 'string' &&
              typeof item.title === 'string' &&
              typeof item.sourceUrl === 'string' &&
              typeof item.wikiOrigin === 'string' &&
              typeof item.wikiTitle === 'string' &&
              typeof item.currentRevisionId === 'string' &&
              typeof item.latestRevisionId === 'string' &&
              typeof item.status === 'string'
          )
      ),
    };
  } catch {
    return emptyQueueState();
  }
}

export function saveStaleDeckQueue(
  state: StaleDeckQueueState,
  queuePath: string = staleDeckQueuePath()
): void {
  const dir = path.dirname(queuePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${queuePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmpPath, queuePath);
}

interface MediaWikiQueryResponse {
  query?: {
    normalized?: Array<{ from: string; to: string }>;
    redirects?: Array<{ from: string; to: string }>;
    pages?: Array<{
      title?: string;
      missing?: boolean;
      revisions?: Array<{ revid?: number | string }>;
    }>;
  };
}

/**
 * Fetches latest Wikipedia revision IDs for a list of article titles on a single validated
 * Wikipedia origin (`https://*.wikipedia.org`), batching up to 50 titles per request.
 */
export async function fetchLatestWikipediaRevisions(
  origin: string,
  titles: string[],
  fetcher: typeof fetch = fetchWikimedia as typeof fetch
): Promise<Map<string, string>> {
  const validatedOrigin = parseWikipediaSource(`${origin}/wiki/Main_Page`);
  if (!validatedOrigin || validatedOrigin.origin !== origin.toLowerCase()) {
    throw new Error(`Refusing non-Wikipedia origin: ${origin}`);
  }

  const results = new Map<string, string>();
  const uniqueTitles = [...new Set(titles.map((t) => t.trim()).filter(Boolean))];

  for (let i = 0; i < uniqueTitles.length; i += MEDIAWIKI_BATCH_SIZE) {
    const batch = uniqueTitles.slice(i, i + MEDIAWIKI_BATCH_SIZE);
    const params = new URLSearchParams({
      action: 'query',
      prop: 'revisions',
      rvprop: 'ids',
      redirects: '1',
      format: 'json',
      formatversion: '2',
      titles: batch.join('|'),
    });
    const endpoint = `${validatedOrigin.origin}/w/api.php?${params.toString()}`;
    const response = await fetcher(endpoint, {
      method: 'GET',
      redirect: 'error',
      headers: {
        'User-Agent': WIKIMEDIA_USER_AGENT,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`MediaWiki API returned HTTP ${response.status} for ${validatedOrigin.origin}`);
    }

    const payload = (await response.json()) as MediaWikiQueryResponse;
    const normalized = new Map<string, string>();
    for (const entry of payload.query?.normalized ?? []) {
      normalized.set(entry.from, entry.to);
    }
    const redirects = new Map<string, string>();
    for (const entry of payload.query?.redirects ?? []) {
      redirects.set(entry.from, entry.to);
    }
    const revByFinalTitle = new Map<string, string>();
    for (const page of payload.query?.pages ?? []) {
      if (page.missing || !page.title) continue;
      const revid = page.revisions?.[0]?.revid;
      if (revid === undefined || revid === null) continue;
      const revStr = String(revid).trim();
      if (DIGITS_ONLY.test(revStr)) {
        revByFinalTitle.set(page.title, revStr);
      }
    }

    // Resolve each requested title through normalization and redirect chains (bounded hops).
    for (const requested of batch) {
      let current = requested;
      for (let hop = 0; hop < 8; hop++) {
        const nextNorm = normalized.get(current);
        if (nextNorm && nextNorm !== current) {
          current = nextNorm;
          continue;
        }
        const nextRedir = redirects.get(current);
        if (nextRedir && nextRedir !== current) {
          current = nextRedir;
          continue;
        }
        break;
      }
      const rev = revByFinalTitle.get(current);
      if (rev) {
        results.set(requested, rev);
      }
    }
  }

  return results;
}

/**
 * Checks pool cards carrying `metadata.sourceRevisionId` against Wikipedia's latest revision IDs
 * and persists any stale decks to `DATA_DIR/staleDecksQueue.json`.
 */
export async function checkDeckRevisions(
  options: RevisionCheckOptions = {}
): Promise<RevisionCheckReport> {
  const queuePath = options.queuePath ?? staleDeckQueuePath();
  const dryRun = Boolean(options.dryRun);
  const fetcher = options.fetcher ?? fetch;
  const nowIso = (options.now ?? (() => new Date()))().toISOString();
  const limitRaw = options.limit ?? 500;
  const limit = Number.isFinite(limitRaw) ? Math.min(2000, Math.max(1, Math.floor(limitRaw))) : 500;

  const cards = options.cards ?? getCardsInPool();
  const queueState = loadStaleDeckQueue(queuePath);
  const existingBySourceUrl = new Map<string, StaleDeckEntry>();
  for (const item of queueState.items) {
    existingBySourceUrl.set(item.sourceUrl, item);
  }

  // First, mark any previously queued deck as rebuilt if the pool already serves that revision or newer.
  let resolved = 0;
  const currentCardBySourceUrl = new Map<string, { card: RiffleCard; parsed: ParsedWikipediaSource; rev: string }>();
  let skipped = 0;

  for (const card of cards) {
    const rev = card.metadata?.sourceRevisionId?.trim();
    if (!rev || !DIGITS_ONLY.test(rev)) {
      skipped++;
      continue;
    }
    const parsed = parseWikipediaSource(card.sourceUrl);
    if (!parsed) {
      skipped++;
      continue;
    }
    currentCardBySourceUrl.set(parsed.canonicalUrl, { card, parsed, rev });
  }

  for (const item of queueState.items) {
    if (item.status === 'rebuilt') continue;
    const live = currentCardBySourceUrl.get(item.sourceUrl);
    if (live && !isNewerRevision(live.rev, item.latestRevisionId)) {
      item.status = 'rebuilt';
      item.currentRevisionId = live.rev;
      item.updatedAt = nowIso;
      resolved++;
    }
  }

  const candidates = [...currentCardBySourceUrl.values()].slice(0, limit);
  const byOrigin = new Map<string, typeof candidates>();
  for (const entry of candidates) {
    const list = byOrigin.get(entry.parsed.origin) ?? [];
    list.push(entry);
    byOrigin.set(entry.parsed.origin, list);
  }

  const errors: string[] = [];
  const stale: StaleDeckEntry[] = [];
  let checked = 0;
  let upToDate = 0;
  let newlyQueued = 0;

  for (const [origin, entries] of byOrigin.entries()) {
    let latestMap: Map<string, string>;
    try {
      latestMap = await fetchLatestWikipediaRevisions(
        origin,
        entries.map((e) => e.parsed.title),
        fetcher
      );
    } catch (err) {
      const msg = (err as Error)?.message || String(err);
      errors.push(`${origin}: ${msg}`);
      continue;
    }

    for (const entry of entries) {
      const latestRev = latestMap.get(entry.parsed.title);
      if (!latestRev) continue;
      checked++;

      if (!isNewerRevision(entry.rev, latestRev)) {
        upToDate++;
        continue;
      }

      const existing = existingBySourceUrl.get(entry.parsed.canonicalUrl);
      if (existing) {
        const revisionMoved = existing.latestRevisionId !== latestRev;
        existing.cardId = entry.card.id;
        existing.title = entry.card.title;
        existing.currentRevisionId = entry.rev;
        existing.latestRevisionId = latestRev;
        existing.updatedAt = nowIso;
        if (existing.status === 'rebuilt' || revisionMoved) {
          existing.status = 'pending';
          newlyQueued++;
        }
        stale.push(existing);
      } else {
        const created: StaleDeckEntry = {
          cardId: entry.card.id,
          title: entry.card.title,
          sourceUrl: entry.parsed.canonicalUrl,
          wikiOrigin: entry.parsed.origin,
          wikiTitle: entry.parsed.title,
          currentRevisionId: entry.rev,
          latestRevisionId: latestRev,
          detectedAt: nowIso,
          updatedAt: nowIso,
          status: 'pending',
          attempts: 0,
        };
        queueState.items.push(created);
        existingBySourceUrl.set(created.sourceUrl, created);
        stale.push(created);
        newlyQueued++;
      }
    }
  }

  queueState.lastCheckedAt = nowIso;
  queueState.lastSummary = {
    checked,
    staleFound: stale.length,
    resolved,
    skipped,
    errors: errors.length,
  };

  if (!dryRun) {
    saveStaleDeckQueue(queueState, queuePath);
  }

  return {
    checkedAt: nowIso,
    dryRun,
    checked,
    upToDate,
    staleFound: stale.length,
    newlyQueued,
    resolved,
    skipped,
    errors,
    stale,
    queuePath,
  };
}

/**
 * Selects a bounded batch of pending stale decks for explicit rebuilding (default cap: 1).
 */
export function planPendingRebuildBatch(options: {
  maxRebuilds?: number;
  queuePath?: string;
} = {}): StaleDeckEntry[] {
  const maxRebuilds = Math.max(1, Math.min(20, Math.floor(options.maxRebuilds ?? 1)));
  const state = loadStaleDeckQueue(options.queuePath);
  return state.items
    .filter((item) => item.status === 'pending')
    .sort((a, b) => a.detectedAt.localeCompare(b.detectedAt))
    .slice(0, maxRebuilds);
}

/**
 * Updates a queued stale deck's lifecycle status atomically on disk.
 */
export function markStaleDeckStatus(
  cardId: string,
  status: StaleDeckStatus,
  options: { queuePath?: string; error?: string; now?: () => Date } = {}
): StaleDeckEntry | null {
  const queuePath = options.queuePath ?? staleDeckQueuePath();
  const state = loadStaleDeckQueue(queuePath);
  const entry = state.items.find((item) => item.cardId === cardId);
  if (!entry) return null;

  entry.status = status;
  entry.updatedAt = (options.now ?? (() => new Date()))().toISOString();
  if (status === 'queued' || status === 'failed') {
    entry.attempts += 1;
  }
  if (options.error) {
    entry.lastError = options.error.slice(0, 500);
  } else if (status === 'rebuilt') {
    delete entry.lastError;
  }

  saveStaleDeckQueue(state, queuePath);
  return entry;
}
