import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { UserSignalRecord } from './types.js';
import { dayKey, shouldCountEvent, getRankingConfig } from './qualityScore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '../data');
const SIGNALS_FILE = path.resolve(DATA_DIR, 'userSignals.json');

/**
 * Per-device engagement signals (docs/smartscroll-improvements.md §2).
 *
 * Source of truth for personalization: `Map<deviceId, Map<cardId, UserSignalRecord>>`.
 * Persisted to data/userSignals.json with the same debounced-atomic-write
 * pattern as the metrics store, so it works in all deployment modes.
 *
 * This is distinct from the *global* metrics store (metricsStore.ts): the
 * global store aggregates across all devices for the quality prior; this store
 * keeps each device's own signals for the personal blend and for anti-gaming.
 */
const signalsMap = new Map<string, Map<string, UserSignalRecord>>();
let isSaveScheduled = false;

function emptySignalRecord(now: number = Date.now()): UserSignalRecord {
  return {
    visits: 0,
    completions: 0,
    goDeeper: 0,
    saves: 0,
    shares: 0,
    positiveFeedback: 0,
    negativeFeedback: 0,
    lastVisitAt: now,
    dayKey: dayKey(now),
    dayCompletions: 0,
    dayGoDeeper: 0,
    daySaves: 0,
    dayShares: 0,
    dayFeedback: 0,
    dayImpressions: 0,
    daySwipes: 0,
    lastOneShot: {},
  };
}

export async function initUserSignalsStore(): Promise<void> {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      await fs.promises.mkdir(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(SIGNALS_FILE)) {
      const raw = await fs.promises.readFile(SIGNALS_FILE, 'utf-8');
      const data: Record<string, Record<string, UserSignalRecord>> = JSON.parse(raw);
      signalsMap.clear();
      for (const [deviceId, cards] of Object.entries(data)) {
        const inner = new Map<string, UserSignalRecord>();
        for (const [cardId, rec] of Object.entries(cards)) {
          inner.set(cardId, { ...emptySignalRecord(), ...rec });
        }
        signalsMap.set(deviceId, inner);
      }
      console.log(`[UserSignals] Loaded signals for ${signalsMap.size} devices.`);
    }
  } catch (err) {
    console.error('[UserSignals] Failed to initialize store:', err);
  }
}

function schedulePersist(): void {
  if (isSaveScheduled) return;
  isSaveScheduled = true;
  setTimeout(async () => {
    isSaveScheduled = false;
    await persistSignals();
  }, 1000);
}

async function persistSignals(): Promise<void> {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      await fs.promises.mkdir(DATA_DIR, { recursive: true });
    }
    const out: Record<string, Record<string, UserSignalRecord>> = {};
    for (const [deviceId, cards] of signalsMap.entries()) {
      out[deviceId] = {};
      for (const [cardId, rec] of cards.entries()) {
        out[deviceId][cardId] = rec;
      }
    }
    const tempFile = `${SIGNALS_FILE}.tmp.${Date.now()}`;
    await fs.promises.writeFile(tempFile, JSON.stringify(out, null, 2), 'utf-8');
    await fs.promises.rename(tempFile, SIGNALS_FILE);
  } catch (err) {
    console.error('[UserSignals] Failed to persist:', err);
  }
}

function getOrCreate(deviceId: string, cardId: string, now: number): UserSignalRecord {
  let inner = signalsMap.get(deviceId);
  if (!inner) {
    inner = new Map();
    signalsMap.set(deviceId, inner);
  }
  let rec = inner.get(cardId);
  if (!rec) {
    rec = emptySignalRecord(now);
    inner.set(cardId, rec);
  }
  return rec;
}

/**
 * Record a signal event for (device, card), applying anti-gaming. Returns the
 * (possibly updated) record, or null if the event was dropped by dedupe /
 * rate-limit. `visit` events (impressions) always update `lastVisitAt` and the
 * visit counter even when the per-day impression cap is hit, so return-visit
 * tracking stays accurate — only the *counted* impression is capped.
 */
