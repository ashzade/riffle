"""Stage 1: candidate pools, the AI-free pre-filter, and the narrative score.

What these tests guard: pools are interchangeable and merged, nothing reaches the model that
code could have rejected for free, a duplicate title is scored once, and every candidate
produces a row whatever happened to it — the rejected ones included, because that is the data
the threshold is tuned against.
"""

from __future__ import annotations

import argparse
import json
import tempfile
from datetime import date
from pathlib import Path

import pytest
import yaml
from pydantic import ValidationError

from riffle.cli import load_config, main
from riffle.curation import (
    ARTICLE_TYPES,
    Assessment,
    Candidate,
    CategorySource,
    CurateResponse,
    PageviewsSource,
    assess,
    assess_all,
    build_sources,
    classify,
    collect,
    heading_lines,
    lead_text,
    merge,
    offline_score,
    recent_days,
    score_article,
    write_assessments,
)
from riffle.curation.sources import REST_PAGEVIEWS_TOP
from riffle.genai import CallOutcome, Usage
from riffle.wiki.api import HttpError, MediaWikiClient
from riffle.wiki.fetch import article_from_wikitext

# A prose lead, then `==` sections: the shape a real article has, and the shape
# `article_from_wikitext` marks as the lead section.
ARTICLE = """The disaster at the Chernobyl power station began as a safety test that went wrong.
Operators lost control of the reactor and the building blew apart.

== Background ==
The plant had been opened in 1977.
Engineers had warned about the design for years.
Nobody in the ministry read the warnings.

== The test ==
The test was scheduled for the night shift.
A junior supervisor authorised it without asking.
The reactor became unstable within minutes.

== Aftermath ==
Firefighters arrived without protective equipment.
The evacuation began thirty-six hours later.
A sarcophagus was built over the ruined core.
"""

STRIP = ["See also", "Notes", "References", "External links"]


def cfg(**overrides):
    values: dict = {}
    for key, value in json.loads(json.dumps(overrides)).items():
        node = values
        parts = key.split(".")
        for part in parts[:-1]:
            node = node.setdefault(part, {})
        node[parts[-1]] = value
    directory = Path(tempfile.mkdtemp())
    path = directory / "curation-config.yaml"
    path.write_text(yaml.safe_dump(values), encoding="utf-8")
    return load_config(argparse.Namespace(config=None, override=[str(path)], offline=True))


def article(text=ARTICLE, title="Chernobyl disaster", revision="r1"):
    return article_from_wikitext(
        text, title=title, revision_id=revision, url=f"u://{title}", strip_sections=STRIP
    )


class WikiTransport:
    """MediaWiki double: category listings, and one article's wikitext on request."""

    def __init__(self, *, members=(), wikitext=ARTICLE, revid="7", pages=None, pages_left=0):
        self.members = list(members)
        self.wikitext = wikitext
        self.revid = revid
        self.pages = pages or {}
        self.pages_left = pages_left
        self.calls: list[dict] = []

    def get_json(self, params, *, url=None):
        self.calls.append(params)
        if params.get("gcmtitle"):
            pages = {
                str(index): {"title": title, "ns": 0}
                for index, title in enumerate(self.members)
            }
            payload = {"query": {"pages": pages}}
            if self.pages_left:
                payload["continue"] = {"gcmcontinue": "next"}
                self.pages_left -= 1
            return payload
        # The API answers with the canonical title, spaces and all.
        title = params.get("titles", "").replace("_", " ")
        if title in self.pages:
            return self.pages[title]
        if title == "Missing article":
            return {"query": {"pages": {"1": {"title": title, "missing": ""}}}}
        if "content" in str(params.get("rvprop", "")):
            page = {"revisions": [{"revid": self.revid, "slots": {"main": {"*": self.wikitext}}}]}
        else:
            page = {"revisions": [{"revid": self.revid}]}
        page.update({"title": title, "length": 4000, "ns": 0})
        return {"query": {"pages": {"123": page}}}


class RestTransport:
    """Wikimedia REST double: the day's most-read list, keyed by the URL's date."""

    def __init__(self, by_day: dict[str, list[tuple[str, int]]]):
        self.by_day = by_day
        self.urls: list[str] = []

    def get_json(self, params, *, url=None):
        self.urls.append(str(url))
        key = str(url).rsplit("/", 3)[-3:]
        rows = self.by_day.get("/".join(key), [])
        return {"items": [{"articles": [{"article": t, "views": v} for t, v in rows]}]}


