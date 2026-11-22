"""Stage 6: the repair loop.

The loop's contract is narrow: try four strategies in order, re-validate the whole deck
after every change, and never write a card the article does not contain. These tests drive
each strategy, each refusal and both endgames (truncate, discard) over real spans, so a
"fix" that breaks a neighbour is caught here rather than in production.
"""

from __future__ import annotations

import argparse
import copy
import json
import tempfile
from pathlib import Path

import pytest
import yaml

from riffle.cli import load_config
from riffle.deck import build_deck, validate_deck
from riffle.deck.judge import FAILURE_BY_RULE, JudgedCard, JudgeResult
from riffle.deck.models import DeckPlan
from riffle.deck.repair import (
    REPAIRABLE_CODES,
    REFERENCE_CODES,
    Failure,
    Repairer,
    failures_from,
    repair_deck,
)
from riffle.tracking import FAILURE_CODES, EventLog
from riffle.wiki.fetch import article_from_wikitext

# A biography shaped so each strategy has somewhere to work:
#   S3   opens with a pronoun whose antecedent sits in the gap (extend_back)
#   S8   opens with a connective that needs its neighbour (drop, once it cannot be moved)
#   S13  needs "Perrenot", introduced at S10, too far back to merge (insert_intro)
#   S15  is a fragment with nothing to lean on (drop)
ARTICLE = """= Early life =
Maria of Austria married Philip II in 1548.
The marriage was political; Philip needed a Habsburg ally in the Low Countries.
She governed the Netherlands on his behalf for nine years.
The resignation letter reached Madrid in August 1576.
Maria retired to the Royal Monastery of Las Descalzas in 1581.

= Governance =
The council of state met weekly in Brussels.
The council deadlocked after the adviser Antonio Perrenot died in 1575.
However, the council's stalemate lasted until 1577.

= Death =
She died on 26 February 1603 at the monastery.
Antonio Perrenot had kept the household accounts since 1554.
Maria was buried at Las Descalzas beside her husband.
The funeral was attended by the whole court.
Perrenot's ledgers listed 432 paintings.
After the funeral.
However, the collection passed to Philip III two years later.
"""

# Sentence map, so a fixture can be read without counting lines:
#   1 marriage / 2 politics / 3 "She governed" (pronoun opener) / 4 resignation /
#   5 retirement / 6 council meets / 7 council deadlocks (introduces Perrenot) /
#   8 "However" (needs adjacency) / 9 "She died" / 10 Perrenot the accountant /
#   11 burial / 12 funeral / 13 Perrenot's ledgers / 14 fragment / 15 "However" again


def cfg(**overrides):
    """Config built the way the CLI builds it, with small thresholds so fixtures can be small.

    Chapter and card minimums are lowered, but never to zero: a deck the loop produces has
    to be publishable under the real gate shape, only with a shorter article.
    """
    values: dict = {}
    for key, value in copy.deepcopy(overrides).items():
        node = values
        parts = key.split(".")
        for part in parts[:-1]:
            node = node.setdefault(part, {})
        node[parts[-1]] = value
    values.setdefault("cards", {}).update({"target_min_cards": 1, "chapter_min": 1, "chapter_max": 8})
    values.setdefault("publishing", {}).update({"min_final_cards": 1, "min_cards_after_truncation": 1})
    directory = Path(tempfile.mkdtemp())
    path = directory / "repair-config.yaml"
    path.write_text(yaml.safe_dump(values), encoding="utf-8")
    return load_config(argparse.Namespace(config=None, override=[str(path)], offline=True, no_cache=True))


def article(wikitext=ARTICLE):
    return article_from_wikitext(wikitext, title="Maria of Austria", revision_id="r1", url="u")


