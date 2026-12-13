"""Stage 3: the planner.

The point of stage 3 is that the model may only *choose ranges*. These tests pin that
down: a response containing card text is rejected before anything else is looked at, a
plan that breaks a structural rule is rejected before stage 4 is ever called, and the
offline planner produces plans the deterministic gate accepts.

Deck budgets are lowered through a real `--override` overlay file, because the fixture
article is eight sentences long; the shipped budgets are exercised by the other suites.
"""

from __future__ import annotations

import argparse
import copy
import json
from pathlib import Path
from tempfile import mkdtemp

import pytest
import yaml
from pydantic import ValidationError

from riffle.cli import load_config, load_prompts, main
from riffle.deck import DeckPlan, PlanError, build_deck, validate_deck
from riffle.deck.plan import (
    PlannerResponse,
    PlanResult,
    check_plan,
    heuristic_plan,
    opens_badly,
    opens_on_pronoun,
    plan_deck,
    plan_limits,
)
from riffle.deck.validate import fragment_reasons
from riffle.genai import GeminiClient, GeminiError, SchemaViolation
from riffle.wiki.fetch import article_from_wikitext, save_article

ARTICLE = """= Lead =
Apollo 11 was a 1969 NASA spaceflight. It was the first crewed landing on the Moon.
The mission was launched from Kennedy Space Center on 16 July 1969.

== Mission ==
Armstrong stepped onto the surface. The crew returned to Earth on 24 July.
Michael Collins remained in orbit alone.
The recovery ship waited eleven days in quarantine.

== Legacy ==
The command module is exhibited at the Smithsonian.
"""

FIXTURE_BUDGETS = {"cards": {"target_min_cards": 1, "chapter_min": 1, "max_sentences_per_card": 2}}


def _nested(items: dict) -> dict:
    out: dict = {}
    for dotted, value in items.items():
        node = out
        parts = dotted.split(".")
        for part in parts[:-1]:
            node = node.setdefault(part, {})
        node[parts[-1]] = value
    return out


def _merge(base: dict, extra: dict) -> dict:
    for key, value in extra.items():
        if isinstance(value, dict):
            _merge(base.setdefault(key, {}), value)
        else:
            base[key] = value
    return base


def overlay(tmp_path: Path | None = None, **overrides) -> Path:
    """Write a config overlay file, the way `--override` would receive one."""
    values = _merge(copy.deepcopy(FIXTURE_BUDGETS), _nested(overrides))
    directory = tmp_path or Path(mkdtemp())
    directory.mkdir(parents=True, exist_ok=True)
    if tmp_path is not None:
        _merge(values, _nested({
            "paths.cache_dir": str(tmp_path / "cache"),
            "paths.decks_dir": str(tmp_path / "decks"),
            "paths.events_log": str(tmp_path / "events.jsonl"),
            "paths.out_dir": str(tmp_path),
        }))
    path = directory / "riffle-test-config.yaml"
    path.write_text(yaml.safe_dump(values), encoding="utf-8")
    return path


def cfg(tmp_path: Path | None = None, **overrides):
    return load_config(
        argparse.Namespace(config=None, override=[str(overlay(tmp_path, **overrides))], offline=True)
    )


def article():
    return article_from_wikitext(ARTICLE, title="Apollo 11", revision_id="r1", url="u")


def plan_dict(**changes):
    base = {
        "title": "Apollo 11",
        "teaser": "Apollo 11 was a 1969 NASA spaceflight.",
        "chapters": [
            {"title": "The mission", "cards": [{"start": 1, "end": 1}, {"start": 2, "end": 2}]},
        ],
    }
    base.update(changes)
    return base


def card(*ranges):
    """Cards for one chapter, from (start, end) pairs."""
    return [{"start": start, "end": end} for start, end in ranges]


def chapters(*ranges_per_chapter):
    """One chapter per argument: chapters((1, 2), (3, 4)) -> two single-card chapters."""
    return [
        {"title": f"chapter {n}", "cards": card(group)}
        for n, group in enumerate(ranges_per_chapter, 1)
    ]


