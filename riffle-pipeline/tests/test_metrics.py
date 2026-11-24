"""Stage 9's read side: the event log, section 9.3's metrics, 9.4's bands, 9.5's report.

The spec's acceptance line for this stage is "simulate a deck run with known failures and
assert that the event log, the failure codes, and the computed metrics match the expected
values", so the fixtures below are hand-written runs with numbers that can be checked by
hand — 10 planned, 1 dropped, 0.1 — rather than decks this pipeline happened to produce.
"""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest
import yaml

from riffle.cli import main
from riffle.config import Config
from riffle.metrics import (
    DeckRun,
    dropped_card_report,
    dropped_card_sample,
    findings,
    group_by,
    pronoun_code_share,
    report,
    runs_from_events,
    summarise,
    thresholds_for,
)
from riffle.tracking import EventLog


def cfg(**overrides) -> Config:
    data = yaml.safe_load((Path(__file__).resolve().parents[1] / "config" / "default.yaml").read_text())
    data.update(overrides)
    return Config(data, Path("."), offline=True)


class SyntheticRun:
    """One deck run written through the real `EventLog` vocabulary.

    Rows are buffered (`flush=False`) so a test describes a run rather than a file, and the
    metric code reads exactly the field names the stages write.
    """

    def __init__(self, run_id: str, *, slug: str = "kossuth", article_type: str | None = None):
        self.log = EventLog(
            Path("/unused.jsonl"), run_id=run_id, slug=slug, revision_id="r1", article_type=article_type, flush=False
        )

    def planned(self, count: int, *, first_pass: int | None = None) -> SyntheticRun:
        for index in range(count):
            self.log.emit("plan", "card_planned", card=index, start=index * 3, end=index * 3 + 2, chapter="1")
        self.log.emit(
            "plan",
            "deck_outcome",
            outcome="validated",
            cards=count,
            cards_planned=count,
            first_pass_cards=count if first_pass is None else first_pass,
        )
        return self

    def failed(self, *indexes: int, codes: list[str], caught_by: str = "deterministic") -> SyntheticRun:
        for index in indexes:
            self.log.card_failed(index=index, reason_codes=codes, caught_by=caught_by, iteration=0)
        return self

    def repaired(self, index: int, *, strategy: str = "extend_back", succeeded: bool = True) -> SyntheticRun:
        self.log.emit(
            "repair", "repair_attempted", card=index, strategy=strategy, succeeded=succeeded, iteration=1
        )
        return self

    def dropped(self, index: int, *, codes: list[str], tried=("extend_back", "shift_start")) -> SyntheticRun:
        self.log.card_dropped(index=index, reason_codes=codes, strategies_tried=list(tried), iteration=3)
        return self

    def diagnosed(self, index: int, *, fixable: bool, detail: str = "replace 'He'", reason: str = "") -> SyntheticRun:
        self.log.emit(
            "diagnostic",
            "rewrite_fixable",
            card=index,
            fixable_by_substitution=fixable,
            detail=detail,
            unfixable_reason=reason,
            kind="dropped",
        )
        return self

    def scored(self, overall: float, *, source: str = "model") -> SyntheticRun:
        self.log.emit("quality", "deck_outcome", outcome="published", overall=overall, quality_source=source)
        return self

    def finished(self, outcome: str, *, planned: int, final: int, reason: str = "clean") -> SyntheticRun:
        self.log.deck_outcome(outcome=outcome, cards_planned=planned, cards_final=final, reason=reason)
        return self

    def rows(self) -> list[dict]:
        return list(self.log.rows)


def test_a_run_with_known_failures_reports_the_numbers_you_wrote_it_with():
    run = (
        SyntheticRun("r1", article_type="place")
        .planned(10, first_pass=8)
        .failed(2, 7, codes=["INNER_PRONOUN"])
        .repaired(2)
        .repaired(3, strategy="shift_start", succeeded=False)
        .repaired(4, succeeded=False)
        .dropped(7, codes=["INNER_PRONOUN"])
        .diagnosed(7, fixable=True)
        .scored(7.5)
        .finished("published", planned=10, final=8)
    )
    metrics = summarise(runs_from_events(run.rows()).values())

    assert metrics["decks"] == 1
    assert metrics["cards_planned"] == 10
    assert metrics["first_pass_card_rate"] == pytest.approx(0.8)
    assert metrics["card_drop_rate"] == pytest.approx(0.1)
    assert metrics["coverage_loss"]["median"] == pytest.approx(0.2)
    assert metrics["repair_success_rate"] == pytest.approx(1 / 3)
    assert metrics["repair_success_rate_by_strategy"] == {
        "extend_back": pytest.approx(0.5),
        "shift_start": 0.0,
    }
    assert metrics["deck_discard_rate"] == 0.0
    assert metrics["median_final_cards"] == 8
    assert metrics["failure_code_mix"] == {"INNER_PRONOUN": 1.0}
    assert metrics["failure_code_basis"] == "dropped cards"
    assert metrics["rewrite_fixable_share"] == 1.0
    assert metrics["range_violations"] == 0
    assert metrics["unknown_failure_codes"] == []