def deck_from(ranges, *, wikitext=ARTICLE, title="Maria of Austria", config=None):
    """A deck over sentence ranges, chaptered the way the article chapters its sentences."""
    source = article(wikitext)
    chapters: list[dict] = []
    for start, end in ranges:
        section = source.by_id(start).section or source.sections[0].heading
        if not chapters or chapters[-1]["section"] != section:
            chapters.append({"title": section, "section": section, "arc_note": "setup", "cards": []})
        chapters[-1]["cards"].append({"start": start, "end": end})
    plan = DeckPlan.from_response({"title": title, "teaser": "The governor who resigned.", "chapters": chapters})
    deck = build_deck(source, plan)
    deck.problems = validate_deck(deck, config or cfg())
    return deck, plan


def verdicts(*cards_and_codes):
    """A judge report; `passes=False` with the given codes for each card listed."""
    return JudgeResult(
        verdicts=[
            JudgedCard(card=card, passes=False, codes=list(codes), evidence=[])
            for card, codes in cards_and_codes
        ],
        source="model",
    )


def verdict(card, codes, evidence=()):
    return JudgeResult(
        verdicts=[JudgedCard(card=card, passes=False, codes=list(codes), evidence=list(evidence))],
        source="model",
    )


def spans(deck):
    return [(card.start, card.end) for card in deck.cards]


def codes_on(deck, card_index):
    return {problem.rule_id for problem in deck.problems.items if problem.card_index == card_index}


def attempts_for(outcome, strategy, card=None):
    return [
        attempt
        for attempt in outcome.attempts
        if attempt.strategy == strategy and (card is None or attempt.card == card)
    ]


def events_of(log, name):
    path = Path(log.path)
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


# --- what goes into the loop ------------------------------------------------------------


class TestFailureSet:
    def test_errors_enter_the_loop_with_their_spec_code(self):
        deck, _ = deck_from([(1, 1), (8, 8), (14, 14)])
        failures = failures_from(deck, deck.problems)
        assert {failure.span for failure in failures} == {(8, 8), (14, 14)}
        by_span = {failure.span: failure for failure in failures}
        assert by_span[(8, 8)].codes == ["OPENING_CONNECTIVE"]
        assert by_span[(14, 14)].codes == ["FRAGMENT"]
        assert all(failure.caught_by == "deterministic" for failure in failures)
        assert set(by_span[(14, 14)].codes) <= set(FAILURE_CODES)

    def test_a_lone_flag_is_not_a_failure(self):
        """Stage 4 flags a definite as "a reader should look"; stage 5 decides. A regex
        false positive must not be able to cut a card out of the deck."""
        deck, _ = deck_from([(1, 1), (3, 3), (5, 5), (7, 7)])
        flags = [p for p in deck.problems.items if p.severity == "flag" and p.card_index]
        assert flags, "this deck has flagged definites"
        assert failures_from(deck, deck.problems) == []

    def test_a_flag_joining_a_judged_card_becomes_evidence(self):
        deck, _ = deck_from([(1, 1), (3, 3), (5, 5)])
        flagged = [p for p in deck.problems.items if p.rule_id == "W-CARD-022" and p.card_index == 2]
        assert flagged, "card 2 must carry a definite for this test"
        code = FAILURE_BY_RULE[flagged[0].rule_id]
        failure = failures_from(deck, deck.problems, verdict(2, [code]))[0]
        assert failure.caught_by == "judge" and failure.evidence

    def test_judge_verdicts_enter_on_their_own(self):
        deck, _ = deck_from([(1, 1), (11, 11), (13, 13)])
        failures = failures_from(deck, deck.problems, verdict(2, ["UNRESOLVED_ENTITY"], evidence=["the council"]))
        assert [failure.span for failure in failures] == [(11, 11)]
        assert failures[0].caught_by == "judge"

    def test_only_reader_test_codes_are_repairable(self):
        assert "RANGE_VIOLATION" not in REPAIRABLE_CODES  # a bad range is a bug, not a repair job
        assert REFERENCE_CODES <= REPAIRABLE_CODES


# --- strategy 1: extend_back -------------------------------------------------------------


