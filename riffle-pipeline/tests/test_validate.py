"""Stage 4 deterministic validators.

Each test builds an article from wikitext, plans a deck out of sentence indices, and
asserts the exact finding code fires — so a rule that stops working is a failing test,
not a deck that quietly publishes broken.
"""

from __future__ import annotations

import argparse
import json

import pytest

from riffle.cli import load_config
from riffle.deck import DeckPlan, SpanError, build_deck, load_deck
from riffle.deck.validate import (
    definite_references,
    fragment_reasons,
    opening_connective,
    pronoun_load,
    validate_deck,
)
from riffle.wiki.fetch import article_from_wikitext
from riffle.wiki.models import Article

ARTICLE = """= Lead =
Apollo 11 was a 1969 NASA spaceflight. It was the first crewed landing on the Moon.

== Mission ==
Armstrong stepped onto the surface. The crew returned to Earth on July 24.
Michael Collins remained in orbit alone.
However, the recovery ship waited eleven days in quarantine.
"""


def cfg():
    return load_config(argparse.Namespace(config=None, override=[], offline=True))


def corrupt(deck, card_position, **changes):
    """Replace a card's span, to test validators that assume a corrupted deck.

    Spans are frozen (nothing may edit card text in place), so tests rebuild one.
    """
    from dataclasses import replace

    deck.cards[card_position].span = replace(deck.cards[card_position].span, **changes)


def deck_for(ranges, *, wikitext=ARTICLE, title="Apollo 11"):
    article = article_from_wikitext(wikitext, title=title, revision_id="r1", url="u")
    plan = DeckPlan.from_response({
        "title": "Apollo 11",
        "teaser": "The first Moon landing.",
        "chapters": [{"title": "Ch", "section": "Lead", "arc_note": "setup",
                      "cards": [{"start": a, "end": b} for a, b in ranges]}],
    })
    return build_deck(article, plan)


def codes(problems):
    return {p.rule_id for p in problems.items}


def find(problems, rule_id):
    return [p for p in problems.items if p.rule_id == rule_id]


# --- range and order checks (constraints 1 and 2) --------------------------------


def test_valid_deck_passes():
    """The happy path: valid ranges, an introducing card 1, no rule-4 problems.

    Deck-shape errors are ignored here on purpose (this fixture is four cards); the
    shape checks have their own tests.
    """
    deck = deck_for([(1, 1), (2, 2), (3, 3), (4, 4)])
    problems = validate_deck(deck, cfg())
    hard = [p for p in problems.errors if p.rule_id not in _SHAPE_CODES]
    assert not hard, problems.items


# Deck-shape findings a 4-card fixture cannot satisfy; excluded from "clean" assertions.
_SHAPE_CODES = {"E-CARD-006", "E-CARD-007", "W-CARD-024"}


def test_inverted_range_is_rejected_at_build_time():
    article = article_from_wikitext(ARTICLE, title="Apollo 11", revision_id="r1", url="u")
    plan = DeckPlan.from_response({
        "title": "t", "teaser": "x",
        "chapters": [{"cards": [{"start": 3, "end": 2}]}],
    })
    with pytest.raises(SpanError):
        build_deck(article, plan)


def test_four_sentence_card_is_an_error():
    deck = deck_for([(1, 1), (3, 4)])
    corrupt(deck, 1, start=3, end=6, text="a. b. c. d.")
    assert "E-CARD-003" in codes(validate_deck(deck, cfg()))


def test_card_text_that_is_not_the_article_is_an_error():
    deck = deck_for([(1, 1)])
    corrupt(deck, 0, text="Apollo 11 was a cool spaceflight, paraphrased.")
    assert "E-CARD-001" in codes(validate_deck(deck, cfg()))


def test_overlapping_cards_are_flagged():
    deck = deck_for([(1, 1), (3, 4)])
    corrupt(deck, 1, start=1, end=1)  # duplicate of card 1: overlapping and repeated
    assert "E-CARD-004" in codes(validate_deck(deck, cfg()))


def test_descending_order_is_flagged():
    deck = deck_for([(1, 1), (3, 3)])
    corrupt(deck, 0, start=3, end=3)
    corrupt(deck, 1, start=1, end=1)
    assert "E-CARD-004" in codes(validate_deck(deck, cfg()))


def test_duplicate_range_is_flagged():
    deck = deck_for([(1, 1), (3, 3)])
    corrupt(deck, 1, start=1, end=1)
    assert "E-CARD-013" in codes(validate_deck(deck, cfg()))


