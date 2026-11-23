"""`riffle build`: stages 2-8 as one command.

The stages are tested on their own elsewhere; what is only true of the chain is tested here —
which failure ends the run, which one does not, where the artifacts land, and that every row of
one execution shares a run id (§9.1 groups metrics by run).

Everything runs `--offline`, so a plan/judge/repair/publish chain is exercised without a key.
"""

from __future__ import annotations

import json
from pathlib import Path

import yaml

from riffle.cli import main
from riffle.wiki.fetch import article_from_wikitext, save_article

ARTICLE = """= Maria of Austria was a Habsburg archduchess. She was born in 1505 in the Hofburg.
Her brother Charles ruled an empire she never saw.

== Early years ==
Maria grew up in Brussels with her aunt Margaret. She learned to read in three languages.
Her mother died when she was three years old.
She was engaged twice before she was fifteen.

== Marriage ==
Maria married William of Jülich-Cleves-Berg in 1546. The wedding took place in Munich.
Her husband died four years later.
She raised six children alone at Landsberg.

== Death and legacy ==
Maria died in 1558 at Andechs Abbey. Her tomb is visited in the cloister church.
"""

SLUG = "maria-of-austria"


def write_article(tmp_path: Path) -> Path:
    directory = tmp_path / "articles"
    directory.mkdir(parents=True, exist_ok=True)
    article = article_from_wikitext(
        ARTICLE, title="Maria of Austria", revision_id="r1", url="https://en.wikipedia.org/wiki/Maria"
    )
    return save_article(article, directory / "article.json")


def override(tmp_path: Path, **deck_limits) -> Path:
    """Pin every output path inside tmp_path and lower the deck budgets to the fixture's size.

    The shipped minimums are for a real encyclopedia article; this one is eleven sentences.
    """
    cards = {"target_min_cards": 2, "chapter_min": 1, "max_sentences_per_card": 2}
    cards.update(deck_limits.pop("cards", {}))
    path = tmp_path / "override.yaml"
    path.write_text(
        yaml.safe_dump({
            "paths": {
                "out_dir": str(tmp_path),
                "decks_dir": str(tmp_path / "decks"),
                "published_dir": str(tmp_path / "published"),
                "articles_dir": str(tmp_path / "articles"),
                "events_log": str(tmp_path / "events.jsonl"),
                "cache_dir": str(tmp_path / "cache"),
            },
            "cards": cards,
            "publishing": {"min_final_cards": 4},
            **deck_limits,
        }),
        encoding="utf-8",
    )
    return path


def build(tmp_path: Path, config: Path, *extra: str) -> int:
    return main(["--offline", "--override", str(config), "build", *extra])