def test_a_deck_planned_from_two_thirds_repairs_is_the_heavy_side_of_the_quality_delta():
    light = SyntheticRun("light").planned(10).finished("published", planned=10, final=10).scored(8.0)
    heavy = (
        SyntheticRun("heavy")
        .planned(10)
        .repaired(0)
        .repaired(1)
        .repaired(2)
        .finished("published", planned=10, final=7)
        .scored(6.0)
    )
    delta = summarise(list(runs_from_events(light.rows() + heavy.rows()).values()))["quality_score_delta"]
    assert delta["lightly_repaired_mean"] == 8.0
    assert delta["heavily_repaired_mean"] == 6.0
    assert delta["delta"] == 2.0


def test_offline_quality_proxies_are_left_out_of_the_score_delta():
    """An offline proxy score is not a measurement of prose, so it cannot move the delta."""
    run = SyntheticRun("offline").planned(4).finished("published", planned=4, final=4).scored(4.8, source="offline")
    assert summarise(runs_from_events(run.rows()).values())["quality_score_delta"]["scored_decks"] == 0


def test_a_run_that_never_planned_a_deck_is_not_evidence_about_rule_1():
    """A 503 from Gemini says nothing about whether cards may be verbatim.

    Counted separately, because a capacity incident would otherwise read as the drop-rate
    thresholds being breached and send someone to edit the validators.
    """
    incident = SyntheticRun("infra").log
    incident.emit("plan", "deck_outcome", outcome="discarded", reason="planning failed: 503 UNAVAILABLE")
    deck = SyntheticRun("deck").planned(4).finished("published", planned=4, final=4)

    metrics = summarise(runs_from_events(list(incident.rows) + deck.rows()).values())
    assert metrics["decks"] == 1
    assert metrics["runs_stopped_before_a_deck"] == 1
    assert metrics["deck_discard_rate"] == 0.0
    assert metrics["card_drop_rate"] == 0.0
    assert metrics["run_failure_rate"] == pytest.approx(0.5)


def test_the_reader_accepts_both_spellings_the_history_uses():
    """The log is append-only, and earlier phases wrote `card`/`codes` instead of the helper names."""
    rows = [
        {"run_id": "old", "stage": "plan", "event": "card_planned", "card": 0},
        {"run_id": "old", "stage": "judge", "event": "card_failed", "card": 0, "codes": ["FRAGMENT"]},
        {"run_id": "old", "stage": "repair", "event": "card_dropped", "card": 0, "codes": ["FRAGMENT"]},
        {"run_id": "old", "stage": "output", "event": "deck_outcome", "outcome": "discarded", "cards": 0},
        {"run_id": "new", "stage": "judge", "event": "card_failed", "card_index": 1, "reason_codes": "FRAGMENT"},
        {"run_id": "new", "stage": "repair", "event": "card_dropped", "card_index": 1, "reason_codes": ["FRAGMENT"]},
    ]
    runs = runs_from_events(rows)
    assert runs["old"].dropped_cards == {0: ["FRAGMENT"]}
    assert runs["new"].dropped_cards == {1: ["FRAGMENT"]}
    assert runs["old"].cards_planned == 1
    assert runs["old"].outcome == "discarded"


def test_the_last_write_wins_when_a_run_states_an_outcome_twice():
    """Append-only means the newest row is the newest fact, not a second opinion."""
    rows = SyntheticRun("r").planned(4).rows()
    rows += [
        {"run_id": "r", "stage": "repair", "event": "deck_outcome", "outcome": "truncated", "cards_final": 3},
        {"run_id": "r", "stage": "output", "event": "deck_outcome", "outcome": "published", "cards_final": 4},
    ]
    run = runs_from_events(rows)["r"]
    assert (run.outcome, run.cards_final) == ("published", 4)


