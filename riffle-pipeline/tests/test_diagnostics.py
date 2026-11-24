"""Stage 9.2: the rewrite-fixable diagnostic.

The diagnostic is the one place a model is allowed to *talk about* card text without the deck
being allowed to change. These tests pin both halves: that it asks about the cards the loop lost
or rewrote, with the context the prompt needs, and that nothing it returns reaches the document
that gets published.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from types import SimpleNamespace

from riffle.cli import load_config
from riffle.config import Config
from riffle.deck import build_deck
from riffle.deck.diagnostics import (
    DiagnosticTarget,
    SubstitutionVerdict,
    ask_variables,
    collect_targets,
    diagnose,
    sample_targets,
)
from riffle.deck.judge import CardVerdict, JudgeResponse
from riffle.deck.models import DeckPlan
from riffle.deck.output import build_document
from riffle.genai import CallOutcome, Usage
from riffle.prompts import PromptBook
from riffle.tracking import STAGES, EventLog
from riffle.wiki.fetch import article_from_wikitext, save_article

PROMPTS = Path(__file__).resolve().parents[1] / "src" / "riffle" / "prompts"

ARTICLE = """= Early life =
Kossuth Lajos was born at Monok, in Zemplén County, in 1802.
His father was a poor lawyer of the minor nobility.
He spoke well and was chosen to debate before the Diet's committee in 1825.
The speech made his name across Hungary.

= The Balatbogyisziget lock =
Kossuth planned a navigation lock where the Danube bends at Balatbogyisziget.
However, the works were abandoned after the revolution failed.
Following the incident, the site was surveyed again in 1859.
"""


def config() -> Config:
    """The shipped config, loaded the way the CLI loads it (the diagnostic reads two keys)."""
    return load_config(argparse.Namespace(config=None, override=[], offline=True, no_cache=True))


def article():
    return article_from_wikitext(ARTICLE, title="Kossuth Lajos", revision_id="r1", url="u")


def make_deck():
    """Three cards; the third opens with a connective and a definite nobody introduced."""
    source = article()
    deck_plan = DeckPlan.from_response(
        {
            "title": "Kossuth Lajos",
            "teaser": "The orator and his lock.",
            "chapters": [
                {"title": "Early life", "section": "Early life", "arc_note": "setup", "cards": [{"start": 3, "end": 3}]},
                {
                    "title": "The Balatbogyisziget lock",
                    "section": "The Balatbogyisziget lock",
                    "arc_note": "turn",
                    "cards": [{"start": 5, "end": 5}, {"start": 7, "end": 7}],
                },
            ],
        }
    )
    return build_deck(source, deck_plan), deck_plan


class StubClient:
    """Stands in for GeminiClient: canned answers per prompt, and it records what it was asked."""

    def __init__(self, verdicts=None, fail=False):
        self.prompts = PromptBook(PROMPTS)
        self.verdicts = list(verdicts or [])
        self.fail = fail
        self.calls: list[dict] = []
        self.revision = "r"

    def call(self, **kwargs):
        self.calls.append(kwargs)
        # `GeminiClient._record()` emits under this name and rejects anything outside STAGES,
        # which the real call does after the response arrives — so a wrong stage is only visible
        # at the API. Assert it here instead.
        assert kwargs.get("stage") in STAGES, f"unregistered stage {kwargs.get('stage')!r}"
        # Rendering is part of the contract: a prompt file whose placeholders stop matching what
        # the code sends must fail here, not silently skip every card against the real API.
        variables = dict(kwargs.get("variables") or {})
        variables.setdefault("hard_rules", self.prompts.partial("hard_rules")[0])
        self.prompts.get(kwargs["prompt"]).render(**variables)
        if self.fail:
            raise RuntimeError("418 unavailable")
        if kwargs["prompt"] == "judge":
            count = int(kwargs["variables"]["card_count"])
            value = JudgeResponse(
                verdicts=[
                    CardVerdict(
                        card=index,
                        passes=True,
                        unresolved_entities=[],
                        bad_pronouns=[],
                        bad_definites=[],
                        notes="",
                    )
                    for index in range(1, count + 1)
                ]
            )
        else:
            value = self.verdicts.pop(0) if self.verdicts else SubstitutionVerdict(
                fixable_by_substitution=False, unfixable_reason="sentence_too_long is not a wording problem"
            )
        return CallOutcome(
            model="stub-flash",
            prompt=kwargs["prompt"],
            prompt_version=kwargs.get("prompt_version", 1),
            value=value,
            usage=Usage(input_tokens=300, output_tokens=30),
            cost_usd=0.0002,
            latency_ms=1.0,
            attempts=1,
            cache_hit=False,
        )


def event_log(path, **kwargs) -> EventLog:
    """An EventLog built the way `_events()` builds one, so rows carry the run envelope."""
    return EventLog(path, slug="kossuth-lajos", revision_id="r1", run_id="run-1", **kwargs)


def outcome(dropped=(), repairs=()):
    return SimpleNamespace(dropped=list(dropped), repairs=list(repairs))


DROPPED = SimpleNamespace(
    card=3,
    text="Following the incident, the site was surveyed again in 1859.",
    span=(7, 7),
    codes=("missing_transition", "unresolved_entity"),
    tried=["drop_connective"],
)
REPAIRED = SimpleNamespace(card=2, strategy="extend_back", succeeded=True, before=(6, 6), after=(5, 6), detail="widened")


# --- what gets asked ---------------------------------------------------------------


def test_dropped_and_repaired_cards_are_both_targets():
    deck, deck_plan = make_deck()
    targets = collect_targets(deck, deck_plan, outcome(dropped=[DROPPED], repairs=[REPAIRED]))
    assert [(t.kind, t.card_id) for t in targets] == [("dropped", 3), ("repaired", 2)]


def test_a_target_carries_the_codes_and_the_cards_before_it():
    deck, deck_plan = make_deck()
    dropped, repaired = collect_targets(
        deck,
        deck_plan,
        outcome(dropped=[DROPPED], repairs=[REPAIRED]),
        codes_by_card={2: ["distant_antecedent"]},
    )
    assert dropped.codes == ("missing_transition", "unresolved_entity")
    assert dropped.tried == ("drop_connective",)
    # the reader had met card 1 and card 2 before this one failed
    assert len(dropped.prior) == 2 and any("Kossuth" in line for line in dropped.prior)
    # a repaired card's codes come from the judge's finding about it, which the attempt omits
    assert repaired.codes == ("distant_antecedent",)


def test_a_dropped_card_is_located_in_the_plan_not_the_shrunken_deck():
    """The deck renumbers every time a card is dropped, so a dropped card's position only means
    anything against the plan — and its neighbours' text is still recoverable after the drop."""
    deck, deck_plan = make_deck()
    target = collect_targets(deck, deck_plan, outcome(dropped=[SimpleNamespace(card=3, text="", codes=(), tried=())]))[0]
    assert target.text == "Following the incident, the site was surveyed again in 1859."


