"""Stage 8: the published document.

The document is the only thing the app reads, so the two things these tests guard hardest are
the shape (a card is a range and its text, nothing else) and `validation.passed` (the single
signal for "this may be served").
"""

from __future__ import annotations

import argparse
import json
import tempfile
from pathlib import Path

import pytest
import yaml

from riffle.cli import load_config, main
from riffle.deck import build_deck, validate_deck
from riffle.deck.models import DeckPlan
from riffle.deck.output import (
    OUTCOMES,
    PUBLISHABLE,
    build_document,
    chapter_image,
    codes_from_problems,
    outcome_for,
    read_json,
    save_document,
    stale_reason,
    tally_codes,
    tracking_from,
)
from riffle.wiki.fetch import article_from_wikitext, save_article
from riffle.wiki.models import ImageRef

ARTICLE = """= Lead =
Maria of Austria was the governor of the Spanish Netherlands. She married Philip II in 1543.

== Early life ==
She was born in Madrid in 1528. Her father was the Holy Roman Emperor.

== Later years ==
She retired to a monastery. A court sermon remembered her the following month.
"""


def cfg(**overrides):
    """A config with the deck and chapter minimums lowered, because a five-sentence fixture
    cannot hold twelve cards; the publishing gate would otherwise be about the fixture."""
    for key, value in (("target_min_cards", 2), ("chapter_min", 1), ("target_max_cards", 40)):
        overrides.setdefault(f"cards.{key}", value)
    values: dict = {}
    for key, value in json.loads(json.dumps(overrides)).items():
        node = values
        parts = key.split(".")
        for part in parts[:-1]:
            node = node.setdefault(part, {})
        node[parts[-1]] = value
    path = Path(tempfile.mkdtemp()) / "output-config.yaml"
    path.write_text(yaml.safe_dump(values), encoding="utf-8")
    return load_config(argparse.Namespace(config=None, override=[str(path)], offline=True))


def deck_for(chapter_ranges, *, config=None, images=()):
    """`chapter_ranges` is a list of (title, section, [(start, end), ...])."""
    article = article_from_wikitext(ARTICLE, title="Maria of Austria", revision_id="r1", url="u")
    for image in images:
        article.images.append(image)
    plan = DeckPlan.from_response(
        {
            "title": "Maria of Austria",
            "teaser": "The governor who resigned.",
            "chapters": [
                {
                    "title": title,
                    "section": section,
                    "arc_note": "setup",
                    "cards": [{"start": start, "end": end} for start, end in ranges],
                }
                for title, section, ranges in chapter_ranges
            ],
        }
    )
    deck = build_deck(article, plan)
    deck.problems = validate_deck(deck, config or cfg())
    return deck


def one_chapter(**kwargs):
    return deck_for(
        [("Beginnings", "Lead", [(1, 1), (2, 2)]), ("Youth", "Early life", [(3, 3)])], **kwargs
    )


def repair_report(**overrides) -> dict:
    report = {
        "status": "published",
        "cards_planned": 3,
        "first_pass_cards": 2,
        "cards_final": 2,
        "cards_dropped": 1,
        "truncated_at": None,
        "dropped": [{"card": 3, "codes": ["UNINTRODUCED_DEFINITE", "UNRESOLVED_ENTITY"]}],
        "reason": "",
    }
    report.update(overrides)
    return report


def judge_report(**overrides) -> dict:
    report = {
        "cards_judged": 3,
        "codes": {"OPENING_PRONOUN": 1},
        "verdicts": [{"card": 1, "passes": True}, {"card": 2, "passes": False}],
    }
    report.update(overrides)
    return report


# --- shape ------------------------------------------------------------------------


