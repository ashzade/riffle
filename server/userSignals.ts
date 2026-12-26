import fs from 'fs';
import path from 'path';
import {
  DownvoteHistoryEntry,
  SessionDampenEntry,
  UserSignalRecord,
} from './types.js';
import { dayKey, shouldCountEvent, getRankingConfig } from './qualityScore.js';
import { getFeedConfig } from '../src/config/feedConfig.js';
import { computeSoftPenalizedAffinities } from './thumbsDownAlgorithm.js';

import { DATA_DIR } from './paths.js';
const SIGNALS_FILE = path.resolve(DATA_DIR, 'userSignals.json');

/**
 * Per-device engagement signals (docs/riffle-improvements.md §2).
 *
 * Source of truth for personalization: `Map<deviceId, Map<cardId, UserSignalRecord>>`.
 * Persisted to data/userSignals.json with the same debounced-atomic-write
 * pattern as the metrics store, so it works in all deployment modes.
 */
const signalsMap = new Map<string, Map<string, UserSignalRecord>>();
const downvoteHistoryMap = new Map<string, DownvoteHistoryEntry[]>();
const sessionDampenMap = new Map<string, SessionDampenEntry[]>();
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
    relatedTopicClicks: 0,
    longDwells: 0,
    quickSkips: 0,
    lastVisitAt: now,
    dayKey: dayKey(now),
    dayCompletions: 0,
    dayGoDeeper: 0,
    daySaves: 0,
    dayShares: 0,
    dayFeedback: 0,
    dayImpressions: 0,
    daySwipes: 0,
    daySourceClicks: 0,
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
      const data = JSON.parse(raw);
      signalsMap.clear();
      downvoteHistoryMap.clear();
      sessionDampenMap.clear();

      // Support both legacy flat `{ [deviceId]: { [cardId]: rec } }` format
      // and new `{ devices, downvoteHistory, sessionDampenings }` format.
      const devicesObj: Record<string, Record<string, UserSignalRecord>> =
        data && typeof data === 'object' && data.devices && typeof data.devices === 'object'
          ? data.devices
          : data || {};

      for (const [deviceId, cards] of Object.entries(devicesObj)) {
        if (!cards || typeof cards !== 'object') continue;
        const inner = new Map<string, UserSignalRecord>();
        for (const [cardId, rec] of Object.entries(cards)) {
          inner.set(cardId, { ...emptySignalRecord(), ...rec });
        }
        signalsMap.set(deviceId, inner);
      }

      if (data?.downvoteHistory && typeof data.downvoteHistory === 'object') {
        for (const [deviceId, list] of Object.entries(data.downvoteHistory)) {
          if (Array.isArray(list)) {
            downvoteHistoryMap.set(deviceId, list as DownvoteHistoryEntry[]);
          }
        }
      }
      if (data?.sessionDampenings && typeof data.sessionDampenings === 'object') {
        for (const [deviceId, list] of Object.entries(data.sessionDampenings)) {
          if (Array.isArray(list)) {
            sessionDampenMap.set(deviceId, list as SessionDampenEntry[]);
          }
        }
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
    const devices: Record<string, Record<string, UserSignalRecord>> = {};
    for (const [deviceId, cards] of signalsMap.entries()) {
      devices[deviceId] = {};
      for (const [cardId, rec] of cards.entries()) {
        devices[deviceId][cardId] = rec;
      }
    }
    const downvoteHistory: Record<string, DownvoteHistoryEntry[]> = {};
    for (const [deviceId, list] of downvoteHistoryMap.entries()) {
      if (list.length > 0) downvoteHistory[deviceId] = list;
    }
    const sessionDampenings: Record<string, SessionDampenEntry[]> = {};
    for (const [deviceId, list] of sessionDampenMap.entries()) {
      const active = list.filter((e) => e.remainingSlots > 0);
      if (active.length > 0) sessionDampenings[deviceId] = active;
    }

    const tempFile = `${SIGNALS_FILE}.tmp.${Date.now()}`;
    await fs.promises.writeFile(
      tempFile,
      JSON.stringify({ devices, downvoteHistory, sessionDampenings }, null, 2),
      'utf-8'
    );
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

export function recordUserSignal(
  deviceId: string,
  cardId: string,
  event:
    | 'impression'
    | 'swipe'
    | 'visit'
    | 'completion'
    | 'goDeeper'
    | 'save'
    | 'share'
    | 'sourceClick'
    | 'relatedTopicClick'
    | 'longDwell'
    | 'quickSkip',
  now: number = Date.now()
): UserSignalRecord | null {
  if (!deviceId || !cardId || deviceId === 'anonymous_device' || deviceId === 'anonymous_client') return null;
  const rec = getOrCreate(deviceId, cardId, now);

  // Quiet behavior events that aren't one-shot spam actions: capped to once per (device, card)
  if (event === 'longDwell') {
    if ((rec.longDwells || 0) >= 1) return null;
    rec.longDwells = 1;
    rec.quickSkips = 0;
    schedulePersist();
    return rec;
  }
  if (event === 'quickSkip') {
    const hasPositive =
      rec.completions +
        rec.goDeeper +
        rec.saves +
        rec.shares +
        rec.positiveFeedback +
        (rec.relatedTopicClicks || 0) +
        (rec.longDwells || 0) >
      0;
    if (hasPositive || (rec.quickSkips || 0) >= 1) return null;
    rec.quickSkips = 1;
    schedulePersist();
    return rec;
  }

  const gateEvent =
    event === 'visit' ? 'impression' : event === 'relatedTopicClick' ? 'goDeeper' : event;
  const counted = shouldCountEvent(rec, gateEvent, now, getRankingConfig());
  if (!counted) {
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
      break;
    case 'completion':
      rec.completions += 1;
      rec.quickSkips = 0;
      break;
    case 'goDeeper':
      rec.goDeeper += 1;
      rec.quickSkips = 0;
      break;
    case 'relatedTopicClick':
      rec.relatedTopicClicks = (rec.relatedTopicClicks || 0) + 1;
      rec.quickSkips = 0;
      break;
    case 'save':
      rec.saves += 1;
      rec.quickSkips = 0;
      break;
    case 'share':
      rec.shares += 1;
      rec.quickSkips = 0;
      break;
    case 'sourceClick':
      // Gate-only: the global quality store consumes source clicks
      // (ADR-0003) after shouldCountEvent gating; no per-device counter.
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
    if (prevVote === 'down') {
      removeDeviceDownvoteContext(deviceId, cardId);
    }
    schedulePersist();
    return { rec, posDelta, negDelta };
  }

  if (prevVote === action) {
    return { rec: null, posDelta: 0, negDelta: 0 };
  }

  const cfg = getRankingConfig();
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
      rec.daySourceClicks = 0;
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
      removeDeviceDownvoteContext(deviceId, cardId);
    }
    rec.lastFeedbackVote = action;
    schedulePersist();
    return { rec, posDelta, negDelta };
  }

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