# --- the response schema forbids text ------------------------------------------


class TestSchema:
    def test_a_plan_of_only_integers_is_accepted(self):
        plan = DeckPlan.from_response(plan_dict())
        assert plan.chapters[0].cards == [(1, 1), (2, 2)]

    @pytest.mark.parametrize("extra", ["text", "quote", "sentences", "sentence_ids", "content", "paraphrase"])
    def test_a_card_carrying_anything_but_indices_is_rejected(self, extra):
        """Constraint 1: a model that "improves" the prose must be refused.

        Ignoring the key would be just as bad — a paraphrased card under another name
        would pass every other check and publish words that are not Wikipedia's.
        """
        plan = plan_dict()
        plan["chapters"][0]["cards"][0][extra] = "Apollo 11 was a 1969 NASA spaceflight."
        with pytest.raises(PlanError, match="never text"):
            DeckPlan.from_response(plan)

    @pytest.mark.parametrize("missing", ["title", "teaser", "chapters"])
    def test_missing_top_level_field_is_rejected(self, missing):
        plan = plan_dict()
        del plan[missing]
        with pytest.raises(PlanError, match="missing"):
            DeckPlan.from_response(plan)

    def test_a_non_object_response_is_rejected(self):
        with pytest.raises(PlanError, match="expected an object"):
            DeckPlan.from_response([{"start": 1, "end": 1}])

    def test_a_card_must_have_both_bounds(self):
        with pytest.raises(PlanError, match="start and end"):
            DeckPlan.from_response(plan_dict(chapters=[{"title": "c", "cards": [{"start": 1}]}]))

    def test_start_and_end_must_be_integers(self):
        with pytest.raises(PlanError, match="integers"):
            DeckPlan.from_response(plan_dict(chapters=[
                {"title": "c", "cards": [{"start": "1", "end": "S1"}]},
            ]))

    def test_an_empty_chapter_is_rejected(self):
        with pytest.raises(PlanError, match="no cards"):
            DeckPlan.from_response(plan_dict(chapters=[{"title": "c", "cards": []}]))

    def test_the_model_schema_forbids_extra_keys_too(self):
        """Gemini enforces `extra=forbid` at the API edge, so a text key never lands."""
        with pytest.raises(ValidationError):
            PlannerResponse.model_validate({
                "title": "t",
                "teaser": "s",
                "chapters": [{"title": "c", "cards": [{"start": 1, "end": 1, "text": "nope"}]}],
            })


# --- structural checks, run before stage 4 --------------------------------------


def rejection(plan_payload, art=None, **overrides):
    """Run the planner's `check=` callback the way GeminiClient would, return the reason."""
    checker = check_plan(art or article(), cfg(**overrides))
    with pytest.raises(SchemaViolation) as exc:
        checker(PlannerResponse.model_validate(plan_payload))
    return str(exc.value)


def accepted(plan_payload, art=None, **overrides):
    check_plan(art or article(), cfg(**overrides))(PlannerResponse.model_validate(plan_payload))