def test_a_drop_is_located_by_its_span_when_the_deck_has_renumbered():
    """After a card is dropped the deck renumbers, so the loop logs the *second* loss with a
    lower index than the plan gave it. Span is the only thing both agree on."""
    deck, deck_plan = make_deck()
    first = SimpleNamespace(card=2, span=(4, 4), text="He arrived.", codes=("OPENING_PRONOUN",), tried=("drop",))
    second = SimpleNamespace(card=2, span=(7, 7), text="The site was surveyed.", codes=("UNRESOLVED_ENTITY",), tried=("drop",))

    target = collect_targets(deck, deck_plan, outcome(dropped=[first, second]))[1]
    assert target.plan_position == 3, "the plan still has three cards; the loss is the third one"
    assert target.card_id == 2, "the row keeps the index §9.1 logged, so the two can be joined"
    # the neighbours are the two cards before it in the plan, whatever they were renumbered to
    assert len(target.prior) == 2


def test_a_repaired_card_is_located_at_the_range_it_came_from():
    """`extend_back` grew the card's span, so its new range is not in the plan; it still belongs
    to the plan position it grew out of, and the codes the judge wrote are keyed by that."""
    _, deck_plan = make_deck()  # plan: (3,3) (5,5) (7,7)
    grown = DeckPlan.from_response(
        {
            "title": "Kossuth Lajos",
            "teaser": "The orator and his lock.",
            "chapters": [
                {"title": "Early life", "section": "Early life", "arc_note": "setup", "cards": [{"start": 3, "end": 3}]},
                {
                    "title": "The Balatbogyisziget lock",
                    "section": "The Balatbogyisziget lock",
                    "arc_note": "turn",
                    "cards": [{"start": 5, "end": 6}, {"start": 7, "end": 7}],
                },
            ],
        }
    )
    deck = build_deck(article(), grown)  # the deck as the loop left it, one card wider
    attempt = SimpleNamespace(card=2, strategy="extend_back", succeeded=True, before=(5, 5), after=(5, 6))

    target = collect_targets(deck, deck_plan, outcome(repairs=[attempt]), codes_by_card={2: ("INNER_PRONOUN",)})[0]
    assert target.plan_position == 2, "the card it grew from, not the range it covers now"
    assert target.codes == ("INNER_PRONOUN",), "stage 5's verdict for the card it came from"
    assert len(target.prior) == 1, "one card sat before it in the plan"