export function recordUserSignal(
  deviceId: string,
  cardId: string,
  event: 'impression' | 'swipe' | 'visit' | 'completion' | 'goDeeper' | 'save' | 'share',
  now: number = Date.now()
): UserSignalRecord | null {
  if (!deviceId || !cardId || deviceId === 'anonymous_device' || deviceId === 'anonymous_client') return null;
  const rec = getOrCreate(deviceId, cardId, now);

  const counted = shouldCountEvent(rec, event === 'visit' ? 'impression' : event, now, getRankingConfig());
  if (!counted) {
    // Still track the visit for return-visit purposes, but don't persist a
    // churn of no-op writes.
    if (event === 'visit' || event === 'impression') rec.lastVisitAt = now;
    return null;
  }

  switch (event) {
    case 'impression':
    case 'visit':
      rec.visits += 1;
      rec.lastVisitAt = now;
      break;
    case 'swipe':
      // A swipe is a passive signal; tracked only for completeness.
      break;
    case 'completion':
      rec.completions += 1;
      break;
    case 'goDeeper':
      rec.goDeeper += 1;
      break;
    case 'save':
      rec.saves += 1;
      break;
    case 'share':
      rec.shares += 1;
      break;
  }

  schedulePersist();
  return rec;
}

export interface FeedbackUpdateResult {
  rec: UserSignalRecord | null;
  posDelta: number;
  negDelta: number;
}

/**
 * Record or update an explicit feedback signal (more_like_this / less_like_this / clear).
 * Supports instant vote clearing and switching directions (e.g. accidental tap
 * correction) without being blocked by the 5-minute same-action dedupe window,
 * while still enforcing daily rate caps.
 */
export function recordUserFeedback(
  deviceId: string,
  cardId: string,
  action: 'up' | 'down' | 'clear',
  now: number = Date.now()
): FeedbackUpdateResult {
  if (!deviceId || !cardId || deviceId === 'anonymous_device' || deviceId === 'anonymous_client') {
    return { rec: null, posDelta: 0, negDelta: 0 };
  }
  const rec = getOrCreate(deviceId, cardId, now);
  const prevVote = rec.lastFeedbackVote ?? null;

  if (action === 'clear') {
    if (!prevVote) return { rec: null, posDelta: 0, negDelta: 0 };
    let posDelta = 0;
    let negDelta = 0;
    if (prevVote === 'up' && rec.positiveFeedback > 0) {
      rec.positiveFeedback -= 1;
      posDelta = -1;
    } else if (prevVote === 'down' && rec.negativeFeedback > 0) {
      rec.negativeFeedback -= 1;
      negDelta = -1;
    }
    rec.lastFeedbackVote = null;
    schedulePersist();
    return { rec, posDelta, negDelta };
  }

  // Idempotent if voting the same direction already active.
  if (prevVote === action) {
    return { rec: null, posDelta: 0, negDelta: 0 };
  }

  const cfg = getRankingConfig();
  // Switching direction (up -> down or down -> up) bypasses the same-type dedupe
  // window so users can immediately correct a tap, while still respecting the daily cap.
  if (prevVote !== null) {
    const today = dayKey(now);
    if (rec.dayKey !== today) {
      rec.dayKey = today;
      rec.dayCompletions = 0;
      rec.dayGoDeeper = 0;
      rec.daySaves = 0;
      rec.dayShares = 0;
      rec.dayFeedback = 0;
      rec.dayImpressions = 0;
      rec.daySwipes = 0;
    }
    if (rec.dayFeedback >= cfg.antiGaming.maxPerDay.feedback) {
      return { rec: null, posDelta: 0, negDelta: 0 };
    }
    rec.dayFeedback += 1;
    rec.lastOneShot.feedback = now;

    let posDelta = 0;
    let negDelta = 0;
    if (prevVote === 'up') {
      if (rec.positiveFeedback > 0) {
        rec.positiveFeedback -= 1;
        posDelta = -1;
      }
      rec.negativeFeedback += 1;
      negDelta = 1;
    } else {
      if (rec.negativeFeedback > 0) {
        rec.negativeFeedback -= 1;
        negDelta = -1;
      }
      rec.positiveFeedback += 1;
      posDelta = 1;
    }
    rec.lastFeedbackVote = action;
    schedulePersist();
    return { rec, posDelta, negDelta };
  }

  // Fresh vote (no prior active vote) — apply full anti-gaming dedupe + daily cap.
  if (!shouldCountEvent(rec, 'feedback', now, cfg)) {
    return { rec: null, posDelta: 0, negDelta: 0 };
  }
  let posDelta = 0;
  let negDelta = 0;
  if (action === 'up') {
    rec.positiveFeedback += 1;
    posDelta = 1;
  } else {
    rec.negativeFeedback += 1;
    negDelta = 1;
  }
  rec.lastFeedbackVote = action;
  schedulePersist();
  return { rec, posDelta, negDelta };
}