def test_markup_in_card_text_is_flagged():
    deck = deck_for([(1, 1)])
    corrupt(deck, 0, text="Apollo 11 [[NASA]] was a flight.")
    assert "E-CARD-012" in codes(validate_deck(deck, cfg()))


# --- constraint 3: card 1 --------------------------------------------------------


def test_card_one_must_open_the_article():
    deck = deck_for([(2, 2), (3, 3), (4, 4), (5, 5)])
    problem = find(validate_deck(deck, cfg()), "E-CARD-008")
    assert problem and "S2" in problem[0].message


def test_card_one_must_name_the_subject():
    deck = deck_for([(3, 3), (4, 4)])
    assert "E-CARD-009" in codes(validate_deck(deck, cfg()))


# --- rule 4: connectives, pronouns, fragments, definites -------------------------


def test_connective_without_adjacency_is_an_error():
    """S5 ("However, …") responds to S4; a card that skips S4 cannot open with it."""
    # card 5 opens with "However" (S6) but the card before it stops at S4: S5 is missing.
    deck = deck_for([(1, 1), (2, 2), (3, 3), (4, 4), (6, 6)])
    problem = find(validate_deck(deck, cfg()), "E-CARD-005")
    assert problem and "However" in problem[0].message


def test_connective_with_adjacency_is_allowed():
    deck = deck_for([(1, 1), (2, 2), (3, 3), (4, 4), (5, 5), (6, 6)])
    assert not find(validate_deck(deck, cfg()), "E-CARD-005")


def test_connective_after_a_leading_date_clause_is_still_caught():
    assert opening_connective("In 1969, however, the programme ended.") == "however"
    assert opening_connective("Apollo 11 launched in 1969.") is None


def test_pronoun_heavy_card_is_flagged_for_the_judge():
    article = article_from_wikitext(
        "= Lead =\nApollo 11 was a flight. They went there and they landed and they returned "
        "and they were glad.",
        title="Apollo 11", revision_id="r1", url="u",
    )
    plan = DeckPlan.from_response({"title": "t", "teaser": "x", "chapters": [
        {"cards": [{"start": 1, "end": 1}, {"start": 2, "end": 2}]}]})
    deck = build_deck(article, plan)
    problem = find(validate_deck(deck, cfg()), "W-CARD-021")
    assert problem and problem[0].card_index == 2
    assert problem[0].severity == "flag"


def test_pronoun_load_reports_the_opening_word():
    assert pronoun_load("She sang.")[0] == "She"
    assert pronoun_load("On 20 July, it landed.")[0] == "it"
    assert pronoun_load("Apollo landed.")[0] is None


def test_suspect_first_sentence_pronoun_is_narrow_flag():
    from riffle.deck.validate import suspect_first_sentence_pronoun

    jump = (
        "Utnapishtim can only tell him the secret of a plant called "
        "The-Old-Man-Will-Be-Made-Young that grows beneath the sea."
    )
    assert suspect_first_sentence_pronoun(jump) == "him"
    setup = (
        "In the Epic of Gilgamesh, Gilgamesh seeks immortality after the death of Enkidu. "
        + jump
    )
    assert suspect_first_sentence_pronoun(setup) is None
    # Narrow v2 guard deliberately ignores this/that/its/his/their.
    assert suspect_first_sentence_pronoun("This spring restored his youth and its legend spread.") is None
    assert suspect_first_sentence_pronoun("Their journey ended when that river dried up.") is None
    # Flags bare subject pronouns in the first sentence.
    assert suspect_first_sentence_pronoun("He searched for forty days.") == "He"
    assert suspect_first_sentence_pronoun("They crossed the desert.") == "They"


def test_suspect_mid_scene_jump_flags_pronoun_free_jump():
    from riffle.deck.validate import suspect_mid_scene_jump

    rewritten = (
        "Utnapishtim could only reveal the secret of a plant called "
        "The-Old-Man-Will-Be-Made-Young, which grows beneath the sea and supposedly restores youth."
    )
    assert suspect_mid_scene_jump(rewritten) == "Utnapishtim"
    assert suspect_mid_scene_jump(f"According to legend, {rewritten}") == "Utnapishtim"
    # Prior mention of the figure clears the flag.
    assert suspect_mid_scene_jump(rewritten, prior_words={"utnapishtim"}) is None
    # Framing sentence or named epic clause clears the flag.
    setup = (
        "In the Epic of Gilgamesh, Gilgamesh seeks immortality after the death of Enkidu. "
        + rewritten
    )
    assert suspect_mid_scene_jump(setup) is None
    assert suspect_mid_scene_jump(f"In the Epic of Gilgamesh, {rewritten}") is None
    # Unrelated prior name (e.g. Ponce de León) must NOT clear Utnapishtim.
    assert suspect_mid_scene_jump(rewritten, prior_words={"ponce", "león"}) == "Utnapishtim"


