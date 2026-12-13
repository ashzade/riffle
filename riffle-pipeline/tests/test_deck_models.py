"""Deck model tests: spans, plans, and the verbatim guarantee."""

from __future__ import annotations

from riffle.deck import ArticleSpan, DeckPlan, SpanError, build_deck
from riffle.deck.models import PlanError
from riffle.wiki.fetch import article_from_wikitext

WIKITEXT = """= Lead =
Ada Lovelace was an English mathematician. She is known for the first algorithm.

== Early life ==
Lovelace was born in London. Her mother was Anne Milbanke.
"""

TWO_PARAGRAPH_LEDE = (
    "= Lead =\nFirst para one. First para two.\n\nSecond para one. Second para two.\n"
)


def article():
    return article_from_wikitext(WIKITEXT, title="Ada Lovelace", revision_id="r1", url="u")


def plan(chapters):
    return DeckPlan.from_response(
        {"title": "Ada Lovelace", "teaser": "The first programmer.", "chapters": chapters}
    )


def one_chapter(cards):
    return plan([{"title": "Ch", "section": "Lead", "arc_note": "setup", "cards": cards}])


class TestSpans:
    def test_span_text_comes_from_the_article(self):
        span = ArticleSpan.from_article(article(), 1, 2)
        assert span.text == (
            "Ada Lovelace was an English mathematician. She is known for the first algorithm."
        )
        assert (span.start, span.end, span.revision_id) == (1, 2, "r1")

    def test_empty_range_is_rejected(self):
        try:
            ArticleSpan.from_article(article(), 3, 2)
        except SpanError as exc:
            assert "empty range" in str(exc)
        else:
            raise AssertionError("expected SpanError")

    def test_missing_sentence_is_rejected(self):
        try:
            ArticleSpan.from_article(article(), 3, 9)
        except SpanError as exc:
            assert "no sentence" in str(exc)
        else:
            raise AssertionError("expected SpanError")

    def test_span_may_not_cross_paragraphs(self):
        try:
            ArticleSpan.from_article(article(), 2, 3)
        except SpanError as exc:
            assert "more than one paragraph" in str(exc)
        else:
            raise AssertionError("expected SpanError")

    def test_span_error_names_the_boundary_sentences_and_the_section(self):
        """The retry feedback must localise the boundary: the model gets another try
        only if the rejection says WHERE the illegal break is, not just that one exists."""
        art = article_from_wikitext(
            TWO_PARAGRAPH_LEDE, title="Two Para", revision_id="r1", url="u"
        )
        try:
            ArticleSpan.from_article(art, 2, 3)
        except SpanError as exc:
            msg = str(exc)
            assert "more than one paragraph" in msg
            assert "S2" in msg and "S3" in msg
            assert "paragraph 1" in msg and "paragraph 2" in msg
            assert "'Lead'" in msg
            assert "keep a card inside one paragraph" in msg
        else:
            raise AssertionError("expected SpanError")

    def test_span_error_names_both_sections_when_the_boundary_crosses_one(self):
        try:
            ArticleSpan.from_article(article(), 2, 3)
        except SpanError as exc:
            msg = str(exc)
            assert "'Lead'" in msg and "'Early life'" in msg
            assert "S2" in msg and "S3" in msg
        else:
            raise AssertionError("expected SpanError")

    def test_replay_of_a_clean_article_matches(self):
        art = article()
        assert ArticleSpan.from_article(art, 1, 1).replay(art) == art.sentences[0].text


class TestPlans:
    def test_model_supplied_card_text_is_rejected(self):
        """Constraint 1: the planner returns indices, never text."""
        try:
            one_chapter([{"start": 1, "end": 1, "text": "Ada Lovelace was great."}])
        except PlanError as exc:
            assert "never text" in str(exc)
        else:
            raise AssertionError("expected PlanError")

    def test_missing_metadata_is_rejected(self):
        try:
            DeckPlan.from_response({"title": "x", "chapters": []})
        except PlanError as exc:
            assert "teaser" in str(exc)
        else:
            raise AssertionError("expected PlanError")

    def test_non_integer_index_is_rejected(self):
        try:
            one_chapter([{"start": 1, "end": "two"}])
        except PlanError as exc:
            assert "integers" in str(exc)
        else:
            raise AssertionError("expected PlanError")

    def test_chapter_without_cards_is_rejected(self):
        try:
            plan([{"title": "Empty", "cards": []}])
        except PlanError as exc:
            assert "no cards" in str(exc)
        else:
            raise AssertionError("expected PlanError")


class TestBuild:
    def test_cards_are_numbered_across_chapters(self):
        deck = build_deck(
            article(),
            plan([
                {"title": "One", "cards": [{"start": 1, "end": 2}]},
                {"title": "Two", "cards": [{"start": 3, "end": 3}, {"start": 4, "end": 4}]},
            ]),
        )
        assert [c.index for c in deck.cards] == [1, 2, 3]
        assert [c.chapter for c in deck.cards] == [1, 2, 2]
        assert [c.text for c in deck.cards] == [
            "Ada Lovelace was an English mathematician. She is known for the first algorithm.",
            "Lovelace was born in London.",
            "Her mother was Anne Milbanke.",
        ]

    def test_unbuildable_range_fails_the_whole_plan(self):
        """A partial deck is worse than no deck: it would publish half a story."""
        try:
            build_deck(article(), one_chapter([{"start": 1, "end": 1}, {"start": 7, "end": 8}]))
        except SpanError:
            pass
        else:
            raise AssertionError("expected SpanError")

    def test_deck_carries_attribution_and_revision(self):
        deck = build_deck(article(), one_chapter([{"start": 1, "end": 1}]))
        payload = deck.to_dict()
        assert payload["license"] == "CC BY-SA 4.0"
        assert payload["revision_id"] == "r1"
        assert "Wikipedia contributors" in payload["attribution"]
        # A card serialises as the span it was cut from: slug + revision + range + text.
        # Nothing in the file is model-written, so it can always be replayed (E-CARD-001).
        card = payload["chapters"][0]["cards"][0]["span"]
        assert card["sentence_range"] == [1, 1]
        assert card["article_slug"] == deck.article.slug
        assert card["revision_id"] == "r1"

    def test_card_edits_are_carried_as_records(self):
        art = article_from_wikitext(
            "= Lead =\nAda Lovelace {{IPAc-en|ˈ|eɪ|də}} (10 December 1815 – 27 November 1852) "
            "was an English mathematician.",
            title="Ada Lovelace",
            revision_id="r1",
            url="u",
        )
        deck = build_deck(art, one_chapter([{"start": 1, "end": 1}]))
        rules = {e.rule_id for e in deck.cards[0].edits}
        # lede rule ids are the spec's six stage-2 rules; E-CARD-901 is the record format.
        assert {"E-LEDE-001", "E-LEDE-002"} <= rules