class TestExtendBack:
    def test_a_pronoun_opener_is_fixed_by_swallowing_its_antecedent(self):
        deck, plan = deck_from([(1, 1), (3, 3), (5, 5)])
        assert "W-CARD-021" in codes_on(deck, 2)
        outcome = repair_deck(deck, plan, cfg())
        assert outcome.status == "published", outcome.to_dict()
        assert [attempt.strategy for attempt in outcome.repairs] == ["extend_back"]
        assert outcome.repairs[0].after == (2, 3)
        assert outcome.deck.cards[1].text.startswith("The marriage was political")

    def test_extension_is_refused_when_the_added_text_ignores_the_complaint(self):
        """The card leans on Perrenot (S10); pulling in S12 about a funeral fixes nothing.
        Validating is not the same as repairing."""
        deck, plan = deck_from([(1, 1), (9, 9), (11, 11), (13, 13), (15, 15)])
        outcome = repair_deck(deck, plan, cfg(**{"cards.max_sentences_per_card": 2}),
                              verdicts=(4, ["UNINTRODUCED_DEFINITE"]))
        extend = attempts_for(outcome, "extend_back", 4)
        assert extend and extend[0].succeeded is False
        assert "does not mention" in extend[0].detail

    def test_extension_stops_at_the_previous_card(self):
        """Taking a sentence the previous card already quotes would overlap ranges
        (E-CARD-004), so the strategy must refuse before building."""
        deck, plan = deck_from([(1, 2), (3, 3)])
        outcome = repair_deck(deck, plan, cfg())
        extend = attempts_for(outcome, "extend_back", 2)
        assert extend and extend[0].succeeded is False
        assert "adjacent" in extend[0].detail

    def test_extension_respects_the_word_budget(self):
        deck, plan = deck_from([(1, 1), (8, 8)])
        outcome = repair_deck(deck, plan, cfg(**{"cards.max_words_per_card": 6}))
        extend = attempts_for(outcome, "extend_back", 2)
        assert extend and extend[0].succeeded is False
        assert "budget" in extend[0].detail


# --- strategy 2: shift_start --------------------------------------------------------------


class TestShiftStart:
    def test_a_card_can_start_after_its_own_opener(self):
        """(8,9) opens with "However" and cannot extend back within the two-sentence cap,
        so the card loses the sentence that will not stand on its own."""
        deck, plan = deck_from([(1, 1), (6, 6), (8, 9)], config=cfg(**{"cards.max_sentences_per_card": 2}))
        assert "E-CARD-005" in codes_on(deck, 3)
        outcome = repair_deck(deck, plan, cfg(**{"cards.max_sentences_per_card": 2}))
        assert outcome.status == "published", outcome.to_dict()
        assert outcome.repairs[0].strategy == "shift_start"
        assert outcome.repairs[0].after == (9, 9)
        assert outcome.deck.cards[2].text.startswith("She died")

    def test_a_single_sentence_card_has_nothing_to_shift(self):
        deck, plan = deck_from([(1, 1), (13, 13), (14, 14)])
        shift = attempts_for(repair_deck(deck, plan, cfg()), "shift_start", 3)
        assert shift and shift[0].succeeded is False
        assert "single-sentence" in shift[0].detail


# --- strategy 3: insert_intro ---------------------------------------------------------------


class TestInsertIntro:
    def test_a_skipped_introduction_is_put_back_as_its_own_card(self):
        """S13 needs Perrenot, whom S10 introduced and the planner cut. S10 is too far back
        to merge (two-sentence cap), so the loop adds it as a card of its own."""
        deck, plan = deck_from([(1, 1), (9, 9), (13, 13), (15, 15)])
        config = cfg(**{"cards.max_sentences_per_card": 2})
        outcome = repair_deck(deck, plan, config, verdicts=(3, ["UNINTRODUCED_DEFINITE"]))
        assert outcome.status == "published", outcome.to_dict()
        assert [attempt.strategy for attempt in outcome.repairs] == ["insert_intro"]
        assert (10, 10) in spans(outcome.deck)
        inserted = spans(outcome.deck).index((10, 10))
        assert spans(outcome.deck)[inserted + 1] == (13, 13)
        assert "Antonio Perrenot" in outcome.deck.cards[inserted].text

    def test_the_introducer_comes_from_the_article_not_from_the_model(self):
        deck, plan = deck_from([(1, 1), (9, 9), (13, 13), (15, 15)])
        outcome = repair_deck(
            deck, plan, cfg(**{"cards.max_sentences_per_card": 2}),
            verdicts=(3, ["UNRESOLVED_ENTITY"]),
        )
        for card in outcome.deck.cards:
            assert card.text == article().text_for(card.start, card.end)

    def test_nothing_is_invented_when_the_referent_is_nowhere_in_range(self):
        deck, plan = deck_from([(1, 1), (14, 14)])
        outcome = repair_deck(deck, plan, cfg(), verdicts=(2, ["UNRESOLVED_ENTITY"]))
        insert = attempts_for(outcome, "insert_intro", 2)
        assert insert and insert[0].succeeded is False
        assert "no referent" in insert[0].detail


