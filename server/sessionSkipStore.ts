import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './paths.js';

/**
 * Session dampening (docs/feed-improvements.md §4, W1.4):
 * after a thumbs-down, topics sharing ≥N tags with the downvoted topic are
 * down-ranked for the next `dampenSlots` served slots — a short, personal,
 * self-expiring reaction to a "not for me" signal. This is distinct from the
 * permanent mute (muteStore) and from the global dislike algorithm (Phase 2).
 *
 * State is per-device and in-memory with a debounced atomic JSON mirror
 * (`data/sessionSkips.json`), like the other stores. Entries expire after
 * their slot budget is spent or 24h elapses, whichever comes first.
 */
export interface DampenEntry {
  cardId: string;
  /** Tag-like identifiers of the downvoted card (focus tag, group, category, related titles). */
  tags: string[];
  recordedAt: number;
}

interface DeviceDampenState {
  entries: DampenEntry[];
  /** Served slots accumulated since the most recent thumbs-down. */
  servedSlots: number;
}

const FILE = path.join(DATA_DIR, 'sessionSkips.json');
const MAX_ENTRIES = 5;
const EXPIRY_MS = 24 * 60 * 60 * 1000;

const devices = new Map<string, DeviceDampenState>();
let saveTimer: NodeJS.Timeout | null = null;

export function initSessionSkipStore(): void {
  try {
    if (fs.existsSync(FILE)) {
      const raw = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Record<string, DeviceDampenState>;
      const now = Date.now();
      for (const [deviceId, state] of Object.entries(raw)) {
        const entries = (state.entries || []).filter((e) => now - e.recordedAt < EXPIRY_MS);
        if (entries.length > 0) devices.set(deviceId, { entries, servedSlots: state.servedSlots ?? 0 });
      }
    }
  } catch {
    // Corrupt file — start empty.
  }
}

function schedulePersist(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const now = Date.now();
    for (const [id, state] of devices) {
      state.entries = state.entries.filter((e) => now - e.recordedAt < EXPIRY_MS);
      if (state.entries.length === 0) devices.delete(id);
    }
    const snapshot: Record<string, DeviceDampenState> = {};
    for (const [id, state] of devices) snapshot[id] = state;
    const tmp = `${FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(snapshot));
    fs.renameSync(tmp, FILE);
  }, 2000);
}

/**
 * Record a thumbs-down for session dampening. Resets the slot counter so the
 * newest "not for me" gets a fresh budget.
 */
export function recordDampen(deviceId: string, cardId: string, tags: string[]): void {
  if (!deviceId || !cardId) return;
  const state: DeviceDampenState = devices.get(deviceId) ?? { entries: [], servedSlots: 0 };
  state.entries = [
    { cardId, tags, recordedAt: Date.now() },
    ...state.entries.filter((e) => e.cardId !== cardId),
  ].slice(0, MAX_ENTRIES);
  state.servedSlots = 0;
  devices.set(deviceId, state);
  schedulePersist();
}

/**
 * The active dampen entries for a feed request, consuming `servedCount`
 * slots from the `budget`-slot window. Returns [] once the budget is spent.
 */
export function consumeDampen(deviceId: string, servedCount: number, budget: number): DampenEntry[] {
  if (!deviceId || budget <= 0) return [];
  const state = devices.get(deviceId);
  if (!state || state.entries.length === 0) return [];
  if (state.servedSlots >= budget) {
    state.entries = [];
    return [];
  }
  const active = state.entries;
  state.servedSlots += servedCount;
  if (state.servedSlots >= budget) state.entries = [];
  return active;
}

/** Test hook. */
export function _resetSessionSkipStore(): void {
  devices.clear();
}