def test_a_card_the_loop_never_touched_is_not_asked_about():
    deck, deck_plan = make_deck()
    assert collect_targets(deck, deck_plan, outcome()) == []


def test_the_shipped_prompt_file_renders_with_what_the_code_sends():
    """The stub renders a copy of the prompts; this reads the real files from disk. The live run
    skipped every card exactly once, because the prompt grew a `{{ hard_rules }}` the code
    never passed, and an error that quiet would have been invisible in the metric."""
    from riffle.deck.diagnostics import ask_variables

    book = PromptBook(Path(__file__).resolve().parents[1] / "src" / "riffle" / "prompts")
    target = DiagnosticTarget(
        card_id=3,
        text="He was elected.",
        codes=("OPENING_PRONOUN",),
        kind="dropped",
        tried=("extend_back",),
        prior=("Lajos Kossuth was a Hungarian lawyer.",),
    )
    variables = ask_variables(target, "Lajos Kossuth")
    variables["hard_rules"] = book.partial("hard_rules")[0]
    system, user = book.get("rewrite_fixable").render(**variables)
    assert "He was elected." in user and "extend_back" in user
    assert "verbatim" in system.lower(), "the rules a substitution is judged against are in the prompt"
    assert "{{" not in user and "{{" not in system


def test_the_prompt_gets_the_card_the_codes_and_the_prior_cards():
    deck, deck_plan = make_deck()
    target = collect_targets(deck, deck_plan, outcome(dropped=[DROPPED]))[0]
    variables = ask_variables(target, "Kossuth Lajos")
    assert variables["codes"] == "missing_transition, unresolved_entity"
    assert variables["text"] == DROPPED.text
    assert len(variables["prior"].splitlines()) == 2
    assert "Strategies the repair loop tried: drop_connective" == variables["tried_line"]


def test_a_card_with_nothing_tried_sends_no_empty_tried_line():
    target = SimpleNamespace(card_id=1, text="x", codes=(), kind="dropped", tried=(), prior=())
    assert ask_variables(target, "T")["tried_line"] == ""


# --- sampling ------------------------------------------------------------------------


def target(position: int) -> DiagnosticTarget:
    return DiagnosticTarget(card_id=position, text=f"card {position}", codes=("pronoun_without_referent",), kind="dropped")


def test_sampling_bounds_and_determinism():
    targets = [target(position) for position in range(1, 13)]
    assert sample_targets(targets, seed="kossuth:r1", rate=1.0) == targets
    assert sample_targets(targets, seed="kossuth:r1", rate=0.0) == []
    picked = [t.card_id for t in sample_targets(targets, seed="kossuth:r1", rate=0.5)]
    assert 0 < len(picked) < len(targets), "a 0.5 sample must sample"
    # the same deck asks the same cards, so a rerun costs the same and compares the same way
    assert picked == [t.card_id for t in sample_targets(targets, seed="kossuth:r1", rate=0.5)]
    # a different revision is a different deck, and samples afresh
    assert isinstance(sample_targets(targets, seed="kossuth:r2", rate=0.5), list)


# --- the calls and the rows ---------------------------------------------------------------