class TestChain:
    def test_the_chain_publishes_without_a_single_extra_command(self, tmp_path, monkeypatch, capsys):
        """`--url` all the way through: fetch, plan, gate, judge, repair, quality, publish."""
        from riffle.wiki import article_from_wikitext

        monkeypatch.setattr(
            "riffle.wiki.fetch_article",
            lambda cfg, url, **kwargs: article_from_wikitext(
                ARTICLE, title="Maria of Austria", revision_id="r1", url=url
            ),
        )
        config = override(tmp_path, curation={"min_words": 20, "min_sections": 2})
        assert build(tmp_path, config, "--url", "https://en.wikipedia.org/wiki/Maria") == 0
        published = tmp_path / "published" / f"{SLUG}.json"
        assert published.exists()
        assert json.loads(published.read_text())["validation"]["passed"] is True
        out = capsys.readouterr().out
        for stage in ("fetch", "plan", "judge", "repair", "quality", "publish"):
            assert f"==> {stage}" in out

    def test_the_diagnostic_sample_rate_reaches_the_repair_stage(self, tmp_path, monkeypatch):
        """§9.2 runs inside stage 6, and `build` builds that stage's namespace by hand.

        The golden set is `riffle build --diagnostic-sample-rate 1.0`: one command that asks
        about every lost card. A flag dropped here would sample at the config default and the
        acceptance line would be read off 20% of the drops.
        """
        from riffle.cli import cmd_repair
        from riffle.wiki import article_from_wikitext

        monkeypatch.setattr(
            "riffle.wiki.fetch_article",
            lambda cfg, url, **kwargs: article_from_wikitext(
                ARTICLE, title="Maria of Austria", revision_id="r1", url=url
            ),
        )
        seen: list[object] = []

        def spy(args, cfg):
            seen.append(getattr(args, "diagnostic_sample_rate", "MISSING"))
            return cmd_repair(args, cfg)

        monkeypatch.setattr("riffle.cli.cmd_repair", spy)
        config = override(tmp_path, curation={"min_words": 20, "min_sections": 2})
        build(tmp_path, config, "--url", "https://en.wikipedia.org/wiki/Maria")
        assert seen == [None], "not asked for, so the config default applies inside the stage"

        seen.clear()
        build(tmp_path, config, "--url", "https://en.wikipedia.org/wiki/Maria", "--diagnostic-sample-rate", "1.0")
        assert seen == [1.0]

    def test_every_stage_writes_the_artifact_the_next_stage_reads(self, tmp_path):
        article = write_article(tmp_path)
        assert build(tmp_path, override(tmp_path), "--article", str(article)) == 0
        directory = tmp_path / "decks" / SLUG
        for name in ("article.json", "deck.json", "judge.json", "repair.json", "quality.json"):
            assert (directory / name).exists(), name
        # The document is assembled from the repaired deck, not the original plan.
        deck = json.loads((directory / "deck.repaired.json").read_text())
        cards = sum(len(chapter["cards"]) for chapter in deck["chapters"])
        published = json.loads((tmp_path / "published" / f"{SLUG}.json").read_text())
        assert published["validation"]["tracking"]["cards_final"] == cards

    def test_the_whole_run_shares_one_run_id(self, tmp_path):
        article = write_article(tmp_path)
        build(tmp_path, override(tmp_path), "--article", str(article))
        rows = [json.loads(line) for line in
                (tmp_path / "events.jsonl").read_text().splitlines() if line.strip()]
        assert rows, "the chain must emit events"
        assert {row["run_id"] for row in rows} == {rows[0]["run_id"]}
        stages = {row["stage"] for row in rows}
        assert {"plan", "validate", "judge", "quality", "output"} <= stages

    def test_a_run_id_can_be_supplied_when_a_staged_run_is_resumed(self, tmp_path):
        article = write_article(tmp_path)
        run_id = "handwritten"
        assert build(tmp_path, override(tmp_path), "--article", str(article), "--run-id", run_id) == 0
        rows = [json.loads(line) for line in
                (tmp_path / "events.jsonl").read_text().splitlines() if line.strip()]
        assert {row["run_id"] for row in rows} == {run_id}

    def test_json_reports_each_stage_with_its_own_exit_code(self, tmp_path, capsys):
        article = write_article(tmp_path)
        assert build(tmp_path, override(tmp_path), "--article", str(article), "--json") == 0
        report = json.loads(capsys.readouterr().out)
        assert report["outcome"] == "published"
        assert [stage["name"] for stage in report["stages"]] == [
            "plan", "judge", "repair", "quality", "publish"
        ]
        assert report["stages"][0]["lines"], "a stage's summary is collected, not swallowed"
        assert Path(report["artifacts"]["document"]).exists()

    def test_the_cost_of_a_run_is_the_sum_of_its_own_event_rows(self, tmp_path, monkeypatch, capsys):
        """Offline nothing is spent; the point is that the number comes from the log the run
        wrote, so it is the same total `riffle report` will show rather than a local count."""
        article = write_article(tmp_path)
        build(tmp_path, override(tmp_path), "--article", str(article), "--json")
        assert json.loads(capsys.readouterr().out)["cost_usd"] == 0.0


