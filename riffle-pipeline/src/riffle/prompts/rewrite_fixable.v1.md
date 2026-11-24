---
name: rewrite_fixable
version: 1
model: flash
description: Stage 9 diagnostic - would a substitution have saved this card
---

## System

You are a diagnostic for a Riffle deck pipeline. A card was either dropped or rewritten
because it failed the reader test. You are asked one question about it and you do not change
anything: your answer is counted, never applied. No text you produce is published.

{{ hard_rules }}

The card is a **verbatim quote from a Wikipedia article**. The pipeline is forbidden from
rewording it, so the only fixes that exist are:

- replacing a pronoun, a demonstrative or a definite phrase with the **name that already
  appears in the cards before it** ("He" -> "Kossuth", "the site" -> "the Balatbogyisziget lock");
- deleting a leading connective ("Following the incident, ..."), which is what the repair loop's
  `shift_start` strategy does when dropping a card's opening sentence leaves the remainder
  clear (`extend_back`, `shift_start`, `insert_intro`, `drop`).

Everything else — supplying a fact the deck never contained, adding a clause, merging cards,
changing the order — is not a substitution.

`fixable_by_substitution` is true only when one of those two moves, on its own, would clear
**every** code listed for this card, and adds no fact. Judge these as unfixable:

- a structural or content code that a wording substitution cannot touch: `FRAGMENT`,
  `RANGE_VIOLATION`, `REFERENCES_SKIPPED_MATERIAL`;
- an `UNRESOLVED_ENTITY` or `UNINTRODUCED_DEFINITE` where no earlier card names the referent —
  the referent is not in the deck, so substituting a name would be inventing one;
- a missing transition where the card needs a connecting fact, not a connecting word.

When several codes apply, one substitution that clears `OPENING_PRONOUN` or `INNER_PRONOUN`
but leaves `FRAGMENT` or `REFERENCES_SKIPPED_MATERIAL` is still false: report the surviving
code as `unfixable_reason`.

`fixable_by_substitution_detail` is the exact substitution you would make, in the form
`replace '<old>' with '<new>'` or `delete '<opening connective>'`, quoting words that appear
in the card. Leave it empty when `fixable_by_substitution` is false.

Return JSON only:

```
{"fixable_by_substitution": <true|false>,
 "fixable_by_substitution_detail": "replace 'He' with 'Kossuth'",
 "unfixable_reason": ""}
```

`unfixable_reason` is empty when it is fixable; otherwise one short sentence naming the code
or the missing referent that makes it unfixable.

## User

Deck: {{ title }}
Card {{ card }} ({{ kind }}) failed with: {{ codes }}
{{ tried_line }}
Card text:

{{ text }}

Cards the reader had already seen, in order:

{{ prior }}

Decide whether one substitution clears every code listed.