/**
 * Layer A #2 & #3: Record tag/category context for a personal downvote so
 * soft tag affinity decay (30d half-life, 0.3x floor) and 10-slot short-term
 * session dampening apply immediately.
 */
export function recordDeviceDownvoteContext(
  deviceId: string,
  cardId: string,
  category: string,
  tags: string[],
  now: number = Date.now()
): void {
  if (!deviceId || !cardId) return;
  const feedCfg = getFeedConfig();
  const hist = (downvoteHistoryMap.get(deviceId) || []).filter((e) => e.cardId !== cardId);
  hist.push({ cardId, category, tags, votedAt: now });
  downvoteHistoryMap.set(deviceId, hist.slice(-100));

  const sess = (sessionDampenMap.get(deviceId) || []).filter(
    (e) => e.cardId !== cardId && e.remainingSlots > 0
  );
  sess.push({
    cardId,
    tags,
    remainingSlots: feedCfg.sessionDampenSlots,
    createdAt: now,
  });
  sessionDampenMap.set(deviceId, sess.slice(-20));
  schedulePersist();
}

function removeDeviceDownvoteContext(deviceId: string, cardId: string): void {
  const hist = downvoteHistoryMap.get(deviceId);
  if (hist) {
    downvoteHistoryMap.set(
      deviceId,
      hist.filter((e) => e.cardId !== cardId)
    );
  }
  const sess = sessionDampenMap.get(deviceId);
  if (sess) {
    sessionDampenMap.set(
      deviceId,
      sess.filter((e) => e.cardId !== cardId)
    );
  }
}

export function getDeviceDownvoteHistory(deviceId: string): DownvoteHistoryEntry[] {
  return downvoteHistoryMap.get(deviceId) || [];
}

export function getActiveSessionDampenings(deviceId: string): SessionDampenEntry[] {
  return (sessionDampenMap.get(deviceId) || []).filter((e) => e.remainingSlots > 0);
}

export function consumeSessionDampeningSlots(deviceId: string, slotsServed: number): void {
  if (!deviceId || slotsServed <= 0) return;
  const list = sessionDampenMap.get(deviceId);
  if (!list || list.length === 0) return;
  const updated = list
    .map((e) => ({ ...e, remainingSlots: e.remainingSlots - slotsServed }))
    .filter((e) => e.remainingSlots > 0);
  sessionDampenMap.set(deviceId, updated);
  schedulePersist();
}

/** All signal records for a device (empty map if none). */
export function getDeviceSignals(deviceId: string): Map<string, UserSignalRecord> {
  if (!deviceId) return new Map();
  return signalsMap.get(deviceId) || new Map();
}