class TestShape:
    def test_the_document_has_the_shapes_section_8_names(self):
        document = build_document(one_chapter())
        assert sorted(document) == sorted(
            [
                "slug", "source_url", "revision_id", "license", "title", "teaser",
                "chapters", "validation",
                # beyond the example: the licence requires the credit line, and a reader in
                # another language needs to know which one this is.
                "attribution", "language",
            ]
        )
        assert sorted(document["validation"]) == sorted(
            ["passed", "errors", "repairs", "scores", "tracking"]
        )
        assert sorted(document["chapters"][0]) == sorted(["title", "image", "cards"])
        # The v2 narrative-continuity card shape (see server/deckPipeline/document.ts,
        # which reads every one of these fields): section-8 fields plus the additive
        # provenance and verdict fields the app renders from.
        assert sorted(document["chapters"][0]["cards"][0]) == sorted(
            [
                "id", "sentence_range", "sentence_ids", "source_start", "source_end",
                "paragraph_id", "section_title", "chapter_index", "chapter_title",
                "is_chapter_start", "role", "text", "passed", "fail_reasons", "repairs",
            ]
        )

    def test_the_tracking_block_has_the_shapes_9_names(self):
        assert sorted(tracking_from(one_chapter()).to_dict()) == sorted(
            ["cards_planned", "first_pass_cards", "cards_dropped", "cards_final",
             "outcome", "failure_codes", "coverage_loss"]
        )

    def test_no_internal_bookkeeping_leaks_into_a_card(self):
        """The internal Deck's bookkeeping (spans, edit journals, findings) stays in
        deck.json. The published card carries only the v2 contract fields the app
        reads (server/deckPipeline/document.ts) — no `span`, `edits`, `warnings` or
        `problems` objects."""
        deck = one_chapter()
        card = deck.cards[0]
        document = build_document(deck)
        published = document["chapters"][0]["cards"][0]
        assert set(published) == {
            "id", "sentence_range", "sentence_ids", "source_start", "source_end",
            "paragraph_id", "section_title", "chapter_index", "chapter_title",
            "is_chapter_start", "role", "text", "passed", "fail_reasons", "repairs",
        }
        assert "span" not in published and "edits" not in published and "warnings" not in published
        assert "problems" not in published and "deck" not in published
        assert published["text"] == card.text
        assert published["sentence_range"] == [card.span.start, card.span.end]

    def test_the_repairs_journal_is_carried_but_the_findings_are_not(self):
        deck = one_chapter()
        deck.repairs = [{"strategy": "drop", "succeeded": True}]
        validation = build_document(deck)["validation"]
        assert validation["repairs"] == deck.repairs
        assert "problems" not in validation  # deck.json's job
        assert validation["errors"] == []

    def test_a_chapter_emptied_by_repair_is_not_published_empty(self):
        # Proposed title must be source-grounded (Stage 6 label rules): a verbatim
        # phrase from the first card's text, not an invented label.
        deck = deck_for([("Spanish Netherlands", "Lead", [(1, 1), (2, 2)]), ("Youth", "Early life", [(3, 3)])])
        deck.chapters[1].cards = []
        document = build_document(deck)
        assert [chapter["title"] for chapter in document["chapters"]] == ["Spanish Netherlands"]
        assert len(document["chapters"][0]["cards"]) == 2

    def test_the_sentence_range_is_a_pair_of_ids_not_a_python_range(self):
        deck = deck_for([("Beginnings", "Lead", [(1, 2)])])
        assert build_document(deck)["chapters"][0]["cards"][0]["sentence_range"] == [1, 2]


