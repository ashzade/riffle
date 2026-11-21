import { FeedCard, TopicDirectoryItem } from '../types';
import { modularizeTopicCards } from './sentenceChunk';
import { buildTakeaways, estimateReadSeconds } from './takeaways';
import { stripSuppressedMedia, getSuppressionVersion } from '../services/mediaSuppression';

/**
 * Single source of truth for a topic's card deck (docs/riffle-ux-ui-fixes.md #1).
 *
 * Deck = modularized fact cards (capped) + the Key Takeaways summary card.
 * Every consumer of deck length — the footer counter, the segmented dots,
 * and the header progress bar — must derive its total from this function so
 * they can never disagree.
 */

/**
 * Maximum fact cards in a topic's BASE deck (docs/riffle-improvements.md §3):
 * the standardized structure is 1 hook + 5–10 facts + 1 takeaways card, so
 * the deck never exceeds hook + 10 facts before the user acts. The base deck
 * is static — it does NOT grow while the user scrolls. The only growth path
 * is the explicit "Dive deeper" / Keep reading action on the Key Takeaways
 * card, which appends a batch of chapter cards (App `handleKeepReading`).
 */
export const MAX_FACT_CARDS = 11;

/**
 * True when a card was appended by the Keep reading / "Dive deeper" flow
 * (App `handleKeepReading` → `chaptersToFeedCards`, ids shaped
 * `${topicId}::chapter-${chapterIndex}-${passageIndex}`). These are the
 * user's explicitly-requested extensions and are never capped by
 * MAX_FACT_CARDS — only the base deck is.
 */
export function isChapterExtensionCard(card: Pick<FeedCard, 'id'>): boolean {
  return /::chapter-\d+-\d+$/.test(card.id);
}

/**
 * Minimum fact cards per topic (docs/riffle-improvements.md §3): the
 * standardized structure is 1 hook + 5–10 facts + 1 takeaways card. The
 * server enforces this at harvest/clean/feed/share; this is the client-side
 * backstop so a sub-5 topic can never render, regardless of its origin.
 */
export const MIN_FACT_CARDS = 5;

/**
 * True when the deck's fact cards (content cards minus the narrative hook)
 * meet the 5-fact floor. Modularization can only *add* cards (long facts
 * split into several), so this is a reliable client-side check.
 *
 * Verbatim sourced topics (docs/content_sourcing_prd.md §3.2) are
 * single-slide by design — callers gate on `sourceOrigin === 'verbatim'`
 * instead of this floor.
 */
export function meetsMinFactCards(topic: Pick<TopicDirectoryItem, 'cards' | 'sourceOrigin'>): boolean {
  if (topic.sourceOrigin === 'verbatim') return false;
  const factCards = getDeckContentCards(topic).filter((c) => c.cardType !== 'narrative');
  return factCards.length >= MIN_FACT_CARDS;
}

/** Final deck size: capped facts + the summary card. */
export const DECK_CAP = MAX_FACT_CARDS + 1;

/**
 * Declared final deck size for a topic (docs/riffle-improvements.md §3):
 * the harvest's `declaredCardCount` when present, otherwise the built deck
 * length (legacy/live topics without a declared total).
 */
export function getDeclaredDeckTotal(topic: TopicDirectoryItem): number {
  return topic.declaredCardCount ?? buildTopicDeck(topic).length;
}

/**
 * Dev-time guardrail (docs/riffle-improvements.md §3): warns when the built
 * deck *exceeds* the declared total — the displayed total must never be smaller
 * than the real card list. A deck that is *smaller* than declared is expected
 * (client-side dedup can shrink it below the harvest's declared total, and the
 * reserved-slot UI grows it back via swipe-to-load-more), so it is not warned.
 */
export function assertDeckIntegrity(topic: TopicDirectoryItem): void {
  const declared = topic.declaredCardCount;
  if (!declared) return;
  const actual = buildTopicDeck(topic).length;
  if (actual > declared) {
    console.warn(`[topicDeck] Deck integrity: "${topic.displayName}" declared ${declared} cards but built ${actual}`);
  }
}

/**
 * True when the deck has reached its declared size (or the cap) — no further
 * fact streaming is expected, so the deck total is final and the reserved
 * placeholder slots never render.
 */
export function isDeckComplete(topic: TopicDirectoryItem): boolean {
  const deck = buildTopicDeck(topic).length;
  const target = topic.declaredCardCount ? Math.min(topic.declaredCardCount, DECK_CAP) : DECK_CAP;
  return deck >= target;
}

/**
 * The total a UI surface (counter, dots, progress bar) should display for a
 * deck of `deckLength` real cards. While the deck is still below the cap and
 * the topic's facts have not been exhausted, the final (capped) size is shown
 * so the total never changes while the user is engaged with the topic —
 * streamed-in facts fill the reserved slots instead of growing the count.
 */
export function getDeckDisplayTotal(deckLength: number, factsExhausted: boolean): number {
  return deckLength >= DECK_CAP || factsExhausted ? deckLength : DECK_CAP;
}

/**
 * Builds the Key Takeaways / Summary card (v2 §2.1) that closes every deck.
 * Seed topics may lack takeaways; SummaryCard renders a fallback, so the
 * recap is never omitted.
 */
