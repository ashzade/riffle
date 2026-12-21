/**
 * Archive serving index (V1 vision gap F-01, docs/v2/v1-gap-audit-and-plan.md).
 *
 * Before this module the feed served EXCLUSIVELY from the in-memory content
 * pool (`data/contentPool.json`, ~107 cards) while the permanent Postgres
 * archive held 500+ active topics with full stored decks. The reader's endless
 * feed therefore exhausted after ~10 batches and fell back to client-side live
 * Wikipedia harvesting — bypassing media verification, chapters, the related
 * graph and labels. §6.2's "1,000 launch-ready topics" was a database number,
 * not a reader experience.
 *
 * The fix is the shape the vision implies:
 *
 *   1. a COMPACT index — one rankable stub per archive topic that is actually
 *      servable (active, a stored deck meeting the 5-fact floor, and a safety
 *      verdict that passed the F-03 gate), so ranking and the variety guard
 *      see the whole archive without loading a single fact slide;
 *   2. LAZY full-deck payloads — only the handful of cards a batch returns get
 *      their `topic_cards` slides loaded, in ONE batched query.
 *
 * Servability rules are hard gates, not preferences: an archive row with no
 * stored deck, fewer than MIN_FACTS fact slides, or a safety signal that fails
 * `evaluateTopicEligibility` is invisible to readers (and shared links to such
 * a topic still resolve through the retired/unknown path rather than 404).
 */
import { getArchiveStore, type ArchiveTopicRow, currentUtcDateStr } from './archiveStore.js';
import { archiveDeckToCard } from './archiveDeck.js';
import { evaluateTopicEligibility, SAFETY_SIGNALS_VERSION } from './eligibility.js';
import { evaluateServerGenericTopic } from './genericTopicFilter.js';
import { MIN_FACTS, deckMeetsFactFloor, normalizeTopicKey } from './textUtils.js';
import type { RiffleCard, RiffleCardMetadata, RiffleMediaType } from './types.js';
import { NARRATIVE_GROUPS, type NarrativeGroup } from '../src/data/curationConfig.js';
import { normalizeMediaSlots, type MediaSlotFields } from '../src/utils/mediaSlots.js';

/** Index cache TTL: the archive grows on harvest/backfill, not per request. */
const INDEX_TTL_MS = Number(process.env.SERVING_INDEX_TTL_MS || 30_000);

export interface ServingIndexStats {
  /** Archive rows in the index (active + retired). */
  archiveRows: number;
  /** Active archive topics with a stored deck meeting the fact floor. */
  deckedTopics: number;
  /** Decked topics excluded by the safety gate (V1 gap F-03). */
  safetyExcluded: number;
  /** Decked topics excluded because their safety was never verified. */
  unverifiedExcluded: number;
  /** Topics the feed can actually serve (pool + archive-only). */
  servable: number;
  /** Cards currently in the in-memory content pool. */
  poolCards: number;
  /** Archive-only topics the pool does not hold. */
  archiveOnly: number;
  builtAt: number;
}

interface CachedIndex {
  stubs: RiffleCard[];
  ids: Set<string>;
  keys: Set<string>;
  stats: ServingIndexStats;
  at: number;
}

let cached: CachedIndex | null = null;

/** Drop the cached index (after ingest, retirement or a safety sweep). */
export function invalidateServingIndex(): void {
  cached = null;
}

/**
 * Do a row's STORED safety signals mean anything? Only when the writer stamped
 * them with the current gate version (V1 gap F-03) *and* it actually stored a
 * category set — otherwise the row is treated as unverified and the strict
 * fail-closed biography rule applies to it.
 */
function trustedStoredSignals(row: ArchiveTopicRow): boolean {
  return (
    row.safetyVerified === true &&
    (row.safetySignalsVersion ?? 0) >= SAFETY_SIGNALS_VERSION &&
    (row.categories?.length ?? 0) > 0
  );
}

/**
 * Is this archive row servable? Three hard gates, in order of cost:
 *  - active (retirement is a reader-visible exclusion);
 *  - a stored deck with the 5-fact floor (never serve a stub deck);
 *  - the F-03 safety gate re-applied to the stored signals, fail-closed: a
 *    person-shaped topic whose vitality was never verified does not reach a
 *    reader, even if it is already sitting in the archive.
 */
