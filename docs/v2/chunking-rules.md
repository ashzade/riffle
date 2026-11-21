# CARD CHUNKING RULES (replace current chunking logic)

*Goal*: every card is a complete, self-contained passage, and each card follows
from the one before it. The reader sees only the cards, never the source article.

## A. Where cards may start and end
1. Cards contain only whole sentences. Never cut a sentence, and never truncate
   to hit a length limit. If a sentence is too long, skip it. Target 20-60
   words per card.
2. Use a real sentence segmenter, not a split on ". ". It must handle
   abbreviations (st., kg., Mr., Dr., St., No., c., ca., vs.), initials,
   decimals, ellipses, and periods inside parentheses or quotes.
3. Anything inside (...), [...], or "..." belongs to its sentence. Never place a
   boundary inside them. If a parenthetical is a unit conversion,
   pronunciation, alternate spelling, or foreign-language gloss, remove it
   entirely rather than keep it or split it.
4. Clean text before chunking: remove stray leading/trailing quote marks,
   orphan ) ] , characters, citation markers, empty parentheses, double spaces,
   and spacing left by removed links (e.g. "Ken 's" -> "Ken's").

## B. Making cards flow
5. The first card of every deck introduces the subject in plain terms (what or
   who it is, when, where), using the article's opening sentence or its
   equivalent, so later cards have something to refer back to.
6. Build each card from 1-3 consecutive sentences in source order rather than
   picking isolated high-scoring sentences. Never reference material that was
   skipped.
7. Reader test for every card: someone who has seen only the previous cards must
   be able to identify every person, place, group, and thing mentioned.
   - No pronouns (he, she, they, it, his, her, their, this, that) unless the
     referent is named in the same card or the immediately preceding card.
   - No definite references ("the Claimant", "the perpetrator", "the elderly
     Bogle") before the thing has been introduced earlier in the deck.
   - No opening connective (However, Therefore, As a result, Also, Meanwhile,
     Instead, Then) unless the sentence it responds to is on the previous card.
   - Every sentence has its own subject. No fragments like "Was angry that...".
8. If a card fails, repair in this order: (a) include the preceding sentence
   that supplies the context; (b) replace the pronoun or reference with the
   name or description already used elsewhere in the article (never add new
   facts); (c) reorder cards; (d) drop the card. If a topic has fewer than
   5 passing cards after repair, do not publish it.
9. The deck is built from the article's prose, not from the fact candidates.
   The extractor offers overlapping variants of a paragraph (each sentence on
   its own, plus each adjacent pair) for candidate selection; those variants
   must never be concatenated into the deck text, or every paired sentence is
   repeated on a card. Rebuild the source prose with `reassembleProse()`
   (`src/utils/cardFlow.ts`), which walks the candidates in `sourceOrder` and
   contributes each sentence once. Topics harvested before this rule are
   repaired in place by `npm run deck:repair`.

## C. Automatic checks before a card is accepted (reject on failure)
- Starts with a capital letter or digit. Ends with . ! ? or a closing quote.
- Parentheses, brackets, and quotes are balanced.
- No leading punctuation, no " 's", no double spaces, no empty brackets.
- Parses as a sentence with a subject and a main verb.
- Passes the reader test (an LLM check, shown the deck's cards in order).

## D. Acceptance tests
- Use these as regression cases: the Wearside Jack fragment, the Tichborne
  "(13.5 st. 86 kg)" split, the Sheng Long cards beginning with a stray quote
  and with ")", and the Firmament card opening with the orphan scripture
  citation tail "42.5; Ps.136.6)" (a split inside "(Isa. 42.5; Ps.136.6)").
- Run the new chunker on 200 random topics, report the failure rate before and
  after, and show me 20 decks end to end.