# --- strategy 4: drop --------------------------------------------------------------------


class TestDrop:
    def test_a_card_that_cannot_be_moved_is_removed(self):
        """S8 opens with "However" and its neighbour is already adjacent, so nothing can
        relocate the antecedent; the deck is better without the sentence."""
        deck, plan = deck_from([(1, 1), (7, 7), (8, 8), (11, 11)])
        assert "E-CARD-005" in codes_on(deck, 3)
        outcome = repair_deck(deck, plan, cfg())
        assert outcome.status == "published", outcome.to_dict()
        assert (8, 8) not in spans(outcome.deck)
        assert outcome.cards_dropped == 1
        assert outcome.dropped[0].span == (8, 8) and outcome.dropped[0].reason == "dropped"
        assert outcome.dropped[0].codes == ["OPENING_CONNECTIVE"]

    def test_dropping_the_first_card_is_refused(self):
        """Card 1 must start at S1 (E-CARD-008). Removing it would move card 2 into a
        position where it is illegal, which is a regression, not a repair."""
        deck, plan = deck_from([(2, 2), (3, 3), (5, 5), (11, 11)])
        failure = Failure(span=(2, 2), codes=["FRAGMENT"], caught_by="deterministic")
        outcome = Repairer(deck, plan, [failure], cfg()).run()
        drop = attempts_for(outcome, "drop", 1)
        assert drop and drop[0].succeeded is False
        assert "E-CARD-008" in drop[0].detail

    def test_dropping_a_card_the_next_card_depends_on_is_refused(self):
        """S8's "However" is only legal because S7 sits next to it. Removing S7 would
        strand S8, so the loop must see that coming."""
        deck, plan = deck_from([(1, 1), (7, 7), (8, 8), (11, 11)])
        failure = Failure(span=(7, 7), codes=["UNINTRODUCED_DEFINITE"], caught_by="judge", evidence=["the council"])
        outcome = Repairer(deck, plan, [failure], cfg()).run()
        drop = attempts_for(outcome, "drop", 2)
        assert drop and drop[0].succeeded is False
        assert "E-CARD-005" in drop[0].detail

    def test_a_judge_only_complaint_never_cuts_a_card(self):
        """Removal is the one irreversible strategy. If no validator agrees with the
        complaint, the card stays and the complaint is recorded instead."""
        deck, plan = deck_from([(1, 1), (11, 11), (13, 13)])
        outcome = repair_deck(deck, plan, cfg(), verdicts=(2, ["OPENING_PRONOUN"]))
        assert (11, 11) in spans(outcome.deck)
        assert outcome.status == "published"
        assert [failure.span for failure in outcome.kept] == [(11, 11)]
        drop = attempts_for(outcome, "drop", 2)
        assert drop and drop[0].succeeded is False and "no deterministic support" in drop[0].detail


# --- the loop -----------------------------------------------------------------------------


