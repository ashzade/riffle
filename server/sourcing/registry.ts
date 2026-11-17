/**
 * Sourced-item registry (docs/content_sourcing_prd.md §6: "dedupe against
 * previously ingested items").
 *
 * Every source item the pipeline has ever seen is recorded here with a
 * terminal status, so the same item is never re-fetched, re-reviewed, or
 * re-published:
 *  - `rejected`  — failed a filter (length rejections carry an expiry; all
 *                  other rejections are permanent)
 *  - `published` — passed and entered the pool (publish mode or approved)
 *  - `retired`   — published, then its card was removed from the pool
 *  - `pending_review` — accepted, awaiting human decision (review mode)
 *
 * Persisted at data/sourcedItems.json.
 */

import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../paths.js';
import {
  SourcedRegistryEntry,
  SourcingRejectReason,
  SourcingSourceName,
  SourcedItemStatus,
} from './types.js';

const REGISTRY_FILE = path.join(DATA_DIR, 'sourcedItems.json');

type Registry = Record<string, SourcedRegistryEntry>;

let cache: Registry | null = null;

export function registryKey(source: SourcingSourceName, itemId: string): string {
  return `${source}:${itemId}`;
}

function load(): Registry {
  if (cache) return cache;
  try {
    if (fs.existsSync(REGISTRY_FILE)) {
      cache = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf-8')) as Registry;
      return cache;
    }
  } catch (err) {
    console.warn('[Sourcing] Could not parse sourcedItems.json, starting empty:', err);
  }
  cache = {};
  return cache;
}

function save(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(REGISTRY_FILE, JSON.stringify(cache ?? {}, null, 2));
  } catch (err) {
    console.warn('[Sourcing] Failed to persist sourcedItems.json:', err);
  }
}

/**
 * True if the item is already accounted for and must not be re-processed:
 * any permanent status, or an unexpired length rejection.
 */
export function isKnown(source: SourcingSourceName, itemId: string): boolean {
  const entry = load()[registryKey(source, itemId)];
  if (!entry) return false;
  if (entry.status === 'rejected' && entry.expiresAt) {
    return new Date(entry.expiresAt).getTime() > Date.now();
  }
  return true;
}

/** Records (or updates) an item's terminal status. */
export function mark(
  source: SourcingSourceName,
  itemId: string,
  status: SourcedItemStatus,
  opts: { reason?: SourcingRejectReason | string; expiresAt?: string; title?: string; cardId?: string } = {}
): void {
  const reg = load();
  const key = registryKey(source, itemId);
  const prev = reg[key];
  reg[key] = {
    source,
    itemId,
    title: opts.title ?? prev?.title ?? '',
    status,
    reason: opts.reason,
    decidedAt: new Date().toISOString(),
    expiresAt: opts.expiresAt,
    cardId: opts.cardId ?? prev?.cardId,
  };
  save();
}

/**
 * Marks a published item's card as retired (card removed from the pool).
 * Retired items are never re-ingested. Returns true if an entry existed.
 */
export function retireCard(cardId: string): boolean {
  const reg = load();
  let found = false;
  for (const entry of Object.values(reg)) {
    if (entry.cardId === cardId && entry.status === 'published') {
      entry.status = 'retired';
      entry.decidedAt = new Date().toISOString();
      entry.reason = 'card_removed_from_pool';
      found = true;
    }
  }
  if (found) save();
  return found;
}

/** Drops expired length rejections so the file stays bounded. */
export function purgeExpired(): number {
  const reg = load();
  const now = Date.now();
  let purged = 0;
  for (const [key, entry] of Object.entries(reg)) {
    if (entry.status === 'rejected' && entry.expiresAt && new Date(entry.expiresAt).getTime() <= now) {
      delete reg[key];
      purged++;
    }
  }
  if (purged > 0) save();
  return purged;
}

/** Test helper. */
export function _resetRegistryCache(): void {
  cache = null;
}