class TestCheckPlan:
    def test_a_valid_plan_passes(self):
        accepted(plan_dict())

    def test_overlapping_cards_are_rejected(self):
        assert "overlap" in rejection(plan_dict(chapters=chapters((1, 2), (2, 3))))

    def test_cards_may_not_go_backwards(self):
        assert "overlap" in rejection(plan_dict(chapters=chapters((3, 3), (1, 1))))

    def test_a_reversed_range_is_rejected(self):
        assert "backwards" in rejection(plan_dict(chapters=chapters((4, 2))))

    def test_a_range_outside_the_article_is_rejected(self):
        reason = rejection(plan_dict(chapters=chapters((1, 1), (90, 99))))
        assert "outside the article" in reason

    def test_a_range_crossing_sections_is_rejected(self):
        """S3 is the lead's last sentence and S4 the next section's first.

        Nothing in the budgets forbids a two-sentence card, so this is caught by the span
        rule alone — and catching it here, rather than as a SpanError out of `build_deck`,
        is what lets the model be told and asked again.
        """
        reason = rejection(plan_dict(chapters=chapters((1, 1), (3, 4))))
        assert "spans more than one paragraph" in reason

    def test_a_range_crossing_paragraphs_in_one_section_is_rejected(self):
        two_paragraphs = article_from_wikitext(
            "= Lead =\nOne. Two.\n\nThree. Four.\n",
            title="Apollo 11",
            revision_id="r1",
            url="u",
        )
        assert {s.para_id for s in two_paragraphs.sentences} == {0, 1}
        reason = rejection(plan_dict(chapters=chapters((1, 1), (2, 3))), art=two_paragraphs)
        assert "spans more than one paragraph" in reason

    def test_card_one_must_open_the_deck(self):
        assert "first sentence" in rejection(plan_dict(chapters=chapters((2, 3))))

    def test_a_card_longer_than_the_limit_is_rejected(self):
        reason = rejection(
            plan_dict(chapters=chapters((1, 3))),
            **{"cards.max_sentences_per_card": 1},
        )
        assert "sentence" in reason

    def test_the_chapter_count_bounds_are_enforced(self):
        assert "chapters" in rejection(plan_dict(), **{"cards.chapter_min": 3})

    def test_a_bogus_section_is_rejected(self):
        plan = plan_dict(chapters=[{"title": "c", "section": "Aftermath", "cards": [{"start": 1, "end": 1}]}])
        assert "unknown section" in rejection(plan)

    def test_a_real_section_is_allowed(self):
        accepted(plan_dict(chapters=[
            {"title": "a", "section": "Mission", "cards": [{"start": 1, "end": 1}]},
            {"title": "b", "cards": [{"start": 2, "end": 2}]},
            {"title": "c", "cards": [{"start": 3, "end": 3}]},
        ]), **{"cards.chapter_min": 3})


class TestSectionContract:
    """The planner can only name a section by the string `numbered_lines()` shows it.

    `check_plan` therefore has to accept exactly that string and nothing else: an
    untitled section renders as `(lead)`, and a title carrying parser markup must be
    accepted in the clean form the model naturally proposes. BUG-2026-12-13T03-08-22Z.
    """

    LEADLESS = """Apollo 11 was a 1969 NASA spaceflight. It was the first crewed landing.

== Mission ==
Armstrong stepped onto the surface. The crew returned to Earth on 24 July.
"""

    ANCHORED = (
        "= Lead =\nApollo 11 was a 1969 NASA spaceflight.\n\n"
        '== <span class="anchor" id="Mission"></span> Mission ==\n'
        "Armstrong stepped onto the surface. The crew returned to Earth on 24 July.\n"
    )

    def leadless(self):
        return article_from_wikitext(self.LEADLESS, title="Apollo 11", revision_id="r1", url="u")

    def anchored(self):
        return article_from_wikitext(self.ANCHORED, title="Apollo 11", revision_id="r1", url="u")

    def test_a_lead_chapter_may_be_labelled_the_rendered_lead_label(self):
        art = self.leadless()
        assert "## (lead)" in art.numbered_lines()  # the only label the model can read
        accepted(plan_dict(chapters=[
            {"title": "a", "section": "(lead)", "cards": [{"start": 1, "end": 1}]},
        ]), art=art)

    def test_the_lead_label_is_valid_only_when_an_untitled_section_exists(self):
        # The fixture article's lead is titled "Lead", so "(lead)" names nothing.
        assert "(lead)" not in article().numbered_lines()
        assert "unknown section" in rejection(plan_dict(chapters=[
            {"title": "a", "section": "(lead)", "cards": [{"start": 1, "end": 1}]},
        ]))

    def test_anchor_markup_renders_clean_and_the_clean_form_is_accepted(self):
        art = self.anchored()
        rendered = art.numbered_lines()
        assert "## Mission" in rendered
        assert "<span" not in rendered
        accepted(plan_dict(chapters=[
            {"title": "a", "section": "Mission", "cards": [{"start": 1, "end": 1}]},
        ]), art=art)

    def test_a_genuinely_unknown_section_is_still_rejected(self):
        reason = rejection(plan_dict(chapters=[
            {"title": "a", "section": "Nowhere", "cards": [{"start": 1, "end": 1}]},
        ]), art=self.leadless())
        assert "unknown section" in reason

    def test_a_span_violation_is_still_reported_before_the_section_check(self):
        two_paragraphs = article_from_wikitext(
            "= Lead =\nOne. Two.\n\nThree. Four.\n",
            title="Apollo 11",
            revision_id="r1",
            url="u",
        )
        reason = rejection(plan_dict(chapters=[
            {"title": "a", "section": "Nowhere", "cards": [{"start": 1, "end": 1}, {"start": 2, "end": 3}]},
        ]), art=two_paragraphs)
        assert "spans more than one paragraph" in reason
        assert "unknown section" not in reason  # order preserved: spans first