def test_the_one_line_summary_is_the_shape_section_95_asks_for():
    run = (
        SyntheticRun("r")
        .planned(5)
        .failed(1, codes=["OPENING_PRONOUN"])
        .dropped(1, codes=["OPENING_PRONOUN"])
        .finished("truncated", planned=5, final=4)
    )
    deck = runs_from_events(run.rows())["r"]
    assert deck.one_line() == "kossuth | planned 5 | first-pass 5 | final 4 | truncated | OPENING_PRONOUN"


def test_metrics_group_by_article_type():
    rows = (
        SyntheticRun("a", article_type="biography").planned(4).dropped(1, codes=["FRAGMENT"]).rows()
        + SyntheticRun("b", article_type="place").planned(4).rows()
    )
    grouped = group_by(runs_from_events(rows).values(), "article_type")
    assert grouped["biography"]["card_drop_rate"] == pytest.approx(0.25)
    assert grouped["place"]["card_drop_rate"] == 0.0


def test_the_pronoun_family_share_is_read_from_counts_not_shares():
    metrics = {"failure_code_counts": {"INNER_PRONOUN": 3, "OPENING_CONNECTIVE": 1, "FRAGMENT": 4}}
    assert pronoun_code_share(metrics) == pytest.approx(0.5)
    assert pronoun_code_share({"failure_code_counts": {}}) is None


class TestThresholds:
    def test_a_breach_names_the_band_it_left(self):
        metrics = {
            "deck_discard_rate": 0.25,
            "card_drop_rate": 0.4,
            "median_final_cards": 8,
            "rewrite_fixable_share": 0.9,
            "rewrite_fixable_samples": 5,
            "failure_code_counts": {"INNER_PRONOUN": 4, "FRAGMENT": 1},
        }
        states = {item["signal"]: item["state"] for item in findings(metrics, thresholds_for(cfg()))}
        assert states == {name: "verbatim probably too restrictive" for name in states}

    def test_a_comfortable_number_says_so(self):
        metrics = {
            "deck_discard_rate": 0.05,
            "card_drop_rate": 0.1,
            "median_final_cards": 14,
            "rewrite_fixable_share": 0.2,
            "rewrite_fixable_samples": 5,
            "failure_code_counts": {"FRAGMENT": 3},
        }
        assert {item["state"] for item in findings(metrics, thresholds_for(cfg()))} == {"fine"}

    def test_the_config_moves_a_band(self, tmp_path):
        """Section 9.4: "put these in config, since the right values depend on your product"."""
        config = cfg(thresholds={"card_drop_rate_bad_min": 0.05, "card_drop_rate_ok_max": 0.02})
        rule = thresholds_for(config)["card_drop_rate"]
        assert rule == {"max": 0.05, "fine_below": 0.02}
        metrics = summarise(runs_from_events(SyntheticRun("r").planned(10).dropped(1, codes=["FRAGMENT"]).rows()).values())
        breach = findings(metrics, rule_only(config))
        assert any(item["signal"] == "card_drop_rate" and item["state"].startswith("verbatim") for item in breach)

    def test_a_signal_with_no_sample_is_not_reported_as_zero(self):
        """A missing diagnostic must not read as "0% fixable", which would argue against rewriting."""
        metrics = {"deck_discard_rate": None, "card_drop_rate": None}
        states = {item["signal"]: item["state"] for item in findings(metrics, thresholds_for(cfg()))}
        assert states["deck_discard_rate"] == "no data"


def rule_only(config: Config) -> dict:
    return thresholds_for(config)


def write_deck_artifacts(root, slug, *, dropped, kept, repaired=True):
    """`decks/<slug>/` as stage 6 leaves it: the drop list, and the deck that survived without it."""
    folder = root / "decks" / slug
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "repair.json").write_text(
        json.dumps({"status": "published", "dropped": dropped}, sort_keys=True), encoding="utf-8"
    )
    deck = {"slug": slug, "chapters": [{"cards": kept}]}
    (folder / ("deck.repaired.json" if repaired else "deck.json")).write_text(
        json.dumps(deck, sort_keys=True), encoding="utf-8"
    )
    return folder