export function evaluateArchiveServability(
  row: ArchiveTopicRow
): { servable: boolean; reason?: 'no_deck' | 'safety' | 'safety_unverified' | 'generic_topic'; reasons?: string[] } {
  if (row.retiredAt !== null) return { servable: false, reason: 'no_deck' };
  if ((row.factCount ?? 0) < MIN_FACTS) return { servable: false, reason: 'no_deck' };
  const genericVerdict = evaluateServerGenericTopic(row.title);
  if (genericVerdict.excluded) {
    return {
      servable: false,
      reason: 'generic_topic',
      reasons: [genericVerdict.reason || 'blocked_term'],
    };
  }

  const categories = row.categories || [];
  const verdict = evaluateTopicEligibility({
    title: row.title,
    text: row.extract || '',
    categories,
    // V1 §6.3 + gap F-03: an unverified biography is not served. Rows written
    // before the probe carry no category data at all, so `npm run
    // archive:safety` has to verify them once; after that they serve normally.
    // Stored signals are only trusted when the writer understood the F-03 gate:
    // pre-F-03 rows carry a category list TRUNCATED TO 20 plus
    // `safetyVerified: true`, which is exactly the false green the audit found.
    categoriesComplete: trustedStoredSignals(row),
    vitalityVerified: row.vitalityVerified === true,
    strictPersonGate: true,
    personEntity: row.personEntity === true,
    birthYear: row.birthYear ?? null,
    deathYear: row.deathYear ?? null,
  });
  if (!verdict.ok) {
    return {
      servable: false,
      reason: trustedStoredSignals(row) ? 'safety' : 'safety_unverified',
      reasons: verdict.reasons,
    };
  }
  return { servable: true };
}

/** Compact, rankable view of an archive topic (no fact slides loaded). */
export function archiveStubCard(row: ArchiveTopicRow, relatedTitles: string[] = []): RiffleCard {
  const hookUrl = row.mediaUrl || null;
  // Same slot invariant as the hydrated deck (src/utils/mediaSlots.ts): a still
  // in the video slot is a poster, not a clip, and the ranking/telemetry view
  // must not claim a video that cannot play.
  const stubbed = normalizeMediaSlots<MediaSlotFields>({
    mediaType:
      hookUrl?.startsWith('yt:') || row.mediaType === 'video' ? ('video' as const) : undefined,
    videoUrl: hookUrl && !hookUrl.startsWith('yt:') ? hookUrl : undefined,
    youtubeVideoId: hookUrl?.startsWith('yt:')
      ? hookUrl.slice(3)
      : row.deckExtras?.youtubeVideoId || row.deckExtras?.hook?.youtubeVideoId,
    videoThumbnailUrl: row.deckExtras?.videoThumbnailUrl || row.deckExtras?.hook?.videoThumbnailUrl,
  });
  const isVideo = stubbed.mediaType === 'video';
  const youtubeVideoId = stubbed.youtubeVideoId;
  const poster = stubbed.videoThumbnailUrl || stubbed.mediaUrl;
  const mediaType: RiffleMediaType = isVideo
    ? 'video'
    : stubbed.mediaType === 'image' || hookUrl
      ? 'image'
      : 'text_dominant';

  const metadata: RiffleCardMetadata = {
    curationType: 'automatic',
    slotIndex: 0,
    narrativeGroup: row.category,
    parentCategory: row.parentCategory ?? row.tags?.[1] ?? row.tags?.[0],
    disputeLabel: row.disputeLabel ?? undefined,
    contentNote: row.contentNote ?? null,
    categories: row.categories,
    safetyVerified: row.safetyVerified === true,
    sourceName: row.sourceName
      ? row.sourceName === 'NASA APOD'
        ? 'apod'
        : row.sourceName === 'Wikipedia'
          ? 'en-wiki'
          : undefined
      : undefined,
    deckServing: 'archive',
    archiveFactCount: row.factCount ?? 0,
  };

  return {
    id: row.id,
    title: row.title,
    sourceUrl: row.sourceUrl || '',
    mediaType,
    imageUrl: isVideo ? poster || undefined : stubbed.mediaUrl || hookUrl || undefined,
    videoUrl: stubbed.videoUrl,
    youtubeVideoId,
    videoThumbnailUrl: isVideo ? poster : undefined,
    mediaTier: row.mediaTier ?? undefined,
    mediaSource: row.mediaSource ?? undefined,
    leadAttribution: row.deckExtras?.leadAttribution,
    hookSection: {
      title: row.hookTitle || row.title,
      rawText: row.extract || '',
    },
    facts: [],
    metadata,
    // Deck fidelity that ranking/telemetry reads before hydration.
    declaredCardCount: 1 + (row.factCount ?? 0) + (row.deckExtras?.takeaways?.length ? 1 : 0),
    estimatedReadSeconds: row.deckExtras?.estimatedReadSeconds,
    takeaways: row.deckExtras?.takeaways,
    relatedTopics: relatedTitles.length ? relatedTitles : row.deckExtras?.relatedTopics,
    topicQualityScore: row.qualityScore,
    addedAt: new Date(row.publishedAt).toISOString(),
    qualityVersion: row.deckExtras?.qualityVersion,
    contentNote: row.contentNote ?? null,
  };
}

