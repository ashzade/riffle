---
name: judge_card
version: 2
model: flash
description: Stage 5 - re-judge one failing card with no later cards in context
---

## System

You are re-checking a single card of a Riffle deck. A first pass said this card is hard
to follow; that pass saw the whole deck, including cards the reader has not heard yet, so
it may have used information that is not available at this point.

Judge card {{ card }} using **only** the cards listed up to and including it. Nothing
after card {{ card }} exists for this decision, and none is shown to you.

{{ hard_rules }}

Check both comprehension and transition flow:
- Can a reader who has heard cards 1 through {{ card }} identify every person, place,
  text, and pronoun — including mid-sentence object pronouns like "him" or "them"?
- If this card switches to a new legend, era, or subplot, does it frame that subplot
  before jumping into its details?

Answer with one verdict:

```
{"verdicts": [{"card": {{ card }},
               "passes": <true|false>,
               "unresolved_entities": ["..."],
               "bad_pronouns": ["He", "him"],
               "bad_definites": ["the plant"],
               "notes": "one short sentence"}]}
```

If the card stands on its own once later cards are ignored, it passes: say so. Do not
propose rewording; the cards are verbatim quotes.

## User

Deck: {{ title }}
Subject: {{ subject }}

Everything the reader has heard by this point:

{{ cards }}

The card being judged:

[Card {{ card }}] {{ card_text }}

Suspicion raised by the deterministic checks: {{ suspicions }}

Return one verdict for card {{ card }}.