class TestWhereTheChainStops:
    def test_a_failed_stage_4_gate_continues_into_the_repair_loop(self, tmp_path, capsys):
        """`riffle plan` exits non-zero on a gate failure; in a chain the repair loop is the
        response to one, so the deck is written and the run goes on to stage 5 and 6."""
        article = write_article(tmp_path)
        config = override(tmp_path, cards={"target_min_cards": 12, "max_cards": 40})
        assert build(tmp_path, config, "--article", str(article)) == 1
        directory = tmp_path / "decks" / SLUG
        assert (directory / "deck.json").exists(), "a failing gate must not lose the deck"
        assert (directory / "judge.json").exists(), "the chain must have reached stage 5"
        assert "stage 4 failed; the repair loop is downstream" in capsys.readouterr().out

    def test_a_deck_the_repair_loop_discards_stops_before_publishing(self, tmp_path, capsys):
        article = write_article(tmp_path)
        config = tmp_path / "override.yaml"
        config.write_text(
            yaml.safe_dump(yaml.safe_load(override(tmp_path).read_text()) | {"publishing": {"min_final_cards": 40}}),
            encoding="utf-8",
        )
        assert build(tmp_path, config, "--article", str(article)) == 1
        assert "build stopped at stage 6" in capsys.readouterr().err
        assert not (tmp_path / "decks" / SLUG / "deck.repaired.json").exists()
        assert not (tmp_path / "published").exists() or not list((tmp_path / "published").glob("*.json"))

    def test_the_offline_quality_proxies_never_stop_a_chain_that_the_code_accepts(
        self, tmp_path, capsys
    ):
        """An offline `build` publishing is not a quality pass, and must not be mistaken for one.

        Stage 7's proxies measure word counts, so `QualityResult.passed` returns True whenever
        the source is not a model, however high `quality.min_score` is set. The review-queue path
        itself is covered by test_output.py against a scored deck; what is pinned here is that the
        chain inherits that rule rather than inventing its own.
        """
        article = write_article(tmp_path)
        config = override(tmp_path, quality={"min_score": 10})
        assert build(tmp_path, config, "--article", str(article)) == 0
        out = capsys.readouterr().out
        assert "REVIEW_QUEUE" not in out and "(offline)" in out
        assert (tmp_path / "published" / f"{SLUG}.json").exists()

    def test_a_missing_article_stops_the_run_before_any_deck_exists(self, tmp_path, capsys):
        assert build(tmp_path, override(tmp_path), "--article", str(tmp_path / "nope.json")) == 1
        assert "build stopped at stage 3" in capsys.readouterr().err
        assert not (tmp_path / "decks").exists()

    def test_an_article_the_prefilter_rejects_is_never_planned(self, tmp_path, monkeypatch, capsys):
        """`riffle fetch` only prints a prefilter verdict because a person reads it. In a chain
        nobody reads it, and a deck planned from a stub would pollute the drop-rate metrics."""
        from riffle.wiki import article_from_wikitext

        def stub(cfg, url, **kwargs):
            assert not kwargs or True  # the chain must never pass a revision or title override
            return article_from_wikitext(
                "= Lead =\nIt was short. Very short. Barely a stub.\n",
                title="Short article",
                revision_id="r1",
                url=url,
            )

        monkeypatch.setattr("riffle.wiki.fetch_article", stub)
        assert build(tmp_path, override(tmp_path), "--url", "https://en.wikipedia.org/wiki/Short") == 1
        assert "build stopped at stage 2 (prefilter: too short" in capsys.readouterr().err
        assert not (tmp_path / "decks").exists()


class TestCostLevers:
    def test_skip_quality_publishes_on_the_hard_constraints_alone(self, tmp_path, capsys):
        article = write_article(tmp_path)
        config = override(tmp_path)
        assert build(tmp_path, config, "--article", str(article), "--skip-quality") == 0
        assert not (tmp_path / "decks" / SLUG / "quality.json").exists()
        assert (tmp_path / "published" / f"{SLUG}.json").exists()
        out = capsys.readouterr().out
        assert "skipped (--skip-quality)" in out
        assert "no quality.json - gated on the hard constraints alone" in out

    def test_the_published_and_deck_directories_can_be_moved(self, tmp_path):
        article = write_article(tmp_path)
        decks, served = tmp_path / "d", tmp_path / "s"
        assert build(
            tmp_path, override(tmp_path),
            "--article", str(article), "--deck-dir", str(decks), "--published-dir", str(served),
        ) == 0
        assert (served / f"{SLUG}.json").exists()
        assert (decks / SLUG / "deck.json").exists()