/**
 * The compact serving index: every archive topic the reader can actually be
 * served, as a rankable stub. Cached for {@link INDEX_TTL_MS}; the archive only
 * grows on harvest/backfill/sweep, never per request.
 */
function buildIndex(poolCards: RiffleCard[]): CachedIndex {
  const store = getArchiveStore();
  const poolIds = new Set(poolCards.map((c) => c.id));
  const poolKeys = new Set(poolCards.map((c) => normalizeTopicKey(c.title)).filter(Boolean));

  let deckedTopics = 0;
  let safetyExcluded = 0;
  let unverifiedExcluded = 0;
  const stubs: RiffleCard[] = [];

  for (const row of store.getActiveTopics()) {
    const gate = evaluateArchiveServability(row);
    if (!gate.servable) {
      if (gate.reason === 'no_deck') continue;
      if (gate.reason === 'safety') safetyExcluded += 1;
      if (gate.reason === 'safety_unverified') unverifiedExcluded += 1;
      continue;
    }
    deckedTopics += 1;
    // The pool already holds the full card — no stub, no lazy load needed.
    if (poolIds.has(row.id) || poolKeys.has(normalizeTopicKey(row.title))) continue;
    const relatedTitles = (row.relatedTopicIds || [])
      .map((id) => store.getTopic(id)?.topic.title)
      .filter((t): t is string => Boolean(t));
    stubs.push(archiveStubCard(row, relatedTitles));
  }

  const ids = new Set(stubs.map((s) => s.id));
  const keys = new Set(stubs.map((s) => normalizeTopicKey(s.title)).filter(Boolean));
  const stats: ServingIndexStats = {
    archiveRows: store.size,
    deckedTopics,
    safetyExcluded,
    unverifiedExcluded,
    servable: poolCards.length + stubs.length,
    poolCards: poolCards.length,
    archiveOnly: stubs.length,
    builtAt: Date.now(),
  };
  return { stubs, ids, keys, stats, at: Date.now() };
}

function getIndex(poolCards: RiffleCard[]): CachedIndex {
  if (cached && Date.now() - cached.at < INDEX_TTL_MS) return cached;
  cached = buildIndex(poolCards);
  return cached;
}

/**
 * Every candidate the feed may rank: the hot in-memory pool (already full
 * decks) plus a compact stub for each archive-only servable topic.
 */
export function getServingCandidates(poolCards: RiffleCard[]): RiffleCard[] {
  const index = getIndex(poolCards);
  if (index.stubs.length === 0) return poolCards;
  return [...poolCards, ...index.stubs];
}

/** Serving-set size + exclusion breakdown, for /api/stats and the audit. */
export function getServingStats(poolCards: RiffleCard[]): ServingIndexStats {
  return getIndex(poolCards).stats;
}

/** Ids of everything the feed can serve (Today's Topic must be in here). */
export function getServableTopicIds(poolCards: RiffleCard[]): Set<string> {
  const index = getIndex(poolCards);
  const ids = new Set(index.ids);
  for (const c of poolCards) ids.add(c.id);
  return ids;
}

/**
 * Narrative groups the serving set can actually deliver right now (≥1 card),
 * in taxonomy order. ADR-0013 D11/§5.7: the end-of-picks quick-add chips are
 * data-driven — only these groups are offered (today that excludes
 * LOST_INGENUITY and CELESTIAL_ODDITIES until harvest fills them).
 */
export function getServableGroupsWithCards(poolCards: RiffleCard[]): NarrativeGroup[] {
  const present = new Set<string>();
  for (const card of getServingCandidates(poolCards)) {
    const group = card.metadata?.narrativeGroup;
    if (group) present.add(group);
  }
  return NARRATIVE_GROUPS.filter((group) => present.has(group));
}

/** True when the feed route must lazy-load this card's deck. */
export function isServingStub(card: RiffleCard): boolean {
  return card?.metadata?.deckServing === 'archive';
}

