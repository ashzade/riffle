"""Stage 5: the reader-test judge.

The judge is the only stage allowed to say "a reader would stumble", so the two things
these tests care about are that it cannot cheat (no card may be judged using a card the
reader has not heard) and that it cannot edit (its output is a verdict, never text).
"""

from __future__ import annotations

import argparse
import json

import pytest
from pydantic import ValidationError

from riffle.cli import load_config, load_prompts, main
from riffle.deck import build_deck, validate_deck
from riffle.deck.judge import (
    FAILURE_BY_RULE,
    CardVerdict,
    heuristic_judge,
    judge_deck,
    render_cards,
    suspicions,
)
from riffle.deck.models import DeckPlan
from riffle.genai import GeminiClient, GeminiError
from riffle.tracking import FAILURE_CODES
from riffle.wiki.fetch import article_from_wikitext

ARTICLE = """= Lead =
Apollo 11 was a 1969 NASA spaceflight. It was the first crewed landing on the Moon.

== Mission ==
Armstrong stepped onto the surface. The crew returned to Earth on July 24.
Michael Collins remained in orbit alone.
However, the recovery ship waited eleven days in quarantine.
"""


def cfg(**overrides):
    """A real config file with these keys set, so `cfg.get("judge.max_isolated_calls")`
    resolves the way production would read it (dotted keys nest, they are not flat)."""
    import copy
    import tempfile
    from pathlib import Path

    import yaml

    values: dict = {}
    for key, value in copy.deepcopy(overrides).items():
        node = values
        parts = key.split(".")
        for part in parts[:-1]:
            node = node.setdefault(part, {})
        node[parts[-1]] = value
    directory = Path(values.pop("_tmp", None) or tempfile.mkdtemp())
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / "judge-config.yaml"
    path.write_text(yaml.safe_dump(values), encoding="utf-8")
    return load_config(argparse.Namespace(config=None, override=[str(path)], offline=True))


def deck_for(ranges, *, wikitext=ARTICLE, title="Apollo 11", config=None):
    article = article_from_wikitext(wikitext, title=title, revision_id="r1", url="u")
    plan = DeckPlan.from_response({
        "title": title,
        "teaser": "The first Moon landing.",
        "chapters": [{"title": "Ch", "section": "Lead", "arc_note": "setup",
                      "cards": [{"start": a, "end": b} for a, b in ranges]}],
    })
    deck = build_deck(article, plan)
    deck.problems = validate_deck(deck, config or cfg())
    return deck


def verdicts(*payload):
    return {"verdicts": [dict(item) for item in payload]}


def full(index, passes=True, **kwargs):
    return {"card": index, "passes": passes, **kwargs}


def stub_client(config, script, captured=None):
    """A GeminiClient whose transport answers by prompt name.

    `script` maps "judge"/"judge_card" to a payload, an Exception, or a list consumed one
    call at a time.
    """
    remaining = {name: list(items) if isinstance(items, list) else [items] for name, items in script.items()}

    def stub(model, request):
        prompt = "judge_card" if "Return one verdict for card" in request["user"] else "judge"
        if captured is not None:
            captured.append({"prompt": prompt, **request})
        queue = remaining.get(prompt)
        if not queue:
            raise AssertionError(f"unexpected {prompt} call: no scripted response left")
        payload = queue.pop(0)
        if isinstance(payload, Exception):
            raise payload
        return payload

    return GeminiClient(
        config, load_prompts(config), offline=True, stub=stub, sleep=lambda _seconds: None
    )


# --- the verdict shape ------------------------------------------------------------