/** All card IDs permanently muted (thumbs-downed) by this device. */
export function getDownvotedCardIds(deviceId: string): Set<string> {
  const inner = signalsMap.get(deviceId);
  const muted = new Set<string>();
  if (!inner) return muted;
  for (const [cardId, rec] of inner.entries()) {
    if (rec.lastFeedbackVote === 'down') {
      muted.add(cardId);
    }
  }
  return muted;
}

/**
 * Server-side fallback for skipped cards when the client doesn't supply
 * `skippedIds` explicitly: visited (> 0), zero deep engagement, not downvoted,
 * and past the 24h cooldown.
 */
export function getSkippedCardIds(
  deviceId: string,
  now: number = Date.now(),
  cooldownMs: number = getFeedConfig().resurfaceCooldownMs
): Set<string> {
  const inner = signalsMap.get(deviceId);
  const skipped = new Set<string>();
  if (!inner) return skipped;
  for (const [cardId, rec] of inner.entries()) {
    if (rec.lastFeedbackVote === 'down') continue;
    const engaged =
      rec.completions + rec.goDeeper + rec.saves + rec.shares + rec.positiveFeedback > 0;
    if (engaged) continue;
    if (rec.visits > 0 && now - rec.lastVisitAt >= cooldownMs) {
      skipped.add(cardId);
    }
  }
  return skipped;
}

const QUIET_SIGNAL_WEIGHT = 0.5;

/** Total signals a device has given (drives the α ramp, including quiet signals at 0.5 weight). */
export function countDeviceSignals(deviceId: string): number {
  const inner = signalsMap.get(deviceId);
  if (!inner) return 0;
  let total = 0;
  for (const rec of inner.values()) {
    total +=
      rec.completions +
      rec.goDeeper +
      rec.saves +
      rec.shares +
      rec.positiveFeedback +
      rec.negativeFeedback +
      ((rec.relatedTopicClicks || 0) + (rec.longDwells || 0)) * QUIET_SIGNAL_WEIGHT;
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
    if (
      rec.completions +
        rec.goDeeper +
        rec.saves +
        rec.shares +
        rec.positiveFeedback +
        (rec.relatedTopicClicks || 0) >
      0
    ) {
      engaged.add(cardId);
    }
  }
  return engaged;
}

/**
 * Weak negative penalties for repeated quick skips in a category. Only activates
 * once a user quickly skips >= `quickSkipCategoryThreshold` distinct cards in
 * the same category, capped at `quickSkipPenaltyCap`.
 */
export function getQuickSkipCategoryPenalties(
  deviceId: string,
  groupOfCard: (cardId: string) => string | undefined,
  cfg = getFeedConfig()
): Map<string, number> {
  const inner = signalsMap.get(deviceId);
  const skipCounts = new Map<string, number>();
  if (!inner) return new Map();
  for (const [cardId, rec] of inner.entries()) {
    if (!rec.quickSkips || rec.quickSkips <= 0) continue;
    const group = groupOfCard(cardId);
    if (!group) continue;
    skipCounts.set(group, (skipCounts.get(group) || 0) + 1);
  }
  const penalties = new Map<string, number>();
  const threshold = Math.max(1, cfg.quickSkipCategoryThreshold);
  for (const [group, count] of skipCounts.entries()) {
    if (count < threshold) continue;
    const extra = count - threshold + 1;
    const penalty = Math.min(cfg.quickSkipPenaltyCap, extra * cfg.quickSkipPenaltyPerExtra);
    if (penalty > 0) penalties.set(group, penalty);
  }
  return penalties;
}

/**
 * Baseline positive weights per narrative group (used for legacy affinity,
 * soft tag penalty calculation, and median-affinity fitFactor checks).
 */
export function getPositiveCategoryWeights(
  deviceId: string,
  groupOfCard: (cardId: string) => string | undefined
): Map<string, number> {
  const inner = signalsMap.get(deviceId);
  const byGroup = new Map<string, number>();
  if (!inner) return byGroup;
  for (const [cardId, rec] of inner.entries()) {
    const posWeight =
      rec.completions +
      rec.goDeeper * 2 +
      rec.saves +
      rec.shares +
      rec.positiveFeedback * 2 +
      ((rec.relatedTopicClicks || 0) + (rec.longDwells || 0)) * QUIET_SIGNAL_WEIGHT;
    if (posWeight <= 0) continue;
    const group = groupOfCard(cardId);
    if (!group) continue;
    byGroup.set(group, (byGroup.get(group) || 0) + posWeight);
  }
  return byGroup;
}