def test_the_sample_report_shows_the_text_context_and_verdict(tmp_path):
    """§9.5: "card text, prior cards, failure codes, diagnostic verdict". The log holds none of
    that prose, so this joins it from the deck artifacts the run left behind."""
    write_deck_artifacts(
        tmp_path,
        "kossuth",
        dropped=[
            {
                "card": 3,
                "text": "In 1867.",
                "sentence_range": [13, 13],
                "strategies_tried": ["extend_back", "shift_start", "drop"],
                "caught_by": "validator",
            }
        ],
        kept=[
            {"index": 1, "text": "Lajos Kossuth was a Hungarian lawyer."},
            {"index": 2, "text": "He led the 1848 revolution."},
            {"index": 4, "text": "His son inherited his seat."},
        ],
    )
    rows = SyntheticRun("r", slug="kossuth").planned(3).dropped(3, codes=["FRAGMENT"]).diagnosed(3, fixable=False).rows()

    entry = dropped_card_report(runs_from_events(rows).values(), limit=20, decks_dir=tmp_path / "decks")[0]
    assert entry["text"] == "In 1867."
    assert entry["codes"] == ["FRAGMENT"]
    assert entry["strategies_tried"] == ["extend_back", "shift_start", "drop"]
    assert entry["prior_cards"] == ["Lajos Kossuth was a Hungarian lawyer.", "He led the 1848 revolution."]
    assert entry["diagnostic"] == {
        "fixable": False,
        "substitution": "replace 'He'",
        "unfixable_reason": "",
        "kind": "dropped",
    }
    # the repaired deck, not the original: the original still contains the card that was removed
    assert entry["read_from"] == "kossuth/deck.repaired.json", "relative to the decks root given"
    assert entry["missing_artifacts"] is False


def test_a_drop_with_no_artifacts_left_is_still_a_row(tmp_path):
    """`repair.json` is a working file, so an older drop may have been cleaned up. A missing
    artifact shrinks what a reader can check; it must not quietly shrink the sample."""
    rows = SyntheticRun("r", slug="gone").planned(3).dropped(2, codes=["UNRESOLVED_ENTITY"]).rows()

    entry = dropped_card_report(runs_from_events(rows).values(), limit=20, decks_dir=tmp_path)[0]
    assert entry["missing_artifacts"] is True and entry["text"] is None and entry["prior_cards"] == []


def test_a_single_deck_directory_is_read_without_a_slug_folder(tmp_path):
    """`riffle repair path/to/deck.json` puts repair.json beside the deck, with no `decks/<slug>/`
    around it; pointing --decks at that directory must still find the card."""
    folder = tmp_path / "live-check"
    folder.mkdir()
    (folder / "repair.json").write_text(
        json.dumps({"dropped": [{"card": 3, "text": "In 1867.", "strategies_tried": ["drop"]}]}), encoding="utf-8"
    )
    (folder / "deck.json").write_text(
        json.dumps({"slug": "chernobyl-disaster", "chapters": [{"cards": [{"index": 1, "text": "Kossuth lived in exile."}]}]}),
        encoding="utf-8",
    )
    rows = SyntheticRun("r", slug="chernobyl-disaster").planned(4).dropped(3, codes=["FRAGMENT"]).rows()

    entry = dropped_card_report(runs_from_events(rows).values(), limit=20, decks_dir=folder)[0]
    assert entry["text"] == "In 1867." and entry["missing_artifacts"] is False
    assert entry["prior_cards"] == ["Kossuth lived in exile."]


def test_the_published_document_keeps_its_words_under_the_span(tmp_path):
    """`deck.repaired.json` is stage 8's document: `card["span"]["text"]`, not `card["text"]`.
    Reading the deck shape only would leave every prior-card list empty, silently."""
    folder = tmp_path / "decks" / "chernobyl"
    folder.mkdir(parents=True)
    (folder / "repair.json").write_text(json.dumps({"dropped": [{"card": 3, "text": "He replied."}]}), encoding="utf-8")
    (folder / "deck.repaired.json").write_text(
        json.dumps(
            {
                "slug": "chernobyl",
                "chapters": [
                    {"cards": [{"index": 1, "span": {"text": "The reactor exploded."}}]},
                    {"cards": [{"index": 2, "span": {"text": "The plant was sealed."}}]},
                ],
            }
        ),
        encoding="utf-8",
    )
    rows = SyntheticRun("r", slug="chernobyl").planned(4).dropped(3, codes=["UNRESOLVED_ENTITY"]).rows()

    entry = dropped_card_report(runs_from_events(rows).values(), limit=20, decks_dir=tmp_path / "decks")[0]
    assert entry["prior_cards"] == ["The reactor exploded.", "The plant was sealed."]