class TestAttribution:
    def test_the_license_and_credit_line_survive_the_document(self):
        deck = one_chapter()
        deck.attribution = "Wikipedia contributors (CC BY-SA 4.0)"
        document = build_document(deck)
        assert document["license"] == "CC BY-SA 4.0"
        assert document["attribution"] == "Wikipedia contributors (CC BY-SA 4.0)"
        assert document["revision_id"] == deck.revision_id

    def test_a_document_without_attribution_is_not_written(self):
        """Share-alike is the one failure that is not a quality problem, and `save_document`
        is the last place anyone can still stop it."""
        deck = one_chapter()
        deck.attribution = ""
        document = build_document(deck)
        with pytest.raises(ValueError, match="attribution"):
            save_document(document, Path(tempfile.mkdtemp()) / "x.json")

    def test_writing_creates_the_directory_and_valid_json(self):
        directory = Path(tempfile.mkdtemp()) / "nested" / "deeper"
        deck = one_chapter()
        deck.attribution = "Wikipedia contributors"
        path = save_document(build_document(deck), directory / "maria.json")
        assert json.loads(path.read_text())["slug"] == deck.slug


# --- images -----------------------------------------------------------------------


class TestImages:
    def test_the_planners_image_wins_and_is_reduced_to_three_fields(self):
        deck = one_chapter()
        deck.chapters[0].image = {
            "url": "https://upload.example/full.jpg",
            "thumb_url": "https://upload.example/thumb.jpg",
            "caption": "Maria, 1555",
            "attribution": "Somebody Else",
            "width": 4000,
        }
        image = build_document(deck)["chapters"][0]["image"]
        assert sorted(image) == ["attribution", "caption", "url"]
        assert image["url"] == "https://upload.example/thumb.jpg", "a deck is read on a phone"
        assert image["attribution"] == "Somebody Else"
        assert "width" not in image

    def test_a_chapter_with_no_image_of_its_own_takes_the_sections(self):
        deck = one_chapter(
            images=[ImageRef(title="File:Madrid.jpg", section="Early life",
                              url="https://e/madrid.jpg", thumb_url="https://e/madrid-t.jpg",
                              caption="Madrid", attribution="Wikimedia")]
        )
        document = build_document(deck)
        assert document["chapters"][0]["image"] is None
        assert document["chapters"][1]["image"]["url"] == "https://e/madrid-t.jpg"

    def test_an_image_always_carries_attribution_even_when_its_caption_is_empty(self):
        deck = one_chapter(
            images=[ImageRef(title="File:x.jpg", section="Early life", url="https://e/x.jpg")]
        )
        deck.attribution = "Wikipedia contributors (CC BY-SA 4.0)"
        image = chapter_image(deck, deck.chapters[1])
        assert image["caption"] == ""
        assert image["attribution"] == deck.attribution

    def test_an_unresolved_image_title_is_not_published(self):
        """A caption and a credit line for a URL that never resolved would render a hole."""
        deck = one_chapter(images=[ImageRef(title="File:gone.jpg", section="Early life")])
        assert chapter_image(deck, deck.chapters[1]) is None

    def test_a_chapter_named_with_a_url_that_is_only_a_thumb_still_publishes(self):
        deck = one_chapter()
        deck.chapters[0].image = {"thumb_url": "https://e/t.jpg", "caption": "thumb only"}
        assert chapter_image(deck, deck.chapters[0])["url"] == "https://e/t.jpg"


# --- tracking ---------------------------------------------------------------------


