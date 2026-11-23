"""The loop: its memory, its budget, and where it publishes.

No test here spends a token. `select` is driven with a fake `assess_all` and `run_pass` with a
fake runner that writes the artifacts a real `riffle build` writes, because what is being tested
is the loop's contract — which topics it refuses to rebuild, which directory a deck has to land in
for the app to see it, and when a pass decides it should stop.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from riffle import golden
from riffle.cli import main
from riffle.config import Config

from test_golden import TITLES, small_deck_overrides  # the same fixtures, so the same article
from riffle.curation.score import Assessment
from riffle.curation.sources import Candidate
from riffle.loop import (
    FAILED,
    PUBLISHED,
    REVIEW_QUEUE,
    Ledger,
    PassResult,
    Attempt,
    candidate_key,
    classify,
    looks_transient,
    pass_cost,
    run_pass,
    select,
    stopped_on_quota,
)


@pytest.fixture
def cfg():
    """The shipped defaults. Selection is tested against a faked pool and a faked scorer, so all
    the real config has to be is a `curation` section for those calls to receive."""
    return Config.load(env={})


def row(title: str, *, score: int, threshold: int = 7, status: str = "kept", sources: str = "featured") -> Assessment:
    return Assessment(
        title=title,
        status=status,
        sources=[sources],
        url=f"https://en.wikipedia.org/wiki/{title.replace(' ', '_')}",
        slug=title.lower().replace(' ', '-'),
        score=score,
        threshold=threshold,
        article_type="history" if "disaster" in title.lower() else "general",
    )


def fake_runner(*, fail: set[str] = frozenset(), review: set[str] = frozenset(), quota: bool = False):
    """A stand-in for `riffle build` that reads its paths out of the run's overlay, like the real
    command does, and leaves behind the artifacts a real build leaves behind.

    The loop's statuses are derived from files — a document in the published directory, a
    `review-queue.json` in the deck folder, and the run's own event rows, which is how a run id is
    matched to a slug — so the fake writes all three. Taking the directory from the overlay rather
    than from the test is the point: it proves the loop told the build where to publish.
    """
    import yaml

    def run(argv: list[str]) -> int:
        overlay = Path(argv[argv.index("--override") + 1])
        paths = (yaml.safe_load(overlay.read_text(encoding="utf-8")) or {}).get("paths") or {}
        published_dir, decks, events = (
            Path(paths["published_dir"]),
            Path(paths["decks_dir"]),
            Path(paths["events_log"]),
        )
        url = argv[argv.index("--url") + 1]
        run_id = argv[argv.index("--run-id") + 1]
        slug = url.rsplit("/", 1)[-1].replace("_", "-").lower()
        if url in fail:
            # A build that dies before stage 2 never emits a row, so the loop has only the URL to
            # name it with. That is the case worth pinning down, not smoothing over.
            reason = "exceeded your current quota, please check your plan and billing" if quota else "fetch failed"
            raise RuntimeError(reason)

        events.parent.mkdir(parents=True, exist_ok=True)
        with events.open("a", encoding="utf-8") as handle:
            handle.write(
                json.dumps({"event": "deck_run", "run_id": run_id, "stage": "publish", "slug": slug, "cost_usd": 0.25}) + "\n"
            )
        if url in review:
            (decks / slug).mkdir(parents=True, exist_ok=True)
            (decks / slug / "review-queue.json").write_text(json.dumps({"validation": {"passed": False}}), encoding="utf-8")
            return 1
        published_dir.mkdir(parents=True, exist_ok=True)
        (published_dir / f"{slug}.json").write_text(json.dumps({"slug": slug, "chapters": []}), encoding="utf-8")
        return 0

    return run


# --- the ledger -------------------------------------------------------------------------


def test_candidate_key_is_the_title_whichever_way_it_was_spelled():
    assert candidate_key("https://en.wikipedia.org/wiki/The_Chernobyl_disaster") == "the chernobyl disaster"
    assert candidate_key("The Chernobyl disaster") == candidate_key("the_chernobyl_disaster")
    assert candidate_key("https://en.wikipedia.org/wiki/Chernobyl#Notes") == "chernobyl"


def test_the_ledger_survives_a_restart(tmp_path: Path):
    path = tmp_path / "ledger.json"
    ledger = Ledger.load(path)
    ledger.record(Attempt(key="curie", title="Marie Curie", status=PUBLISHED, tried_at="now", url="u"))
    again = Ledger.load(path)
    assert again.get("curie").status == PUBLISHED
    assert again.blocks("curie") is True
    assert again.blocks("nothing") is False


def test_a_corrupt_ledger_is_kept_not_ignored(tmp_path: Path):
    path = tmp_path / "ledger.json"
    path.write_text("{not json", encoding="utf-8")
    ledger = Ledger.load(path)
    assert ledger.attempts == {}
    assert path.with_suffix(".corrupt.json").exists()


def test_published_and_review_queue_are_final_but_a_failure_can_be_retried(tmp_path: Path):
    ledger = Ledger.load(tmp_path / "ledger.json")
    ledger.record(Attempt(key="done", title="Done", status=PUBLISHED, tried_at="now"))
    ledger.record(Attempt(key="queued", title="Queued", status=REVIEW_QUEUE, tried_at="now"))
    ledger.record(Attempt(key="broke", title="Broke", status=FAILED, tried_at="now"))

    assert ledger.blocks("done") and ledger.blocks("queued")
    assert ledger.blocks("broke") is True           # a pass does not retry by itself...
    assert ledger.blocks("broke", retry_failed=True) is False  # ...unless it is told to


def test_recording_twice_keeps_the_history(tmp_path: Path):
    ledger = Ledger.load(tmp_path / "ledger.json")
    ledger.record(Attempt(key="x", title="X", status=FAILED, tried_at="now"))
    ledger.record(Attempt(key="x", title="X", status=PUBLISHED, tried_at="later"))
    attempt = ledger.get("x")
    assert (attempt.status, attempt.attempts) == (PUBLISHED, 2)


# --- reading what a build did ------------------------------------------------------------


def test_classification_reads_the_files_not_the_exit_code(tmp_path: Path):
    published = tmp_path / "published"
    published.mkdir()
    (published / "curie.json").write_text("{}", encoding="utf-8")

    entry = golden.GoldenEntry(url="https://en.wikipedia.org/wiki/Marie_Curie", article_type="biography")

    ok = golden.GoldenRun(entry=entry, run_id="r1", exit_code=0, slug="curie")
    assert classify(ok, published) == (PUBLISHED, "")

    # Exit 0 with no document in the directory the app reads is a failure, whatever it printed.
    lying = golden.GoldenRun(entry=entry, run_id="r2", exit_code=0, slug="nothere")
    assert classify(lying, published)[0] == FAILED

    folder = tmp_path / "decks" / "curie"
    folder.mkdir(parents=True)
    (folder / "review-queue.json").write_text("{}", encoding="utf-8")
    queued = golden.GoldenRun(entry=entry, run_id="r3", exit_code=1, slug="curie", deck_dir=folder)
    assert classify(queued, published)[0] == REVIEW_QUEUE


def test_a_pass_stops_only_on_a_quota_every_run_hit(tmp_path: Path):
    def failed_run(text: str) -> golden.GoldenRun:
        log = tmp_path / f"{abs(hash(text))}.log"
        log.write_text(f"==> plan\n  some stage\n{text}\n", encoding="utf-8")
        return golden.GoldenRun(entry=golden.GoldenEntry(url="u", article_type="general"), run_id="r", exit_code=1, log_path=log)

    quota = "cannot start Gemini: 429 RESOURCE_EXHAUSTED, exceeded your current quota"
    runs = [failed_run(quota), failed_run(quota)]
    assert stopped_on_quota(runs) == quota.strip()
    assert stopped_on_quota([failed_run(quota), failed_run("fetch failed")]) is None
    assert stopped_on_quota([]) is None


def test_pass_cost_adds_up_the_runs_it_owns(tmp_path: Path):
    events = tmp_path / "events.jsonl"
    events.write_text(
        "\n".join(
            json.dumps(row_)
            for row_ in [
                {"run_id": "mine", "cost_usd": 0.4},
                {"run_id": "mine", "cost_usd": 0.1},
                {"run_id": "someone else's run from this afternoon", "cost_usd": 99.0},
            ]
        ),
        encoding="utf-8",
    )
    assert pass_cost(events, ["mine"]) == pytest.approx(0.5)


def test_a_failure_that_clears_on_its_own_is_retried_and_one_that_does_not_is_not():
    assert looks_transient("planner v1 failed after 4 attempts: 503 UNAVAILABLE. high demand")
    assert looks_transient("cannot start Gemini: 429 RESOURCE_EXHAUSTED, exceeded your current quota")
    assert looks_transient("Wikipedia request timed out after 30s")
    assert not looks_transient("E-CARD-009: card 1 does not name the article's subject")
    assert not looks_transient("")


def test_a_transient_failure_is_what_a_503_afternoon_leaves_behind(tmp_path: Path):
    """Google was saturated for an hour; the loop must not shelve every topic it touched."""
    published = tmp_path / "published"
    entries = [golden.GoldenEntry(url="https://en.wikipedia.org/wiki/Marie_Curie", article_type="biography")]
    ledger = Ledger.load(tmp_path / "ledger.json")

    run_pass(
        None,
        entries=entries,
        ledger=ledger,
        published_dir=published,
        out=tmp_path / "run",
        offline=True,
        runner=fake_runner(fail={"https://en.wikipedia.org/wiki/Marie_Curie"}, quota=True),
    )
    attempt = ledger.get(candidate_key("Marie Curie"))
    assert attempt.status == FAILED and attempt.transient is True
    assert ledger.blocks(candidate_key("Marie Curie")) is False, "the next pass tries it again by itself"

    # The same topic refused by a stage is a different answer, and re-building it forever would be
    # paying for a decision the pipeline already made.
    ledger.record(Attempt(key="refused", title="Refused", status=FAILED, tried_at="now", reason="stage 4: 6 validator failures"))
    assert ledger.blocks("refused") is True
    assert ledger.blocks("refused", retry_failed=True) is False


# --- selection ---------------------------------------------------------------------------


@pytest.fixture
def patch_pool(monkeypatch, tmp_path: Path):
    """Point the pools and the scoring at fakes, so selection is tested as selection."""

    def apply(candidates: list[Candidate], rows: list[Assessment]):
        monkeypatch.setattr("riffle.curation.collect", lambda cfg, sources, **kw: list(candidates))
        monkeypatch.setattr("riffle.curation.build_sources", lambda cfg, **kw: [])
        seen: dict = {}

        def fake_assess_all(cfg, pool, **kwargs):
            seen["pool"] = list(pool)
            return [row_ for row_ in rows if row_.title in {c.title for c in pool}]

        monkeypatch.setattr("riffle.curation.score.assess_all", fake_assess_all)
        return seen

    return apply


def test_selection_takes_the_best_untried_candidates(cfg, patch_pool):
    candidates = [Candidate(title=title) for title in ("A", "B", "C")]
    patch_pool(candidates, [row("A", score=8), row("B", score=9), row("C", score=3)])
    ledger = Ledger.load(Path("/tmp") / "unused-ledger.json")

    found = select(cfg, max_topics=2, pool_size=3, ledger=ledger)
    entries, rows = found.entries, found.rows
    assert [entry.url for entry in entries] == [
        "https://en.wikipedia.org/wiki/B",
        "https://en.wikipedia.org/wiki/A",
    ], "highest score first, and the below-threshold candidate is not an entry"
    assert "score 9/7" in entries[0].note
    assert len(rows) == 3, "every candidate is still scored, because the rejected rows are the tuning data"


def test_selection_skips_what_the_ledger_has_dealt_with(cfg, patch_pool):
    candidates = [Candidate(title="A"), Candidate(title="B")]
    patch_pool(candidates, [row("A", score=9), row("B", score=8)])
    ledger = Ledger.load(Path("/tmp") / "unused-2.json")
    ledger.record(Attempt(key=candidate_key("https://en.wikipedia.org/wiki/A"), title="A", status=PUBLISHED, tried_at="now"))

    entries = select(cfg, max_topics=5, pool_size=2, ledger=ledger).entries
    assert [entry.url for entry in entries] == ["https://en.wikipedia.org/wiki/B"]


def test_nothing_to_build_says_which_kind_of_nothing(cfg, patch_pool):
    candidates = [Candidate(title="A")]
    patch_pool(candidates, [row("A", score=9)])
    ledger = Ledger.load(Path("/tmp") / "unused-4.json")
    ledger.record(Attempt(key=candidate_key("A"), title="A", status=PUBLISHED, tried_at="now"))

    done = select(cfg, max_topics=3, pool_size=1, ledger=ledger)
    assert done.entries == [] and done.blocked == 1
    assert done.empty_because_of_the_ledger is True

    patch_pool([Candidate(title="A"), Candidate(title="B")], [row("A", score=2, status="below_threshold"), row("B", score=1, status="below_threshold")])
    refused = select(cfg, max_topics=3, pool_size=2, ledger=Ledger.load(Path("/tmp") / "unused-5.json"))
    assert refused.entries == [] and refused.blocked == 0
    assert refused.empty_because_of_the_ledger is False, "a rubric to tune is not a pool to widen"


def test_a_seed_url_is_scored_like_anything_else(cfg, patch_pool, monkeypatch):
    seen: dict = {}

    def fake_assess_all(cfg_, pool, **kwargs):
        seen["titles"] = [c.title for c in pool]
        return [Assessment(title=c.title, status="below_threshold", url=c.url, score=2, threshold=7) for c in pool]

    monkeypatch.setattr("riffle.curation.score.assess_all", fake_assess_all)
    ledger = Ledger.load(Path("/tmp") / "unused-3.json")

    entries = select(cfg, max_topics=3, pool_size=0, ledger=ledger, seeds=["https://en.wikipedia.org/wiki/Pompeii"]).entries
    assert seen["titles"] == ["pompeii"], "a seed goes into the same pool as the featured articles"
    assert entries == [], "a URL is a request to consider an article, not permission to publish one"


def test_an_unknown_pool_name_is_an_error(cfg, patch_pool):
    patch_pool([], [])
    with pytest.raises(ValueError, match="unknown pool"):
        select(cfg, max_topics=1, pool_size=5, sources=["teleport"], ledger=Ledger.load(Path("/tmp/x.json")))


# --- a pass -------------------------------------------------------------------------------


def test_a_pass_publishes_where_the_app_reads_and_remembers_every_topic(tmp_path: Path):
    published = tmp_path / "published"
    out = tmp_path / "run"
    ledger = Ledger.load(tmp_path / "loop" / "ledger.json")
    entries = [
        golden.GoldenEntry(url="https://en.wikipedia.org/wiki/Marie_Curie", article_type="biography", position=0),
        golden.GoldenEntry(url="https://en.wikipedia.org/wiki/Pompeii", article_type="history", position=1),
        golden.GoldenEntry(url="https://en.wikipedia.org/wiki/Broken", article_type="general", position=2),
    ]

    result = run_pass(
        None,
        entries=entries,
        ledger=ledger,
        published_dir=published,
        out=out,
        offline=True,
        runner=fake_runner(review={"https://en.wikipedia.org/wiki/Pompeii"}, fail={"https://en.wikipedia.org/wiki/Broken"}),
    )

    assert sorted(p.name for p in published.glob("*.json")) == ["marie-curie.json"]
    assert result.published == ["marie-curie"]
    assert result.review_queue == ["pompeii"]
    assert result.failed == ["Broken"], "a run that never emitted an event row is named by its URL"
    # Both decks were written and judged; only the build that died before stage 2 spent nothing,
    # and a pass that refuses to say what a review-queue deck cost would be lying about its budget.
    assert result.cost_usd == pytest.approx(0.5)

    # The ledger is the loop's memory: what a restart must not do is rebuild these.
    assert ledger.get(candidate_key("Marie Curie")).status == PUBLISHED
    assert ledger.get(candidate_key("Pompeii")).document == ""
    assert ledger.blocks(candidate_key("Marie Curie")) is True
    assert ledger.blocks(candidate_key("Broken")) is True
    assert ledger.blocks(candidate_key("Broken"), retry_failed=True) is False

    # And the run told `riffle build` where to publish, rather than moving files afterwards.
    overlay = (out / "config.yaml").read_text(encoding="utf-8")
    assert f"published_dir: {published}" in overlay


def test_a_pass_with_nothing_to_do_says_so(tmp_path: Path):
    result = run_pass(
        None,
        entries=[],
        ledger=Ledger.load(tmp_path / "ledger.json"),
        published_dir=tmp_path / "published",
        out=tmp_path / "run",
    )
    assert isinstance(result, PassResult) and result.attempted == 0
    assert result.skipped_reason == "nothing new to build"


def test_a_quota_pass_reports_that_it_stopped(tmp_path: Path):
    published = tmp_path / "published"
    result = run_pass(
        None,
        entries=[golden.GoldenEntry(url="https://en.wikipedia.org/wiki/Marie_Curie", article_type="biography")],
        ledger=Ledger.load(tmp_path / "ledger.json"),
        published_dir=published,
        out=tmp_path / "run",
        offline=True,
        runner=fake_runner(fail={"https://en.wikipedia.org/wiki/Marie_Curie"}, quota=True),
    )
    assert result.stopped and "quota" in result.stopped
    assert result.failed == ["Marie_Curie"]


# --- the command, end to end ---------------------------------------------------------------


def stub_wiki(monkeypatch):
    def fetch(cfg, url, **kwargs):
        from riffle.wiki.fetch import article_from_wikitext

        title, wikitext = TITLES[url.rsplit("/", 1)[-1]]
        return article_from_wikitext(wikitext, title=title, revision_id="r1", url=url)

    monkeypatch.setattr("riffle.wiki.fetch_article", fetch)


def test_the_command_builds_publishes_and_remembers(tmp_path: Path, monkeypatch, capsys):
    """One pass of the real command, offline, into a directory the app would be reading."""
    stub_wiki(monkeypatch)
    published, out = tmp_path / "published", tmp_path / "loop"

    code = main(
        [
            "--offline",
            "--override",
            str(small_deck_overrides(tmp_path)),
            "loop",
            "--pool-size",
            "0",
            "--url",
            "https://en.wikipedia.org/wiki/Marie_Curie",
            "--published-dir",
            str(published),
            "--out",
            str(out),
        ]
    )
    captured = capsys.readouterr()
    assert code == 0, captured.err
    assert list(published.glob("*.json")), "the deck landed where the app looks, not in the run directory"
    assert "1 published" in captured.err

    ledger = json.loads((out / "ledger.json").read_text(encoding="utf-8"))
    recorded = list(ledger["attempts"].values())
    assert len(recorded) == 1 and recorded[0]["status"] == "published"

    # The whole point of the ledger: the next pass has nothing to rebuild.
    capsys.readouterr()
    code = main(
        [
            "--offline",
            "--override",
            str(small_deck_overrides(tmp_path)),
            "loop",
            "--pool-size",
            "0",
            "--url",
            "https://en.wikipedia.org/wiki/Marie_Curie",
            "--published-dir",
            str(published),
            "--out",
            str(out),
        ]
    )
    second = capsys.readouterr()
    assert code == 0, second.err
    assert "0 topic(s)" in second.err or "nothing new" in second.err, second.err
    assert len(json.loads((out / "ledger.json").read_text(encoding="utf-8"))["attempts"]) == 1