/**
 * Legacy per-narrative-group affinity of a device's net signals, in [0,1],
 * max-scaled (ADR-0017): the top group always scores 1.0 so a broad reader's
 * strongest group is never diluted below personalReasonThreshold.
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
      rec.negativeFeedback * 2 +
      ((rec.relatedTopicClicks || 0) + (rec.longDwells || 0)) * QUIET_SIGNAL_WEIGHT;
    if (netWeight === 0) continue;
    const group = groupOfCard(cardId);
    if (!group) continue;
    byGroup.set(group, (byGroup.get(group) || 0) + netWeight);
  }
  const quickSkipPenalties = getQuickSkipCategoryPenalties(deviceId, groupOfCard);
  let max = 0;
  for (const w of byGroup.values()) {
    if (w > max) max = w;
  }
  if (max <= 0) return new Map();
  const normalized = new Map<string, number>();
  for (const [g, w] of byGroup.entries()) {
    if (w <= 0) continue;
    const pen = quickSkipPenalties.get(g) || 0;
    const adjusted = Math.max(w * getFeedConfig().tagAffinityFloorRatio, w - pen);
    if (adjusted > 0) normalized.set(g, adjusted / max);
  }
  return normalized;
}

/**
 * Layer A #2 category affinity with exponential decay (30d half-life),
 * repeated quick-skip weak negatives, and 0.3x floor so one thumbs-down
 * never erases a category.
 */
export function getSoftPenalizedCategoryAffinity(
  deviceId: string,
  groupOfCard: (cardId: string) => string | undefined,
  now: number = Date.now()
): Map<string, number> {
  const normalWeights = getPositiveCategoryWeights(deviceId, groupOfCard);
  const downvotes = getDeviceDownvoteHistory(deviceId);
  const quickSkipPenalties = getQuickSkipCategoryPenalties(deviceId, groupOfCard);
  return computeSoftPenalizedAffinities(
    normalWeights,
    downvotes,
    now,
    getFeedConfig(),
    quickSkipPenalties
  );
}

/**
 * Subcategory-level (parentCategory) user affinity in [0, 1], with the same
 * 30-day soft-downvote decay, 0.3x floor, and repeated quick-skip penalties
 * as narrative-group affinity. Normalized per card's canonical parent category
 * so likes on "Ghost ships" lift maritime mysteries without lifting unrelated
 * subcategories inside the same broad narrative group.
 */
export function getSubcategoryAffinity(
  deviceId: string,
  subcatOfCard: (cardId: string) => string | undefined,
  now: number = Date.now()
): Map<string, number> {
  const inner = signalsMap.get(deviceId);
  if (!inner) return new Map();
  const normalWeights = getPositiveCategoryWeights(deviceId, subcatOfCard);
  if (normalWeights.size === 0) return new Map();

  const cfg = getFeedConfig();
  const quickSkipPenalties = getQuickSkipCategoryPenalties(deviceId, subcatOfCard, cfg);
  // Project downvote history onto each card's canonical subcategory key so
  // thumbs-down decays target the matching subcategory cleanly.
  const subcatDownvotes: DownvoteHistoryEntry[] = getDeviceDownvoteHistory(deviceId).map((dv) => {
    const subcat = subcatOfCard(dv.cardId);
    return subcat ? { ...dv, category: subcat } : dv;
  });
  return computeSoftPenalizedAffinities(
    normalWeights,
    subcatDownvotes,
    now,
    cfg,
    quickSkipPenalties
  );
}

/**
 * Layer B #2 fitFactor check: true if the user's affinity for `category` is
 * strictly below their median positive category affinity (or 0 when they have
 * positive affinities elsewhere).
 */
export function isCategoryBelowMedian(
  deviceId: string,
  category: string | undefined,
  groupOfCard: (cardId: string) => string | undefined
): boolean {
  if (!category) return false;
  const affinity = getSoftPenalizedCategoryAffinity(deviceId, groupOfCard);
  if (affinity.size === 0) return false;
  const values = Array.from(affinity.values()).sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  const median =
    values.length % 2 === 1 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  const catAffinity = affinity.get(category) || 0;
  return catAffinity < median;
}

/**
 * Per-device downvote rate across all cards seen by that device, used by
 * Layer B voter reliability weighting.
 */
export function getAllDeviceDownvoteRates(): Map<string, number> {
  const rates = new Map<string, number>();
  for (const [deviceId, inner] of signalsMap.entries()) {
    let visits = 0;
    let downs = 0;
    for (const rec of inner.values()) {
      visits += Math.max(rec.visits, rec.lastFeedbackVote ? 1 : 0);
      if (rec.lastFeedbackVote === 'down') downs += 1;
    }
    if (visits > 0) {
      rates.set(deviceId, downs / visits);
    }
  }
  return rates;
}

export function getTrackedDeviceCount(): number {
  return signalsMap.size;
}

/** Exposed for unit tests to reset in-memory signal state safely. */
export function clearUserSignalsForTesting(): void {
  signalsMap.clear();
  downvoteHistoryMap.clear();
  sessionDampenMap.clear();
}