/** All signal records for a device (empty map if none). */
export function getDeviceSignals(deviceId: string): Map<string, UserSignalRecord> {
  if (!deviceId) return new Map();
  return signalsMap.get(deviceId) || new Map();
}

/** Total deliberate signals a device has given (drives the α ramp). */
export function countDeviceSignals(deviceId: string): number {
  const inner = signalsMap.get(deviceId);
  if (!inner) return 0;
  let total = 0;
  for (const rec of inner.values()) {
    total += rec.completions + rec.goDeeper + rec.saves + rec.shares + rec.positiveFeedback + rec.negativeFeedback;
  }
  return total;
}

/**
 * The set of card/topic ids a device has positively engaged (deliberate
 * signal), for related-topics overlap. Excludes cards down-voted with Less like this.
 */
export function getEngagedCardIds(deviceId: string): Set<string> {
  const inner = signalsMap.get(deviceId);
  const engaged = new Set<string>();
  if (!inner) return engaged;
  for (const [cardId, rec] of inner.entries()) {
    if (rec.lastFeedbackVote === 'down' || rec.negativeFeedback > rec.positiveFeedback) continue;
    if (rec.completions + rec.goDeeper + rec.saves + rec.shares + rec.positiveFeedback > 0) {
      engaged.add(cardId);
    }
  }
  return engaged;
}

/**
 * Per-narrative-group share of a device's net deliberate signals, in [0,1].
 * Negative feedback ("Less like this") subtracts weight from that group
 * (clamped at 0) so disliking a category dampens it within the same session.
 */
export function getCategoryAffinity(
  deviceId: string,
  groupOfCard: (cardId: string) => string | undefined
): Map<string, number> {
  const inner = signalsMap.get(deviceId);
  const byGroup = new Map<string, number>();
  if (!inner) return byGroup;
  for (const [cardId, rec] of inner.entries()) {
    const netWeight =
      rec.completions +
      rec.goDeeper * 2 +
      rec.saves +
      rec.shares +
      rec.positiveFeedback * 2 -
      rec.negativeFeedback * 2;
    if (netWeight === 0) continue;
    const group = groupOfCard(cardId);
    if (!group) continue;
    byGroup.set(group, (byGroup.get(group) || 0) + netWeight);
  }
  let total = 0;
  for (const [g, w] of byGroup.entries()) {
    const clamped = Math.max(0, w);
    if (clamped <= 0) {
      byGroup.delete(g);
    } else {
      byGroup.set(g, clamped);
      total += clamped;
    }
  }
  if (total <= 0) return new Map();
  for (const [g, w] of byGroup.entries()) byGroup.set(g, w / total);
  return byGroup;
}

export function getTrackedDeviceCount(): number {
  return signalsMap.size;
}
