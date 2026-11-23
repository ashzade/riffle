"""Stage 7: the deck-level quality pass.

Two properties these tests guard: the threshold is arithmetic in config rather than a
number a model chooses for itself, and nothing a placeholder computes can hold a deck back.
"""

from __future__ import annotations

import argparse
import json
import tempfile
from pathlib import Path

import pytest
import yaml
from pydantic import ValidationError

from riffle.cli import load_config, load_prompts, main
from riffle.deck import build_deck, validate_deck
from riffle.deck.judge import FAILURE_BY_RULE, render_cards
from riffle.deck.models import DeckPlan
from riffle.deck.quality import (
    DIMENSIONS,
    FLOW_CODES,
    QualityResponse,
    _refuse_partial_scores,
    apply_scores,
    offline_scores,
    quality_from_dict,
    render_history,
    score_deck,
    weighted,
    weights,
)
from riffle.genai import CallOutcome, SchemaViolation, Usage
from riffle.wiki.fetch import article_from_wikitext

ARTICLE = """= Lead =
Maria of Austria was the governor of the Spanish Netherlands. She married Philip II.

== Early life ==
She was born in Madrid in 1528. Her father was the Holy Roman Emperor.
The marriage was political and the dowry was enormous.

== Later years ==
She retired to a monastery. A court sermon remembered her the following month.
"""


def cfg(**overrides):
    values: dict = {}
    for key, value in json.loads(json.dumps(overrides)).items():
        node = values
        parts = key.split(".")
        for part in parts[:-1]:
            node = node.setdefault(part, {})
        node[parts[-1]] = value
    directory = Path(tempfile.mkdtemp())
    path = directory / "quality-config.yaml"
    path.write_text(yaml.safe_dump(values), encoding="utf-8")
    return load_config(argparse.Namespace(config=None, override=[str(path)], offline=True))


def deck_for(ranges, *, config=None):
    article = article_from_wikitext(ARTICLE, title="Maria of Austria", revision_id="r1", url="u")
    plan = DeckPlan.from_response(
        {
            "title": "Maria of Austria",
            "teaser": "The governor who resigned.",
            "chapters": [
                {"title": "Ch", "section": "Lead", "arc_note": "setup",
                 "cards": [{"start": start, "end": end} for start, end in ranges]}
            ],
        }
    )
    deck = build_deck(article, plan)
    deck.problems = validate_deck(deck, config or cfg())
    return deck


class StubPrompts:
    def __init__(self, book):
        self.book = book

    def get(self, name, version=None):
        return self.book.get(name, version)


class StubClient:
    """Stands in for GeminiClient: hands back a canned response, records the call."""

    def __init__(self, book, response):
        self.prompts = StubPrompts(book)
        self.response = response
        self.calls: list[dict] = []

    def call(self, **kwargs):
        self.calls.append(kwargs)
        check = kwargs.get("check")
        if check is not None:
            check(self.response)
        return CallOutcome(
            model="stub-pro",
            prompt=kwargs["prompt"],
            prompt_version=1,
            value=self.response,
            usage=Usage(input_tokens=100, output_tokens=20),
            cost_usd=0.004,
            latency_ms=1.0,
            attempts=1,
            cache_hit=False,
        )


def response(arc=8.0, flow=6.0, hook=4.0, redundancy=10.0, notes=None):
    return QualityResponse(arc=arc, flow=flow, hook=hook, redundancy=redundancy, notes=notes or [])


# --- the prompt ------------------------------------------------------------------