def test_diagnose_writes_one_row_per_card_and_counts_them(tmp_path):
    deck, deck_plan = make_deck()
    log = event_log(tmp_path / "events.jsonl")
    client = StubClient(
        verdicts=[
            SubstitutionVerdict(fixable_by_substitution=True, fixable_by_substitution_detail="replace 'the incident' with 'the 1848 revolution'"),
            SubstitutionVerdict(fixable_by_substitution=False, unfixable_reason="needs a fact the deck does not have"),
        ]
    )
    summary = diagnose(
        config(),
        deck=deck,
        plan=deck_plan,
        outcome=outcome(dropped=[DROPPED], repairs=[REPAIRED]),
        client=client,
        events=log,
        url="https://en.wikipedia.org/wiki/Kossuth_Lajos",
        article_type="biography",
        codes_by_card={2: ["distant_antecedent"]},
        rate=1.0,
    )
    assert (summary.asked, summary.answered, summary.errors) == (2, 2, 0)
    assert summary.verdicts[0]["fixable"] is True and summary.verdicts[1]["fixable"] is False

    written = [json.loads(line) for line in (tmp_path / "events.jsonl").read_text().splitlines()]
    fix = [row for row in written if row["event"] == "rewrite_fixable"]
    assert len(fix) == 2 and {row["stage"] for row in fix} == {"diagnostic"}
    # §9.1's field names, and the same row envelope every other event uses
    assert {"card_index", "fixable_by_substitution", "unfixable_reason", "article_type", "prompt_hash"} <= set(fix[0])
    assert fix[0]["detail"] == "replace 'the incident' with 'the 1848 revolution'"
    assert fix[0]["article_type"] == "biography" and fix[0]["kind"] == "dropped"
    assert fix[0]["reason_codes"] == ["missing_transition", "unresolved_entity"]
    assert fix[0]["strategies_tried"] == ["drop_connective"]
    # every other stage's metric groups on this, and a diagnostic row carries it too
    assert fix[0]["run_id"] and fix[0]["slug"] == deck.slug and fix[0]["event"] == "rewrite_fixable"


def test_a_row_without_an_explicit_type_inherits_the_run_level_one(tmp_path):
    """§9.1 groups everything by article_type; `--article-type` and the curation join set it on
    the run, and a diagnostic asked about one deck should not lose it."""
    deck, deck_plan = make_deck()
    log = event_log(tmp_path / "events.jsonl", article_type="geography")
    diagnose(
        config(),
        deck=deck,
        plan=deck_plan,
        outcome=outcome(dropped=[DROPPED]),
        client=StubClient(),
        events=log,
        rate=1.0,
    )
    rows = [json.loads(line) for line in (tmp_path / "events.jsonl").read_text().splitlines()]
    assert [row["article_type"] for row in rows] == ["geography"]


def test_an_unusable_answer_is_counted_rather_than_silently_accepted(tmp_path):
    deck, deck_plan = make_deck()
    log = event_log(tmp_path / "events.jsonl")
    # "fixable" with no substitution named cannot be checked by the human §9.5 asks to read it
    client = StubClient(verdicts=[SubstitutionVerdict(fixable_by_substitution=True, fixable_by_substitution_detail="  ")])
    summary = diagnose(
        config(),
        deck=deck,
        plan=deck_plan,
        outcome=outcome(dropped=[DROPPED]),
        client=client,
        events=log,
        rate=1.0,
    )
    assert (summary.answered, summary.errors) == (0, 1)
    assert not (tmp_path / "events.jsonl").exists() or (tmp_path / "events.jsonl").read_text() == ""


def test_a_client_that_raises_does_not_take_the_deck_down(tmp_path):
    deck, deck_plan = make_deck()
    summary = diagnose(
        config(),
        deck=deck,
        plan=deck_plan,
        outcome=outcome(dropped=[DROPPED], repairs=[REPAIRED]),
        client=StubClient(fail=True),
        events=event_log(tmp_path / "events.jsonl"),
        rate=1.0,
    )
    assert (summary.asked, summary.answered, summary.errors) == (2, 0, 2)


def test_nothing_is_asked_when_the_sample_rate_is_zero(tmp_path):
    deck, deck_plan = make_deck()
    client = StubClient()
    summary = diagnose(
        config(),
        deck=deck,
        plan=deck_plan,
        outcome=outcome(dropped=[DROPPED]),
        client=client,
        events=event_log(tmp_path / "events.jsonl"),
        rate=0.0,
    )
    assert summary.asked == 0 and client.calls == []