class TestTracking:
    def test_the_repair_report_is_believed_about_what_was_planned(self):
        """A deck of 28 that began with 30 must not be reported as a clean 28: coverage_loss
        is stage 9's measure of what Rule 1 costs, and it would read as zero."""
        deck = deck_for([("Beginnings", "Lead", [(1, 1), (2, 2)])])
        tracking = tracking_from(deck, repair=repair_report(cards_final=2))
        assert (tracking.cards_planned, tracking.cards_final, tracking.cards_dropped) == (3, 2, 1)
        assert tracking.first_pass_cards == 2
        assert tracking.coverage_loss == pytest.approx(round(1 / 3, 4))

    def test_the_dropped_cards_codecs_are_the_mix_not_everything_the_judge_saw(self):
        """Spec 9.3 defines failure_code_mix over dropped cards. Adding the judge's codes on
        top would count the same stumble twice — once before repair, once after."""
        deck = deck_for([("Beginnings", "Lead", [(1, 1), (2, 2)])])
        tracking = tracking_from(
            deck, judge=judge_report(), repair=repair_report(cards_final=2)
        )
        assert tracking.failure_codes == {"UNINTRODUCED_DEFINITE": 1, "UNRESOLVED_ENTITY": 1}

    def test_without_a_repair_report_the_judges_failing_cards_explain_the_deck(self):
        deck = deck_for([("Beginnings", "Lead", [(1, 1), (2, 2)])])
        tracking = tracking_from(deck, judge=judge_report())
        assert tracking.cards_planned == tracking.cards_final == 2
        assert tracking.first_pass_cards == 1
        assert tracking.failure_codes == {"OPENING_PRONOUN": 1}

    def test_with_neither_report_the_validator_is_translated_into_spec_codes(self):
        deck = deck_for([("Beginnings", "Lead", [(1, 1), (2, 2), (3, 3)])])
        deck.problems.items = []
        deck.problems.add("E-CARD-005", "opens with a connective", card_index=2)
        deck.problems.add("E-CARD-005", "opens with a connective", card_index=3)
        deck.problems.add("E-CARD-006", "fewer cards than the minimum")
        assert codes_from_problems(deck) == {"OPENING_CONNECTIVE": 2}
        assert tracking_from(deck).failure_codes == {"OPENING_CONNECTIVE": 2}

    def test_tally_codes_accepts_whatever_shape_a_stage_wrote(self):
        assert tally_codes({"FRAGMENT": 2}, [{"codes": ["FRAGMENT"]}], [{"passes": True}]) == {
            "FRAGMENT": 3
        }

    def test_an_empty_deck_counts_as_zero_rather_than_a_negative_coverage_loss(self):
        deck = deck_for([("Beginnings", "Lead", [(1, 1)])])
        deck.chapters = []
        tracking = tracking_from(deck, repair=repair_report(cards_planned=0, cards_final=0,
                                                            cards_dropped=0))
        assert tracking.coverage_loss == 0.0 and tracking.outcome == "discarded"


class TestOutcome:
    def test_only_four_outcomes_exist(self):
        deck = one_chapter()
        for report, quality in ((None, None), (repair_report(), None),
                                (repair_report(status="review_queue"), None),
                                (repair_report(status="truncated"), None)):
            assert outcome_for(deck, repair=report, quality=quality) in OUTCOMES

    def test_an_empty_deck_is_discarded_before_anything_else_is_considered(self):
        deck = one_chapter()
        deck.chapters = []
        assert outcome_for(deck, repair=repair_report(status="truncated")) == "discarded"

    def test_a_truncation_outranks_a_quality_failure(self):
        """Stage 9 counts truncations. If a low quality score hid one, the cost of Rule 1 —
        the number the whole diagnostic stage exists to measure — would go missing exactly
        when decks get worse."""
        deck = one_chapter()
        assert outcome_for(deck, repair=repair_report(status="truncated", cards_final=2),
                           quality={"passed": False}) == "truncated"

    def test_a_deck_with_errors_goes_to_the_review_queue(self):
        deck = one_chapter()
        deck.problems.add("E-CARD-011", "fragment", card_index=1)
        assert outcome_for(deck) == "review_queue"

    def test_a_deck_the_repair_loop_could_not_verify_goes_to_the_review_queue(self):
        """`structurally clean` is not `comprehensible`, and the loop is the only stage that
        knows it re-judged or did not."""
        deck = one_chapter()
        assert outcome_for(deck, repair=repair_report(status="review_queue", cards_final=2)) == (
            "review_queue"
        )

    def test_a_deck_below_the_quality_threshold_goes_to_the_review_queue(self):
        deck = one_chapter()
        assert outcome_for(deck, quality={"passed": False}) == "review_queue"

    def test_a_truncated_but_clean_deck_still_publishes(self):
        """Truncating is what you do instead of discarding; the cost is reported, not
        punished. This is why `passed` is `outcome in PUBLISHABLE` and not a boolean."""
        deck = one_chapter()
        document = build_document(deck, repair=repair_report(status="truncated", cards_final=2))
        assert document["validation"]["tracking"]["outcome"] == "truncated"
        assert document["validation"]["passed"] is True
        assert set(PUBLISHABLE) <= set(OUTCOMES)

    def test_the_dropped_cards_alone_do_not_make_a_deck_unpublishable(self):
        deck = one_chapter()
        document = build_document(deck, repair=repair_report(cards_final=2))
        assert document["validation"]["passed"] is True