class TestCardVerdict:
    def test_the_shape_is_the_specs(self):
        verdict = CardVerdict.model_validate({"card": 2, "passes": False, "bad_pronouns": ["He"]})
        assert verdict.failure_codes() == ["INNER_PRONOUN"]

    def test_a_judge_may_not_return_text(self):
        """The judge reports; only stage 6 acts. A suggested rewrite must not be able to
        ride along on a verdict and reach the deck."""
        with pytest.raises(ValidationError):
            CardVerdict.model_validate({"card": 1, "passes": True, "replacement": "Neil Armstrong"})

    def test_every_code_the_judge_can_produce_is_a_spec_code(self):
        """Section 9.1 is the metric vocabulary; a code outside it cannot be counted."""
        allowed = set(FAILURE_CODES)
        assert set(FAILURE_BY_RULE.values()) <= allowed
        assert CardVerdict(card=1, passes=False).failure_codes() == ["UNRESOLVED_ENTITY"]
        assert CardVerdict(card=1, passes=False, bad_definites=["the plant"]).failure_codes() == [
            "UNINTRODUCED_DEFINITE"
        ]
        assert CardVerdict(card=1, passes=True, bad_pronouns=["He"]).failure_codes() == []

    def test_blank_evidence_is_dropped(self):
        verdict = CardVerdict(card=1, passes=False, bad_pronouns=["  ", " He "], notes="  ")
        assert verdict.bad_pronouns == ["He"] and verdict.notes == ""


# --- no lookahead ------------------------------------------------------------------


class TestNoLookahead:
    def test_render_cards_stops_at_the_card_being_judged(self):
        deck = deck_for([(1, 1), (2, 2), (3, 3)])
        isolated = render_cards(deck, up_to=2)
        assert "[Card 2]" in isolated and "[Card 1]" in isolated
        assert "[Card 3]" not in isolated and "Armstrong" not in isolated

    def test_a_failure_that_disappears_in_isolation_is_discarded(self):
        """The whole-deck pass saw card 3 and blamed card 2 for something only card 3
        explains. The isolated call is the one that decides."""
        deck = deck_for([(1, 1), (2, 2), (3, 3)])
        client = stub_client(
            cfg(),
            {
                "judge": verdicts(full(1), full(2, False, bad_definites=["the ship"]), full(3)),
                "judge_card": verdicts(full(2)),
            },
        )
        result = judge_deck(deck, client, cfg())
        assert result.verdict_for(2).passes is True
        assert result.verdict_for(2).notes == "cleared on re-check"
        assert result.isolated_calls == 1 and result.passed

    def test_the_isolated_prompt_cannot_contain_a_later_card(self):
        deck = deck_for([(1, 1), (2, 2), (3, 3)])
        captured: list[dict] = []
        client = stub_client(
            cfg(),
            {
                "judge": verdicts(full(1), full(2, False, bad_pronouns=["It"]), full(3)),
                "judge_card": verdicts(full(2, False, bad_pronouns=["It"])),
            },
            captured=captured,
        )
        judge_deck(deck, client, cfg())
        isolated = next(call for call in captured if call["prompt"] == "judge_card")
        assert "[Card 3]" not in isolated["system"] + isolated["user"]
        assert "[Card 2]" in isolated["user"]

    def test_a_confirmed_failure_is_kept(self):
        deck = deck_for([(1, 1), (2, 2)])
        client = stub_client(
            cfg(),
            {
                "judge": verdicts(full(1), full(2, False, bad_pronouns=["It"])),
                "judge_card": verdicts(full(2, False, bad_pronouns=["It"])),
            },
        )
        result = judge_deck(deck, client, cfg())
        assert [verdict.card for verdict in result.failing] == [2]
        assert result.verdict_for(2).codes == ["INNER_PRONOUN"]
        assert result.verdict_for(2).evidence == ["It"]

    def test_a_recheck_that_cannot_run_keeps_the_failure(self):
        """The isolated call protects against false positives; its absence must never
        turn a flagged card into a silent pass."""
        deck = deck_for([(1, 1), (2, 2)])
        client = stub_client(
            cfg(),
            {
                "judge": verdicts(full(1), full(2, False, bad_definites=["the ship"])),
                "judge_card": GeminiError("flash is unavailable"),
            },
        )
        result = judge_deck(deck, client, cfg())
        assert result.verdict_for(2).passes is False
        assert result.verdict_for(2).codes == ["UNINTRODUCED_DEFINITE"]

    def test_rechecks_are_capped(self):
        deck = deck_for([(1, 1), (2, 2), (3, 3), (4, 4)])
        client = stub_client(
            cfg(**{"judge.max_isolated_calls": 2}),
            {
                "judge": verdicts(*[full(n, False, bad_pronouns=["He"]) for n in (1, 2, 3, 4)]),
                "judge_card": [verdicts(full(1, False, bad_pronouns=["He"])),
                               verdicts(full(2, False, bad_pronouns=["He"]))],
            },
        )
        result = judge_deck(deck, client, cfg(**{"judge.max_isolated_calls": 2}))
        assert result.isolated_calls == 2
        assert len(result.failing) == 4  # uncapped cards keep the deck-view verdict


