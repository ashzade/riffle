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
   - No pronouns (he, she, they, it, him, her, them, his, her, their, this, that)
     anywhere in the card — opening OR mid-sentence — unless the referent is
     named earlier in the same card or in the immediately preceding card. A new
     subject inside the same sentence does NOT resolve an object pronoun like
     "him" or "them".
   - No definite references ("the Claimant", "the perpetrator", "the plant",
     "the secret", "the elderly Bogle") to things not introduced earlier in the deck.
   - No unintroduced mid-scene reactions or restrictive clauses (e.g.
     "Utnapishtim could only reveal the secret of a plant...") even when there is
     no pronoun — the reader must know who that figure is and what prior question
     or quest is being answered.
   - No opening connective (However, Therefore, As a result, Also, Meanwhile,
     Instead, Then, etc.) unless the sentence it responds to is the last
     sentence of the previous card, i.e. previous `end == this start - 1`.
   - Every sentence has its own subject. No fragments like "Was angry that...".
   - When a card jumps into a new sub-story, legend, era, or chapter, it must
     include the source sentence that frames that sub-story before quoting its
     details or payoff.
5. A card never refers to material that was skipped. Skipping is fine, but the
   card must stand without it.