class StubClient:
    """Stands in for GeminiClient: returns a canned score, records the call."""

    def __init__(self, response):
        self.response = response
        self.calls: list[dict] = []
        self.prompts = None

    def call(self, **kwargs):
        self.calls.append(kwargs)
        check = kwargs.get("check")
        if check is not None:
            check(self.response)
        return CallOutcome(
            model="stub-flash",
            prompt=kwargs["prompt"],
            prompt_version=1,
            value=self.response,
            usage=Usage(input_tokens=200, output_tokens=20),
            cost_usd=0.0004,
            latency_ms=1.0,
            attempts=1,
            cache_hit=False,
        )


# --- pools -------------------------------------------------------------------------


def test_category_source_reads_the_list_wikipedia_curates():
    transport = WikiTransport(members=["Chernobyl disaster", "Kossuth"])
    source = CategorySource(client=MediaWikiClient(transport), category="Featured articles")
    candidates = source.candidates(10)
    assert [candidate.title for candidate in candidates] == ["Chernobyl disaster", "Kossuth"]
    assert candidates[0].sources == ["featured"]
    assert candidates[0].url.endswith("/wiki/Chernobyl_disaster")
    assert transport.calls[0]["gcmtitle"] == "Category:Featured articles"
    # Subcategories and portals show up in a category listing but are not articles.
    assert transport.calls[0]["gcmtype"] == "page"


def test_a_pool_asks_for_recently_promoted_articles_not_alphabetical_ones():
    transport = WikiTransport(members=["Kossuth"])
    CategorySource(client=MediaWikiClient(transport), category="Featured articles").candidates(1)
    assert transport.calls[0]["gcmsort"] == "timestamp"
    assert transport.calls[0]["gcmdir"] == "descending"

    alphabetical = WikiTransport(members=["Kossuth"])
    CategorySource(
        client=MediaWikiClient(alphabetical), category="Featured articles", order="title"
    ).candidates(1)
    assert "gcmsort" not in alphabetical.calls[0]


def test_category_source_pages_until_the_request_is_filled():
    transport = WikiTransport(members=["One", "Two"], pages_left=1)
    source = CategorySource(client=MediaWikiClient(transport), category="Featured articles")
    assert [candidate.title for candidate in source.candidates(3)] == ["One", "Two", "One", "Two"][:3]
    assert len(transport.calls) == 2


def test_category_source_ignores_pages_outside_the_article_namespace():
    client = MediaWikiClient(
        type(
            "NamespaceOnlyTransport",
            (),
            {
                "get_json": lambda self, params, *, url=None: {
                    "query": {
                        "pages": {
                            "1": {"title": "Portal:Current events", "ns": 100},
                            "2": {"title": "Real article", "ns": 0},
                        }
                    }
                }
            },
        )()
    )
    assert CategorySource(client=client, category="Good articles").candidates(5) == [
        Candidate(title="Real article", sources=["good"], url=client.page_url("Real article"))
    ]


def pageviews(by_day, *, days=3, threshold=0, today=date(2026, 11, 21)):
    return PageviewsSource(
        transport=RestTransport(by_day), days=days, threshold=threshold, top=50, today=today
    )


def test_pageviews_sums_the_window_and_never_counts_today():
    source = pageviews(
        {
            "2026/11/20": [("Chernobyl disaster", 100), ("2026", 900)],
            "2026/11/19": [("Chernobyl disaster", 50)],
            "2026/11/18": [],
            "2026/11/21": [("Chernobyl disaster", 100000)],
        }
    )
    transport = source.transport
    counts = source.totals()
    assert counts["Chernobyl disaster"] == 150
    assert "2026" not in counts  # a bare year is a calendar, not a story
    assert transport.urls == [
        f"{REST_PAGEVIEWS_TOP}/en.wikipedia/all-access/{day:%Y/%m/%d}"
        for day in (date(2026, 11, 20), date(2026, 11, 19), date(2026, 11, 18))
    ]


def test_recent_days_excludes_the_partial_day():
    days = recent_days(today=date(2026, 11, 21), days=3)
    assert days == [date(2026, 11, 20), date(2026, 11, 19), date(2026, 11, 18)]


