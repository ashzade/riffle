/**
 * The sourcing pipeline (docs/content_sourcing_prd.md §6).
 *
 * For each enabled source, rounds of sampling run until the run target is
 * met or maxRounds is hit:
 *
 *   sample → fetch raw items
 *        → cheap filters (length 40–70, text blocklist, boring openers,
 *          disambiguation, narrative cue word, museum blocklist)
 *        → dedupe against the registry (never re-ingest)
 *        → expensive filter (Wikipedia category blocklist)
 *        → accept
 *
 * Every rejection is logged with its reason (logs/sourcing_rejections.jsonl)
 * and recorded in the registry so the same item is never seen twice.
 * Accepted items are returned to the caller, which routes them by source
 * mode: 'publish' → straight into the pool; 'review' → the review queue.
 */

import { SourcingConfig } from './config.js';
import {
  SourcedCandidate,
  SourcedItem,
  SourcingRejectReason,
  SourcingRunResult,
  SourcingRunStats,
  SourcingSourceName,
  SOURCING_SOURCES,
} from './types.js';
import { blockedCategory, runCheapFilters } from './filters.js';
import { isKnown, mark, purgeExpired, registryKey } from './registry.js';
import { logRejection } from './rejectionLog.js';
import { fetchWikiCategories, sourceFetchers, SourceFetcher } from './sources.js';
import { evaluateTopicEligibility } from '../../src/utils/snippetPipeline.js';

export type CategoryFetcher = (
  source: SourcingSourceName,
  candidates: SourcedCandidate[]
) => Promise<Map<string, string[]>>;

export interface PipelineOptions {
  /** Override the network fetchers (tests). */
  fetchers?: Partial<Record<SourcingSourceName, SourceFetcher>>;
  /** Override the Wikipedia category fetcher (tests). */
  categoryFetcher?: CategoryFetcher;
  /** Override the per-run target (tests / manual runs). */
  targetCardsPerRun?: number;
}

function newStats(source: SourcingSourceName): SourcingRunStats {
  return { source, fetched: 0, duplicates: 0, rejected: {}, accepted: 0, rounds: 0 };
}

function bumpRejected(stats: SourcingRunStats, reason: SourcingRejectReason): void {
  stats.rejected[reason] = (stats.rejected[reason] ?? 0) + 1;
}

/**
 * Runs the full pipeline for one round of one source: fetch → cheap filters
 * → registry dedupe → expensive category filter. Returns the accepted items.
 */