class TestPrompt:
    def test_the_quality_prompt_is_a_pro_call(self):
        prompt = load_prompts(cfg()).get("quality")
        assert prompt.model_role == "pro"
        assert prompt.version == 1

    def test_the_prompt_takes_exactly_the_variables_the_module_passes(self):
        """`Prompt.render` rejects both a missing and an unused variable, so this fails if
        the prompt grows a placeholder the caller does not fill."""
        prompt = load_prompts(cfg()).get("quality")
        system, user = prompt.render(
            title="t", subject="s", card_count=3, chapter_count=1, history="h", cards="c"
        )
        assert "{{" not in system + user

    def test_the_reviewer_sees_the_deck_and_nothing_else(self):
        """Stage 7 judges the deck on its own terms. The source article is not an input:
        a reviewer that could read it would fill the gaps a reader falls into, which is
        exactly what the reader test upstream exists to catch."""
        prompt = load_prompts(cfg()).get("quality")
        assert sorted(prompt.placeholders()) == [
            "card_count", "cards", "chapter_count", "history", "subject", "title",
        ]


# --- weighting -------------------------------------------------------------------


class TestWeighting:
    def test_the_overall_number_is_code_not_the_model(self):
        table = {"arc": 8.0, "flow": 6.0, "hook": 4.0, "redundancy": 10.0}
        assert weighted(table, cfg()) == pytest.approx(8 * 0.35 + 6 * 0.30 + 4 * 0.20 + 10 * 0.15)

    def test_the_weights_come_from_config(self):
        table = {"arc": 9.0, "flow": 1.0, "hook": 1.0, "redundancy": 1.0}
        alone = cfg(**{"quality.weight_arc": 1.0, "quality.weight_flow": 0.0,
                       "quality.weight_hook": 0.0, "quality.weight_redundancy": 0.0})
        assert weighted(table, alone) == 9.0
        # and a weight that does not sum to 1 is renormalised, not silently deflated
        assert weights(cfg(**{"quality.weight_arc": 2.0}))["arc"] == 2.0

    def test_a_perfect_deck_scores_ten(self):
        table = {dimension: 10.0 for dimension in DIMENSIONS}
        assert weighted(table, cfg()) == 10.0

    def test_the_model_cannot_give_itself_an_overall_score(self):
        """`extra="forbid"` is the whole guarantee: a reviewer that tries to return the
        verdict key would be rejected, so the threshold stays arithmetic."""
        with pytest.raises(ValidationError):
            QualityResponse(arc=9, flow=9, hook=9, redundancy=9, overall=10, notes=[])

    def test_a_dimension_is_never_defaulted(self):
        with pytest.raises(ValidationError):
            QualityResponse(arc=9, flow=9, hook=9, notes=[])

        class Missing:
            arc = None
            flow = 9.0
            hook = 9.0
            redundancy = 9.0
            notes: list[str] = []

        with pytest.raises(SchemaViolation):
            _refuse_partial_scores(Missing())  # type: ignore[arg-type]


