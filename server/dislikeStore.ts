import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './paths';
import { getFeedConfig } from './feedConfig.js';
import { getMetricRecord } from './metricsStore.js';
import { getCardsInPool } from './contentPool.js';
import { getDeviceSignals, getCategoryAffinity } from './userSignals.js';

/**
 * Global thumbs-down algorithm (docs/feed-improvements.md §4 Layer B, W2.3).
 *
 * Every thumbs-down is a weighted vote:
 *   w = voterReliability × fitFactor   (recency applied at read time)
 * - voterReliability dampens serial downers:
 *     1 / (1 + max(0, userDownRate / catalogDownRate − 2))
 * - fitFactor discounts "not for me" votes that reflect the voter's taste,
 *   not the topic's quality: 0.5 when the voter's affinity for the card's
 *   category was below their median at vote time (0.25 if the optional
 *   prompt answered "Not for me").
 *
 * The per-card weighted rollup feeds a Bayesian dislike rate
 *   dislikeRate = (weightedDown + k·μ) / (meaningfulImpressions + k)
 * and a dampener on global quality:
 *   dampener = max(floor, 1 / (1 + γ·max(0, relativeDislike − 1)))
 * Topics at/below the catalogue average are untouched; the 90-day recency
 * half-life means a topic recovers as old votes decay — no manual reset.
 *
 * One vote per user per topic: re-voting replaces the stored vote.
 */
export interface DislikeVote {
  deviceId: string;
  weight: number; // voterReliability × fitFactor, frozen at record time
  fitFactor: number;
  ts: number;
}

interface CardDislikeRecord {
  votes: DislikeVote[];
}

interface DeviceDislikeStats {
  downs: number; // distinct topics downed
  feedbacks: number; // distinct topics with any feedback vote
}

interface DislikeData {
  cards: Record<string, CardDislikeRecord>;
  devices: Record<string, DeviceDislikeStats>;
}

const DISLIKES_FILE = path.join(DATA_DIR, 'dislikes.json');
let data: DislikeData = { cards: {}, devices: {} };

/** Votes older than this are pruned (≈0.125 recency weight at 3 half-lives). */
const VOTE_RETENTION_MS = 270 * 24 * 60 * 60 * 1000;
const MAX_VOTES_PER_CARD = 200;

let saveTimer: NodeJS.Timeout | null = null;

function persist(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(DISLIKES_FILE, JSON.stringify(data, null, 2));
    } catch (err) {
      console.warn('[DislikeStore] Failed to persist dislikes:', err);
    }
  }, 250);
}

export function initDislikeStore(): void {
  try {
    if (fs.existsSync(DISLIKES_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DISLIKES_FILE, 'utf-8')) as Partial<DislikeData>;
      data = {
        cards: raw.cards && typeof raw.cards === 'object' ? raw.cards : {},
        devices: raw.devices && typeof raw.devices === 'object' ? raw.devices : {},
      };
    }
  } catch (err) {
    console.warn('[DislikeStore] Failed to load dislikes — starting empty:', err);
    data = { cards: {}, devices: {} };
  }
}

/**
 * Record (or replace) a thumbs-down vote for (device, card).
 * `notForMe` comes from the optional down-reason prompt (W3.2) — it tightens
 * the fit factor to 0.25. `cardGroup` is the downed card's narrative group,
 * used for the below-median fit factor.
 */
export function recordDislikeVote(
  deviceId: string,
  cardId: string,
  opts: { notForMe?: boolean; cardGroup?: string } = {},
  now: number = Date.now()
): void {
  if (!deviceId || !cardId) return;

  // voterReliability: serial downers (down-rate > 2× catalogue) are dampened.
  // With fewer than 5 recorded feedbacks the ratio is meaningless → neutral.
  const stats = data.devices[deviceId] ?? { downs: 0, feedbacks: 0 };
  const catalogDownRate = getCatalogWeightedDislikeRate(now);
  const ratio =
    stats.feedbacks >= 5 && catalogDownRate > 0
      ? stats.downs / stats.feedbacks / catalogDownRate
      : 0;
  const voterReliability = 1 / (1 + Math.max(0, ratio - 2));

  const fitFactor = computeFitFactor(deviceId, opts.cardGroup, opts.notForMe ?? false);
  const weight = voterReliability * fitFactor;

  const rec = data.cards[cardId] ?? { votes: [] };
  rec.votes = rec.votes.filter((v) => v.deviceId !== deviceId); // one vote per user
  rec.votes.push({ deviceId, weight, fitFactor, ts: now });
  if (rec.votes.length > MAX_VOTES_PER_CARD) {
    rec.votes.sort((a, b) => a.ts - b.ts);
    rec.votes.splice(0, rec.votes.length - MAX_VOTES_PER_CARD);
  }
  data.cards[cardId] = rec;

  // Re-derive the device's counts from the ledger (idempotent re-votes don't
  // double-count; cleared votes drop out).
  let downs = 0;
  for (const cardRec of Object.values(data.cards)) {
    for (const v of cardRec.votes) {
      if (v.deviceId === deviceId) downs += 1;
    }
  }
  // feedbacks = distinct topics with any feedback vote. The dislike ledger
  // only stores downs; positives live in userSignals. Approximate the
  // denominator from userSignals when available.
  let positives = 0;
  for (const rec2 of getDeviceSignals(deviceId).values()) {
    positives += rec2.positiveFeedback;
  }
  data.devices[deviceId] = { downs, feedbacks: downs + positives };
  persist();
}