def test_a_flat_folder_belonging_to_another_article_is_not_read_as_this_one(tmp_path):
    """Guessing across slugs would print one article's sentence under another's failure code,
    which is worse than the honest gap an absent artifact leaves."""
    folder = tmp_path / "one-deck"
    folder.mkdir()
    (folder / "deck.json").write_text(json.dumps({"slug": "maria", "chapters": []}), encoding="utf-8")
    (folder / "repair.json").write_text(
        json.dumps({"dropped": [{"card": 1, "text": "She married Antonio."}]}), encoding="utf-8"
    )
    rows = SyntheticRun("r", slug="chernobyl-disaster").planned(4).dropped(1, codes=["FRAGMENT"]).rows()

    entry = dropped_card_report(runs_from_events(rows).values(), limit=20, decks_dir=folder)[0]
    assert entry["missing_artifacts"] is True and entry["text"] is None


def test_the_report_prefers_the_repaired_deck_but_falls_back(tmp_path):
    """A fully discarded deck has no deck.repaired.json; its neighbours are still the original."""
    write_deck_artifacts(
        tmp_path,
        "kossuth",
        dropped=[{"card": 2, "text": "He was elected.", "sentence_range": [4, 4]}],
        kept=[{"index": 1, "text": "Lajos Kossuth was a Hungarian lawyer."}],
        repaired=False,
    )
    rows = SyntheticRun("r", slug="kossuth").planned(3).dropped(2, codes=["FRAGMENT"]).rows()

    entry = dropped_card_report(runs_from_events(rows).values(), limit=20, decks_dir=tmp_path / "decks")[0]
    assert entry["read_from"] == "kossuth/deck.json"
    assert entry["prior_cards"] == ["Lajos Kossuth was a Hungarian lawyer."]


def test_the_log_only_sample_names_the_card_without_quoting_it():
    """§9.1's rows carry no prose, so the log-only view is a pointer; the report version below
    is what §9.5 asks a person to read."""
    run = SyntheticRun("r", slug="kossuth").planned(3).dropped(2, codes=["UNRESOLVED_ENTITY"]).diagnosed(
        2, fixable=False
    )
    sample = dropped_card_sample(runs_from_events(run.rows()).values(), limit=20)
    assert sample == [
        {
            "run_id": "r",
            "slug": "kossuth",
            "article_type": None,
            "card_index": 2,
            "codes": ["UNRESOLVED_ENTITY"],
            "deck": "decks/kossuth/deck.json",
            # the whole verdict, not just the boolean: §9.5 asks whether the drops were fair,
            # and "fixable" without the substitution named is not an answer anyone can check
            "diagnostic": {
                "fixable": False,
                "substitution": "replace 'He'",
                "unfixable_reason": "",
                "kind": "dropped",
            },
        }
    ]


def test_the_sample_is_capped_and_newest_first():
    rows = SyntheticRun("old", slug="old-article").planned(2).dropped(0, codes=["FRAGMENT"]).rows()
    rows += SyntheticRun("new", slug="new-article").planned(2).dropped(1, codes=["FRAGMENT"]).rows()
    for row in rows:
        row["timestamp"] = 1.0 if row["run_id"] == "old" else 2.0
    sample = dropped_card_sample(runs_from_events(rows).values(), limit=1)
    assert [item["slug"] for item in sample] == ["new-article"]


