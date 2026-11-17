/**
 * Human review queue (docs/content_sourcing_prd.md §5: "Human review gate").
 *
 * Sources configured with `mode: 'review'` (Simple Wikipedia, Cleveland)
 * land here after passing every automated filter. A human approves (→ card
 * published into the pool) or rejects (→ permanent registry entry).
 *
 * Persisted at data/reviewQueue.json.
 */

import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../paths.js';
import { SourcedItem } from './types.js';

const QUEUE_FILE = path.join(DATA_DIR, 'reviewQueue.json');

let cache: SourcedItem[] | null = null;

function load(): SourcedItem[] {
  if (cache) return cache;
  try {
    if (fs.existsSync(QUEUE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf-8'));
      cache = Array.isArray(parsed) ? (parsed as SourcedItem[]) : [];
      return cache;
    }
  } catch (err) {
    console.warn('[Sourcing] Could not parse reviewQueue.json, starting empty:', err);
  }
  cache = [];
  return cache;
}

function save(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(QUEUE_FILE, JSON.stringify(cache ?? [], null, 2));
  } catch (err) {
    console.warn('[Sourcing] Failed to persist reviewQueue.json:', err);
  }
}

export function enqueueItems(items: SourcedItem[]): number {
  const q = load();
  const existing = new Set(q.map((i) => `${i.source}:${i.itemId}`));
  let added = 0;
  for (const item of items) {
    const key = `${item.source}:${item.itemId}`;
    if (!existing.has(key)) {
      q.push(item);
      existing.add(key);
      added++;
    }
  }
  if (added > 0) save();
  return added;
}

export function pendingItems(): SourcedItem[] {
  return [...load()];
}

export function queueSize(): number {
  return load().length;
}

/** Removes an item from the queue by its source:item key. */
export function dequeueItem(source: string, itemId: string): SourcedItem | null {
  const q = load();
  const idx = q.findIndex((i) => i.source === source && i.itemId === itemId);
  if (idx === -1) return null;
  const [item] = q.splice(idx, 1);
  save();
  return item;
}

/** Test helper. */
export function _resetQueueCache(): void {
  cache = null;
}
