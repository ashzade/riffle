"""The golden set: manifest, scoped run, hard-constraint re-check, baseline comparison.

Nothing here spends a token: the runner is injected, and the one end-to-end test runs the real
chain `--offline`. What is being tested is the set's contract with the rest of the pipeline —
which articles it reads, where it tells them to write, which run ids the report is allowed to
count, and what it claims about the result.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
import yaml

from riffle import golden
from riffle.cli import main

# The spec's mix, shortened to what one offline test needs.
MANIFEST = """
articles:
  - url: https://en.wikipedia.org/wiki/Marie_Curie
    article_type: biography
    note: two careers
  - url: https://en.wikipedia.org/wiki/Photosynthesis
    article_type: science
  - https://en.wikipedia.org/wiki/Pompeii
"""


def write_manifest(tmp_path: Path, text: str = MANIFEST) -> Path:
    path = tmp_path / "golden.yaml"
    path.write_text(text, encoding="utf-8")
    return path


def fake_runner(out: Path, *, slugs: dict[str, str] | None = None, fail: set[str] = frozenset(), raise_for: str | None = None):
    """A stand-in for `riffle build` that writes the log rows and deck folder a real run writes.

    The set's whole report depends on finding a run's slug and folder from the rows it emitted, so
    the fake has to be honest about that format rather than returning an object.
    """
    slugs = slugs or {}

    def run(argv: list[str]) -> int:
        url = argv[argv.index("--url") + 1]
        run_id = argv[argv.index("--run-id") + 1]
        if raise_for and url.endswith(raise_for):
            raise RuntimeError("stage 3 exploded")
        slug = slugs.get(url) or url.rsplit("/", 1)[-1].lower().replace("_", "-")
        folder = out / "decks" / slug
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "deck.json").write_text(json.dumps({"slug": slug, "chapters": []}), encoding="utf-8")
        with (out / "events.jsonl").open("a", encoding="utf-8") as handle:
            handle.write(json.dumps({"event": "deck_run", "run_id": run_id, "stage": "plan", "slug": slug}) + "\n")
            handle.write(
                json.dumps({"event": "deck_outcome", "run_id": run_id, "outcome": "published", "slug": slug}) + "\n"
            )
        return 1 if url in fail else 0

    return run


class TestManifest:
    def test_the_manifest_is_read_in_order_and_numbered(self, tmp_path):
        entries = golden.load_manifest(write_manifest(tmp_path))
        assert [entry.position for entry in entries] == [1, 2, 3]
        assert [entry.article_type for entry in entries] == ["biography", "science", "other"]
        assert entries[0].note == "two careers"

    def test_a_folder_name_keeps_the_manifest_order_visible(self, tmp_path):
        entries = golden.load_manifest(write_manifest(tmp_path))
        assert entries[0].name == "01-marie-curie"

    def test_an_article_type_the_metrics_do_not_know_about_is_refused(self, tmp_path):
        """§9.4 asks whether drops cluster in one type; a typo would silently pool into `other`."""
        path = write_manifest(tmp_path, "articles:\n  - {url: https://en.wikipedia.org/wiki/X, article_type: histoy}\n")
        with pytest.raises(golden.GoldenError, match="histoy"):
            golden.load_manifest(path)

    def test_the_same_article_twice_is_refused(self, tmp_path):
        """A duplicated entry counts that deck twice in a rate whose denominator is the set."""
        path = write_manifest(
            tmp_path,
            "articles:\n  - {url: https://en.wikipedia.org/wiki/A, article_type: event}\n"
            "  - {url: https://en.wikipedia.org/wiki/A, article_type: event}\n",
        )
        with pytest.raises(golden.GoldenError, match="twice"):
            golden.load_manifest(path)

    def test_an_entry_without_a_url_is_named_by_its_position(self, tmp_path):
        path = write_manifest(tmp_path, "articles:\n  - {article_type: event}\n")
        with pytest.raises(golden.GoldenError, match="entry 1"):
            golden.load_manifest(path)

    def test_a_missing_file_says_where_it_looked(self, tmp_path):
        with pytest.raises(golden.GoldenError, match="no golden manifest"):
            golden.load_manifest(tmp_path / "nothing.yaml")

    def test_a_set_that_covers_three_types_warns_rather_than_stops(self, tmp_path, capsys):
        """A three-article pilot is legitimate; the warning is what makes it not a baseline."""
        entries = golden.load_manifest(write_manifest(tmp_path))
        assert len(entries) == 3
        assert "no event, place articles" in capsys.readouterr().err


class TestArgv:
    def test_the_set_runs_the_same_build_command_a_person_types(self, tmp_path):
        overlay = golden.write_overlay(tmp_path / "out")
        argv = golden.argv_for(
            golden.GoldenEntry(url="https://en.wikipedia.org/wiki/A", article_type="event", position=1),
            "abc123",
            overlay=overlay,
            offline=True,
            diagnostic_sample_rate=1.0,
            skip_quality=True,
        )
        assert argv[0] == "--offline", "global flags must come before the subcommand"
        assert argv[:2] == ["--offline", "--override"] or "--override" in argv
        assert ["build", "--url", "https://en.wikipedia.org/wiki/A"] == argv[argv.index("build") : argv.index("build") + 3]
        assert "--run-id" in argv and "abc123" in argv
        assert argv[argv.index("--article-type") + 1] == "event", "§9.4 groups by the manifest's type"
        assert argv[argv.index("--diagnostic-sample-rate") + 1] == "1.0", "§9.2 asks about every card"
        assert "--skip-quality" in argv

    def test_the_overlay_points_every_path_inside_the_run_and_leaves_the_cache_alone(self, tmp_path):
        """A rerun of the baseline should hit the same prompt cache; it must not hit the same log."""
        out = tmp_path / "golden" / "20260101T000000Z"
        payload = yaml.safe_load(golden.write_overlay(out).read_text(encoding="utf-8"))
        paths = payload["paths"]
        assert paths["events_log"] == str(out / "events.jsonl")
        assert paths["decks_dir"] == str(out / "decks")
        assert "cache_dir" not in paths

    def test_the_callers_own_overrides_come_last(self, tmp_path):
        out = tmp_path / "out"
        argv = golden.argv_for(
            golden.GoldenEntry(url="u", article_type="event", position=1),
            "r1",
            overlay=golden.write_overlay(out),
            user_overrides=[str(tmp_path / "mine.yaml")],
        )
        overrides = [argv[i + 1] for i, a in enumerate(argv) if a == "--override"]
        assert overrides[-1] == str(tmp_path / "mine.yaml")


class TestRunSet:
    def test_each_article_gets_its_own_run_id_and_log_and_the_set_continues(self, tmp_path):
        out = tmp_path / "out"
        entries = golden.load_manifest(write_manifest(tmp_path))
        url_of_fail = entries[1].url

        runs = golden.run_set(
            entries,
            out,
            runner=fake_runner(out, fail={url_of_fail}),
            diagnostic_sample_rate=1.0,
        )

        assert [run.exit_code for run in runs] == [0, 1, 0], "one failed article must not lose the set"
        assert len({run.run_id for run in runs}) == 3, "the report is scoped by run id"
        assert all(run.log_path and run.log_path.exists() for run in runs)
        assert sorted(p.name for p in (out / "logs").iterdir()) == [
            "01-marie-curie.log",
            "02-photosynthesis.log",
            "03-pompeii.log",
        ]

    def test_a_stage_that_raises_is_one_failed_article(self, tmp_path):
        out = tmp_path / "out"
        entries = golden.load_manifest(write_manifest(tmp_path))
        runs = golden.run_set(entries, out, runner=fake_runner(out, raise_for="Marie_Curie"))
        assert runs[0].exit_code == 1 and runs[1].exit_code == 0
        assert "RuntimeError: stage 3 exploded" in runs[0].log_path.read_text(encoding="utf-8")

    def test_the_deck_folder_is_found_from_the_runs_own_rows(self, tmp_path):
        out = tmp_path / "out"
        entries = golden.load_manifest(write_manifest(tmp_path))
        runs = golden.run_set(entries, out, runner=fake_runner(out, slugs={entries[0].url: "curie"}))
        assert runs[0].slug == "curie"
        assert runs[0].deck_dir == out / "decks" / "curie"
        assert runs[0].artifact_paths == ["deck.json"]

    def test_the_output_of_every_stage_is_captured_not_printed(self, tmp_path, capsys):
        """Twenty builds of output would bury the report; the console gets progress lines instead."""
        out = tmp_path / "out"
        entries = golden.load_manifest(write_manifest(tmp_path))
        golden.run_set(entries, out, runner=lambda argv: 0)
        assert capsys.readouterr().out == ""


class TestHardConstraints:
    def test_a_deck_that_no_longer_validates_fails_acceptance(self, tmp_path, monkeypatch):
        """The claim is checked by re-running stage 4, not by trusting what stage 8 recorded."""
        out = tmp_path / "out"
        entry = golden.GoldenEntry(url="https://en.wikipedia.org/wiki/A", article_type="event", position=1)
        folder = out / "decks" / "a"
        folder.mkdir(parents=True)
        (folder / "deck.repaired.json").write_text(json.dumps({"slug": "a", "chapters": []}), encoding="utf-8")
        (folder / "article.json").write_text(json.dumps({"title": "A"}), encoding="utf-8")
        run = golden.GoldenRun(entry=entry, run_id="r1", slug="a", deck_dir=folder)

        class Deck:
            chapters: list = []

        monkeypatch.setattr("riffle.deck.load_deck", lambda deck, article: Deck())
        monkeypatch.setattr(
            "riffle.deck.validate_deck",
            lambda deck, cfg: type("P", (), {"errors": ["E-CARD-002 card 1 opens with a pronoun"]})(),
        )

        constraints = golden.verify_hard_constraints([run], cfg=None)
        assert constraints["violations"] == 1 and constraints["passed"] is False

    def test_a_run_that_published_nothing_is_not_reported_as_a_violation(self, tmp_path):
        """A discarded deck is Rule 1 costing coverage, which §9.3 counts elsewhere."""
        entry = golden.GoldenEntry(url="https://en.wikipedia.org/wiki/A", article_type="event", position=1)
        run = golden.GoldenRun(entry=entry, run_id="r1")
        constraints = golden.verify_hard_constraints([run], cfg=None)
        assert constraints["decks_checked"] == 0 and constraints["violations"] == 0
        assert constraints["passed"] is False and "no deck" in constraints["note"]


class TestBaseline:
    def test_a_worse_number_in_the_bad_direction_is_a_regression(self):
        baseline = {"metrics": {"card_drop_rate": 0.10, "first_pass_card_rate": 0.90}}
        assert golden.compare_baseline({"card_drop_rate": 0.20, "first_pass_card_rate": 0.90}, baseline) == [
            "card_drop_rate regressed: 0.100 -> 0.200"
        ]

    def test_the_same_move_in_the_good_direction_is_not(self):
        baseline = {"metrics": {"card_drop_rate": 0.20, "first_pass_card_rate": 0.60}}
        assert golden.compare_baseline({"card_drop_rate": 0.10, "first_pass_card_rate": 0.90}, baseline) == []

    def test_a_change_inside_the_tolerance_is_not_a_regression(self):
        baseline = {"metrics": {"card_drop_rate": 0.10}}
        assert golden.compare_baseline({"card_drop_rate": 0.104}, baseline, tolerance=0.05) == []
        assert golden.compare_baseline({"card_drop_rate": 0.104}, baseline, tolerance=0.001) != []

    def test_a_metric_that_was_not_measured_before_is_not_a_regression_now(self):
        """'no data' then, a number now, is a pipeline that started measuring something."""
        baseline = {"metrics": {"card_drop_rate": None, "rewrite_fixable_share": None}}
        assert golden.compare_baseline({"card_drop_rate": 0.2, "rewrite_fixable_share": 0.5}, baseline) == []

    def test_a_baseline_file_is_accepted_directly(self):
        """The recorded file nests metrics under a header; the payload root also works."""
        assert golden.compare_baseline({"card_drop_rate": 0.3}, {"card_drop_rate": 0.1}) == [
            "card_drop_rate regressed: 0.100 -> 0.300"
        ]

    def test_the_record_carries_what_makes_the_numbers_reproducible(self, tmp_path):
        """A baseline without model names, prompt versions and run ids is a number nobody can chase."""
        from riffle.config import Config

        entry = golden.GoldenEntry(url="https://en.wikipedia.org/wiki/A", article_type="event", position=1)
        run = golden.GoldenRun(entry=entry, run_id="r1", slug="a")
        payload = golden.baseline_payload(
            [run], {"card_drop_rate": 0.1}, acceptance_body={"runs_started": 1}, out=tmp_path,
            manifest=tmp_path / "golden.yaml", cfg=Config.load(),
        )
        header = payload["header"]
        assert header["articles"] == [
            {"url": entry.url, "article_type": "event", "run_id": "r1", "slug": "a", "exit_code": 0, "cards_final": None}
        ]
        assert header["models"]["pro"] and header["thresholds"] and header["manifest"].endswith("golden.yaml")
        assert header["generated_at"]


class TestFailureDiagnosis:
    def test_twenty_articles_failing_the_same_way_are_reported_once(self, tmp_path):
        """A 503 from the planner fails the whole set identically; the console should say which."""
        out = tmp_path / "out"
        entries = golden.load_manifest(write_manifest(tmp_path))
        runs = golden.run_set(entries, out, runner=lambda argv: 1)
        for run in runs:
            run.log_path.write_text("==> plan\nbuild stopped at stage 3 (planning)\n", encoding="utf-8")
        assert golden.shared_failure_reason(runs) == "build stopped at stage 3 (planning)"

        runs[1].log_path.write_text("build stopped at stage 2 (prefilter: too short)\n", encoding="utf-8")
        assert golden.shared_failure_reason(runs) is None

    def test_a_set_that_all_failed_the_same_way_says_it_in_the_summary(self, tmp_path):
        out = tmp_path / "out"
        entries = golden.load_manifest(write_manifest(tmp_path))
        runs = golden.run_set(entries, out, runner=lambda argv: 1)
        for run in runs:
            run.log_path.write_text("build stopped at stage 3 (planning)\n", encoding="utf-8")
        text = golden.format_summary(runs, {"metrics": {}, "findings": [], "acceptance": {}}, events_path=out / "events.jsonl")
        assert "every one stopped at: build stopped at stage 3 (planning)" in text


class TestReport:
    def test_the_summary_prints_the_acceptance_lines_the_spec_asks_for(self, tmp_path):
        entry = golden.GoldenEntry(url="https://en.wikipedia.org/wiki/A", article_type="event", position=1)
        run = golden.GoldenRun(entry=entry, run_id="r1", slug="a", deck_dir=tmp_path)
        metrics = {"first_pass_card_rate": 0.6, "card_drop_rate": 0.2, "cards_planned": 10, "dropped_cards": 2}
        constraints = {"decks_checked": 1, "cards_checked": 8, "violations": 0, "passed": True, "detail": []}
        payload = {
            "metrics": metrics,
            "findings": [{"signal": "card_drop_rate", "state": "verbatim probably too restrictive", "detail": "above 0.3"}],
            "acceptance": golden.acceptance([run], metrics, constraints),
        }
        text = golden.format_summary([run], payload, events_path=tmp_path / "events.jsonl")
        assert "hard constraints (stage 4 re-run): 8 cards in 1 decks, 0 violations -> PASS" in text
        assert "first pass vs after repair: 60% passed untouched, 80% survived the loop" in text
        assert "card_drop_rate" in text and "verbatim probably too restrictive" in text

    def test_a_regression_against_the_baseline_is_printed(self):
        entry = golden.GoldenEntry(url="u", article_type="event", position=1)
        payload = {"metrics": {}, "findings": [], "acceptance": {}}
        text = golden.format_summary([golden.GoldenRun(entry=entry, run_id="r")], payload, events_path=Path("e"),
                                     baseline_notes=["card_drop_rate regressed: 0.100 -> 0.300"])
        assert "against the baseline" in text and "regressed" in text


# ---------------------------------------------------------------------------------- end to end

ARTICLE_ONE = """= Maria of Austria was a Habsburg archduchess. She was born in 1505 in the Hofburg.
Her brother Charles ruled an empire she never saw.