export function computeFitFactor(
  deviceId: string,
  cardGroup: string | undefined,
  notForMe = false,
  groupOf: (cardId: string) => string | undefined = () => undefined
): number {
  if (notForMe) return 0.25;
  if (!cardGroup) return 1.0;
  const affinity = getCategoryAffinity(deviceId, groupOf);
  const values = Array.from(affinity.values()).filter((v) => v > 0);
  if (values.length < 2) return 1.0;
  const sorted = [...values].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const cardAffinity = affinity.get(cardGroup) ?? 0;
  return cardAffinity < median ? 0.5 : 1.0;
}

/** Remove the device's vote on a card (re-tap / feedback clear). */
export function clearDislikeVote(deviceId: string, cardId: string): void {
  const rec = data.cards[cardId];
  if (!rec) return;
  const next = rec.votes.filter((v) => v.deviceId !== deviceId);
  if (next.length === rec.votes.length) return;
  rec.votes = next;
  if (next.length === 0) delete data.cards[cardId];
  else data.cards[cardId] = rec;
  persist();
}

/**
 * Catalogue-wide weighted dislike rate μ over meaningful impressions — the
 * Bayesian prior for the per-card rate. Computed across the whole content
 * pool (not just downed cards, which would inflate the average).
 */
export function getCatalogWeightedDislikeRate(now: number = Date.now()): number {
  let weightedDown = 0;
  let meaningful = 0;
  for (const card of getCardsInPool()) {
    const rec = data.cards[card.id];
    if (rec) weightedDown += weightedDownFor(card.id, rec, now);
    meaningful += getMetricRecord(card.id).meaningfulImpressions;
  }
  if (meaningful <= 0) return 0;
  return weightedDown / meaningful;
}

function recencyWeight(ts: number, now: number): number {
  const halfLifeMs = getFeedConfig().recencyHalfLifeDays * 24 * 60 * 60 * 1000;
  const ageDays = Math.max(0, (now - ts) / (24 * 60 * 60 * 1000));
  return Math.pow(0.5, ageDays / (halfLifeMs / (24 * 60 * 60 * 1000)));
}

function weightedDownFor(cardId: string, rec: CardDislikeRecord, now: number): number {
  let sum = 0;
  for (const v of rec.votes) {
    if (now - v.ts > VOTE_RETENTION_MS) continue; // ≈0 weight, pruned on next write
    sum += v.weight * recencyWeight(v.ts, now);
  }
  return sum;
}

export interface DislikeStats {
  weightedDown: number;
  dislikeRate: number;
  relativeDislike: number;
  dampener: number;
}

/**
 * Per-card dislike stats + the quality dampener (W2.3 formula):
 *   dislikeRate = (weightedDown + k·μ) / (meaningfulImpressions + k)
 *   dampener = max(floor, 1 / (1 + γ·max(0, relativeDislike − 1)))
 * A card with no votes gets dampener 1 (or ≈1 via the prior) — topics at or
 * below the catalogue average are untouched.
 */
