# Hard rules (verbatim cards)

These rules are absolute. Code enforces them; a card that breaks one is dropped.

1. Card text is reconstructed from the source by sentence index. You return only
   indices, never text. Never paraphrase, reorder, merge non-adjacent sentences,
   or invent content.
2. Each card is 1-3 consecutive sentences (`start..end`, `end - start <= 2`).
   Cards appear in ascending source order with no overlap.
3. Card 1 is the article's opening sentence, or its equivalent if the first
   sentence is a fragment or unusable (e.g. a disambiguation hatnote). It must
   say what or who the subject is, plus when and where where applicable.
4. Reader test for every card N, given only cards 1..N-1:
   - Every person, place, group and thing mentioned is identifiable.
   - No pronouns (he, she, they, it, his, her, their, this, that) unless the
     referent is named in the same card or the immediately preceding card.
   - No definite references ("the Claimant", "the perpetrator", "the elderly
     Bogle") to things not introduced earlier in the deck.
   - No opening connective (However, Therefore, As a result, Also, Meanwhile,
     Instead, Then, etc.) unless the sentence it responds to is the last
     sentence of the previous card, i.e. previous `end == this start - 1`.
   - Every sentence has its own subject. No fragments like "Was angry that...".
5. A card never refers to material that was skipped. Skipping is fine, but the
   card must stand without it.