== Early years ==
Maria grew up in Brussels with her aunt Margaret. She learned to read in three languages.
Her mother died when she was three years old.

== Marriage ==
Maria married William of Jülich-Cleves-Berg in 1546. The wedding took place in Munich.
Her husband died four years later.

== Death and legacy ==
Maria died in 1558 at Andechs Abbey. Her tomb is visited in the cloister church.
"""

ARTICLE_TWO = """= Lajos Kossuth was a Hungarian lawyer. He was born in 1802 at Košice.
His family worked the land as minor nobility.

== Early years ==
Kossuth entered politics in Pest. He wrote letters about the Diet's proceedings.
The government jailed him for a time.

== Revolution ==
Kossuth spoke for Hungarian self-government in 1848. He became the leading figure of the revolution.
The Habsburg army defeated his forces in 1849.

== Exile ==
Kossuth lived in exile in Ottoman Turkey. He refused to compromise with Vienna.
He died in Turin in 1894.
"""

# The stub returns what it likes, so the titles are the ones the wikitext is about: a card 1 that
# does not name the article's own subject is E-CARD-009, and these tests are about the set, not
# about whether the fixture's title matched its prose.
TITLES = {"Marie_Curie": ("Maria of Austria", ARTICLE_ONE), "Photosynthesis": ("Lajos Kossuth", ARTICLE_TWO)}


@pytest.fixture
def stub_fetch(monkeypatch):
    def fetch(cfg, url, **kwargs):
        from riffle.wiki.fetch import article_from_wikitext

        title, wikitext = TITLES[url.rsplit("/", 1)[-1]]
        return article_from_wikitext(wikitext, title=title, revision_id="r1", url=url)

    monkeypatch.setattr("riffle.wiki.fetch_article", fetch)


def small_deck_overrides(tmp_path: Path) -> Path:
    """The shipped card budgets are for a 20-sentence article; these fixtures are eight."""
    path = tmp_path / "small.yaml"
    path.write_text(
        yaml.safe_dump(
            {
                "cards": {"target_min_cards": 2, "chapter_min": 1, "max_sentences_per_card": 2, "max_cards": 8},
                "publishing": {"min_final_cards": 2},
                # The fixtures are eleven sentences; stage 2's prefilter would drop them before
                # stage 3 ever saw them, which is a curation rule, not what these tests are about.
                "curation": {"min_words": 20, "min_sections": 2},
            }
        ),
        encoding="utf-8",
    )
    return path


class TestGoldenCommand:
    def test_a_golden_run_leaves_a_directory_that_reports_on_itself(
        self, tmp_path, capsys, monkeypatch, stub_fetch
    ):
        out = tmp_path / "golden-run"
        code = main(
            [
                "--offline",
                "--override",
                str(small_deck_overrides(tmp_path)),
                "golden",
                "--manifest",
                str(write_manifest(tmp_path, "articles:\n  - {url: https://en.wikipedia.org/wiki/Marie_Curie, article_type: biography}\n")),
                "--out",
                str(out),
                "--record",
                str(tmp_path / "baseline.json"),
            ]
        )
        assert code == 0, capsys.readouterr().out
        assert (out / "events.jsonl").exists() and (out / "config.yaml").exists()
        assert (out / "logs" / "01-marie-curie.log").exists()
        assert (tmp_path / "baseline.json").exists()

        published = list((out / "decks").glob("*/deck.repaired.json"))
        assert published, "an offline chain still publishes a deck; the acceptance line has to have one"

        printed = capsys.readouterr().out
        assert "==> golden set" in printed and "==> §9.3 metrics for this run" in printed
        assert "hard constraints (stage 4 re-run)" in printed

    def test_the_report_counts_only_the_runs_this_command_started(
        self, tmp_path, capsys, monkeypatch, stub_fetch
    ):
        """The log is append-only, so a second golden run into the same directory would otherwise
        report four decks when it ran two."""
        manifest = write_manifest(tmp_path, "articles:\n  - {url: https://en.wikipedia.org/wiki/Marie_Curie, article_type: biography}\n")
        out = tmp_path / "golden-run"
        argv = ["--offline", "--override", str(small_deck_overrides(tmp_path)), "golden", "--manifest", str(manifest), "--out", str(out)]
        assert main(argv) == 0
        first = json.loads((out / "golden.json").read_text(encoding="utf-8"))
        capsys.readouterr()
        assert main(argv) == 0
        second = json.loads((out / "golden.json").read_text(encoding="utf-8"))

        assert first["runs"] == second["runs"] == 1
        assert set(first["scope"]["run_ids"]) != set(second["scope"]["run_ids"])
        rows = [json.loads(line) for line in (out / "events.jsonl").read_text().splitlines() if line.strip()]
        assert len(rows) > len(second["scope"]["run_ids"]), "the log holds both runs; the report does not"

    def test_a_set_where_every_article_failed_says_so_rather_than_reporting_no_data_cleanly(
        self, tmp_path, monkeypatch, capsys
    ):
        """A 503 for the whole run leaves metrics empty; exit 0 would read as a clean golden set."""
        monkeypatch.setattr(golden, "_default_runner", lambda: (lambda argv: 1))
        out = tmp_path / "golden-run"
        code = main(
            [
                "--offline",
                "golden",
                "--manifest",
                str(write_manifest(tmp_path)),
                "--out",
                str(out),
            ]
        )
        assert code == 1
        assert "measured nothing" in capsys.readouterr().err

    def test_a_baseline_is_not_recorded_from_a_run_that_published_nothing(self, tmp_path, monkeypatch, capsys):
        """`--record` makes the file later runs are judged against; an empty one poisons that."""
        monkeypatch.setattr(golden, "_default_runner", lambda: (lambda argv: 1))
        out = tmp_path / "golden-run"
        code = main(
            [
                "--offline",
                "golden",
                "--manifest",
                str(write_manifest(tmp_path)),
                "--out",
                str(out),
                "--record",
                str(tmp_path / "baseline.json"),
            ]
        )
        assert code == 1
        assert not (tmp_path / "baseline.json").exists()
        assert "refusing to --record" in capsys.readouterr().err

    def test_the_shipped_manifest_is_valid_and_covers_the_four_types(self):
        entries = golden.load_manifest(Path("config/golden.yaml"))
        assert len(entries) == 20
        assert {entry.article_type for entry in entries} == {"biography", "event", "science", "place"}

    def test_a_run_the_validators_disagree_with_exits_non_zero(self, tmp_path, monkeypatch, capsys):
        """Acceptance says every published card satisfies the hard constraints; if stage 4 re-run
        says otherwise the command must fail rather than print a number and exit 0."""
        monkeypatch.setattr(
            golden,
            "verify_hard_constraints",
            lambda runs, cfg: {"decks_checked": 1, "cards_checked": 3, "violations": 2, "passed": False, "detail": []},
        )
        out = tmp_path / "golden-run"
        code = main(
            [
                "--offline",
                "--override",
                str(small_deck_overrides(tmp_path)),
                "golden",
                "--manifest",
                str(write_manifest(tmp_path, "articles:\n  - {url: https://en.wikipedia.org/wiki/Marie_Curie, article_type: biography}\n")),
                "--out",
                str(out),
            ]
        )
        assert code == 1
        assert "published cards failed the deterministic validators" in capsys.readouterr().err

    def test_a_failed_article_shows_why_in_the_progress_line(self, tmp_path, monkeypatch, capsys):
        """The last line of a build is its stop reason, which is the thing you do not want to
        open twenty logs for."""
        def runner(argv):
            return 1

        monkeypatch.setattr(golden, "_default_runner", lambda: runner)
        main([
            "--offline", "golden",
            "--manifest", str(write_manifest(tmp_path, "articles:\n  - {url: https://en.wikipedia.org/wiki/A, article_type: event}\n")),
            "--out", str(tmp_path / "out"),
        ])
        err = capsys.readouterr().err
        assert "exit 1" in err

    def test_a_regression_against_the_recorded_baseline_can_fail_a_scheduled_run(
        self, tmp_path, monkeypatch, capsys, stub_fetch
    ):
        out = tmp_path / "golden-run"
        baseline = tmp_path / "baseline.json"
        manifest = write_manifest(tmp_path, "articles:\n  - {url: https://en.wikipedia.org/wiki/Marie_Curie, article_type: biography}\n")
        argv = [
            "--offline", "--override", str(small_deck_overrides(tmp_path)),
            "golden", "--manifest", str(manifest), "--out", str(out), "--record", str(baseline),
        ]
        assert main(argv) == 0
        capsys.readouterr()

        # The offline chain is deterministic, so a rerun matches its own record exactly: the
        # comparison must say nothing. A tampered baseline that promises more cards than the deck
        # produced is the regression a scheduled run is watching for.
        assert main(argv + ["--compare", str(baseline)]) == 0
        capsys.readouterr()

        stored = json.loads(baseline.read_text(encoding="utf-8"))
        stored["metrics"]["median_final_cards"] = 200
        baseline.write_text(json.dumps(stored), encoding="utf-8")

        code = main(
            [
                "--offline", "--override", str(small_deck_overrides(tmp_path)),
                "golden", "--manifest", str(manifest), "--out", str(tmp_path / "second"),
                "--compare", str(baseline), "--fail-on-regression",
            ]
        )
        assert code == 1
        printed = capsys.readouterr().out
        assert "against the baseline" in printed and "median_final_cards regressed" in printed
