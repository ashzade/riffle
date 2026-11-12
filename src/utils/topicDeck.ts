import { FeedCard, TopicDirectoryItem } from '../types';
import { modularizeTopicCards } from './sentenceChunk';

/**
 * Single source of truth for a topic's card deck (docs/smartscroll-ux-ui-fixes.md #1).
 *
 * Deck = modularized fact cards (capped) + the Key Takeaways summary card.
 * Every consumer of deck length — the footer counter, the segmented dots,
 * and the header progress bar — must derive its total from this function so
 * they can never disagree.
 */

/** Deck cap: hook + facts, before the summary card is appended. */
export const MAX_FACT_CARDS = 19;

/** Final deck size: capped facts + the summary card. */
export const DECK_CAP = MAX_FACT_CARDS + 1;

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
 * Builds the full deck for a topic: modularized fact cards (capped at
 * MAX_FACT_CARDS) + the summary card, in display order.
 */
export function buildTopicDeck(topic: TopicDirectoryItem): FeedCard[] {
  const factCards = modularizeTopicCards(topic.cards).slice(0, MAX_FACT_CARDS);
  return [...factCards, buildSummaryCard(topic, factCards[factCards.length - 1])];
}
