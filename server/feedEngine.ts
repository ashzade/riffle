import { SmartScrollCard, FeedRequest, FeedResponse } from './types.js';
import { getCardsInPool, refreshContentPool, NARRATIVE_GROUPS, NarrativeGroup } from './contentPool.js';
import { getMetricRecord, calculateFinalRankScore } from './metricsStore.js';
import { buildTakeaways, estimateReadSeconds } from '../src/utils/takeaways.js';
import { normalizeTopicKey } from './textUtils.js';

/**
 * Backfill (docs/smartscroll-v2.md §2.1): pool entries harvested before the
 * summary card existed carry no takeaways. Derive them on the fly with the
 * same deterministic extraction used at harvest time and write them back into
 * the in-memory pool so each card is only computed once per process.
 */
function backfillTakeaways(pool: SmartScrollCard[]): void {
  for (const card of pool) {
    if (card.takeaways?.length && card.estimatedReadSeconds) continue;
    const factTexts = card.facts.map((f) => f.text);
    if (!card.takeaways?.length) {
      card.takeaways = buildTakeaways(card.hookSection.rawText, factTexts);
    }
    if (!card.estimatedReadSeconds) {
      card.estimatedReadSeconds = estimateReadSeconds(card.hookSection.rawText, factTexts);
    }
  }
}

/**
 * Random sample helper: picks 1 item uniformly from an array slice
 */
function sampleFromSlice<T>(array: T[], startIndex: number, endIndex: number): T | null {
  const boundedStart = Math.max(0, Math.min(startIndex, array.length - 1));
  const boundedEnd = Math.max(boundedStart, Math.min(endIndex, array.length - 1));
  const slice = array.slice(boundedStart, boundedEnd + 1);
  if (slice.length === 0) return null;
  const pickedIndex = Math.floor(Math.random() * slice.length);
  return slice[pickedIndex];
}

/**
 * Core dynamic recommendation feed generator matching docs/feed.md
 */