class TestLoop:
    def test_a_clean_deck_never_enters_a_strategy(self):
        clean = (
            "= Lead =\nMaria of Austria married Philip II in 1548.\n"
            "Philip needed a Habsburg ally in the Low Countries.\n\n"
            "== Reign ==\nMaria governed for Philip for nine years.\n"
        )
        deck, plan = deck_from([(1, 2), (3, 3)], wikitext=clean)
        assert not deck.problems.errors, [str(p) for p in deck.problems.errors]
        outcome = repair_deck(deck, plan, cfg())
        assert outcome.status == "published" and not outcome.attempts
        assert outcome.first_pass_cards == 2 and outcome.cards_dropped == 0

    def test_a_deck_the_judge_likes_is_returned_untouched(self):
        deck, plan = deck_from([(1, 1), (2, 2), (4, 4)])
        passed = JudgeResult(
            verdicts=[JudgedCard(card=i, passes=True) for i in range(1, deck.card_count + 1)], source="model"
        )
        outcome = repair_deck(deck, plan, cfg(), verdicts=passed)
        assert outcome.status == "published" and not outcome.attempts

    def test_strategies_are_tried_in_spec_order(self):
        deck, plan = deck_from([(1, 1), (6, 6), (8, 9)], config=cfg(**{"cards.max_sentences_per_card": 2}))
        order = [attempt.strategy for attempt in repair_deck(deck, plan, cfg(**{"cards.max_sentences_per_card": 2})).attempts]
        assert order == ["extend_back", "shift_start"]

    def test_iterations_are_capped(self):
        deck, plan = deck_from([(2, 2), (3, 3), (5, 5), (8, 8), (14, 14)])
        outcome = repair_deck(deck, plan, cfg(**{"repair.max_iterations": 2}))
        assert {attempt.iteration for attempt in outcome.attempts} <= {1, 2}

    def test_a_card_no_strategy_can_save_ends_in_truncation(self):
        """S14 is a fragment; extending it is blocked by its neighbour, shifting a
        one-sentence card is impossible, and dropping it strands S15's "However". The deck
        is cut at the last card that was sound."""
        deck, plan = deck_from([(1, 1), (13, 13), (14, 14), (15, 15)])
        outcome = repair_deck(deck, plan, cfg())
        assert outcome.status == "truncated", outcome.to_dict()
        assert spans(outcome.deck) == [(1, 1), (13, 13)]
        assert outcome.truncated_at == 2
        assert [card.span for card in outcome.deck.cards] == [(1, 1), (13, 13)]

    def test_a_deck_with_nothing_passing_is_discarded(self):
        deck, plan = deck_from([(1, 1), (13, 13), (14, 14), (15, 15)])
        outcome = repair_deck(deck, plan, cfg(**{"publishing.min_cards_after_truncation": 50}))
        assert outcome.status == "discarded", outcome.to_dict()
        assert outcome.deck.card_count >= 1  # discarding is a decision, not a mutation

    def test_rejudge_is_asked_before_each_further_iteration(self):
        deck, plan = deck_from([(1, 1), (13, 13), (14, 14), (15, 15)])
        seen: list[int] = []

        def rejudge(current):
            seen.append(current.card_count)
            return None

        repair_deck(deck, plan, cfg(), rejudge=rejudge)
        assert seen, "the loop re-reads the deck between iterations"

    def test_a_repaired_card_that_fails_again_is_worked_on_again(self):
        """The second iteration must act on the card's *new* range, not the one the judge
        saw, and a card the re-judge clears must not be touched again."""
        deck, plan = deck_from([(1, 1), (8, 8)])
        second = verdict(2, ["OPENING_CONNECTIVE"], evidence=["However"])
        calls = [second, None]

        def rejudge(current):
            return calls.pop(0) if calls else None

        outcome = Repairer(deck, plan, failures_from(deck, validate_deck(deck, cfg()), second), cfg(), rejudge=rejudge).run()
        assert [attempt.iteration for attempt in outcome.repairs] == [1, 2]
        assert outcome.repairs[1].before == (7, 8), "the second repair starts from where the first left off"

    def test_first_pass_cards_counts_clean_cards_before_any_repair(self):
        deck, plan = deck_from([(1, 1), (8, 8), (14, 14)])
        failures = failures_from(deck, deck.problems)
        outcome = repair_deck(deck, plan, cfg())
        assert outcome.cards_planned == 3
        assert outcome.first_pass_cards == 3 - len(failures)