class TestReportCommand:
    def events(self, tmp_path):
        rows = (
            SyntheticRun("r1", article_type="place")
            .planned(10, first_pass=8)
            .dropped(7, codes=["INNER_PRONOUN"])
            .diagnosed(7, fixable=True)
            .finished("published", planned=10, final=8)
            .rows()
        )
        path = tmp_path / "events.jsonl"
        path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
        return path

    def test_it_prints_the_table_and_flags_the_breach(self, tmp_path, capsys):
        path = self.events(tmp_path)
        assert main(["--offline", "report", "--events", str(path)]) == 0
        out = capsys.readouterr().out
        assert "card_drop_rate             10.0%" in out
        assert "kossuth | planned 10 | first-pass 8 | final 8 | published | INNER_PRONOUN" in out
        assert "rewrite_fixable_share" in out and "100.0%" in out

    def test_since_filters_out_older_runs(self, tmp_path, capsys):
        path = self.events(tmp_path)
        rows = [json.loads(line) for line in path.read_text().splitlines()]
        for row in rows:
            row["timestamp"] = 946684800.0  # 2000-01-01
        path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
        assert main(["--offline", "report", "--events", str(path), "--since", "2026-01-01"]) == 0
        out = capsys.readouterr().out
        assert "this window has no deck" in out
        assert "==> metrics" not in out, "an empty window is not a table of zeroes"

    def test_fail_on_breach_is_the_only_nonzero_exit(self, tmp_path, capsys):
        """The report reads; a scheduled run decides. Same numbers, different contract."""
        path = self.events(tmp_path)
        config = tmp_path / "tight.yaml"
        config.write_text(yaml.safe_dump({"thresholds": {"card_drop_rate_bad_min": 0.01}}), encoding="utf-8")
        assert main(["--offline", "--override", str(config), "report", "--events", str(path)]) == 0
        assert main(["--offline", "--override", str(config), "report", "--events", str(path), "--fail-on-breach"]) == 1

    def test_a_snapshot_is_written_per_week_and_the_next_run_reads_the_trend(self, tmp_path, capsys):
        path = self.events(tmp_path)
        out = tmp_path / "out"
        config = tmp_path / "override.yaml"
        config.write_text(yaml.safe_dump({"paths": {"out_dir": str(out)}}), encoding="utf-8")
        assert main(["--offline", "--override", str(config), "report", "--events", str(path), "--snapshot"]) == 0
        written = list((out / "metrics").glob("*.json"))
        assert len(written) == 1
        payload = json.loads(written[0].read_text())
        assert payload["metrics"]["card_drop_rate"] == pytest.approx(0.1)
        assert payload["week"] == written[0].stem

        older = out / "metrics" / "2000-W01.json"
        older.write_text(json.dumps({"week": "2000-W01", "metrics": {"card_drop_rate": 0.4}}), encoding="utf-8")
        capsys.readouterr()  # drop the first report's output; the trend line is what matters
        main(["--offline", "--override", str(config), "report", "--events", str(path), "--snapshot"])
        assert "since 2000-W01: card_drop_rate 40.0% -> 10.0%" in capsys.readouterr().out

    def test_json_output_carries_the_whole_payload(self, tmp_path, capsys):
        path = self.events(tmp_path)
        assert main(["--offline", "report", "--events", str(path), "--json"]) == 0
        payload = json.loads(capsys.readouterr().out)
        assert payload["metrics"]["decks"] == 1
        assert payload["runs_detail"][0]["slug"] == "kossuth"

    def sample_events(self, tmp_path):
        path = tmp_path / "events.jsonl"
        path.write_text(
            "".join(
                json.dumps(row) + "\n"
                for row in SyntheticRun("r1", slug="kossuth")
                .planned(3)
                .dropped(2, codes=["OPENING_PRONOUN"])
                .diagnosed(2, fixable=False, detail="a name", reason="two referents")
                .rows()
            ),
            encoding="utf-8",
        )
        write_deck_artifacts(
            tmp_path,
            "kossuth",
            dropped=[{"card": 2, "text": "He was elected.", "sentence_range": [4, 4], "strategies_tried": ["drop"]}],
            kept=[{"index": 1, "text": "Lajos Kossuth was a Hungarian lawyer."}],
            repaired=False,
        )
        return path

    def out_config(self, tmp_path):
        config = tmp_path / "override.yaml"
        config.write_text(yaml.safe_dump({"paths": {"out_dir": str(tmp_path / "out")}}), encoding="utf-8")
        return config

    def test_sample_joins_the_deck_artifacts_beside_the_log(self, tmp_path, capsys):
        """§9.5 through the CLI: the file a reviewer opens has the card text and its neighbours.

        The artifact root defaults to `decks/` beside the log, which makes `--events /tmp/x.jsonl`
        self-contained; a run built with `--out` somewhere else needs `--decks`.
        """
        path = self.sample_events(tmp_path)
        assert main(["--offline", "--override", str(self.out_config(tmp_path)), "report",
                     "--events", str(path), "--sample", "5"]) == 0

        payload = json.loads((tmp_path / "out" / "metrics" / "dropped-cards.json").read_text(encoding="utf-8"))
        assert payload["count"] == 1
        card = payload["cards"][0]
        assert card["text"] == "He was elected."
        assert card["prior_cards"] == ["Lajos Kossuth was a Hungarian lawyer."]
        assert card["diagnostic"]["unfixable_reason"] == "two referents"
        assert "cards a person should read" in capsys.readouterr().out

    def test_a_run_built_with_out_elsewhere_needs_decks(self, tmp_path, capsys):
        path = self.sample_events(tmp_path)
        elsewhere = tmp_path / "somewhere"
        shutil.copytree(tmp_path / "decks", elsewhere)
        (tmp_path / "decks" / "kossuth" / "repair.json").unlink()

        assert main(["--offline", "--override", str(self.out_config(tmp_path)), "report",
                     "--events", str(path), "--sample", "5", "--decks", str(elsewhere)]) == 0
        payload = json.loads((tmp_path / "out" / "metrics" / "dropped-cards.json").read_text(encoding="utf-8"))
        assert payload["cards"][0]["text"] == "He was elected.", "--decks points at the artifacts"

    def test_without_a_sample_flag_no_sample_is_written(self, tmp_path, capsys):
        path = self.events(tmp_path)
        assert main(["--offline", "--override", str(self.out_config(tmp_path)), "report",
                     "--events", str(path)]) == 0
        assert not (tmp_path / "out" / "metrics" / "dropped-cards.json").exists()


    def test_an_empty_log_says_so_on_stderr(self, tmp_path, capsys):
        path = tmp_path / "events.jsonl"
        path.write_text("", encoding="utf-8")
        assert main(["--offline", "report", "--events", str(path)]) == 1
        assert "no event rows" in capsys.readouterr().err


