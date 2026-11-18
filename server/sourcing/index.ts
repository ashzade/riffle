/**
 * Content Sourcing pipeline — public API (docs/content_sourcing_prd.md + V1 auto-expansion).
 *
 * `refreshSourcedContent()` runs the pipeline and expands every accepted item
 * into a full 5–8+ card deck with ordered chapters before merging into the pool.
 */

import { loadSourcingConfig } from './config.js';
import { runSourcingPipeline, PipelineOptions } from './pipeline.js';
import { buildSourcedCard, expandSourcedItemToDeck, sourceCardId } from './cardBuilder.js';
import { enqueueItems, pendingItems, dequeueItem, queueSize } from './reviewQueue.js';
import { mark, retireCard } from './registry.js';
import { logRejection } from './rejectionLog.js';
import { mergeCardsIntoPool } from '../contentPool.js';
import { RiffleCard } from '../types.js';
import { SourcedItem } from './types.js';

export interface SourcingRefreshResult {
  published: number;
  queuedForReview: number;
  accepted: number;
}

/**
 * Runs one sourcing pass. Safe to call from the periodic timer, the
 * /api/feed/refresh endpoint, or the CLI. Never throws — a failed upstream
 * source degrades to zero new items from that source.
 */
export async function refreshSourcedContent(opts: PipelineOptions = {}): Promise<SourcingRefreshResult> {
  const cfg = loadSourcingConfig();
  const anyEnabled = Object.values(cfg.sources).some((s) => s.enabled);
  if (!anyEnabled) {
    return { published: 0, queuedForReview: 0, accepted: 0 };
  }

  const result = await runSourcingPipeline(cfg, opts);

  let published = 0;
  let queued = 0;

  for (const item of result.accepted) {
    const mode = cfg.sources[item.source].mode;
    if (mode === 'publish') {
      const card = await expandSourcedItemToDeck(item);
      if (!card) {
        mark(item.source, item.itemId, 'rejected', { reason: 'insufficient_facts', title: item.title });
        logRejection({ source: item.source, itemId: item.itemId, title: item.title, reason: 'length' });
        continue;
      }
      const added = mergeCardsIntoPool([card]);
      if (added > 0) {
        mark(item.source, item.itemId, 'published', { title: item.title, cardId: card.id });
        published++;
      }
    } else {
      const added = enqueueItems([item]);
      if (added > 0) {
        mark(item.source, item.itemId, 'pending_review', { title: item.title });
        queued++;
      }
    }
  }

  console.log(
    `[Sourcing] run complete: ${result.accepted.length} accepted ` +
      `(${published} published, ${queued} queued for review)`
  );

  return { published, queuedForReview: queued, accepted: result.accepted.length };
}

/** The pending review queue (for the admin UI / CLI). */
export function getSourcingReviewQueue(): SourcedItem[] {
  return pendingItems();
}

export function getSourcingQueueSize(): number {
  return queueSize();
}

/**
 * Resolves one queued item. Approve → expand into full deck + publish into the pool.
 * Reject → permanent registry entry. Returns the published card on approve.
 */
export async function decideSourcingReview(
  source: string,
  itemId: string,
  decision: 'approve' | 'reject'
): Promise<{ ok: boolean; card?: RiffleCard; error?: string }> {
  const item = dequeueItem(source, itemId);
  if (!item) {
    return { ok: false, error: 'Item not found in review queue' };
  }

  if (decision === 'reject') {
    mark(item.source, item.itemId, 'rejected', { reason: 'human_rejected', title: item.title });
    logRejection({ source: item.source, itemId: item.itemId, title: item.title, reason: 'human_rejected' });
    return { ok: true };
  }

  const card = await expandSourcedItemToDeck(item);
  if (!card) {
    mark(item.source, item.itemId, 'rejected', { reason: 'insufficient_facts', title: item.title });
    return { ok: false, error: 'Could not expand sourced item into a complete 5+ card deck' };
  }

  const added = mergeCardsIntoPool([card]);
  if (added === 0) {
    mark(item.source, item.itemId, 'rejected', { reason: 'duplicate', title: item.title });
    return { ok: false, error: 'Card already in pool' };
  }
  mark(item.source, item.itemId, 'published', { title: item.title, cardId: card.id });
  return { ok: true, card };
}

/**
 * Called when a published sourced card is removed from the pool: retires
 * the registry entry so it is never re-ingested.
 */
export function retireSourcedCard(cardId: string): void {
  retireCard(cardId);
}

export { loadSourcingConfig } from './config.js';
export type { SourcingConfig } from './config.js';
export { runSourcingPipeline } from './pipeline.js';
export type { PipelineOptions, CategoryFetcher } from './pipeline.js';
export { buildSourcedCard, expandSourcedItemToDeck, expandVerbatimCardToDeck, sourceCardId } from './cardBuilder.js';
export type {
  SourcedCandidate,
  SourcedItem,
  SourcedRegistryEntry,
  SourcedItemStatus,
  SourcingRejectReason,
  SourcingRunResult,
  SourcingRunStats,
  SourcingSourceName,
} from './types.js';
export { SOURCING_SOURCES } from './types.js';