# --- the planner's view of the article ---------------------------------------------


class TestNumberedLines:
    """The planner only ever sees `numbered_lines()`, so the rendering itself must
    show paragraph boundaries: a card that crosses a paragraph is rejected, and a
    rendering that hides where paragraphs end makes that rejection unanswerable."""

    TWO_PARAGRAPHS = "= Lead =\nFirst para one. First para two.\n\nSecond para one.\n"

    def two_paragraph_article(self):
        return article_from_wikitext(
            self.TWO_PARAGRAPHS, title="Apollo 11", revision_id="r1", url="u"
        )

    def test_a_blank_line_separates_paragraphs_of_one_section(self):
        rendered = self.two_paragraph_article().numbered_lines()
        assert rendered == (
            "## Lead\n"
            "[S1] First para one.\n"
            "[S2] First para two.\n"
            "\n"
            "[S3] Second para one."
        )

    def test_single_paragraph_sections_gain_no_blank_lines(self):
        """The change must be surgical: in a one-paragraph section no blank line
        appears beyond the section separator itself."""
        rendered = article().numbered_lines().splitlines()
        for i, line in enumerate(rendered):
            if line == "":
                assert i + 1 < len(rendered) and rendered[i + 1].startswith("## "), (
                    "a blank line inside a section means a phantom paragraph break"
                )

    def test_paragraph_breaks_do_not_disturb_section_headings(self):
        rendered = article().numbered_lines().splitlines()
        assert "## Lead" in rendered and "## Mission" in rendered and "## Legacy" in rendered


# --- the prompt -----------------------------------------------------------------


class TestPrompt:
    def render(self, tmp_path=None):
        config = cfg(tmp_path)
        art = article()
        return load_prompts(config).get("planner").render(**{
            "title": art.title,
            "subject": art.subject or art.title,
            "sentence_count": art.last_sentence_id,
            "numbered_sentences": art.numbered_lines(),
            "hard_rules": load_prompts(config).partial("hard_rules")[0],
            **plan_limits(config),
        })

    def test_the_prompt_inlines_the_hard_rules_and_the_numbered_article(self):
        system, user = self.render()
        combined = system + "\n" + user
        assert "{{" not in combined  # every placeholder substituted
        assert "[S1] Apollo 11 was a 1969 NASA spaceflight." in combined
        assert "## Mission" in combined and "## Lead" in combined  # headings to group by
        # The shared rule text is inlined verbatim, not paraphrased, so the prompt the
        # planner sees is the same document the validators enforce.
        assert "indices, never text" in combined
        assert "Card text is reconstructed from the source by sentence index" in combined

    def test_the_prompt_forbids_the_model_from_writing_text(self):
        system, user = self.render()
        assert "never write card text" in (system + user).lower()

    def test_the_budgets_are_rendered_as_numbers(self):
        system, user = self.render()
        assert str(plan_limits(cfg())["target_max_cards"]) in system + user

    def test_the_planner_prompt_declares_the_pro_role(self):
        assert load_prompts(cfg()).get("planner").model_role == "pro"

    def test_the_planner_prompt_is_on_the_highest_version(self):
        """prompts/README.md: the loader picks the highest version; a paragraph-rule
        change bumps the file instead of editing v1 in place."""
        assert load_prompts(cfg()).get("planner").version == 2

    def test_the_prompt_states_the_paragraph_rule_and_where_boundaries_are(self):
        system, user = self.render()
        combined = system + "\n" + user
        # The rule that actually fires in production must be in the rejection list…
        assert "spans more than one paragraph" in combined
        # …and the model must be told where the boundaries are visible.
        assert "blank line" in combined


