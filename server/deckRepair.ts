/**
 * deckRepair.ts — one-off repair for stored decks that show the same sentence
 * twice on a card (the overlapping-candidate bug fixed by
 * `reassembleProse()` in src/utils/cardFlow.ts).
 *
 * The pre-fix deck input concatenated EVERY extraction candidate — each
 * sentence on its own plus each adjacent pair — so a card could read:
 *   "The IRA has never admitted any role in the theft. The Aga Khan … 1980.
 *    The Aga Khan … 1980."
 *
 * This pass de-duplicates repeated sentences in already-persisted card content
 * (deck cards, fact slides, takeaways) without re-harvesting the article. It is
 * pure — `scripts/repairDeckRepeats.ts` does the file/database side.
 */
import type { RiffleCard } from './types.js';
import { segmentSentences, validateCard } from '../src/utils/cardChunking.js';

export interface RepairSummary {
  topicsTouched: number;
  cardsRepaired: number;
  cardsDropped: number;
  factsRepaired: number;
  takeawaysRepaired: number;
  titles: string[];
}

/** Collapse repeated sentences in `text`, preserving first-appearance order. */
export function dedupeSentences(text: string, articleTitle?: string): string {
  if (!text) return '';
  const seen = new Set<string>();
  const out: string[] = [];
  for (const sentence of segmentSentences(text, articleTitle)) {
    const key = sentence.replace(/\s+/g, ' ').trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(sentence);
  }
  return out.join(' ');
}

/**
 * Repair one card. Returns the repaired card, whether anything changed, and
 * how many deck cards were rewritten / dropped (§C rejection after collapse).
 */
export function repairCardRepeats(card: RiffleCard): {
  card: RiffleCard;
  changed: boolean;
  deckRewritten: number;
  deckDropped: number;
} {
  const title = card.title;
  let changed = false;
  let deckRewritten = 0;
  let deckDropped = 0;

  // Deck (the flowing §B cards).
  let deck = card.deck;
  if (Array.isArray(deck) && deck.length > 0) {
    const rebuilt = [];
    for (const d of deck) {
      const original = d.text || '';
      const text = dedupeSentences(original, title);
      if (!text) {
        changed = true;
        deckDropped += 1;
        continue;
      }
      if (text !== original) {
        changed = true;
        const sentences = segmentSentences(text, title);
        if (validateCard({ text, sentences }).length > 0) {
          // A card that no longer passes §C is never served.
          deckDropped += 1;
          continue;
        }
        deckRewritten += 1;
        rebuilt.push({ ...d, text, sentences, passed: true, failReasons: [] });
        continue;
      }
      rebuilt.push(d);
    }
    deck = rebuilt;
  }

  // Fact slides (the archive deck is rebuilt from these).
  const facts = (card.facts || []).map((f) => {
    const text = dedupeSentences(f.text || '', title);
    if (text === (f.text || '')) return f;
    changed = true;
    return { ...f, text };
  });

  // Key takeaways.
  const takeaways = (card.takeaways || []).map((t) => {
    const text = dedupeSentences(t || '', title);
    if (text === (t || '')) return t;
    changed = true;
    return text;
  });

  // Never materialise empty arrays for content the card did not have.
  const repaired: RiffleCard = { ...card };
  if (Array.isArray(card.deck)) repaired.deck = deck;
  if (card.facts) repaired.facts = facts;
  if (card.takeaways) repaired.takeaways = takeaways;

  return { card: repaired, changed, deckRewritten, deckDropped };
}

/** Repair a batch of cards; returns the repaired list plus a change summary. */
export function repairRepeatedSentences(cards: RiffleCard[]): {
  cards: RiffleCard[];
  summary: RepairSummary;
} {
  const summary: RepairSummary = {
    topicsTouched: 0,
    cardsRepaired: 0,
    cardsDropped: 0,
    factsRepaired: 0,
    takeawaysRepaired: 0,
    titles: [],
  };

  const out: RiffleCard[] = [];
  for (const card of cards) {
    const repaired = repairCardRepeats(card);
    if (!repaired.changed) {
      out.push(card);
      continue;
    }
    const next = repaired.card;

    summary.topicsTouched += 1;
    summary.titles.push(next.title);
    summary.cardsRepaired += repaired.deckRewritten;
    summary.cardsDropped += repaired.deckDropped;
    summary.factsRepaired += (next.facts || []).filter(
      (f, i) => f.text !== (card.facts?.[i]?.text ?? '')
    ).length;
    summary.takeawaysRepaired += (next.takeaways || []).filter(
      (t, i) => t !== card.takeaways?.[i]
    ).length;

    out.push(next);
  }

  return { cards: out, summary };
}