def test_pageviews_titles_arrive_as_titles_not_as_urls():
    source = pageviews(
        {
            "2026/11/20": [("Main_Page", 9000), ("Deaths_in_2026", 8000), ("A_film", 7000)],
            "2026/11/19": [],
            "2026/11/18": [],
        }
    )
    assert [candidate.title for candidate in source.candidates(10)] == ["A film"]


def test_pageviews_drops_titles_that_cannot_become_a_deck():
    source = pageviews(
        {
            "2026/11/20": [
                ("Deaths in 2026", 500),
                ("Main Page", 400),
                ("Wikipedia:Contact us", 300),
                ("Portal:Current events", 200),
                ("-", 100),
                ("A real article", 90),
            ],
            "2026/11/19": [],
            "2026/11/18": [],
        }
    )
    assert [candidate.title for candidate in source.candidates(10)] == ["A real article"]


def test_pageviews_applies_the_threshold_and_ranks_by_views():
    source = pageviews(
        {
            "2026/11/20": [("Busy", 900), ("Quiet", 100), ("Sleepy", 500)],
            "2026/11/19": [("Quiet", 700), ("Sleepy", 100)],
            "2026/11/18": [],
        },
        threshold=800,
    )
    candidates = source.candidates(10)
    assert [candidate.title for candidate in candidates] == ["Busy", "Quiet"]  # 900 and 800
    assert candidates[0].views == 900
    assert candidates[1].views == 800
    assert candidates[0].sources == ["pageviews"]


def test_merge_collapses_a_title_that_appears_in_every_pool():
    merged = merge(
        [
            Candidate(title="Chernobyl disaster", sources=["featured"], url="a"),
            Candidate(title="Chernobyl_Disaster", sources=["pageviews"], views=900),
            Candidate(title="Chernobyl disaster", sources=["good"], views=40),
            Candidate(title="Kossuth", sources=["good"]),
        ]
    )
    assert [candidate.title for candidate in merged] == ["Chernobyl disaster", "Kossuth"]
    first = merged[0]
    assert first.sources == ["featured", "pageviews", "good"]
    assert first.views == 900  # the highest figure seen, from the pool that measured it
    assert first.url == "a"


def test_build_sources_follows_config_and_refuses_an_unknown_pool():
    sources = build_sources(cfg(curation={"sources": ["good", "featured"]}), client=MediaWikiClient(WikiTransport()))
    assert [source.name for source in sources] == ["good", "featured"]
    with pytest.raises(ValueError, match="unknown curation source"):
        build_sources(cfg(curation={"sources": ["wikisource"]}), client=MediaWikiClient(WikiTransport()))


def test_collect_caps_each_pool_and_the_total():
    class Fake:
        def __init__(self, name, titles):
            self.name = name
            self._titles = titles

        def candidates(self, limit):
            return [Candidate(title=title, sources=[self.name]) for title in self._titles[:limit]]

    pools = [Fake("featured", [f"F{i}" for i in range(100)]), Fake("good", ["F0", "G0", "G1"])]
    gathered = collect(cfg(), pools, per_source=2)
    assert [candidate.title for candidate in gathered] == ["F0", "F1", "G0"]
    assert gathered[0].sources == ["featured", "good"]  # merged across pools, still one row
    assert [candidate.title for candidate in collect(cfg(), pools, per_source=2, limit=2)] == ["F0", "F1"]


# --- pre-filter and score --------------------------------------------------------------


def test_the_prefilter_rejects_before_the_model_is_called():
    client = StubClient(CurateResponse(score=9, reason="A story.", article_type="event"))
    row = assess(
        cfg(curation={"min_words": 100000, "score_threshold": 7}),
        Candidate(title="Chernobyl disaster", sources=["featured"]),
        client=client,
        article=article(),
    )
    assert row.status == "prefiltered"
    assert "too short" in row.error
    assert client.calls == []
    assert row.score is None
    # A rejected article still carries its measurements: this file is what the threshold is tuned on.
    assert row.word_count > 0 and row.sections == 3