# --- the offline planner ---------------------------------------------------------


class TestHeuristicPlan:
    def test_it_reports_itself_as_offline_and_free(self):
        result = heuristic_plan(article(), cfg())
        assert result.source == "offline"
        assert not result.model
        assert result.cost_usd in (0, 0.0, None)

    def test_its_plan_survives_the_deterministic_gate(self):
        """The offline planner exists so stages 4-8 can run cheaply; it may not produce
        decks the gate rejects."""
        art = article()
        deck = build_deck(art, heuristic_plan(art, cfg()).plan)
        problems = validate_deck(deck, cfg())
        assert problems.errors == [], [p.message for p in problems.errors]

    def test_it_never_plans_a_range_spanning_paragraphs(self):
        art = article()
        for chapter in heuristic_plan(art, cfg()).plan.chapters:
            for start, end in chapter.cards:
                assert art.text_for(start, end) is not None, (start, end)

    def test_it_skips_sentences_that_are_not_narratable(self):
        wikitext = (
            "= Lead =\n"
            "Neil Armstrong was the first person to walk on the Moon.\n"
            "Because the module was low on fuel.\n"
            "Tranquility Base here, the Eagle has landed:\n"
            "The world waited for the next words to arrive from Houston.\n"
        )
        art = article_from_wikitext(wikitext, title="Eagle", revision_id="r", url="u")
        assert fragment_reasons("Because the module was low on fuel.", cfg())
        planned = [
            art.text_for(start, end)
            for chapter in heuristic_plan(art, cfg()).plan.chapters
            for start, end in chapter.cards
        ]
        assert planned, "the planner produced nothing at all"
        assert not any(fragment_reasons(text, cfg()) for text in planned)

    def test_a_long_article_is_thinned_to_the_card_budget(self):
        body = "\n".join(
            f"Paragraph {n} reported the outcome of trial number {n} at some length."
            for n in range(1, 90)
        )
        art = article_from_wikitext(f"= Lead =\n{body}\n", title="Trials", revision_id="r", url="u")
        limits = plan_limits(cfg())
        plan = heuristic_plan(art, cfg()).plan
        count = sum(len(chapter.cards) for chapter in plan.chapters)
        assert limits["chapter_min"] <= count <= limits["target_max_cards"]

    def test_thinning_never_creates_an_illegal_range(self):
        body = "\n\n".join(
            f"Trial number {n} ran for six weeks and recorded its findings in full." for n in range(1, 90)
        )
        art = article_from_wikitext(f"= Lead =\n{body}\n", title="Long", revision_id="r", url="u")
        plan = heuristic_plan(art, cfg()).plan
        seen = 0
        for chapter in plan.chapters:
            for start, end in chapter.cards:
                assert art.text_for(start, end) is not None
                seen += 1
        assert seen > 0

    def test_the_planner_uses_the_validators_rule_4_vocabulary(self):
        """A connective opening is an error; a pronoun opening is only a flag. Keeping
        them separate is what stops the planner and the gate disagreeing."""
        assert opens_badly("However, the crew returned.")
        assert opens_badly("Following the launch, the crew slept.")
        assert not opens_badly("It was the first landing.")
        assert opens_on_pronoun("It was the first landing.")
        assert not opens_on_pronoun("The crew returned to Earth.")