# --- what the loop records ------------------------------------------------------------------


class TestRecords:
    def test_every_attempt_is_logged_with_the_spec_fields(self):
        deck, plan = deck_from([(1, 1), (13, 13), (14, 14)])
        log = EventLog(Path(tempfile.mkdtemp()) / "events.jsonl", slug="maria", revision_id="r1")
        repair_deck(deck, plan, cfg(), events=log)
        rows = events_of(log, "repair_attempted")
        assert rows and all(row["stage"] == "repair" for row in rows)
        assert all({"card", "strategy", "succeeded", "iteration"} <= set(row) for row in rows)

    def test_a_dropped_card_records_the_strategies_it_tried(self):
        deck, plan = deck_from([(1, 1), (7, 7), (8, 8), (11, 11)])
        log = EventLog(Path(tempfile.mkdtemp()) / "events.jsonl", slug="maria", revision_id="r1")
        outcome = repair_deck(deck, plan, cfg(), events=log)
        rows = [row for row in events_of(log, "card_dropped") if row["event"] == "card_dropped"]
        assert rows[0]["strategies_tried"] == ["extend_back", "shift_start", "insert_intro", "drop"]
        assert rows[0]["sentence_range"] == [8, 8]
        assert outcome.dropped[0].text.startswith("However, the council")

    def test_repairs_land_on_the_deck_for_the_output_document(self):
        deck, plan = deck_from([(1, 1), (8, 8)])
        outcome = repair_deck(deck, plan, cfg())
        assert outcome.deck.repairs == [attempt.to_dict() for attempt in outcome.repairs]

    def test_success_rate_is_counted_per_strategy(self):
        deck, plan = deck_from([(1, 1), (8, 8)])
        rates = repair_deck(deck, plan, cfg()).success_rate_by_strategy()
        assert rates["extend_back"] == {"attempted": 1, "succeeded": 1}
        assert set(rates) == {"extend_back", "shift_start", "insert_intro", "drop"}

    def test_coverage_loss_is_final_over_planned(self):
        deck, plan = deck_from([(1, 1), (7, 7), (8, 8), (11, 11)])
        outcome = repair_deck(deck, plan, cfg())
        assert outcome.cards_planned == 4 and outcome.deck.card_count == 3
        assert outcome.coverage_loss == pytest.approx(0.25)

    def test_the_repaired_deck_still_validates(self):
        """The loop moves ranges; it does not write text. Whatever it produces has to
        survive stage 4 again, or the gate would only ever pass a deck it never touched."""
        deck, plan = deck_from([(1, 1), (3, 3), (8, 8), (13, 13), (15, 15)])
        config = cfg()
        outcome = repair_deck(deck, plan, config, verdicts=(4, ["UNINTRODUCED_DEFINITE"]))
        problems = validate_deck(outcome.deck, config)
        assert not problems.errors, [str(problem) for problem in problems.errors]
        for card in outcome.deck.cards:
            assert card.text == outcome.deck.article.text_for(card.start, card.end)

    def test_a_repair_never_requotes_a_sentence_that_is_already_a_card(self):
        deck, plan = deck_from([(1, 1), (3, 3), (8, 8), (13, 13), (14, 14)])
        outcome = repair_deck(deck, plan, cfg())
        ordered = spans(outcome.deck)
        for (a_start, a_end), (b_start, _) in zip(ordered, ordered[1:]):
            assert a_end < b_start

    def test_the_loop_does_not_mutate_the_plan_it_was_given(self):
        deck, plan = deck_from([(1, 1), (3, 3), (8, 8), (14, 14)])
        before = [chapter.cards for chapter in plan.chapters]
        repair_deck(deck, plan, cfg())
        assert [chapter.cards for chapter in plan.chapters] == before

    def test_the_journal_shape_is_json_serialisable(self):
        deck, plan = deck_from([(1, 1), (8, 8), (14, 14)])
        outcome = repair_deck(deck, plan, cfg())
        json.dumps(outcome.to_dict())
        assert outcome.to_dict()["success_rate_by_strategy"]["drop"]