def test_a_score_at_the_threshold_is_kept_and_carries_the_type():
    client = StubClient(CurateResponse(score=7, reason="A test, a cover-up, a cost.", article_type="event"))
    row = assess(
        cfg(curation={"min_words": 40, "min_sections": 2, "score_threshold": 7}),
        Candidate(title="Chernobyl disaster", sources=["featured"]),
        client=client,
        article=article(),
    )
    assert row.status == "kept" and row.kept
    assert row.article_type == "event"
    assert row.reason == "A test, a cover-up, a cost."
    assert row.cost_usd == pytest.approx(0.0004)
    call = client.calls[0]
    assert call["prompt"] == "curate" and call["role"] == "flash"
    assert call["revision"] == "r1"  # the cache key, so a rerun of the same revision is free
    assert call["stage"] == "curation"


def test_a_score_below_the_threshold_is_recorded_not_kept():
    client = StubClient(CurateResponse(score=4, reason="A description of a plant.", article_type="place"))
    row = assess(
        cfg(curation={"min_words": 40, "min_sections": 2, "score_threshold": 7}),
        Candidate(title="Chernobyl disaster", sources=["good"]),
        client=client,
        article=article(),
    )
    assert row.status == "below_threshold" and not row.kept
    assert row.score == 4


def test_the_scout_sees_only_the_title_the_opening_and_the_outline():
    client = StubClient(CurateResponse(score=8, reason="Rising tension.", article_type="event"))
    score_article(article(), client, cfg())
    variables = client.calls[0]["variables"]
    assert set(variables) == {"title", "lead", "headings"}
    assert variables["title"] == "Chernobyl disaster"
    assert "safety test" in variables["lead"]
    assert variables["headings"].splitlines() == ["- Background", "- The test", "- Aftermath"]


def test_the_lead_is_cut_short_rather_than_sent_whole():
    sentences = [
        "The governor was the youngest of her line.",
        "She married into the Spanish court at twenty.",
        "The marriage was arranged for an alliance, not for love.",
        "Her husband kept her away from the council.",
        "She wrote home every week about the weather.",
        "Nobody read the letters at the time.",
        "They survive in an archive in Madrid.",
    ]
    lead = lead_text(article("\n".join(sentences) + "\n\n== Later years ==\nShe retired.\n",
                              title="Long lede"), max_sentences=3)
    assert lead == " ".join(sentences[:3])


def test_subsections_are_indented_so_the_second_act_is_visible():
    text = ARTICLE + "\n=== Evacuation ===\nThe town was emptied.\n"
    assert heading_lines(article(text)).splitlines() == [
        "- Background", "- The test", "- Aftermath", "  - Evacuation",
    ]


def test_the_score_is_one_to_ten_and_the_type_is_a_closed_list():
    with pytest.raises(ValidationError):
        CurateResponse(score=0, reason="nothing", article_type="event")
    with pytest.raises(ValidationError):
        CurateResponse(score=11, reason="nothing", article_type="event")
    with pytest.raises(ValidationError):
        CurateResponse(score=5, reason="nothing", article_type="war story")
    with pytest.raises(ValidationError):
        CurateResponse(score=5, reason="nothing", article_type="event", kept=True)
    assert set(ARTICLE_TYPES) == {"biography", "event", "science", "place", "other"}


def test_offline_scoring_is_labelled_and_cannot_oversell():
    event_headings = article()
    reference = article(
        """The plant sits beside a river and covers several hectares.

== Geography ==
The land is flat and the river floods.

== Demographics ==
The population is small and ageing.

== Economy ==
Farming employs most of the town.
"""
    )
    events = offline_score(event_headings, cfg())
    dry = offline_score(reference, cfg())
    assert events.source == "offline" and dry.source == "offline"
    assert events.score > dry.score
    assert dry.score <= 5
    assert all(row.score <= 8 for row in (events, dry))
    assert "narrative potential needs a model" in events.reason


def test_classify_reads_the_shape_of_an_article_not_its_fame():
    assert classify(article("She was born in 1528 and died in 1603.\n")) == "biography"
    assert classify(article(ARTICLE)) == "event"
    assert classify(article("It covers several hectares.\n\n== Demographics ==\nSmall.\n")) == "place"


