"""Stage 1: candidate pools (spec section 1).

The pool is built from sources Wikipedia already maintains — Featured articles, Good
articles, and the Pageviews API's most-read list — behind one small interface so another
open source (Wikisource, Simple Wikipedia, a project's own topic list) is a new class and a
config word, not a change to the pipeline.

Nothing here judges quality. Sources only produce titles; the pre-filter and the narrative
score are `curation.score`, because a source list is a claim that an article is *finished*,
not that it is worth narrating.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any, Protocol
from urllib.parse import quote

from ..wiki.api import MediaWikiClient, RequestsTransport

#: Categories Wikipedia curates by hand. Their members are reviewed, sourced and complete,
#: which is exactly what a verbatim deck needs.
FEATURED_CATEGORY = "Featured articles"
GOOD_CATEGORY = "Good articles"

REST_PAGEVIEWS_TOP = "https://wikimedia.org/api/rest_v1/metrics/pageviews/top"

#: Titles the pageviews list returns that are not articles. The most-read list is
#: dominated by whatever is in the news today, and two of its shapes can never be a deck:
#: a year ("2026") is a calendar, and "Deaths in 2026" is a list by another name. The
#: pre-filter would catch the second one on title alone, so it is checked here as well.
EXCLUDED_TITLES = ("Wikipedia", "Help:", "Portal:", "Special:", "Talk:")


@dataclass
class Candidate:
    """One article someone might build a deck from, and where it came from."""

    title: str
    sources: list[str] = field(default_factory=list)
    url: str = ""
    #: Total views over the pageviews window; None from a source that has no idea.
    views: int | None = None

    @property
    def key(self) -> str:
        """The identity used to merge pools. Wikipedia titles are case-insensitive in their
        first letter, so `en.wikipedia/wiki/iPhone` and `iPhone` are one article."""
        return self.title.replace("_", " ").strip().casefold()

    def to_dict(self) -> dict[str, Any]:
        return {"title": self.title, "sources": list(self.sources), "url": self.url,
                "views": self.views}


def merge(candidates: Iterable[Candidate]) -> list[Candidate]:
    """Collapse the same title appearing in several pools into one candidate.

    A Featured article that is also in the day's top 100 arrives from three sources. Scoring
    it three times would cost three model calls and write three rows, and the duplicate would
    double its weight in every count stage 9 makes about the pool.
    """
    seen: dict[str, Candidate] = {}
    for candidate in candidates:
        existing = seen.get(candidate.key)
        if existing is None:
            seen[candidate.key] = Candidate(
                title=candidate.title,
                sources=list(candidate.sources),
                url=candidate.url,
                views=candidate.views,
            )
            continue
        for source in candidate.sources:
            if source not in existing.sources:
                existing.sources.append(source)
        if candidate.views and (existing.views is None or candidate.views > existing.views):
            existing.views = candidate.views
    return list(seen.values())


class Source(Protocol):
    """A pool of candidate titles."""

    name: str

    def candidates(self, limit: int) -> list[Candidate]: ...


@dataclass
class CategorySource:
    """Featured or Good articles, read from the category Wikipedia curates by hand."""

    client: MediaWikiClient
    category: str
    name: str = ""
    #: `newest` (recently promoted) or `title` (alphabetical). See `category_members`.
    order: str = "newest"

    def __post_init__(self) -> None:
        # `Featured articles` is the category; `featured` is what the run calls the pool, and
        # what `--source featured` has to match.
        self.name = self.name or self.category.lower().removesuffix(" articles").strip()

    def candidates(self, limit: int) -> list[Candidate]:
        title = self.category if self.category.startswith("Category:") else f"Category:{self.category}"
        return [
            Candidate(title=page, sources=[self.name], url=self.client.page_url(page))
            for page in self.client.category_members(title, limit, order=self.order)
        ]


def recent_days(*, today: date | None = None, days: int = 7) -> list[date]:
    """The last `days` *complete* days, newest first, excluding today.

    Today's counter is still running, so including it would rank whatever is trending this
    morning above an article with a full week of traffic behind it.
    """
    anchor = today or date.today()
    return [anchor - timedelta(days=offset) for offset in range(1, max(days, 0) + 1)]


def _is_article_title(title: str) -> bool:
    if not title or title in ("-", "Main Page", "Wikipedia"):
        return False
    if title.startswith(EXCLUDED_TITLES):
        return False
    if title[:4].isdigit() and title[:4] != "0000":  # a bare year is not a story
        return False
    return not title.startswith(("Deaths in ", "Births in "))


@dataclass
class PageviewsSource:
    """The most-read articles, from the Wikimedia REST API.

    Quality has nothing to do with this pool, which is the point: Featured and Good are what
    Wikipedia's editors have certified, and pageviews is what people actually open. The score
    stage is what decides whether either is worth narrating.
    """

    transport: Any
    project: str = "en.wikipedia"
    days: int = 7
    threshold: int = 100000
    top: int = 200
    name: str = "pageviews"
    today: date | None = None

    def totals(self) -> dict[str, int]:
        counts: dict[str, int] = {}
        for day in recent_days(today=self.today, days=self.days):
            payload = self.transport.get_json(
                {}, url=f"{REST_PAGEVIEWS_TOP}/{self.project}/all-access/{day:%Y/%m/%d}"
            )
            for item in payload.get("items", []):
                for row in item.get("articles", []):
                    # The REST API reports titles with underscores; the action API uses
                    # spaces. Without this, `Main_Page` sails past the exclusions below, and
                    # the most-read page on Wikipedia takes a slot in every pool.
                    title = (row.get("article") or "").replace("_", " ").strip()
                    if not _is_article_title(title):
                        continue
                    counts[title] = counts.get(title, 0) + int(row.get("views") or 0)
        return counts

    def candidates(self, limit: int) -> list[Candidate]:
        counts = self.totals()
        keep = [
            (title, views)
            for title, views in counts.items()
            if views >= self.threshold
        ]
        keep.sort(key=lambda row: (-row[1], row[0]))
        return [
            Candidate(
                title=title,
                sources=[self.name],
                url=f"https://{self.project}/wiki/{quote(title.replace(' ', '_'))}",
                views=views,
            )
            for title, views in keep[:limit]
        ]


def build_sources(
    cfg,
    *,
    client: MediaWikiClient | None = None,
    transport_factory: Any = None,
) -> list[Source]:
    """Instantiate the pools named in `curation.sources`, in that order.

    An unknown name is an error rather than a skipped entry: a pool quietly missing from the
    run would look like a normal result, and the candidate counts would be wrong in a way
    nobody can see.
    """
    language = str(cfg.get("fetch.language", "en"))
    client = client or MediaWikiClient.create(cfg, language)
    factory = transport_factory or (
        lambda base_url: RequestsTransport(
            base_url=base_url,
            user_agent=str(cfg.get("fetch.user_agent", "riffle-deck-pipeline/0.1")),
            inject_format=False,
        )
    )
    names = cfg.get("curation.sources", ["featured", "good", "pageviews"]) or []
    sources: list[Source] = []
    for name in names:
        key = str(name).strip().lower()
        if key == "featured":
            sources.append(
                CategorySource(
                    client=client,
                    category=FEATURED_CATEGORY,
                    name="featured",
                    order=str(cfg.get("curation.category_order", "newest")),
                )
            )
        elif key == "good":
            sources.append(
                CategorySource(
                    client=client,
                    category=GOOD_CATEGORY,
                    name="good",
                    order=str(cfg.get("curation.category_order", "newest")),
                )
            )
        elif key == "pageviews":
            sources.append(
                PageviewsSource(
                    transport=factory(REST_PAGEVIEWS_TOP),
                    project=f"{language}.wikipedia",
                    days=int(cfg.get("curation.pageviews.days", 7)),
                    threshold=int(cfg.get("curation.pageviews.threshold", 100000)),
                    top=int(cfg.get("curation.pageviews.top", 200)),
                )
            )
        else:
            raise ValueError(
                f"unknown curation source {name!r}; known: featured, good, pageviews"
            )
    return sources


def collect(
    cfg,
    sources: Iterable[Source],
    *,
    limit: int | None = None,
    per_source: int | None = None,
) -> list[Candidate]:
    """Pull every pool and merge, capped at `limit` overall.

    Each pool is asked for `per_source` titles (config's `max_candidates_per_source`), so a
    run's cost is bounded before the model is called at all.
    """
    per_source = per_source or int(cfg.get("curation.max_candidates_per_source", 50))
    gathered: list[Candidate] = []
    for source in sources:
        gathered.extend(source.candidates(per_source))
    merged = merge(gathered)
    return merged[:limit] if limit else merged


__all__ = [
    "Candidate",
    "CategorySource",
    "FEATURED_CATEGORY",
    "GOOD_CATEGORY",
    "PageviewsSource",
    "REST_PAGEVIEWS_TOP",
    "Source",
    "build_sources",
    "collect",
    "merge",
    "recent_days",
]