# --- the model planner -----------------------------------------------------------


def stub_client(config, *payloads, captured=None):
    """A GeminiClient whose transport is a queue of canned payloads."""
    remaining = list(payloads)

    def stub(model, request):
        if captured is not None:
            captured.append(request)
        payload = remaining.pop(0) if remaining else {"title": "x", "teaser": "y", "chapters": []}
        if isinstance(payload, Exception):
            raise payload
        return payload

    return GeminiClient(
        config, load_prompts(config), offline=True, stub=stub, sleep=lambda _seconds: None
    )


class TestPlanDeck:
    def test_a_good_response_becomes_a_deck(self, tmp_path):
        config = cfg(tmp_path)
        result = plan_deck(article(), stub_client(config, plan_dict()), config)
        assert isinstance(result, PlanResult)
        assert result.source == "model" and result.model == config.pro_model
        assert result.prompt_sha == load_prompts(config).get("planner").sha
        deck = build_deck(article(), result.plan)
        assert deck.card_count == 2
        assert deck.cards[0].text.startswith("Apollo 11 was a 1969")

    def test_a_response_carrying_text_is_retried_with_the_reason(self, tmp_path):
        config = cfg(tmp_path)
        bad = plan_dict()
        bad["chapters"][0]["cards"][0]["text"] = "Apollo 11 was a 1969 NASA spaceflight."
        captured: list[dict] = []
        client = stub_client(config, bad, plan_dict(), captured=captured)
        result = plan_deck(article(), client, config)
        assert result.attempts == 2
        assert result.plan.chapters[0].cards == [(1, 1), (2, 2)]
        # The model is told why it was refused, in terms it can act on.
        assert "Return the JSON again, corrected" in captured[1]["user"]
        assert "extra_forbidden" in captured[1]["user"]

    def test_a_structurally_bad_plan_is_retried(self, tmp_path):
        config = cfg(tmp_path)
        overlapping = plan_dict(chapters=chapters((1, 2), (2, 3)))
        client = stub_client(config, overlapping, plan_dict())
        assert plan_deck(article(), client, config).attempts == 2

    def test_repeated_failure_raises_rather_than_publishing(self, tmp_path):
        config = cfg(tmp_path, **{"gemini.retry.max_attempts": 2})
        broken = plan_dict(chapters=chapters((50, 60)))
        client = stub_client(config, broken, broken, broken)
        with pytest.raises(GeminiError, match="failed after 2 attempts"):
            plan_deck(article(), client, config)

    def test_a_transport_failure_is_retried(self, tmp_path):
        config = cfg(tmp_path)
        client = stub_client(config, GeminiError("503 from the API"), plan_dict())
        assert plan_deck(article(), client, config).attempts == 2

    def test_the_numbered_article_reaches_the_model(self, tmp_path):
        config = cfg(tmp_path)
        captured: list[dict] = []
        client = stub_client(config, plan_dict(), captured=captured)
        plan_deck(article(), client, config)
        sent = captured[0]["system"] + captured[0]["user"]
        assert "[S1] Apollo 11 was a 1969 NASA spaceflight." in sent


# --- the CLI: plan -> validate ----------------------------------------------------


def write_article(tmp_path):
    path = tmp_path / "article.json"
    save_article(article(), path)
    return path