def test_fragment_without_subject_is_an_error():
    article = article_from_wikitext(
        "= Lead =\nApollo 11 was a flight. Was angry about the delay.",
        title="Apollo 11", revision_id="r1", url="u",
    )
    plan = DeckPlan.from_response({"title": "t", "teaser": "x", "chapters": [
        {"cards": [{"start": 1, "end": 1}, {"start": 2, "end": 2}]}]})
    assert "E-CARD-011" in codes(validate_deck(build_deck(article, plan), cfg()))


def test_participial_fragment_is_an_error():
    assert fragment_reasons("Located in the countryside, near the river.", cfg())
    assert fragment_reasons("Was angry that nobody called.", cfg())


def test_normal_sentences_are_not_fragments():
    for sentence in (
        "Apollo 11 was a 1969 NASA spaceflight.",
        "The crew, including three astronauts, returned safely on July 24.",
        "Armstrong and Aldrin landed the module while Collins remained in orbit.",
        "She wrote the book, and it sold well.",
        "Researchers discovered the fault after years of testing.",
        "The building opened in 1901 and closed in 1953.",
    ):
        assert not fragment_reasons(sentence, cfg()), sentence


def test_definite_reference_not_introduced_is_flagged():
    article = article_from_wikitext(
        "= Lead =\nApollo 11 was a flight. The Recovery Vessel waited at sea. The president spoke.",
        title="Apollo 11", revision_id="r1", url="u",
    )
    plan = DeckPlan.from_response({"title": "t", "teaser": "x", "chapters": [
        {"cards": [{"start": 1, "end": 1}, {"start": 2, "end": 2}, {"start": 3, "end": 3}]}]})
    problem = find(validate_deck(build_deck(article, plan), cfg()), "W-CARD-022")
    assert [p.card_index for p in problem] == [2, 3], problem


def test_definite_reference_introduced_earlier_is_not_flagged():
    """Named in the title, so "the Recovery Vessel" needs no second introduction."""
    article = article_from_wikitext(
        "= Lead =\nThe Recovery Vessel sailed at dawn. The Recovery Vessel returned on Tuesday.",
        title="The Recovery Vessel", revision_id="r1", url="u",
    )
    plan = DeckPlan.from_response({
        "title": "The Recovery Vessel", "teaser": "x",
        "chapters": [{"cards": [{"start": 1, "end": 1}, {"start": 2, "end": 2}]}],
    })
    assert not find(validate_deck(build_deck(article, plan), cfg()), "W-CARD-022")

def test_role_nouns_are_recognised_as_definites():
    refs = definite_references("The perpetrator fled. The elderly Bogle watched.")
    assert "the perpetrator" in refs and "the elderly" in refs


# --- deck shape ------------------------------------------------------------------


def test_deck_below_the_minimum_is_an_error():
    deck = deck_for([(1, 1)])
    assert "E-CARD-006" in codes(validate_deck(deck, cfg()))


def test_min_cards_override_distinguishes_soft_target_from_hard_floor():
    deck = deck_for([(1, 1), (2, 2)])
    flagged = validate_deck(deck, cfg(), min_cards=2)
    assert "W-CARD-026" in codes(flagged)
    assert "E-CARD-006" not in codes(flagged)
    assert not flagged.errors

    too_short = validate_deck(deck, cfg(), min_cards=3)
    assert "E-CARD-006" in codes(too_short)


def test_article_that_is_not_addressable_by_index_is_an_error():
    deck = deck_for([(1, 1)])
    deck.article.sentences[1].id = 99  # a numbering hole breaks every later card
    assert "E-CARD-903" in codes(validate_deck(deck, cfg()))


def test_too_few_chapters_is_an_error():
    assert "E-CARD-007" in codes(validate_deck(deck_for([(1, 1), (2, 2), (3, 3)]), cfg()))


def test_long_card_is_flagged_not_failed():
    # A card over the spoken budget is a flag for the judge, not a failure.
    long_sentence = " ".join(
        f"The team reviewed the evidence from the archive and reported finding number {n} "
        "to the board on the following morning in detail."
        for n in range(3)
    )
    article = article_from_wikitext(f"= Lead =\n{long_sentence}",
        title="Apollo 11", revision_id="r1", url="u",
    )
    # Three 21-word sentences = 63 words: past the 60-word soft budget, under the
    # 85-word hard limit and the 3-sentence limit. (The old nine 13-word sentences
    # with range 1..3 made a 39-word card, below the soft budget, so the flag
    # could never fire; range 1..5 fixed the words but tripped the sentence cap.)
    plan = DeckPlan.from_response({"title": "t", "teaser": "x", "chapters": [
        {"cards": [{"start": 1, "end": 3}]}]})
    problems = validate_deck(build_deck(article, plan), cfg())
    assert find(problems, "W-CARD-023") and not find(problems, "E-CARD-003")