# --- the judge's answer must cover the deck ----------------------------------------


class TestCoverage:
    def test_a_missing_verdict_is_retried(self):
        """Skipping a card would read as a pass and publish an unjudged deck."""
        deck = deck_for([(1, 1), (2, 2), (3, 3)])
        captured: list[dict] = []
        client = stub_client(
            cfg(),
            {
                "judge": [
                    verdicts(full(1), full(2)),
                    verdicts(full(1), full(2), full(3)),
                    verdicts(full(1), full(2), full(3)),
                ],
            },
            captured=captured,
        )
        result = judge_deck(deck, client, cfg())
        assert result.attempts == 2
        assert [call["prompt"] for call in captured] == ["judge", "judge"]
        assert "no verdict for card(s) [3]" in captured[1]["user"]

    def test_a_verdict_for_a_card_that_does_not_exist_is_rejected(self):
        deck = deck_for([(1, 1)])
        client = stub_client(cfg(), {"judge": verdicts(full(1), full(2))})
        with pytest.raises(GeminiError):
            judge_deck(deck, client, cfg(**{"gemini.retry.max_attempts": 1}))

    def test_duplicate_verdicts_are_rejected(self):
        deck = deck_for([(1, 1)])
        client = stub_client(cfg(), {"judge": verdicts(full(1), full(1))})
        with pytest.raises(GeminiError):
            judge_deck(deck, client, cfg(**{"gemini.retry.max_attempts": 1}))


# --- the judge cannot edit the deck --------------------------------------------------


class TestReadOnly:
    def test_judging_leaves_the_deck_alone(self):
        deck = deck_for([(1, 1), (2, 2)])
        before = json.dumps(deck.to_dict(), sort_keys=True)
        client = stub_client(
            cfg(),
            {"judge": verdicts(full(1), full(2, False, bad_pronouns=["It"])), "judge_card": verdicts(full(2, False, bad_pronouns=["It"]))},
        )
        judge_deck(deck, client, cfg())
        assert json.dumps(deck.to_dict(), sort_keys=True) == before

    def test_the_prompt_shows_what_the_code_already_suspects(self):
        """The judge is not asked to rediscover what stage 4 measured; it is asked whether
        a reader actually stumbles, given those suspicions."""
        deck = deck_for([(2, 2)])
        assert any(problem.card_index for problem in deck.problems.flags)
        text = suspicions(deck)
        assert "[Card 1]" in text and "UNINTRODUCED_DEFINITE" in text
        assert suspicions(deck_for([(1, 1)], wikitext="= Lead =\nApollo 11 was a flight.\n")) == "(none)"

    def test_the_prompt_renders_every_card_once(self):
        deck = deck_for([(1, 1), (2, 2), (3, 3)])
        rendered = render_cards(deck)
        assert rendered.count("[Card ") == 3 and "Chapter 1" in rendered

    def test_the_judge_prompts_are_flash(self):
        assert load_prompts(cfg()).get("judge").model_role == "flash"
        assert load_prompts(cfg()).get("judge_card").model_role == "flash"

    def test_the_judge_sees_the_hard_rules_it_is_asked_to_apply(self):
        config = cfg()
        prompt = load_prompts(config).get("judge")
        _, user = prompt.render(
            title="t", subject="s", card_count=1, cards="[Card 1] x", suspicions="(none)",
            hard_rules=load_prompts(config).partial("hard_rules")[0],
        )
        assert "{{" not in user