class TestScoring:
    def test_scores_are_sent_back_with_the_model_that_gave_them(self):
        deck = deck_for([(1, 1), (2, 2), (4, 4), (6, 6), (7, 7)])
        result = score_deck(deck, StubClient(load_prompts(cfg()), response()), cfg())
        assert result.source == "model" and result.model == "stub-pro"
        assert result.scores == {"arc": 8.0, "flow": 6.0, "hook": 4.0, "redundancy": 10.0}
        assert result.cost_usd == 0.004

    def test_a_deck_at_or_above_the_threshold_publishes(self):
        deck = deck_for([(1, 1), (2, 2), (4, 4), (6, 6), (7, 7)])
        good = score_deck(deck, StubClient(load_prompts(cfg()), response(9, 9, 9, 9)), cfg())
        assert good.passed and "quality 9.0" in good.reason

    def test_a_deck_below_the_threshold_goes_to_the_review_queue(self):
        deck = deck_for([(1, 1), (2, 2), (4, 4), (6, 6), (7, 7)])
        bad = score_deck(deck, StubClient(load_prompts(cfg()), response(3, 2, 1, 4)), cfg())
        assert not bad.passed
        assert "below 6.0" in bad.reason and "hook" in bad.reason

    def test_the_threshold_is_configurable(self):
        deck = deck_for([(1, 1), (2, 2), (4, 4), (6, 6), (7, 7)])
        config = cfg(**{"quality.min_score": 9.5})
        assert not score_deck(deck, StubClient(load_prompts(config), response()), config).passed

    def test_the_reviewer_is_told_what_the_repair_loop_did(self):
        """A deck the loop cut short has a hole in it. If the reviewer cannot see that the
        hole was a cut, it punishes flow and arc twice for the same wound."""
        deck = deck_for([(1, 1), (2, 2), (4, 4), (6, 6), (7, 7)])
        deck.repairs = [{"strategy": "extend_back", "succeeded": True}]
        client = StubClient(load_prompts(cfg()), response())
        score_deck(deck, client, cfg(), history="the deck was truncated at card 3")
        variables = client.calls[0]["variables"]
        assert "1 card(s) were extended" in variables["history"]
        assert "truncated at card 3" in variables["history"]
        assert render_history("", []) == "Built in one pass; nothing was repaired or dropped."

    def test_the_deck_is_rendered_the_way_the_reader_hears_it(self):
        deck = deck_for([(1, 1), (2, 2), (4, 4)])
        client = StubClient(load_prompts(cfg()), response())
        score_deck(deck, client, cfg())
        assert client.calls[0]["variables"]["cards"] == render_cards(deck)


class TestOfflineScores:
    def test_a_placeholders_numbers_never_hold_a_deck_back(self):
        deck = deck_for([(5, 5), (6, 6)])
        result = offline_scores(deck, cfg())
        assert result.source == "offline"
        assert result.passed, "a regex cannot tell whether a story goes anywhere"

    def test_flow_falls_as_more_cards_carry_a_finding_about_following(self):
        deck = deck_for([(1, 1), (2, 2), (3, 3), (4, 4)])
        deck.problems.items = []  # this test is about the proxy, not the validator
        assert offline_scores(deck, cfg()).scores["flow"] == 10.0
        deck.problems.add("W-CARD-022", "a definite noun phrase has no antecedent", card_index=2)
        deck.problems.add("W-CARD-021", "the card leans on pronouns", card_index=3)
        assert offline_scores(deck, cfg()).scores["flow"] == pytest.approx(5.0)

    def test_a_card_flagged_twice_is_one_broken_card(self):
        deck = deck_for([(1, 1), (2, 2), (3, 3), (4, 4)])
        deck.problems.items = []
        for _ in range(3):
            deck.problems.add("W-CARD-022", "a definite noun phrase has no antecedent", card_index=2)
        assert offline_scores(deck, cfg()).scores["flow"] == pytest.approx(7.5)

    def test_findings_that_are_not_about_flow_do_not_move_the_flow_proxy(self):
        """W-CARD-023 is a length finding. Counting it as a flow problem would punish a deck
        for being long twice over — once here, once by the reviewer reading the same thing."""
        deck = deck_for([(1, 1), (2, 2), (3, 3)])
        deck.problems.items = []
        deck.problems.add("W-CARD-023", "card is longer than the spoken budget", card_index=1)
        assert offline_scores(deck, cfg()).scores["flow"] == 10.0

    def test_the_flow_codes_are_the_ones_the_spec_names(self):
        """A typo here would silently grade flow on nothing, and a rule added later with a
        new code would be invisible to the offline proxy until someone remembers this set."""
        from riffle.tracking import FAILURE_CODES

        assert FLOW_CODES <= set(FAILURE_CODES)
        assert {FAILURE_BY_RULE[rule] for rule in FAILURE_BY_RULE} - set(FAILURE_CODES) == set()

    def test_arc_counts_the_sections_the_deck_actually_reaches(self):
        one = deck_for([(1, 1), (2, 2)])
        everywhere = deck_for([(1, 1), (2, 2), (4, 4), (6, 6), (7, 7)])
        assert offline_scores(one, cfg()).scores["arc"] < offline_scores(everywhere, cfg()).scores["arc"]

    def test_the_hook_proxy_is_capped_below_a_perfect_score(self):
        deck = deck_for([(1, 1), (2, 2)])
        assert offline_scores(deck, cfg()).scores["hook"] <= 8.0

    def test_an_empty_deck_scores_zero_rather_than_crashing(self):
        deck = deck_for([(1, 1)])
        deck.chapters = []
        assert offline_scores(deck, cfg()).overall == 0.0

    def test_every_dimension_is_always_present(self):
        result = offline_scores(deck_for([(1, 1), (2, 2), (4, 4)]), cfg())
        assert set(result.scores) == set(DIMENSIONS)
        assert set(result.to_dict()) >= set(DIMENSIONS) | {"overall", "passed", "source"}


