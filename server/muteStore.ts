import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './paths';

/**
 * Permanent personal mutes (docs/feed-improvements.md §4, W1.4).
 *
 * A thumbs-down mutes the specific card for that user, permanently: the feed
 * engine never serves it again (applied in feedEngine once the pools land in
 * Phase 2). Separate from the decaying soft tag penalty, which only lowers
 * the category's affinity weight.
 */
interface MuteRecord {
  cardId: string;
  mutedAt: number;
}

const MUTES_FILE = path.join(DATA_DIR, 'mutes.json');
const store = new Map<string, MuteRecord[]>();

let saveTimer: NodeJS.Timeout | null = null;

function persist(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const obj: Record<string, MuteRecord[]> = {};
      for (const [deviceId, mutes] of store) {
        if (mutes.length > 0) obj[deviceId] = mutes;
      }
      fs.writeFileSync(MUTES_FILE, JSON.stringify(obj, null, 2));
    } catch (err) {
      console.warn('[MuteStore] Failed to persist mutes:', err);
    }
  }, 250);
}

export function initMuteStore(): void {
  try {
    if (fs.existsSync(MUTES_FILE)) {
      const raw = JSON.parse(fs.readFileSync(MUTES_FILE, 'utf-8')) as Record<string, MuteRecord[]>;
      for (const [deviceId, mutes] of Object.entries(raw)) {
        if (Array.isArray(mutes) && mutes.length > 0) store.set(deviceId, mutes);
      }
    }
  } catch (err) {
    console.warn('[MuteStore] Failed to load mutes — starting empty:', err);
  }
}

/** Mute a card for a user (idempotent). */
export function muteCard(deviceId: string, cardId: string): void {
  if (!deviceId || !cardId) return;
  const list = store.get(deviceId) ?? [];
  if (!list.some((m) => m.cardId === cardId)) {
    list.push({ cardId, mutedAt: Date.now() });
    store.set(deviceId, list);
    persist();
  }
}

export function isMuted(deviceId: string, cardId: string): boolean {
  return store.get(deviceId)?.some((m) => m.cardId === cardId) ?? false;
}

/** Release a mute (user switched to thumbs-up on the same card). */
export function unmuteCard(deviceId: string, cardId: string): void {
  const list = store.get(deviceId);
  if (!list) return;
  const next = list.filter((m) => m.cardId !== cardId);
  if (next.length !== list.length) {
    store.set(deviceId, next);
    persist();
  }
}

/** All muted card ids for a user (for feed-engine exclusion). */
export function getMutedCardIds(deviceId: string): Set<string> {
  return new Set((store.get(deviceId) ?? []).map((m) => m.cardId));
}

/** Test helper. */
export function _resetMuteStore(): void {
  store.clear();
}