# --- offline judging -----------------------------------------------------------------


class TestOfflineJudge:
    def test_a_clean_deck_passes(self):
        clean = (
            "= Lead =\nNeil Armstrong was an American astronaut.\n\n"
            "== Mission ==\nArmstrong stepped onto the lunar surface.\n"
        )
        deck = deck_for([(1, 1), (2, 2)], wikitext=clean)
        result = heuristic_judge(deck, cfg())
        assert result.passed and result.source == "offline"
        assert not result.isolated_calls

    def test_deterministic_flags_become_codeable_failures(self):
        deck = deck_for([(2, 2), (5, 6)])
        result = heuristic_judge(deck, cfg())
        assert not result.passed
        assert {code for verdict in result.failing for code in verdict.codes} <= set(FAILURE_CODES)

    def test_the_offline_judge_does_not_re_report_stage_4_errors(self):
        """Stage 4 already blocks the deck; re-flagging its errors as judge verdicts
        would double-count them in the drop-rate metrics."""
        deck = deck_for([(1, 1), (1, 1)])  # duplicate range: E-CARD-013
        assert deck.problems.errors
        assert heuristic_judge(deck, cfg()).passed


# --- events and the CLI ---------------------------------------------------------------


class TestJudgeCli:
    def write_deck(self, tmp_path):
        source = tmp_path / "article.json"
        from riffle.wiki.fetch import save_article

        article = article_from_wikitext(ARTICLE, title="Apollo 11", revision_id="r1", url="u")
        save_article(article, source)
        config = cfg()
        from riffle.deck.plan import heuristic_plan

        deck = build_deck(article, heuristic_plan(article, config).plan)
        directory = tmp_path / "decks" / "apollo-11"
        directory.mkdir(parents=True, exist_ok=True)
        (directory / "deck.json").write_text(json.dumps(deck.to_dict(), sort_keys=True))
        save_article(article, directory / "article.json")
        return directory / "deck.json"

    def test_judge_writes_verdicts_next_to_the_deck(self, tmp_path, capsys):
        deck_path = self.write_deck(tmp_path)
        code = main(["--offline", "judge", str(deck_path)])
        assert code in (0, 1)
        payload = json.loads((deck_path.parent / "judge.json").read_text())
        assert payload["source"] == "offline"
        assert payload["cards_judged"] == len(payload["verdicts"])
        out = capsys.readouterr().out
        assert ("NEEDS REPAIR" in out) or ("READABLE" in out)

    def test_json_output_is_the_verdict_document(self, tmp_path, capsys):
        deck_path = self.write_deck(tmp_path)
        main(["--offline", "judge", str(deck_path), "--json"])
        payload = json.loads(capsys.readouterr().out)
        assert set(payload) >= {"verdicts", "codes", "passed", "cards_judged"}

    def test_a_failing_verdict_is_logged_as_card_failed_caught_by_the_judge(self, tmp_path, monkeypatch):
        from riffle import tracking

        rows: list[dict] = []
        monkeypatch.setattr(tracking.EventLog, "_append", lambda self, row: rows.append(row))
        deck_path = self.write_deck(tmp_path)
        main(["--offline", "judge", str(deck_path)])
        assert rows and all(row["stage"] == "judge" for row in rows)
        first = rows[0]
        assert first["event"] == "card_failed" and first["caught_by"] == "judge"
        assert set(first["codes"]) <= set(FAILURE_CODES)

    def test_a_deck_that_cannot_be_loaded_fails_cleanly(self, tmp_path, capsys):
        assert main(["--offline", "judge", str(tmp_path / "nope.json")]) == 1
        assert "cannot load deck" in capsys.readouterr().err