export function generateFeed(request: FeedRequest): FeedResponse {
  const { curationType = 'automatic', seenIds = [], seenTitles = [], limit = 10 } = request;
  const pool = getCardsInPool();
  backfillTakeaways(pool);
  const seenSet = new Set(seenIds);

  const seenTitleKeys = new Set(
    seenTitles.map((t) => normalizeTopicKey(t)).filter(Boolean)
  );

  // Collect titles of any seen cards in the pool
  pool.forEach((c) => {
    if (seenSet.has(c.id)) {
      seenTitleKeys.add(normalizeTopicKey(c.title));
    }
  });

  // Internally deduplicate pool: keep only unique topics by normalized key
  const poolByTitleKey = new Map<string, SmartScrollCard>();
  pool.forEach((card) => {
    const key = normalizeTopicKey(card.title);
    if (!poolByTitleKey.has(key)) {
      poolByTitleKey.set(key, card);
    }
  });
  const uniquePool = Array.from(poolByTitleKey.values());

  // 1. Client-Side Local Deduplication: drop seen items by ID or normalized title key
  const eligibleCards = uniquePool.filter(
    (card) => !seenSet.has(card.id) && !seenTitleKeys.has(normalizeTopicKey(card.title))
  );

  // If pool has cards but all were seen, trigger background refresh to ingest new topics,
  // and do NOT recycle old cards so topics never repeat in the user's feed
  if (eligibleCards.length === 0) {
    refreshContentPool().catch((err) => console.warn('[FeedEngine] Pool replenish notice:', err));
    return {
      cards: [],
      stats: {
        totalPoolSize: uniquePool.length,
        trendingCount: 0,
        controlCount: 0,
        returnedCount: 0,
      },
    };
  }

  // 2. Score and partition eligible cards into Trending Pool vs Control Pool
  interface ScoredCard {
    card: SmartScrollCard;
    impressions: number;
    swipes: number;
    rankScore: number;
  }

  const scoredCards: ScoredCard[] = eligibleCards.map((card) => {
    const metric = getMetricRecord(card.id);
    const rankScore = calculateFinalRankScore(metric);
    return {
      card,
      impressions: metric.impressions,
      swipes: metric.swipes,
      rankScore,
    };
  });

  // Trending Pool: cards with at least 1 impression, sorted descending by Final Rank Score
  const trendingPool = scoredCards
    .filter((sc) => sc.impressions > 0)
    .sort((a, b) => b.rankScore - a.rankScore)
    .map((sc) => sc.card);

  // Control Pool: brand-new or unranked cards with 0 impressions
  const controlPool = scoredCards
    .filter((sc) => sc.impressions === 0)
    .map((sc) => sc.card);

  const selectedCards: SmartScrollCard[] = [];
  const selectedIds = new Set<string>();
  const selectedTitleKeys = new Set<string>();

  const pickCard = (card: SmartScrollCard | null): boolean => {
    if (!card || selectedIds.has(card.id)) return false;
    const titleKey = normalizeTopicKey(card.title);
    if (selectedTitleKeys.has(titleKey)) return false;
    selectedIds.add(card.id);
    selectedTitleKeys.add(titleKey);
    selectedCards.push({
      ...card,
      metadata: {
        ...card.metadata,
        curationType,
        slotIndex: selectedCards.length + 1,
      },
    });
    return true;
  };

  // 3. Evaluation of Gating Fallback
  // If trending pool < 20 cards, fallback to randomized round-robin across all 4 categories
  const isGatingFallback = trendingPool.length < 20;

  if (isGatingFallback) {
    // Group eligible cards by narrative category
    const byCategory: Record<NarrativeGroup, SmartScrollCard[]> = {
      HISTORICAL_MYSTERY: [],
      SCIENTIFIC_PHENOMENON: [],
      BIOGRAPHICAL_INTRIGUE: [],
      CULTURAL_LORE: [],
    };

    eligibleCards.forEach((c) => {
      const group = (c.metadata.narrativeGroup as NarrativeGroup) || 'HISTORICAL_MYSTERY';
      if (byCategory[group]) {
        byCategory[group].push(c);
      } else {
        byCategory.HISTORICAL_MYSTERY.push(c);
      }
    });

    // Shuffle inside categories for dynamic variation
    (Object.keys(byCategory) as NarrativeGroup[]).forEach((grp) => {
      byCategory[grp].sort(() => Math.random() - 0.5);
    });

    let catIndex = 0;
    while (selectedCards.length < limit && selectedCards.length < eligibleCards.length) {
      const grp = NARRATIVE_GROUPS[catIndex % NARRATIVE_GROUPS.length];
      const candidateList = byCategory[grp];
      const nextCard = candidateList.find((c) => !selectedIds.has(c.id));
      if (nextCard) {
        pickCard(nextCard);
      }
      catIndex++;
      // Guard against infinite loop if all matching category cards are chosen
      if (catIndex > eligibleCards.length * 2) break;
    }
  } else {
    // 4. Dynamic Slotting Matrix (Slots 1–5):
    const tLen = trendingPool.length;

    // Slot 1 (Top Tier Anchor): Randomly sample 1 card from the top 5% of the Trending Pool (visual hook preferred)
    const top5End = Math.max(0, Math.floor(tLen * 0.05));
    const slot1Visuals = trendingPool.filter((c) => c.mediaType !== 'text_dominant');
    let slot1Card = sampleFromSlice(slot1Visuals.length > 0 ? slot1Visuals : trendingPool, 0, top5End);
    if (!pickCard(slot1Card)) {
      // Fallback to top card if sample was duplicate
      trendingPool.some((c) => pickCard(c));
    }

    // Slot 2 (Mid-High Anchor): Randomly sample 1 card from the 5%–10% bracket of the Trending Pool
    const mid10Start = Math.min(top5End + 1, tLen - 1);
    const mid10End = Math.max(mid10Start, Math.floor(tLen * 0.1));
    const slot2Visuals = trendingPool.filter((c) => c.mediaType !== 'text_dominant');
    let slot2Card = sampleFromSlice(slot2Visuals.length > 0 ? slot2Visuals : trendingPool, mid10Start, mid10End);
    if (!pickCard(slot2Card)) {
      trendingPool.find((c) => !selectedIds.has(c.id) && pickCard(c));
    }

    // Slot 3 (Control Infusion): Randomly sample 1 brand-new or unranked card from Control Pool
    let slot3Card = controlPool.length > 0 ? controlPool[Math.floor(Math.random() * controlPool.length)] : null;
    if (!pickCard(slot3Card)) {
      eligibleCards.find((c) => !selectedIds.has(c.id) && pickCard(c));
    }

    // Slot 4 (Rising Tier Anchor): Randomly sample 1 card from the 10%–20% bracket of the Trending Pool
    const risingStart = Math.min(mid10End + 1, tLen - 1);
    const risingEnd = Math.max(risingStart, Math.floor(tLen * 0.2));
    let slot4Card = sampleFromSlice(trendingPool, risingStart, risingEnd);
    if (!pickCard(slot4Card)) {
      trendingPool.find((c) => !selectedIds.has(c.id) && pickCard(c));
    }

    // Slot 5 (Control Infusion): Randomly sample 1 brand-new or unranked card from Control Pool
    let slot5Card = controlPool.find((c) => !selectedIds.has(c.id)) || null;
    if (!pickCard(slot5Card)) {
      eligibleCards.find((c) => !selectedIds.has(c.id) && pickCard(c));
    }

    // 5. The Discovery Zone (Slots 6+):
    // Category Multiplexing: Cycling through parent categories (PRD § 4.3):
    // Biographical Intrigue -> Scientific Phenomena -> Cultural Myths -> Historical Anomalies
    const PRD_MULTIPLEX_ORDER: NarrativeGroup[] = [
      'BIOGRAPHICAL_INTRIGUE',
      'SCIENTIFIC_PHENOMENON',
      'CULTURAL_LORE',
      'HISTORICAL_MYSTERY',
    ];
    const remainingPool = eligibleCards.filter((c) => !selectedIds.has(c.id));
    let categoryCursor = 0;

    while (selectedCards.length < limit && remainingPool.length > 0) {
      const targetGroup = PRD_MULTIPLEX_ORDER[categoryCursor % PRD_MULTIPLEX_ORDER.length];
      const matchIndex = remainingPool.findIndex(
        (c) => c.metadata.narrativeGroup === targetGroup && !selectedIds.has(c.id)
      );


      if (matchIndex !== -1) {
        const card = remainingPool[matchIndex];
        pickCard(card);
        remainingPool.splice(matchIndex, 1);
      } else {
        // Fallback to any remaining card to avoid stall
        const fallbackIndex = remainingPool.findIndex((c) => !selectedIds.has(c.id));
        if (fallbackIndex !== -1) {
          pickCard(remainingPool[fallbackIndex]);
          remainingPool.splice(fallbackIndex, 1);
        } else {
          break;
        }
      }

      categoryCursor++;
    }
  }

  // Ensure slots index is strictly 1-indexed up to limit
  selectedCards.forEach((card, idx) => {
    card.metadata.slotIndex = idx + 1;
  });

  return {
    cards: selectedCards,
    stats: {
      totalPoolSize: pool.length,
      trendingCount: trendingPool.length,
      controlCount: controlPool.length,
      returnedCount: selectedCards.length,
    },
  };
}