def test_report_over_a_real_log_of_experimental_runs():
    """The shipped log is a mix of half-finished experiments; the report must survive it.

    Not a golden-set assertion — this is the shape of the data section 9 will be read from:
    runs with no judge rows, runs that stopped at stage 3, and article types nobody tagged.
    """
    from riffle.tracking import read_events

    path = Path(__file__).resolve().parents[1] / "out" / "events.jsonl"
    if not path.exists():
        pytest.skip("no event log in this checkout")
    payload = report(read_events(path), cfg())
    metrics = payload["metrics"]
    assert metrics["decks"] > 0
    assert 0.0 <= metrics["card_drop_rate"] <= 1.0
    assert sum(metrics["failure_code_mix"].values()) == pytest.approx(1.0)
    assert set(metrics["by_article_type"]) >= {"unknown"}
    assert all(run["one_line"] for run in payload["runs_detail"])


def test_a_deck_run_with_no_events_at_all_needs_no_special_case():
    assert summarise([])["decks"] == 0
    assert DeckRun("empty").one_line().endswith("unfinished | none")


def test_sequential_drops_at_the_same_index_are_not_overwritten():
    rows = [
        {"run_id": "seq", "stage": "plan", "event": "card_planned", "card": i, "timestamp": 1.0}
        for i in range(1, 5)
    ] + [
        {
            "run_id": "seq",
            "stage": "repair",
            "event": "card_dropped",
            "card": 3,
            "codes": ["FRAGMENT"],
            "sentence_range": [14, 14],
            "timestamp": 2.0,
        },
        {
            "run_id": "seq",
            "stage": "repair",
            "event": "card_dropped",
            "card": 3,
            "codes": ["OPENING_PRONOUN"],
            "sentence_range": [16, 16],
            "timestamp": 3.0,
        },
        {
            "run_id": "seq",
            "stage": "output",
            "event": "deck_outcome",
            "outcome": "truncated",
            "cards_planned": 4,
            "cards_final": 2,
            "timestamp": 4.0,
        },
    ]
    runs = list(runs_from_events(rows).values())
    metrics = summarise(runs)
    assert metrics["card_drop_rate"] == pytest.approx(0.5)
    assert metrics["failure_code_counts"] == {"FRAGMENT": 1, "OPENING_PRONOUN": 1}
    assert metrics["median_final_cards"] == 2.0
    sample = dropped_card_sample(runs, limit=10)
    assert len(sample) == 2
    assert [row["sentence_range"] for row in sample] == [[14, 14], [16, 16]]