# --- stage 2 bookkeeping ---------------------------------------------------------


def test_cleaned_lede_replays_from_its_edit_records():
    article = article_from_wikitext(
        "= Lead =\nIvan Petrov ({{IPA-ru|ɪˈvan}}; 7 March 1827 – 20 June 1894) was a poet.",
        title="Ivan Petrov", revision_id="r1", url="u",
    )
    plan = DeckPlan.from_response({"title": "t", "teaser": "x", "chapters": [
        {"cards": [{"start": 1, "end": 1}]}]})
    problems = validate_deck(build_deck(article, plan), cfg())
    assert not find(problems, "E-CARD-901"), problems.items
    assert {e["rule_id"] for e in article.sentences[0].edits} == {"E-LEDE-001", "E-LEDE-002"}


def test_a_removal_that_leaves_a_stray_space_still_replays():
    """Blanking a span is not the whole cleanup: "Lovelace (…); also" becomes
    "Lovelace , also" and then "Lovelace, also". The tidy-up is formatting rather than
    content, so it is not logged, and the replay has to apply it too — otherwise a
    correct log looks like its offsets drifted."""
    article = article_from_wikitext(
        "= Lead =\n'''Augusta Ada King, Countess of Lovelace''' ({{née|'''Byron'''}};"
        " 10 December 1815 – 27 November 1852), also known as '''Ada Lovelace''', "
        "was a mathematician.",
        title="Ada Lovelace", revision_id="r1", url="u",
    )
    sentence = article.sentences[0]
    assert sentence.edits, sentence.edits
    assert sentence.original, "the pre-edit text is what the log is measured against"
    assert "Lovelace, also" in sentence.text  # the tidy-up the log does not record
    plan = DeckPlan.from_response({"title": "t", "teaser": "x", "chapters": [
        {"cards": [{"start": 1, "end": 1}]}]})
    problems = validate_deck(build_deck(article, plan), cfg())
    assert not find(problems, "E-CARD-901"), problems.items


def test_multiple_logged_removals_replay_together():
    """Two removals both index the original sentence, so they are applied as coverage
    marks rather than one after another (an earlier removal shifts later offsets)."""
    article = article_from_wikitext(
        "= Lead =\nIvan Petrov ({{IPA-ru|ɪˈvan}}; 7 March 1827 – 20 June 1894) was a poet"
        " (a romantic of the second rank).",
        title="Ivan Petrov", revision_id="r1", url="u",
    )
    assert len(article.sentences[0].edits) >= 2, article.sentences[0].edits
    plan = DeckPlan.from_response({"title": "t", "teaser": "x", "chapters": [
        {"cards": [{"start": 1, "end": 1}]}]})
    problems = validate_deck(build_deck(article, plan), cfg())
    assert not find(problems, "E-CARD-901"), problems.items


def test_the_edit_log_survives_the_artifact_round_trip():
    """`original` must come back out of JSON: without it the only base available is the
    cleaned text, and every logged offset then looks like it drifted."""
    article = article_from_wikitext(
        "= Lead =\nIvan Petrov ({{IPA-ru|ɪˈvan}}; 7 March 1827 – 20 June 1894) was a poet.",
        title="Ivan Petrov", revision_id="r1", url="u",
    )
    restored = Article.from_dict(json.loads(json.dumps(article.to_dict())))
    assert restored.sentences[0].original == article.sentences[0].original
    assert restored.sentences[0].edits == article.sentences[0].edits


def test_tampered_edit_record_is_detected():
    article = article_from_wikitext(
        "= Lead =\nIvan Petrov ({{IPA-ru|ɪˈvan}}; 7 March 1827 – 20 June 1894) was a poet.",
        title="Ivan Petrov", revision_id="r1", url="u",
    )
    article.sentences[0].edits[0]["removed"] = "something else entirely"
    plan = DeckPlan.from_response({"title": "t", "teaser": "x", "chapters": [
        {"cards": [{"start": 1, "end": 1}]}]})
    assert "E-CARD-901" in codes(validate_deck(build_deck(article, plan), cfg()))


