"""Unit tests for Narrative Continuity v2 (single pipeline)."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import pytest

from riffle.cli import load_config
from riffle.deck import DeckPlan, SpanError, build_deck
from riffle.deck.judge import JudgeResponse
from riffle.deck.labels import clean_label, resolve_chapter_label
from riffle.deck.output import build_document
from riffle.deck.validate import suspect_first_sentence_pronoun, validate_deck
from riffle.wiki.fetch import article_from_wikitext

FIXTURE_PATH = Path(__file__).parent / "fixtures" / "fountain_of_youth_v2.json"


def _fixture() -> dict:
    return json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))


def _cfg():
    return load_config(argparse.Namespace(config=None, override=[], offline=True))


def test_stage6_chapter_label_rules():
    # Rule 1: new cleaned Wikipedia section heading
    assert (
        resolve_chapter_label(
            section_title="Precursors",
            previous_section_title="(lead)",
            proposed_title="Something else",
            source_text="In the Epic of Gilgamesh...",
            article_title="Fountain of Youth",
        )
        == "Precursors"
    )
    # Rule 2: literal case-insensitive substring accepted when section did not change
    assert (
        resolve_chapter_label(
            section_title="Precursors",
            previous_section_title="Precursors",
            proposed_title="Epic of Gilgamesh",
            source_text="In the epic of Gilgamesh, Gilgamesh seeks immortality.",
            article_title="Fountain of Youth",
        )
        == "Epic of Gilgamesh"
    )
    # Rule 2b: composed label rejected if not literally in source or heading
    assert (
        resolve_chapter_label(
            section_title="Precursors",
            previous_section_title="Precursors",
            proposed_title="Alexander Romance & Qur'an",
            source_text="An account related to Alexander occurs in chapter 18 of the Qur'an.",
            article_title="Fountain of Youth",
        )
        is None
    )
    # Rule 4: generic headings and exact article title suppressed
    for bad in (
        "Detail 2",
        "Legacy",
        "In popular culture",
        "Overview",
        "Lead",
        "(lead)",
        "Fountain of Youth",
    ):
        assert clean_label(bad, "Fountain of Youth") is None


def test_fountain_of_youth_golden_fixture_v2():
    fx = _fixture()
    article = article_from_wikitext(
        fx["wikitext"],
        title=fx["title"],
        revision_id=fx["revision_id"],
        url=fx["source_url"],
    )

    # Bad plan reproduces the bare Utnapishtim mid-context jump
    bad_plan = DeckPlan.from_response(fx["bad_plan"])
    bad_deck = build_deck(article, bad_plan)
    assert bad_deck.cards[1].role == "payoff"
    assert suspect_first_sentence_pronoun(bad_deck.cards[1].text) == "him"

    bad_judge = JudgeResponse.model_validate(fx["bad_judge_response"])
    assert bad_judge.coherent_arc is False
    assert bad_judge.verdicts[1].reason_code == "unresolved_reference"
    assert "UNRESOLVED_ENTITY" in bad_judge.verdicts[1].failure_codes()

    # Repaired plan includes the full same-paragraph setup+turn+payoff verbatim
    good_plan = DeckPlan.from_response(fx["repaired_plan"])
    good_deck = build_deck(article, good_plan)
    assert good_deck.cards[1].role == "payoff"
    assert suspect_first_sentence_pronoun(good_deck.cards[1].text) is None
    assert good_deck.cards[1].text == article.text_for(3, 5)

    good_judge = JudgeResponse.model_validate(fx["repaired_judge_response"])
    assert good_judge.coherent_arc is True

    problems = validate_deck(good_deck, _cfg(), min_cards=3)
    assert not problems.errors, problems.items

    # Stage 8 output carries additive v2 fields + planner/judge snapshots
    judge_dict = {
        "passed": True,
        "coherent_arc": good_judge.coherent_arc,
        "arc_notes": good_judge.arc_notes,
        "verdicts": [v.to_dict() for v in good_judge.verdicts],
    }
    doc = build_document(good_deck, planner=fx["repaired_plan"], judge=judge_dict)
    assert doc["planner"] == fx["repaired_plan"]
    assert doc["judge"]["coherent_arc"] is True

    # Chapter 0 ("Fountain of Youth") suppressed (matches article title)
    ch0_card = doc["chapters"][0]["cards"][0]
    assert ch0_card["chapter_title"] is None
    assert ch0_card["is_chapter_start"] is False
    assert ch0_card["sentence_ids"] == ["s1", "s2"]
    assert ch0_card["role"] == "setup"

    # Chapter 1 ("Precursors" new heading) shown on first card
    ch1_card = doc["chapters"][1]["cards"][0]
    assert ch1_card["chapter_title"] == "Precursors"
    assert ch1_card["is_chapter_start"] is True
    assert ch1_card["source_start"] == 3 and ch1_card["source_end"] == 5
    assert ch1_card["passed"] is True

    # Chapter 2 ("Legacy") suppressed as generic heading
    ch2_card = doc["chapters"][2]["cards"][0]
    assert ch2_card["chapter_title"] is None
    assert ch2_card["is_chapter_start"] is False


def test_paragraph_wall_and_role_validation():
    fx = _fixture()
    article = article_from_wikitext(
        fx["wikitext"],
        title=fx["title"],
        revision_id=fx["revision_id"],
        url=fx["source_url"],
    )
    # Cross-paragraph span (S5 -> S6 crosses blank line inside Precursors) must raise
    cross_para = DeckPlan.from_response(
        {
            "title": "Fountain of Youth",
            "teaser": "t",
            "chapters": [{"title": "Precursors", "cards": [{"start": 5, "end": 6}]}],
        }
    )
    with pytest.raises(SpanError):
        build_deck(article, cross_para)

    # Invalid role rejected
    with pytest.raises(ValueError):
        DeckPlan.from_response(
            {
                "title": "Fountain of Youth",
                "teaser": "t",
                "chapters": [{"title": "Precursors", "cards": [{"start": 1, "end": 1, "role": "invalid"}]}],
            }
        )