export function buildSummaryCard(topic: TopicDirectoryItem, base?: FeedCard): FeedCard {
  return {
    ...(base ?? {
      id: `${topic.id}::summary`,
      topicId: topic.id,
      topicSlug: topic.slug,
      topicDisplayName: topic.displayName,
      cardType: 'statement' as const,
      title: topic.displayName,
      focusTag: 'KEY TAKEAWAYS',
      extractText: '',
      sourceUrl: '',
      citationsCount: 0,
      historicalRevisions: 0,
      globalDailyReaders: 0,
      wikipediaClicks: 0,
      citationClicks: 0,
      dwellTimeSeconds: 0,
      attentionVelocity: 0,
      articleWordCount: 0,
      internalLinksDegree: 0,
    }),
    id: `${topic.id}::summary`,
    cardType: 'summary' as const,
    title: `${topic.displayName} — Key Takeaways`,
    focusTag: 'KEY TAKEAWAYS',
    extractText: '',
    boldEmphasisPhrase: undefined,
    // The summary card renders its own category gradient — strip media
    mediaUrl: undefined,
    mediaType: 'text_dominant' as const,
    mediaTier: undefined,
    mediaSource: undefined,
    videoUrl: undefined,
    videoThumbnailUrl: undefined,
    youtubeVideoId: undefined,
    mediaAttribution: undefined,
    mediaCaption: undefined,
  };
}

/**
 * Returns the exact non-summary cards rendered in this topic's deck.
 *
 * The BASE deck (server-provided cards) is capped at MAX_FACT_CARDS and never
 * grows on its own. Cards appended by an explicit "Dive deeper" / Keep
 * reading tap (chapter-extension cards, `isChapterExtensionCard`) ride along
 * after the capped base, in fetch order — so the deck only grows when the
 * user asks for it, by one batch at a time.
 *
 * Verbatim sourced topics (docs/content_sourcing_prd.md §3.2) bypass
 * modularization entirely: the passage is a fixed 40–70 word source text and
 * must never be re-chunked or bounded.
 */
export function getDeckContentCards(topic: Pick<TopicDirectoryItem, 'cards' | 'sourceOrigin'>): FeedCard[] {
  if (topic.sourceOrigin === 'verbatim') return topic.cards;
  const baseCards = topic.cards.filter((c) => !isChapterExtensionCard(c));
  const extensionCards = topic.cards.filter((c) => isChapterExtensionCard(c));
  // Chapter-extension cards are already one passage per slide (chaptersToFeedCards)
  // and are returned verbatim — no re-chunking, no cap.
  return [...modularizeTopicCards(baseCards).slice(0, MAX_FACT_CARDS), ...extensionCards];
}

/**
 * Derives Key Takeaways strictly from the actual content cards present in
 * the topic's deck, ensuring no takeaway references a fact missing from cards.
 */
export function getDeckTakeaways(topic: Pick<TopicDirectoryItem, 'cards' | 'featuredQuote'>): string[] {
  const contentCards = getDeckContentCards(topic);
  const hookText = contentCards[0]?.extractText || topic.featuredQuote || '';
  const factTexts = contentCards.slice(1).map((c) => c.extractText);
  return buildTakeaways(hookText, factTexts);
}

/**
 * Derives estimated read seconds strictly from the actual content cards in
 * the topic's deck.
 */
export function getDeckReadSeconds(topic: Pick<TopicDirectoryItem, 'cards' | 'featuredQuote'>): number {
  const contentCards = getDeckContentCards(topic);
  const hookText = contentCards[0]?.extractText || topic.featuredQuote || '';
  const factTexts = contentCards.slice(1).map((c) => c.extractText);
  return estimateReadSeconds(hookText, factTexts);
}

/**
 * Builds the full deck for a topic: the base cards (capped at MAX_FACT_CARDS)
 * + any Keep-reading chapter extensions + the summary card, in display order.
 *
 * User-reported media (docs/media-reporting.md §5.1): any card whose
 * canonical media id is in this device's suppression list is stripped to
 * text-dominant here — the single choke point every topic origin renders
 * through (pool feed, discovery, random, deep-link, warm-start) — so a
 * reported asset never re-appears on any topic, on refresh or in
 * already-prefetched decks. Card COUNTS are unchanged (media is stripped,
 * cards are kept), so the 5-fact floor, deck totals, and reserved-slot
 * logic are all unaffected.
 */
/**
 * Deck cache keyed by the topic object identity (WeakMap → entries die with
 * the topic, so this can never outlive the feed and holds no strong refs).
 *
 * Rows and slides are windowed (FeedContainer / TopicRow mount only the active
 * neighbourhood), so a row that scrolls out of view unmounts and remounts on
 * the way back. Without a cache every remount re-ran modularization and
 * re-allocated the whole deck — pure GC churn for a result that is identical
 * while the topic object and the suppression list are unchanged. App updates
 * topics immutably, so a new identity means a genuinely new deck.
 */
const deckCache = new WeakMap<object, { version: number; deck: FeedCard[] }>();

export function buildTopicDeck(topic: TopicDirectoryItem): FeedCard[] {
  const version = getSuppressionVersion();
  const cached = deckCache.get(topic);
  if (cached && cached.version === version) return cached.deck;

  const factCards = getDeckContentCards(topic).map((c) => stripSuppressedMedia(c));
  const deck = [...factCards, buildSummaryCard(topic, factCards[factCards.length - 1])];
  deckCache.set(topic, { version, deck });
  return deck;
}