/**
 * Replace the batch's stubs with their stored decks (the "lazy full-deck
 * payload" half of F-01). One batched slides query + one metadata query for
 * the whole batch, never N+1.
 *
 * A stub whose deck cannot be rebuilt faithfully is DROPPED from the batch:
 * serving an empty or short deck would break the 5-fact floor, and the client
 * would silently filter it anyway — better to hand the reader a real topic.
 * The feed-stamped ranking metadata (slot, reason, pool, Today's-Topic flag)
 * is preserved onto the hydrated card so ordering and telemetry stay honest.
 */
export async function hydrateServingCards(cards: RiffleCard[]): Promise<RiffleCard[]> {
  const stubs = cards.filter(isServingStub);
  if (stubs.length === 0) return cards;

  const store = getArchiveStore();
  const ids = [...new Set(stubs.map((s) => s.id))];
  const [slidesById, metaById] = await Promise.all([
    store.getTopicSlidesBatch(ids),
    store.getTopicMetadataBatch(ids),
  ]);

  const out: RiffleCard[] = [];
  for (const card of cards) {
    if (!isServingStub(card)) {
      out.push(card);
      continue;
    }
    const row = store.getTopic(card.id)?.topic;
    if (!row) continue;
    const deck = archiveDeckToCard({
      topic: row,
      slides: slidesById.get(card.id) || [],
      metadata: metaById.get(card.id) ?? null,
      chaptersRemaining: store.getTopicChapterCount(card.id),
    });
    if (!deck || !deckMeetsFactFloor(deck)) {
      // The stored deck cannot be served — drop it rather than degrade it.
      continue;
    }
    out.push({
      ...deck,
      // Ranking stamping wins: the batch's slot/order/reason is decided by the
      // engine, and the stub carries exactly the same editorial metadata.
      metadata: {
        ...deck.metadata,
        ...card.metadata,
        // ...but the hydrated deck's own facts are the truth from here on.
        deckServing: 'pool',
        archiveFactCount: undefined,
        chaptersRemaining: store.getTopicChapterCount(card.id) || undefined,
      },
      declaredCardCount: deck.declaredCardCount,
      estimatedReadSeconds: deck.estimatedReadSeconds,
      takeaways: deck.takeaways,
    });
  }
  return out;
}

/**
 * Today's Topic candidates: the deterministic daily pick must come out of the
 * SERVING set (vision §5.1 — a pinned topic that cannot be decked is a broken
 * promise at the top of every feed).
 */
export function dailyFeatureCandidateIds(poolCards: RiffleCard[]): Set<string> {
  return getServableTopicIds(poolCards);
}

/** Human-readable serving summary for logs / the stats route. */
export function describeServingSet(poolCards: RiffleCard[], now = Date.now()): string {
  const s = getServingStats(poolCards);
  return (
    `serving ${s.servable} topics (pool=${s.poolCards} archive-only=${s.archiveOnly}) ` +
    `from ${s.archiveRows} archive rows; decked=${s.deckedTopics} ` +
    `safety-excluded=${s.safetyExcluded} unverified=${s.unverifiedExcluded} ` +
    `(index ${Math.round((now - s.builtAt) / 1000)}s old)`
  );
}

/** Re-exported so the feed route can stamp the same UTC date key. */
export { currentUtcDateStr };

/**
 * The same hard gate, applied to a FULL card at serving time — pool cards and
 * hydrated archive decks alike (V1 gap F-03). It uses the signals the card
 * carries (complete categories, Wikidata vitality) and fails closed for a
 * person-shaped topic whose vitality was verified as "human, no death year".
 *
 * This is what keeps "Maher al-Assad" out of the feed even though the card is
 * sitting in the in-memory pool: the hook describes its subject in the present
 * tense, which is Wikipedia's house style for people who are alive.
 */
export function cardSafetyVerdict(card: RiffleCard): { ok: boolean; reasons: string[] } {
  const meta = card.metadata || ({} as RiffleCardMetadata);
  const categories = meta.categories || [];
  const verified =
    meta.safetyVerified === true &&
    (meta.safetySignalsVersion ?? 0) >= SAFETY_SIGNALS_VERSION &&
    categories.length > 0;
  const knownHuman = meta.personEntity === true;
  const verdict = evaluateTopicEligibility({
    title: card.title,
    text: card.hookSection?.rawText || '',
    categories,
    categoriesComplete: verified,
    birthYear: meta.birthYear ?? null,
    deathYear: meta.deathYear ?? null,
    personEntity: knownHuman,
    vitalityVerified: meta.vitalityVerified === true,
    // V1 gap F-03: publication surfaces fail closed on a biography whose
    // vitality was never verified.
    strictPersonGate: true,
  });
  return { ok: verdict.ok, reasons: verdict.reasons };
}