class TestPlanCli:
    def test_plan_writes_a_deck_that_validate_accepts(self, tmp_path, capsys):
        source = write_article(tmp_path)
        code = main([
            "--offline", "--override", str(overlay(tmp_path)),
            "plan", "--article", str(source), "--out", str(tmp_path / "decks"),
        ])
        assert code == 0, capsys.readouterr().out
        deck_path = tmp_path / "decks" / "apollo-11" / "deck.json"
        assert deck_path.exists()
        payload = json.loads(deck_path.read_text())
        assert payload["validation"]["passed"] is True
        card = payload["chapters"][0]["cards"][0]
        assert card["span"]["sentence_range"] == [1, 2]  # the offline planner takes pairs
        assert card["span"]["text"].startswith("Apollo 11 was a 1969")
        # The artifact also has to pass `riffle validate` on its own, with the same
        # budgets it was planned against — the gate is not a step you can skip.
        capsys.readouterr()
        assert main([
            "--offline", "--override", str(overlay(tmp_path)), "validate", str(deck_path),
        ]) == 0

    def test_the_article_is_saved_next_to_the_deck_for_the_replay_check(self, tmp_path):
        source = write_article(tmp_path)
        main([
            "--offline", "--override", str(overlay(tmp_path)),
            "plan", "--article", str(source), "--out", str(tmp_path / "d"),
        ])
        assert (tmp_path / "d" / "apollo-11" / "article.json").exists()

    def test_plan_json_prints_the_deck(self, tmp_path, capsys):
        source = write_article(tmp_path)
        main([
            "--offline", "--override", str(overlay(tmp_path)),
            "plan", "--article", str(source), "--out", str(tmp_path / "d"), "--json",
        ])
        payload = json.loads(capsys.readouterr().out)
        assert payload["revision_id"] == "r1"
        assert payload["chapters"][0]["cards"][1]["span"]["sentence_range"][0] > 1

    def test_a_rejected_deck_is_not_written(self, tmp_path, monkeypatch, capsys):
        """A gate failure must not leave an artifact that looks publishable."""
        def refuse(_art, _config):
            return PlanResult(
                plan=DeckPlan.from_response(plan_dict(chapters=chapters((3, 3)))),
                source="offline",
            )

        monkeypatch.setattr("riffle.deck.plan.heuristic_plan", refuse)
        path = write_article(tmp_path)
        code = main([
            "--offline", "--override", str(overlay(tmp_path)),
            "plan", "--article", str(path), "--out", str(tmp_path / "d"),
        ])
        assert code == 1
        assert not (tmp_path / "d" / "apollo-11" / "deck.json").exists()
        assert "E-CARD-008" in capsys.readouterr().out

    def test_keep_going_writes_a_failing_deck_for_inspection(self, tmp_path, monkeypatch):
        def refuse(_art, _config):
            return PlanResult(
                plan=DeckPlan.from_response(plan_dict(chapters=chapters((3, 3)))),
                source="offline",
            )

        monkeypatch.setattr("riffle.deck.plan.heuristic_plan", refuse)
        path = write_article(tmp_path)
        code = main([
            "--offline", "--override", str(overlay(tmp_path)),
            "plan", "--article", str(path), "--out", str(tmp_path / "d"), "--keep-going",
        ])
        assert code == 1
        assert (tmp_path / "d" / "apollo-11" / "deck.json").exists()

    def test_events_record_the_run(self, tmp_path, monkeypatch):
        from riffle import tracking

        rows: list[dict] = []
        monkeypatch.setattr(tracking.EventLog, "_append", lambda self, row: rows.append(row))
        source = write_article(tmp_path)
        assert main([
            "--offline", "--override", str(overlay(tmp_path)),
            "plan", "--article", str(source), "--out", str(tmp_path / "d"),
        ]) == 0
        assert len([row for row in rows if row["event"] == "card_planned"]) >= 2
        outcome = next(row for row in rows if row["event"] == "deck_outcome")
        assert outcome["outcome"] == "published"
        assert outcome["revision_id"] == "r1"
        assert outcome["stage"] == "validate"

    def test_a_missing_article_file_fails_cleanly(self, tmp_path, capsys):
        assert main(["--offline", "plan", "--article", str(tmp_path / "nope.json")]) == 1
        assert "cannot load article" in capsys.readouterr().err