class TestStorage:
    def test_the_scores_land_in_the_decks_validation_block(self):
        """Spec section 8: `validation.scores`. Stage 8 writes it, so stage 7 has to put
        them somewhere a rebuild from disk can find."""
        deck = deck_for([(1, 1), (2, 2), (4, 4), (6, 6)])
        apply_scores(deck, offline_scores(deck, cfg()))
        payload = deck.to_dict()["validation"]["scores"]
        assert set(DIMENSIONS) <= set(payload) and payload["source"] == "offline"

    def test_a_quality_file_round_trips(self):
        deck = deck_for([(1, 1), (2, 2), (4, 4), (6, 6)])
        original = offline_scores(deck, cfg())
        saved = {
            "scores": original.scores,
            "overall": original.overall,
            "min_score": original.min_score,
            "source": original.source,
            "model": original.model,
            "notes": original.notes,
            "cost_usd": original.cost_usd,
        }
        assert quality_from_dict(saved).to_dict() == original.to_dict()


# --- the CLI ---------------------------------------------------------------------


class TestQualityCli:
    def write_deck(self, tmp_path, ranges):
        directory = tmp_path / "decks" / "maria"
        directory.mkdir(parents=True)
        article = article_from_wikitext(ARTICLE, title="Maria of Austria", revision_id="r1", url="u")
        from riffle.wiki.fetch import save_article

        save_article(article, directory / "article.json")
        deck = deck_for(ranges)
        (directory / "deck.json").write_text(
            json.dumps(deck.to_dict(), ensure_ascii=False), encoding="utf-8"
        )
        return directory / "deck.json"

    def test_scoring_writes_quality_json_beside_the_deck(self, tmp_path, capsys):
        deck_path = self.write_deck(tmp_path, [(1, 1), (2, 2), (4, 4), (6, 6), (7, 7)])
        code = main(["--offline", "quality", str(deck_path)])
        assert code == 0
        payload = json.loads((deck_path.parent / "quality.json").read_text())
        assert set(payload["scores"]) == set(DIMENSIONS)
        assert payload["source"] == "offline"

    def test_json_mode_prints_the_scores(self, tmp_path, capsys):
        deck_path = self.write_deck(tmp_path, [(1, 1), (2, 2), (4, 4)])
        assert main(["--offline", "quality", str(deck_path), "--json"]) == 0
        assert set(json.loads(capsys.readouterr().out)["scores"]) == set(DIMENSIONS)

    def test_the_deck_is_not_rewritten(self, tmp_path, capsys):
        """Scoring is a read. `riffle publish` is what assembles the final document."""
        deck_path = self.write_deck(tmp_path, [(1, 1), (2, 2), (4, 4), (6, 6)])
        before = deck_path.read_text()
        main(["--offline", "quality", str(deck_path)])
        assert deck_path.read_text() == before

    def test_a_deck_that_cannot_be_read_is_an_error(self, tmp_path, capsys):
        assert main(["--offline", "quality", str(tmp_path / "nope.json")]) == 1
        assert "cannot load deck" in capsys.readouterr().err