def test_incomplete_edit_record_is_detected():
    article = article_from_wikitext(
        "= Lead =\nApollo 11 was a flight.", title="Apollo 11", revision_id="r1", url="u"
    )
    article.sentences[0].edits = [{"rule_id": "E-LEDE-001", "removed": "x"}]
    plan = DeckPlan.from_response({"title": "t", "teaser": "x", "chapters": [
        {"cards": [{"start": 1, "end": 1}]}]})
    assert "E-CARD-901" in codes(validate_deck(build_deck(article, plan), cfg()))


def test_stage2_entity_warning_becomes_a_deck_error():
    article = article_from_wikitext(
        "= Lead =\nIt was a thing that happened in 1969 to the spacecraft.",
        title="Apollo 11", revision_id="r1", url="u",
    )
    plan = DeckPlan.from_response({"title": "t", "teaser": "x", "chapters": [
        {"cards": [{"start": 1, "end": 1}]}]})
    deck = build_deck(article, plan)
    deck.article.warnings.append("E-CARD-999: article entity not found in the first sentence")
    assert "E-CARD-999" in codes(validate_deck(deck, cfg()))


def test_problems_report_serialises_for_the_deck_file():
    deck = deck_for([(1, 1)])
    payload = validate_deck(deck, cfg()).to_dict()
    assert set(payload) == {"passed", "codes", "items"}
    assert payload["items"][0]["rule_id"]


# --- deck.json round trip (the stage 4 gate reads what stage 3 wrote) ----------


def write_deck(tmp_path, deck):
    from riffle.wiki.fetch import save_article

    article_path = save_article(deck.article, tmp_path / "article.json")
    deck_path = tmp_path / "deck.json"
    deck_path.write_text(json.dumps(deck.to_dict(), ensure_ascii=False), encoding="utf-8")
    return deck_path, article_path


def test_deck_survives_being_written_and_read_back(tmp_path):
    deck = deck_for([(1, 1), (2, 2), (3, 3), (4, 4)])
    deck_path, article_path = write_deck(tmp_path, deck)

    loaded = load_deck(deck_path, article_path)

    assert loaded.deck.card_count == deck.card_count
    assert [c.text for c in loaded.deck.cards] == [c.text for c in deck.cards]
    assert [c.span.sentence_ids for c in loaded.deck.cards] == [
        c.span.sentence_ids for c in deck.cards
    ]
    assert validate_deck(loaded.deck, cfg()).codes == validate_deck(deck, cfg()).codes


def test_a_reloaded_deck_is_revalidated_against_the_stored_article(tmp_path):
    """The gate catches a deck whose text no longer matches the article it quotes."""
    deck = deck_for([(1, 1), (2, 2)])
    deck_path, article_path = write_deck(tmp_path, deck)

    raw = json.loads(deck_path.read_text(encoding="utf-8"))
    raw["chapters"][0]["cards"][0]["span"]["text"] = "Apollo 11 was totally awesome."
    deck_path.write_text(json.dumps(raw), encoding="utf-8")

    loaded = load_deck(deck_path, article_path)
    assert "E-CARD-001" in codes(validate_deck(loaded.deck, cfg()))


def _publishable_deck():
    """12 cards over 12 sentences, so the deck-shape rules are satisfied too."""
    sentences = [f"Apollo 11 was mission number {n} of the programme." for n in range(12)]
    article = article_from_wikitext(
        "= Lead =\n" + " ".join(sentences), title="Apollo 11", revision_id="r1", url="u"
    )
    plan = DeckPlan.from_response({
        "title": "Apollo 11",
        "teaser": "Twelve missions.",
        "chapters": [
            {"title": f"Ch {c}", "cards": [{"start": i, "end": i} for i in range(c * 4 + 1, c * 4 + 5)]}
            for c in range(3)
        ],
    })
    return build_deck(article, plan)


def test_cli_validate_reports_a_clean_deck(tmp_path, capsys):
    from riffle.cli import main

    deck_path, _ = write_deck(tmp_path, _publishable_deck())

    code = main(["validate", str(deck_path)])

    out = capsys.readouterr().out
    assert code == 0, out
    assert "PASS" in out


def test_cli_validate_fails_loudly_on_a_broken_deck(tmp_path, capsys):
    from riffle.cli import main

    deck = _publishable_deck()
    corrupt(deck, 5, text="Made up card text.")
    deck_path, _ = write_deck(tmp_path, deck)

    code = main(["validate", str(deck_path), "--json"])

    assert code == 1
    report = json.loads(capsys.readouterr().out)
    assert report["passed"] is False
    assert "E-CARD-001" in report["codes"]