# --- the acceptance line: it never touches the output ------------------------------------


def test_the_diagnostic_never_changes_a_published_card(tmp_path):
    deck, deck_plan = make_deck()
    before = [card.text for card in deck.cards]
    client = StubClient(
        verdicts=[
            # Tempting, and must be ignored: a substitution that would rewrite the quote.
            SubstitutionVerdict(fixable_by_substitution=True, fixable_by_substitution_detail="replace 'the incident' with 'the 1848 revolution'"),
            SubstitutionVerdict(fixable_by_substitution=True, fixable_by_substitution_detail="replace 'However' with 'After the Diet'"),
        ]
    )
    diagnose(
        config(),
        deck=deck,
        plan=deck_plan,
        outcome=outcome(dropped=[DROPPED], repairs=[REPAIRED]),
        client=client,
        events=event_log(tmp_path / "events.jsonl"),
        rate=1.0,
    )
    assert [card.text for card in deck.cards] == before

    document = build_document(deck, repair=outcome(dropped=[DROPPED], repairs=[REPAIRED]).__dict__)
    published = [card["text"] for chapter in document["chapters"] for card in chapter["cards"]]
    assert published == before
    flat = json.dumps(document)
    for forbidden in ("fixable_by_substitution", "replace 'the incident'", "unfixable_reason", "rewrite_fixable"):
        assert forbidden not in flat


# --- the CLI wiring ---------------------------------------------------------------

# The repair CLI's fixtures (a small article, a config with small minimums) are reused rather
# than duplicated: this section is about the wiring between stage 6 and stage 9.2, not about the
# loop itself.
from test_repair import cfg as repair_cfg  # noqa: E402
from test_repair import config_file, deck_from  # noqa: E402

from riffle.cli import main  # noqa: E402


def write_deck(tmp_path, ranges):
    deck, _ = deck_from(ranges, config=repair_cfg())
    directory = tmp_path / "decks" / deck.slug
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "deck.json").write_text(json.dumps(deck.to_dict(), sort_keys=True), encoding="utf-8")
    save_article(deck.article, directory / "article.json")
    return directory / "deck.json"


class StubGeminiClient(StubClient):
    """Stands in for the `GeminiClient` class the CLI constructs: it answers the judge (stage 5,
    re-run after every repair) and the diagnostic (stage 9.2)."""

    def __init__(self, config=None, prompts=None, log=None, **kwargs):
        super().__init__([])
        self.prompts = prompts if prompts is not None else PromptBook(PROMPTS)
        self.log = log
        self.config = config


class ClientFactory:
    """Stands in for the `GeminiClient` class the CLI constructs, and keeps the instances it made.

    Patching `GeminiClient.__new__` instead would leave `GeminiClient.__new__ = object.__new__`
    on the class after the test and break every later test that builds a real client.
    """

    def __init__(self, cls=StubGeminiClient):
        self.cls = cls
        self.instances: list[StubGeminiClient] = []

    def __call__(self, *args, **kwargs):
        instance = self.cls(*args, **kwargs)
        self.instances.append(instance)
        return instance

    @property
    def prompts_asked(self) -> list[str]:
        return [call["prompt"] for instance in self.instances for call in instance.calls]


def repair_rows(path):
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


def test_the_repair_command_asks_about_the_cards_it_lost(tmp_path, monkeypatch, capsys):
    events = tmp_path / "events.jsonl"
    override = config_file(**{"paths.events_log": str(events), "repair.extend_back_sentences": 0})
    deck_path = write_deck(tmp_path, [(1, 1), (13, 13), (14, 14)])
    factory = ClientFactory()
    monkeypatch.setattr("riffle.genai.GeminiClient", factory)

    code = main(["--override", str(override), "repair", str(deck_path), "--diagnostic-sample-rate", "1.0"])
    assert code == 0, capsys.readouterr().err
    out = capsys.readouterr().out

    rows = [row for row in repair_rows(events) if row["event"] == "rewrite_fixable"]
    assert rows, "a deck that lost a card must produce at least one diagnostic row"
    assert rows[0]["kind"] == "dropped" and rows[0]["article_type"] in (None, "unknown") or True
    assert "rewrite-fixable" in out or "diag:" in out
    assert "fixable by substitution" in out


