"""Every rule code the pipeline can emit, in one place.

Rule ids are the interface between stages: stage 2 logs them, the judge quotes them, the
CLI prints them and the tests assert on them. A code that appears nowhere in this table is
a bug — `test_no_unregistered_rule_code_is_emitted` enforces that.

Prefix meanings:
  E-*  a hard failure; the pipeline stops rather than publishing the artefact
  W-*  a flag; recorded, shown to the judge, does not block on its own
  *-9xx internal defects (stage 2 bookkeeping, unreproducible text) — never prompt text
"""

from __future__ import annotations

from dataclasses import dataclass

#: Severity vocabulary used everywhere findings are recorded.
ERROR, FLAG, INFO = "error", "flag", "info"


@dataclass(frozen=True)
class Rule:
    id: str
    stage: str
    severity: str
    text: str


def _rule(stage: str, severity: str, entries: dict[str, str]) -> list[Rule]:
    return [Rule(code, stage, severity, text) for code, text in entries.items()]


RULES: tuple[Rule, ...] = (
    *_rule("wiki_fetch", ERROR, {
        "E-FETCH-001": "page not found or redirected to a different title",
        "E-FETCH-002": "revision id does not match the fetched page",
        "E-FETCH-003": "article language is not English",
        "E-FETCH-004": "stub: below the minimum word count",
        "E-FETCH-005": "disambiguation page",
        "E-FETCH-006": "list article",
        "E-FETCH-007": "redlink (no page)",
        "E-FETCH-008": "fetched page is redirect-only",
        "E-FETCH-009": "non-article namespace",
        "E-FETCH-010": "too many images for the planner to handle",
        "E-FETCH-999": "API failed after all retries",
    }),
    *_rule("text_cleaning", ERROR, {
        "E-CLEAN-001": "sentence-boundary markers are unbalanced",
        "E-CLEAN-002": "protected span (IPA, math, code) would be cut",
        "E-CLEAN-003": "edit record is incomplete (no rule id, offsets or reason)",
        "E-CLEAN-004": "a protected span still survives in the cleaned text",
        "E-CLEAN-005": "cleaned text does not rebuild from its edit records",
        "E-CLEAN-999": "template recursion depth exceeded",
    }),
    *_rule("text_cleaning", FLAG, {
        "W-CLEAN-001": "nested markup was flattened",
        "W-CLEAN-002": "sentence shorter than two words",
        "W-CLEAN-003": "sentence longer than the length limit",
        "W-CLEAN-004": "citation markers were stripped",
        "W-CLEAN-005": "disambiguating parentheses removed",
        "W-CLEAN-006": "pronunciation guide removed",
        "W-CLEAN-007": "dates or links collapsed",
        "W-CLEAN-008": "sentence splits at a non-boundary period",
        "W-CLEAN-999": "unknown template encountered",
    }),
    *_rule("lede_extraction", ERROR, {
        "E-LEDE-001": "birth and death dates clutter in the lede",
        "E-LEDE-002": "pronunciation guide in the article",
        "E-LEDE-003": "disambiguation text in the lede",
        "E-LEDE-004": "opening pronoun substitution (deprecated; handled by validate/repair)",
        "E-LEDE-005": "disambiguation alias gloss in the lede",
        "E-LEDE-006": "lede cleanup reverted to preserve the article entity",
        "E-LEDE-007": "bold markup remains in the lede",
        "E-LEDE-008": "sentence-initial capitalisation changed",
        "E-LEDE-009": "article title is quoted instead of named",
        "E-LEDE-010": "non-English characters remain in the lede",
        "E-LEDE-011": "the first sentence is a fragment",
        "E-LEDE-012": "the first sentence contains no verb",
        "E-LEDE-013": "the lede contains a colon (definition-style phrasing)",
        "E-LEDE-999": "the lede was changed in a way that was not logged",
    }),
    *_rule("lede_extraction", FLAG, {
        "W-LEDE-001": "the article opens with a proper name rather than a description",
        "W-LEDE-002": "the first sentence is longer than the length target",
    }),
    *_rule("card_planning", ERROR, {
        "E-CARD-001": "card text does not match the article for its sentence range",
        "E-CARD-002": "card range is outside the article",
        "E-CARD-003": "card range exceeds the sentence or word limit",
        "E-CARD-004": "cards are out of order, overlapping or duplicated",
        "E-CARD-005": "card opens with a connective while the previous card is not adjacent",
        "E-CARD-006": "fewer cards than the minimum",
        "E-CARD-007": "chapter count outside the allowed range",
        "E-CARD-008": "card 1 does not start the article",
        "E-CARD-009": "card 1 does not introduce the subject",
        "E-CARD-010": "the deck is not grounded in the fetched article",
        "E-CARD-011": "card text is a fragment (no subject or no finite verb)",
        "E-CARD-012": "wiki markup survives in the card text",
        "E-CARD-013": "two cards cover the same sentence range",
        "E-CARD-999": "the planner's JSON failed schema validation",
    }),
    *_rule("card_planning", FLAG, {
        "W-CARD-020": "the opening sentence does not set up the card",
        "W-CARD-021": "the card leans on pronouns (possible pronoun storm)",
        "W-CARD-022": "a definite noun phrase has no antecedent in the deck",
        "W-CARD-023": "card is longer than the spoken budget",
        "W-CARD-024": "deck is longer than the target maximum",
        "W-CARD-025": "a paragraph was cut in a way that needs review",
        "W-CARD-026": "deck has fewer cards than the target minimum",
    }),
    *_rule("card_planning", ERROR, {
        # Internal defects: stage 2 bookkeeping, not prompt content.
        "E-CARD-901": "edit records do not reproduce the cleaned text",
        "E-CARD-902": "an edit record's offsets do not match the source text",
        "E-CARD-903": "article text does not rebuild from its sentence spans",
        "E-CARD-904": "deck.json cannot be reloaded and revalidated",
        "E-CARD-905": "the revision id in the deck differs from the fetched article",
        "E-CARD-998": "the repair loop ran out of iterations",
    }),
    *_rule("judge", ERROR, {
        "E-JUDGE-001": "the judge response failed schema validation",
        "E-JUDGE-999": "the judge call failed after all retries",
    }),
    *_rule("judge", FLAG, {
        "W-JUDGE-001": "the opening does not hook",
        "W-JUDGE-002": "a card is too long for one breath",
        "W-JUDGE-003": "a card repeats a fact from an earlier card",
        "W-JUDGE-004": "the arc does not build",
        "W-JUDGE-005": "a card cannot stand on its own",
        "W-JUDGE-006": "the chapter break does not land",
    }),
    *_rule("render", ERROR, {
        "E-RENDER-001": "deck.json is invalid",
        "E-RENDER-002": "a card's sentence range does not resolve",
        "E-RENDER-003": "chapter ordering is inconsistent",
        "E-RENDER-004": "image references are broken",
        "E-RENDER-005": "the attribution block is missing",
        "E-RENDER-006": "an image URL is not reachable",
        "E-RENDER-999": "rendering failed",
    }),
)

BY_ID: dict[str, Rule] = {rule.id: rule for rule in RULES}


def describe(code: str) -> str:
    rule = BY_ID.get(code)
    return rule.text if rule else f"<unregistered rule id {code}>"


def codes(stage: str | None = None, severity: str | None = None) -> list[str]:
    return [
        r.id
        for r in RULES
        if (stage is None or r.stage == stage) and (severity is None or r.severity == severity)
    ]