async function runSourceRound(
  source: SourcingSourceName,
  cfg: SourcingConfig,
  round: number,
  fetcher: SourceFetcher,
  categoryFetcher: CategoryFetcher,
  reservedKeys: Set<string>
): Promise<{ accepted: SourcedItem[]; stats: SourcingRunStats }> {
  const stats = newStats(source);
  const isMuseum = source === 'cleveland';

  let candidates: SourcedCandidate[];
  try {
    candidates = await fetcher(cfg, round);
  } catch (err) {
    console.warn(`[Sourcing] ${source} fetch failed (round ${round}):`, err);
    return { accepted: [], stats };
  }
  stats.fetched = candidates.length;
  stats.rounds = round + 1;

  const accepted: SourcedItem[] = [];
  const cheapSurvivors: SourcedCandidate[] = [];

  for (const c of candidates) {
    // 1. Cheap filters first (PRD §6).
    const cheap = runCheapFilters(c.text, cfg, { source: isMuseum ? 'museum' : 'wiki' });
    if (!cheap.ok) {
      bumpRejected(stats, cheap.reason);
      logRejection({ source, itemId: c.itemId, title: c.title, reason: cheap.reason, wordCount: c.wordCount });
      // Length rejections expire (source text may change); all others are
      // permanent — the item will never be re-sampled (PRD §6).
      mark(source, c.itemId, 'rejected', {
        reason: cheap.reason,
        title: c.title,
        expiresAt:
          cheap.reason === 'length' && cfg.lengthRejectTtlDays > 0
            ? new Date(Date.now() + cfg.lengthRejectTtlDays * 86_400_000).toISOString()
            : undefined,
      });
      continue;
    }

    const preEligibility = evaluateTopicEligibility({
      title: c.title,
      extract: c.text,
      categories: c.categories,
      autoExpandable: true,
    });
    if (!preEligibility.eligible) {
      const rejectReason =
        preEligibility.reason === 'stub_or_disambig' ? 'disambiguation' : 'blocklist';
      bumpRejected(stats, rejectReason);
      logRejection({ source, itemId: c.itemId, title: c.title, reason: rejectReason, detail: preEligibility.detail, wordCount: c.wordCount });
      mark(source, c.itemId, 'rejected', { reason: rejectReason, title: c.title });
      continue;
    }

    // 2. Dedupe against everything previously ingested/rejected/retired,
    //    plus anything already accepted earlier in this run (the registry is
    //    only written by the caller after routing, so a local set prevents a
    //    later round from re-accepting the same item).
    if (isKnown(source, c.itemId) || reservedKeys.has(registryKey(source, c.itemId))) {
      stats.duplicates++;
      continue;
    }

    cheapSurvivors.push(c);
  }

  // 3. Expensive filter: Wikipedia category blocklist (one batched API call
  //    for all cheap-filter survivors, PRD §6).
  if (!isMuseum && cheapSurvivors.length > 0) {
    let categories = new Map<string, string[]>();
    try {
      categories = await categoryFetcher(source, cheapSurvivors);
    } catch (err) {
      console.warn(`[Sourcing] ${source} category fetch failed:`, err);
    }
    for (const c of cheapSurvivors) {
      const cats = categories.get(c.itemId) ?? c.categories ?? [];
      c.categories = cats;
      const hit = blockedCategory(cats, cfg.wikiCategoryBlocklist);
      const fullEligibility = evaluateTopicEligibility({
        title: c.title,
        extract: c.text,
        categories: cats,
        autoExpandable: true,
      });
      if (hit || !fullEligibility.eligible) {
        bumpRejected(stats, 'category');
        logRejection({
          source,
          itemId: c.itemId,
          title: c.title,
          reason: 'category',
          detail: hit || fullEligibility.detail,
          wordCount: c.wordCount,
        });
        mark(source, c.itemId, 'rejected', { reason: 'category', title: c.title });
        continue;
      }
      accepted.push(c);
    }
  } else {
    accepted.push(...cheapSurvivors);
  }

  // Reserve every accepted key so a later round in this run can't re-accept
  // it (the registry is updated by the caller once items are routed).
  for (const c of accepted) {
    reservedKeys.add(registryKey(c.source, c.itemId));
  }

  stats.accepted = accepted.length;
  return { accepted, stats };
}

/**
 * Runs the pipeline for all enabled sources until the run target is met or
 * every source exhausts its rounds. Returns accepted items + funnel stats.
 */
export async function runSourcingPipeline(
  cfg: SourcingConfig,
  opts: PipelineOptions = {}
): Promise<SourcingRunResult> {
  const target = opts.targetCardsPerRun ?? cfg.targetCardsPerRun;
  const accepted: SourcedItem[] = [];
  const stats: SourcingRunStats[] = [];
  // Keys already accepted this run, shared across sources/rounds for dedupe.
  const reservedKeys = new Set<string>();

  // Keep the registry file bounded.
  purgeExpired();

  for (const source of SOURCING_SOURCES) {
    const srcCfg = cfg.sources[source];
    if (!srcCfg.enabled || target <= 0) continue;

    const fetcher = opts.fetchers?.[source] ?? sourceFetchers[source];
    const categoryFetcher = opts.categoryFetcher ?? fetchWikiCategories;

    for (let round = 0; round < cfg.maxRounds && accepted.length < target; round++) {
      const result = await runSourceRound(source, cfg, round, fetcher, categoryFetcher, reservedKeys);
      // Merge per-round stats into one per-source row.
      const existing = stats.find((s) => s.source === source);
      if (existing) {
        existing.fetched += result.stats.fetched;
        existing.duplicates += result.stats.duplicates;
        existing.accepted += result.stats.accepted;
        existing.rounds = Math.max(existing.rounds, result.stats.rounds);
        for (const [k, v] of Object.entries(result.stats.rejected)) {
          existing.rejected[k as SourcingRejectReason] =
            (existing.rejected[k as SourcingRejectReason] ?? 0) + (v ?? 0);
        }
      } else {
        stats.push(result.stats);
      }
      accepted.push(...result.accepted);
    }
  }

  return { accepted: accepted.slice(0, Math.max(0, target)), stats };
}