export function getDislikeStats(
  cardId: string,
  now: number = Date.now(),
  muOverride?: number
): DislikeStats {
  const cfg = getFeedConfig();
  const rec = data.cards[cardId];
  const weightedDown = rec ? weightedDownFor(cardId, rec, now) : 0;
  // μ is expensive (whole catalogue) — callers scoring many cards pass it once.
  const μ = muOverride ?? getCatalogWeightedDislikeRate(now);
  const meaningful = getMetricRecord(cardId).meaningfulImpressions;
  const k = cfg.dislikePriorK;
  const dislikeRate = (weightedDown + k * μ) / (meaningful + k);
  const relativeDislike = μ > 0 ? dislikeRate / μ : weightedDown > 0 ? 2 : 1;
  const dampener = Math.max(
    cfg.dampenerFloor,
    1 / (1 + cfg.dampenerGamma * Math.max(0, relativeDislike - 1))
  );
  return { weightedDown, dislikeRate, relativeDislike, dampener };
}

/**
 * W3.1 dashboard summary: share of the catalogue under dampening, and the
 * recovery rate (voted topics whose relative dislike has decayed back under
 * the probation threshold).
 */
export function getDislikeSummary(now: number = Date.now()): {
  trackedCards: number;
  dampenedCount: number;
  dampenedShare: number;
  recoveredCount: number;
  recoveryRate: number;
} {
  const μ = getCatalogWeightedDislikeRate(now);
  let tracked = 0;
  let dampened = 0;
  let recovered = 0;
  for (const cardId of Object.keys(data.cards)) {
    tracked += 1;
    const s = getDislikeStats(cardId, now, μ);
    if (s.dampener < 0.99) dampened += 1;
    else if (s.relativeDislike < 1.5) recovered += 1;
  }
  const total = tracked || 1;
  return {
    trackedCards: tracked,
    dampenedCount: dampened,
    dampenedShare: Number((dampened / total).toFixed(4)),
    recoveredCount: recovered,
    recoveryRate: Number((recovered / total).toFixed(4)),
  };
}

/**
 * Editorial review queue (W2.3): topics with a sustained, well-evidenced
 * dislike rate. Idempotent; surfaced in /api/feed/health and logged.
 */
export function maybeQueueForReview(cardId: string, title: string, now: number = Date.now()): boolean {
  const cfg = getFeedConfig();
  const metric = getMetricRecord(cardId);
  const stats = getDislikeStats(cardId, now, getCatalogWeightedDislikeRate(now));
  if (stats.relativeDislike < cfg.reviewQueueRelativeDislike) return false;
  if (metric.impressions < cfg.reviewQueueMinImpressions) return false;
  const queue = getReviewQueue();
  if (queue.some((e) => e.cardId === cardId)) return false;
  queue.push({
    cardId,
    title,
    relativeDislike: Number(stats.relativeDislike.toFixed(3)),
    impressions: metric.impressions,
    queuedAt: new Date(now).toISOString(),
  });
  persistReviewQueue();
  console.warn(
    `[DislikeStore] Card queued for editorial review: ${title} (${cardId}) — relativeDislike ${stats.relativeDislike.toFixed(2)}, ${metric.impressions} impressions`
  );
  return true;
}

export interface ReviewQueueEntry {
  cardId: string;
  title: string;
  relativeDislike: number;
  impressions: number;
  queuedAt: string;
}

const REVIEW_QUEUE_FILE = path.join(DATA_DIR, 'review-queue.json');
let reviewQueue: ReviewQueueEntry[] = [];
let reviewQueueTimer: NodeJS.Timeout | null = null;

function persistReviewQueue(): void {
  if (reviewQueueTimer) return;
  reviewQueueTimer = setTimeout(() => {
    reviewQueueTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(REVIEW_QUEUE_FILE, JSON.stringify(reviewQueue, null, 2));
    } catch (err) {
      console.warn('[DislikeStore] Failed to persist review queue:', err);
    }
  }, 250);
}

export function getReviewQueue(): ReviewQueueEntry[] {
  return reviewQueue;
}

export function initReviewQueue(): void {
  try {
    if (fs.existsSync(REVIEW_QUEUE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(REVIEW_QUEUE_FILE, 'utf-8')) as ReviewQueueEntry[];
      if (Array.isArray(raw)) reviewQueue = raw;
    }
  } catch (err) {
    console.warn('[DislikeStore] Failed to load review queue — starting empty:', err);
  }
}

/** Test helper. */
export function _resetDislikeStore(): void {
  data = { cards: {}, devices: {} };
  reviewQueue = [];
}

/** Test helper: backdate a card's votes by `ageMs`. */
export function _testBackdateVote(cardId: string, ageMs: number): boolean {
  const rec = data.cards[cardId];
  if (!rec) return false;
  const now = Date.now();
  for (const v of rec.votes) v.ts = now - ageMs;
  return true;
}