class TestStaleReports:
    def test_a_repair_report_about_another_generation_of_the_deck_is_named(self):
        deck = deck_for([("Beginnings", "Lead", [(1, 1), (2, 2), (3, 3)])])
        assert "this deck has 3" in stale_reason(repair_report(cards_final=2), deck)
        assert stale_reason(repair_report(cards_final=3), deck) == ""

    def test_a_report_that_says_nothing_about_card_count_is_not_contradicted(self):
        deck = one_chapter()
        assert stale_reason({"status": "published"}, deck) == ""
        assert stale_reason(None, deck) == ""

    def test_the_quality_report_is_checked_against_the_cards_it_scored(self):
        deck = deck_for([("Beginnings", "Lead", [(1, 1), (2, 2), (3, 3)])])
        assert "2 cards" in stale_reason({"cards": 2, "passed": True}, deck, cards_key="cards")


# --- the CLI ----------------------------------------------------------------------


class TestPublishCli:
    def write_deck(self, tmp_path, ranges=((1, 1), (2, 2), (3, 3)), *, reports=None):
        directory = tmp_path / "decks" / "maria"
        directory.mkdir(parents=True)
        article = article_from_wikitext(
            ARTICLE, title="Maria of Austria", revision_id="r1", url="https://en.wikipedia.org/x"
        )
        save_article(article, directory / "article.json")
        deck = deck_for([("Beginnings", "Lead", list(ranges))])
        (directory / "deck.json").write_text(
            json.dumps(deck.to_dict(), ensure_ascii=False), encoding="utf-8"
        )
        for name, payload in (reports or {}).items():
            (directory / name).write_text(json.dumps(payload), encoding="utf-8")
        return directory / "deck.json", directory

    def override(self, tmp_path, *, events=None, published=None) -> Path:
        """`publish` re-validates with the live config, so the fixture's lowered minimums have
        to be passed the way a real run would — and every path is pinned inside tmp_path so a
        test can never write into the repository's own out/ directory."""
        paths: dict = {"events_log": str(events or (tmp_path / "events.jsonl"))}
        if published is not None:
            paths["published_dir"] = str(published)
        path = tmp_path / "override.yaml"
        path.write_text(
            yaml.safe_dump({
                "paths": paths,
                "cards": {"target_min_cards": 2, "chapter_min": 1, "target_max_cards": 40},
            }),
            encoding="utf-8",
        )
        return path

    def publish(self, tmp_path, deck_path, *extra, events=None, published=None):
        return main(
            ["--offline", "--override",
             str(self.override(tmp_path, events=events, published=published)),
             "publish", str(deck_path), *extra]
        )

    def test_publishing_writes_slug_json_and_prints_the_summary(self, tmp_path, capsys):
        deck_path, _ = self.write_deck(tmp_path)
        out = tmp_path / "pub"
        assert self.publish(tmp_path, deck_path, "--out", str(out)) == 0
        written = json.loads((out / "maria-of-austria.json").read_text())
        assert written["validation"]["passed"] is True
        assert written["chapters"][0]["cards"][0]["text"]
        summary = capsys.readouterr().out
        assert "PUBLISHED" in summary and "outcome:" in summary

    def test_the_default_output_directory_is_the_published_one(self, tmp_path):
        """No --out means `paths.published_dir`, so a full run needs no flags and there is one
        place the app is served from."""
        deck_path, _ = self.write_deck(tmp_path)
        published = tmp_path / "served"
        assert self.publish(tmp_path, deck_path, published=published) == 0
        assert (published / "maria-of-austria.json").exists()

    def test_a_deck_below_the_quality_threshold_is_not_written_to_the_public_directory(
        self, tmp_path, capsys
    ):
        deck_path, directory = self.write_deck(tmp_path, reports={"quality.json": {
            "scores": {"arc": 2, "flow": 2, "hook": 2, "redundancy": 2},
            "overall": 2.0, "min_score": 6.0, "passed": False, "cards": 3,
        }})
        published = tmp_path / "served"
        assert self.publish(tmp_path, deck_path, published=published) == 1
        assert not published.exists(), "the published directory is what the app serves"
        queued = json.loads((directory / "review-queue.json").read_text())
        assert queued["validation"]["passed"] is False
        assert queued["validation"]["tracking"]["outcome"] == "review_queue"
        assert "quality 2.0 below 6.0" in capsys.readouterr().out

    def test_a_stale_report_is_ignored_out_loud(self, tmp_path, capsys):
        """Publishing deck.json with the repaired deck's repair.json beside it would paste
        someone else's counters onto this document."""
        deck_path, directory = self.write_deck(tmp_path)
        (directory / "repair.json").write_text(json.dumps(repair_report(cards_final=1)))
        out = tmp_path / "pub"
        assert self.publish(tmp_path, deck_path, "--out", str(out)) == 0
        err = capsys.readouterr().err
        assert "ignoring repair report" in err and "this deck has 3" in err
        tracking = json.loads((out / "maria-of-austria.json").read_text())
        assert tracking["validation"]["tracking"]["cards_planned"] == 3

    def test_the_run_emits_one_outcome_and_it_is_the_documents_own(self, tmp_path):
        deck_path, directory = self.write_deck(tmp_path)
        events = tmp_path / "events.jsonl"
        (directory / "repair.json").write_text(
            json.dumps(repair_report(status="truncated", cards_final=3))
        )
        self.publish(tmp_path, deck_path, "--out", str(tmp_path / "pub"), events=events)
        rows = [json.loads(line) for line in events.read_text().splitlines()]
        outcomes = [row for row in rows if row["event"] == "deck_outcome"]
        assert len(outcomes) == 1 and outcomes[0]["stage"] == "output"
        assert outcomes[0]["outcome"] == "truncated"
        assert outcomes[0]["cards_final"] == 3
        assert outcomes[0]["failure_codes"] == {"UNINTRODUCED_DEFINITE": 1, "UNRESOLVED_ENTITY": 1}

    def test_json_mode_prints_the_document(self, tmp_path, capsys):
        deck_path, _ = self.write_deck(tmp_path)
        assert self.publish(tmp_path, deck_path, "--out", str(tmp_path / "p"), "--json") == 0
        assert json.loads(capsys.readouterr().out)["slug"] == "maria-of-austria"

    def test_a_deck_that_cannot_be_read_is_an_error(self, tmp_path, capsys):
        assert main(["--offline", "publish", str(tmp_path / "nope.json")]) == 1
        assert "cannot load deck" in capsys.readouterr().err

    def test_a_missing_sibling_report_is_not_an_error(self, tmp_path, capsys):
        """`publish` after a hand-edited deck.json is a normal thing to do; stages 5-7 are
        optional inputs, and the summary says out loud which one was skipped."""
        deck_path, _ = self.write_deck(tmp_path)
        assert self.publish(tmp_path, deck_path, "--out", str(tmp_path / "p")) == 0
        assert "no quality.json" in capsys.readouterr().out
        assert read_json(tmp_path / "absent.json") is None
