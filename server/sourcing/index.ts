/**
 * Content Sourcing pipeline — public API (docs/content_sourcing_prd.md).
 *
 * `refreshSourcedContent()` runs the pipeline and routes accepted items by
 * source mode:
 *   - 'publish' (English Wikipedia) → cards merged straight into the pool
 *   - 'review'  (Simple Wikipedia, Cleveland) → review queue for a human
 *
 * Review decisions (approve/reject) are exposed for the admin UI and the
 * CLI. Approving builds the card and publishes it; rejecting records a
 * permanent registry entry so the item is never re-sampled.
 */

import { loadSourcingConfig } from './config.js';
import { runSourcingPipeline, PipelineOptions } from './pipeline.js';
import { expandVerbatimItem } from './expand.js';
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
      // Verbatim auto-expansion (docs/v2/phase_2 task 3): publish-mode items
      // become full 5+ card decks from the English Wikipedia article.
      const expanded = await expandVerbatimItem(item).catch(() => null);
      if (expanded) {
        const added = mergeCardsIntoPool([expanded]);
        if (added > 0) {
          mark(item.source, item.itemId, 'published', { title: item.title, cardId: expanded.id });
          published++;
        }
      } else {
        // V1 audit (Decision 3): unexpandable stubs are never published as
        // single-card topics — they are held in the review queue instead.
        enqueueItems([item]);
        mark(item.source, item.itemId, 'pending_review', {
          reason: 'unexpandable_stub',
          title: item.title,
        });
        queued++;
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
 * Resolves one queued item. Approve → build card + publish into the pool.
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

  // Verbatim auto-expansion (docs/v2/phase_2 task 3): the approved single-card
  // item becomes a full 5+ card deck from the English Wikipedia article.
  const expanded = await expandVerbatimItem(item).catch(() => null);
  if (!expanded) {
    // V1 audit (Decision 3): there is no 0-fact fallback card — the item is
    // held for review until the source can yield a 5+ fact deck.
    enqueueItems([item]);
    mark(item.source, item.itemId, 'pending_review', {
      reason: 'unexpandable_stub',
      title: item.title,
    });
    return { ok: false, error: 'Cannot expand to a 5+ fact deck — held for review' };
  }

  const card = expanded;
  const added = mergeCardsIntoPool([card]);
  if (added === 0) {
    // Duplicate of an existing pool card — treat as rejected-duplicate.
    mark(item.source, item.itemId, 'rejected', { reason: 'duplicate', title: item.title });
    return { ok: false, error: 'Card already in pool' };
  }
  mark(item.source, item.itemId, 'published', { title: item.title, cardId: card.id });
  return { ok: true, card };
}

/**
 * Called when a published sourced card is removed from the pool (pool
 * eviction / cleanup): retires the registry entry so it is never
 * re-ingested (PRD §6: retired cards are never re-ingested).
 */
export function retireSourcedCard(cardId: string): void {
  retireCard(cardId);
}

export { loadSourcingConfig } from './config.js';
export type { SourcingConfig } from './config.js';
export { runSourcingPipeline } from './pipeline.js';
export type { PipelineOptions, CategoryFetcher } from './pipeline.js';
export { buildSourcedCard, sourceCardId } from './cardBuilder.js';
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