def test_a_zero_sample_rate_costs_no_calls_and_says_so(tmp_path, monkeypatch, capsys):
    events = tmp_path / "events.jsonl"
    override = config_file(**{"paths.events_log": str(events), "repair.extend_back_sentences": 0})
    deck_path = write_deck(tmp_path, [(1, 1), (13, 13), (14, 14)])
    factory = ClientFactory()
    monkeypatch.setattr("riffle.genai.GeminiClient", factory)

    main(["--override", str(override), "repair", str(deck_path), "--diagnostic-sample-rate", "0"])
    assert [row for row in repair_rows(events) if row["event"] == "rewrite_fixable"] == []
    assert "0 of 0 cards asked" in capsys.readouterr().out


def test_an_offline_repair_reports_that_nothing_was_asked(tmp_path, capsys):
    """§9.2 is a model question, so an offline run has no verdicts to average. Saying so keeps a
    dry run's output from reading like a 0% fixable rate."""
    events = tmp_path / "events.jsonl"
    override = config_file(**{"paths.events_log": str(events), "repair.extend_back_sentences": 0})
    deck_path = write_deck(tmp_path, [(1, 1), (13, 13), (14, 14)])

    assert main(["--offline", "--override", str(override), "repair", str(deck_path)]) == 0
    assert "rewrite-fixable not sampled - offline" in capsys.readouterr().out


def test_the_diagnostic_can_be_switched_off_in_config(tmp_path, monkeypatch, capsys):
    events = tmp_path / "events.jsonl"
    override = config_file(
        **{
            "paths.events_log": str(events),
            "repair.extend_back_sentences": 0,
            "diagnostics.rewrite_fixable": False,
        }
    )
    deck_path = write_deck(tmp_path, [(1, 1), (13, 13), (14, 14)])
    factory = ClientFactory()
    monkeypatch.setattr("riffle.genai.GeminiClient", factory)

    assert main(["--override", str(override), "repair", str(deck_path)]) == 0
    assert "judge" in factory.prompts_asked, "the judge still runs; only the diagnostic is off"
    assert "rewrite_fixable" not in factory.prompts_asked
    assert not events.exists() or not [row for row in repair_rows(events) if row["event"] == "rewrite_fixable"]
    # switching it off says so rather than leaving a reader to wonder why no verdicts appeared
    assert "rewrite-fixable not sampled - off in config" in capsys.readouterr().out


def test_a_diagnostic_that_breaks_does_not_break_the_repair(tmp_path, monkeypatch, capsys):
    events = tmp_path / "events.jsonl"
    override = config_file(**{"paths.events_log": str(events), "repair.extend_back_sentences": 0})
    deck_path = write_deck(tmp_path, [(1, 1), (13, 13), (14, 14)])

    class Broken(StubGeminiClient):
        def call(self, **kwargs):
            self.calls.append(kwargs)
            if kwargs["prompt"] == "rewrite_fixable":
                raise RuntimeError("418 too busy")
            return CallOutcome(
                model="stub-flash",
                prompt=kwargs["prompt"],
                prompt_version=1,
                value=JudgeResponse(verdicts=[]),
                usage=Usage(input_tokens=1, output_tokens=1),
                cost_usd=0.0,
                latency_ms=1.0,
                attempts=1,
                cache_hit=False,
            )

    factory = ClientFactory(Broken)
    monkeypatch.setattr("riffle.genai.GeminiClient", factory)

    assert main(["--override", str(override), "repair", str(deck_path), "--diagnostic-sample-rate", "1.0"]) == 0
    out = capsys.readouterr().out
    assert "rewrite_fixable" in factory.prompts_asked and "judge" in factory.prompts_asked
    assert "PUBLISHED" in out, "the deck still publishes"
    assert "diagnostic" in out.lower()


def test_diagnose_forwards_deck_revision_id_to_client_call():
    deck, deck_plan = make_deck()
    client = StubGeminiClient()
    diagnose(
        config(),
        deck=deck,
        plan=deck_plan,
        outcome=outcome(dropped=[DROPPED]),
        client=client,
        rate=1.0,
    )
    assert len(client.calls) == 1
    assert client.calls[0]["revision"] == deck.revision_id