def test_a_candidate_that_cannot_be_fetched_is_a_row_not_a_crash():
    def flaky(cfg_, ref, *, client=None):
        if ref == "Missing article":
            raise HttpError("article not found")
        return article(title=ref)

    rows = assess_all(
        cfg(curation={"min_words": 40, "min_sections": 2, "score_threshold": 7}),
        [Candidate(title="Missing article"), Candidate(title="Chernobyl disaster")],
        client=StubClient(CurateResponse(score=9, reason="A story.", article_type="event")),
        fetch=flaky,
    )
    assert [row.status for row in rows] == ["fetch_failed", "kept"]
    assert "article not found" in rows[0].error
    assert rows[0].title == "Missing article"  # the row is about the title, not the fetch


def test_a_model_that_fails_one_article_does_not_end_the_pool():
    class Boom(StubClient):
        def call(self, **kwargs):
            if kwargs["revision"] == "boom":
                raise RuntimeError("quota exceeded")
            return super().call(**kwargs)

    rows = assess_all(
        cfg(curation={"min_words": 40, "min_sections": 2, "score_threshold": 7}),
        [Candidate(title="Chernobyl disaster"), Candidate(title="Kossuth")],
        client=Boom(CurateResponse(score=9, reason="A story.", article_type="biography")),
        fetch=lambda cfg_, ref, *, client=None: article(
            title=ref, revision="boom" if ref == "Chernobyl disaster" else "ok"
        ),
    )
    assert [row.status for row in rows] == ["score_failed", "kept"]


def test_rows_are_appended_with_the_run_they_came_from(tmp_path):
    destination = tmp_path / "candidates.jsonl"
    first = Assessment(title="One", status="kept", score=8, reason="r", article_type="event")
    second = Assessment(title="Two", status="prefiltered", error="too short")
    write_assessments([first], destination, run_id="run-a")
    write_assessments([second], destination, run_id="run-a")
    lines = [json.loads(line) for line in destination.read_text().splitlines()]
    assert [line["title"] for line in lines] == ["One", "Two"]
    assert all(line["run_id"] == "run-a" for line in lines)
    assert [line["status"] for line in lines] == ["kept", "prefiltered"]
    assert lines[1]["score"] is None


# --- the command -----------------------------------------------------------------------


def test_curate_scores_a_hand_made_shortlist_without_a_pool(tmp_path, monkeypatch, capsys):
    transport = WikiTransport(revid="77")
    monkeypatch.setattr(MediaWikiClient, "create", classmethod(lambda cls, cfg_, language=None: MediaWikiClient(transport)))
    code = main(
        [
            "--offline",
            "--override",
            str(_tiny_config(tmp_path)),
            "curate",
            "--title",
            "Chernobyl disaster",
            "--out",
            str(tmp_path / "candidates.jsonl"),
        ]
    )
    assert code == 0
    rows = [json.loads(line) for line in (tmp_path / "candidates.jsonl").read_text().splitlines()]
    assert len(rows) == 1
    assert rows[0]["title"] == "Chernobyl disaster"
    assert rows[0]["sources"] == ["titles"]
    assert rows[0]["revision_id"] == "77"
    assert rows[0]["source"] == "offline"
    out = capsys.readouterr().out
    assert "kept:" in out and "candidates:   1" in out


def test_curate_refuses_a_pool_it_does_not_have(tmp_path, monkeypatch, capsys):
    transport = WikiTransport(members=[])
    monkeypatch.setattr(MediaWikiClient, "create", classmethod(lambda cls, cfg_, language=None: MediaWikiClient(transport)))
    assert main(["--offline", "curate", "--source", "wikisource", "--out", str(tmp_path / "c.jsonl")]) == 1
    assert "unknown pool(s)" in capsys.readouterr().err


def test_curate_reports_an_empty_pool(tmp_path, monkeypatch, capsys):
    transport = WikiTransport(members=[])
    monkeypatch.setattr(MediaWikiClient, "create", classmethod(lambda cls, cfg_, language=None: MediaWikiClient(transport)))
    assert main(["--offline", "curate", "--source", "featured", "--out", str(tmp_path / "c.jsonl")]) == 1
    assert "returned nothing" in capsys.readouterr().err


def _tiny_config(tmp_path) -> Path:
    path = tmp_path / "tiny.yaml"
    path.write_text(
        yaml.safe_dump(
            {"curation": {"min_words": 10, "min_sections": 1, "score_threshold": 1, "sources": ["featured"]}}
        ),
        encoding="utf-8",
    )
    return path
