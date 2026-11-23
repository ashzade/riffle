"""Stage 1: pre-filter, then score an article's narrative potential (spec section 1).

Two gates, in the cheap order. The pre-filter is code and costs an article fetch; the score
is one Flash call per article that survives it, sent the title, the opening and the section
headings — never the whole article, because a deck's shape is visible in its outline.

The score decides only whether an article is worth *building*, which is why nothing else in
the pipeline trusts it: it is stored in a JSONL file so the threshold can be retuned against
what actually made good decks later.

`article_type` is asked for here, alongside the score, because §9.1 groups every metric by it
"tagged at curation". No later stage sees the whole article cheaply: stage 2 has the text but
not the framing, and stage 7 only sees the cards that survived.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from ..config import Config
from ..genai import GeminiClient
from ..tracking import new_run_id
from ..wiki.api import MediaWikiClient
from ..wiki.fetch import fetch_article, prefilter_reason
from ..wiki.models import Article
from .sources import Candidate

#: The five buckets §9.1 aggregates drop rates over.
ARTICLE_TYPES = ("biography", "event", "science", "place", "other")

#: How much of the lede the reviewer sees. Contested articles open with several paragraphs of
#: qualifications; the *shape* of the story is in the first paragraphs and the headings.
LEAD_SENTENCES = 12

#: Headings that mean something happened. Not a vocabulary test — an article organised this
#: way is organised around a sequence, which is what a deck needs.
EVENT_HEADINGS = {
    "background", "aftermath", "legacy", "reception", "impact", "outcome", "trial",
    "investigation", "escape", "rescue", "discovery", "conflict", "career", "early life",
    "death", "personal life", "downfall", "reaction", "consequences", "preceding",
    "build-up", "events", "history", "resolution", "fall", "recovery", "second", "first",
}

#: Headings that mean the article describes rather than narrates: a reference section is
#: organised by category, and a deck of category-by-category cards has nowhere to go.
REFERENCE_HEADINGS = {
    "demographics", "climate", "geography", "flora and fauna", "fauna", "taxonomy",
    "distribution and habitat", "habitat", "description", "morphology", "specifications",
    "design", "features", "gallery", "operations", "services", "transport", "education",
    "economy", "administration", "structure", "symbols", "notable people", "see also",
    "references", "external links", "further reading", "notes", "terminology", "examples",
}


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CurateResponse(StrictModel):
    """The prompt's shape. `score` is the model's; the threshold that acts on it is config."""

    score: int = Field(ge=1, le=10)
    reason: str = Field(min_length=3)
    article_type: Literal["biography", "event", "science", "place", "other"]


@dataclass
class Assessment:
    """One candidate's trip through stage 1, whatever happened to it.

    Every candidate produces a row, including the ones that never reached the model: the
    file is the tuning data, and the rejected ones are half of it.
    """

    title: str
    status: str
    sources: list[str] = field(default_factory=list)
    url: str = ""
    slug: str = ""
    revision_id: str = ""
    score: int | None = None
    reason: str = ""
    article_type: str | None = None
    word_count: int = 0
    sections: int = 0
    threshold: int = 0
    source: str = "model"  # "model" | "offline"
    model: str = ""
    cost_usd: float = 0.0
    error: str = ""
    notes: list[str] = field(default_factory=list)

    @property
    def kept(self) -> bool:
        return self.status == "kept"

    def to_dict(self) -> dict[str, Any]:
        return {
            "title": self.title,
            "slug": self.slug,
            "url": self.url,
            "sources": list(self.sources),
            "status": self.status,
            "score": self.score,
            "reason": self.reason,
            "article_type": self.article_type,
            "threshold": self.threshold,
            "word_count": self.word_count,
            "sections": self.sections,
            "revision_id": self.revision_id,
            "source": self.source,
            "model": self.model,
            "cost_usd": self.cost_usd,
            "error": self.error,
            "notes": self.notes,
        }


def lead_text(article: Article, *, max_sentences: int = LEAD_SENTENCES) -> str:
    """The opening paragraphs, as the scout sees them."""
    lead = [sentence.text for sentence in article.sentences if sentence.section_index == 0]
    return " ".join(lead[:max_sentences])


def heading_lines(article: Article) -> str:
    """Section headings as a list, one per line, in article order, nested ones indented.

    Sub-sections matter to the judgement: "Underwater exploration" under "Aftermath" tells the
    scout the article has a second act, and a flat list of top-level headings loses that.
    """
    outline = [section for section in article.sections if not section.is_lead and section.title]
    if not outline:
        return ""
    # Depth is relative to the shallowest heading in *this* article: an article that opens with
    # `== Background ==` has no level-1 headings at all, and indenting everything by one would
    # tell the scout that every section is a sub-section.
    shallowest = min(int(section.level or 1) for section in outline)
    return "\n".join(
        f"{'  ' * max(int(section.level or 1) - shallowest, 0)}- {section.title}"
        for section in outline
    )


def _section_count(article: Article) -> int:
    return len([section for section in article.sections if not section.is_lead and section.para_end])


def _row(article: Article | None, candidate: Candidate, cfg: Config, **fields: Any) -> Assessment:
    row = Assessment(
        title=candidate.title,
        sources=list(candidate.sources),
        url=candidate.url,
        threshold=int(cfg.get("curation.score_threshold", 7)),
        **fields,
    )
    if article is not None:
        row.slug = article.slug
        row.revision_id = article.revision_id
        row.word_count = article.word_count
        row.sections = _section_count(article)
        row.url = row.url or article.url
    return row


def score_article(
    article: Article,
    client: GeminiClient,
    cfg: Config,
) -> Assessment:
    """One Flash call: is there a story in this outline?"""
    outcome = client.call(
        prompt="curate",
        response_model=CurateResponse,
        role="flash",
        revision=article.revision_id,
        stage="curation",
        variables={
            "title": article.title,
            "lead": lead_text(article),
            "headings": heading_lines(article),
        },
    )
    value = outcome.value
    return Assessment(
        title=article.title,
        status="",
        score=int(value.score),
        reason=value.reason.strip(),
        article_type=value.article_type,
        url=article.url,
        slug=article.slug,
        revision_id=article.revision_id,
        word_count=article.word_count,
        sections=_section_count(article),
        threshold=int(cfg.get("curation.score_threshold", 7)),
        source="model",
        model=outcome.model,
        cost_usd=float(outcome.cost_usd or 0.0),
    )


# --- offline placeholder -------------------------------------------------------------


def classify(article: Article) -> str:
    """Mechanical `article_type`, for runs without a key.

    Cheap and deliberately narrow: a person with dates in the lede is a biography, a named
    natural or scientific subject is `science`, and everything else is `other`. The offline
    type is labelled as such in the row and should never be used for tuning.
    """
    lead = lead_text(article).lower()
    if article.lifespan or "(born " in lead or "was born" in lead or ("died" in lead and "born" in lead):
        return "biography"
    headings = {section.title.lower() for section in article.sections}
    if headings & {"demographics", "geography", "climate", "economy", "transport", "education"}:
        return "place"
    if headings & {"taxonomy", "distribution and habitat", "habitat", "morphology", "ecology"}:
        return "science"
    if headings & {"aftermath", "trial", "investigation", "impact", "reception", "legacy"}:
        return "event"
    return "other"


def offline_score(article: Article, cfg: Config) -> Assessment:
    """Mechanical stand-ins so stage 1 runs without a key.

    The score counts how many headings describe *events* versus how many describe *categories*,
    which is the one part of the judgement code can genuinely see. It is capped at 8 and
    labelled `source="offline"`: an outline can show that something happens, but whether it is
    worth reading is a judgement about prose, and a keyword count that says 9/10 about a
    drainage ditch would get a deck built out of a bad hunch.
    """
    headings = [section.title.lower().strip() for section in article.sections if not section.is_lead]
    event_hits = sum(1 for heading in headings if any(word in heading for word in EVENT_HEADINGS))
    reference_hits = sum(1 for heading in headings if any(word in heading for word in REFERENCE_HEADINGS))
    score = max(1, min(8, 5 + min(event_hits, 3) - min(reference_hits, 2)))
    return Assessment(
        title=article.title,
        status="",
        score=score,
        reason=(
            f"offline: {event_hits} event-shaped and {reference_hits} category-shaped heading(s); "
            "narrative potential needs a model"
        ),
        article_type=classify(article),
        url=article.url,
        slug=article.slug,
        revision_id=article.revision_id,
        word_count=article.word_count,
        sections=_section_count(article),
        threshold=int(cfg.get("curation.score_threshold", 7)),
        source="offline",
    )


# --- the stage ----------------------------------------------------------------------


def assess(
    cfg: Config,
    candidate: Candidate,
    *,
    client: GeminiClient | None = None,
    wiki: MediaWikiClient | None = None,
    article: Article | None = None,
    fetch: Callable[..., Article] = fetch_article,
) -> Assessment:
    """Fetch, pre-filter and score one candidate.

    `article` may be supplied by a caller that already fetched it (the `build` command scores
    the article it is about to turn into a deck, and fetching twice would cost a second
    revision-ids-worth of drift for nothing).

    A candidate that cannot be fetched produces a row with `status="fetch_failed"`, not an
    exception: a pool of 150 titles is certain to contain a redirect someone broke this week,
    and one bad title ending the run would make the whole stage useless.
    """
    if article is None:
        try:
            article = fetch(cfg, candidate.title, client=wiki)
        except Exception as exc:  # noqa: BLE001 - any fetch failure is one skipped candidate
            return _row(None, candidate, cfg, status="fetch_failed", error=str(exc)[:300])

    reason = prefilter_reason(
        article,
        min_words=int(cfg.get("curation.min_words", 1500)),
        min_sections=int(cfg.get("curation.min_sections", 3)),
    )
    if reason:
        return _row(article, candidate, cfg, status="prefiltered", error=reason)

    try:
        row = score_article(article, client, cfg) if client else offline_score(article, cfg)
    except Exception as exc:  # noqa: BLE001 - a model that refuses one article is not a failed run
        return _row(article, candidate, cfg, status="score_failed", error=str(exc)[:300])

    row.status = "kept" if row.score is not None and row.score >= row.threshold else "below_threshold"
    # The pools know where a title came from and the article does not; the row needs both,
    # because "Featured picked this up and it scored 4" is the finding worth having.
    row.sources = list(candidate.sources)
    return row


def assess_all(
    cfg: Config,
    candidates: Iterable[Candidate],
    *,
    client: GeminiClient | None = None,
    wiki: MediaWikiClient | None = None,
    fetch: Callable[..., Article] = fetch_article,
    on_row: Callable[[Assessment], None] | None = None,
) -> list[Assessment]:
    """Stage 1 over a whole pool.

    Rows are handed to `on_row` as they finish, as well as returned: a run over Featured
    articles is hundreds of fetches and model calls, and losing them all to a Ctrl-C at row
    300 would make the first 299 unpayable.
    """
    rows: list[Assessment] = []
    for candidate in candidates:
        row = assess(cfg, candidate, client=client, wiki=wiki, fetch=fetch)
        rows.append(row)
        if on_row is not None:
            on_row(row)
    return rows


def write_assessments(
    rows: Iterable[Assessment],
    destination: Path,
    *,
    run_id: str | None = None,
) -> Path:
    """Append one JSON line per assessment: the tuning data §1 asks to store.

    This is not `events.jsonl`. §9.1 makes the event log a record of *deck runs*, and every
    metric in §9.3 divides by the number of runs it contains; rows for articles that were
    never built would quietly change those denominators. Curation's own file is the tuning
    data, and `run_id` is what groups its lines back into one pass over the pool.
    """
    run_id = run_id or new_run_id()
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("a", encoding="utf-8") as handle:
        for row in rows:
            payload = row.to_dict()
            payload["run_id"] = run_id
            handle.write(json.dumps(payload, ensure_ascii=False) + "\n")
    return destination


__all__ = [
    "ARTICLE_TYPES",
    "Assessment",
    "CurateResponse",
    "assess",
    "assess_all",
    "classify",
    "heading_lines",
    "lead_text",
    "offline_score",
    "score_article",
    "write_assessments",
]


def article_type_lookup(cfg: Config, *, slug: str = "", url: str = "") -> str | None:
    """Recover an article's `article_type` from the curation files, newest day first.

    Section 9.1 groups every metric by `article_type`, and curation is the only stage that
    tags one. Stages 2-8 run from artifacts that carry no tag of their own, and section 8's
    published deck shape is fixed, so the join is made at read time here instead of adding
    a field the application would have to tolerate.

    A deck whose title was never curated returns None and is reported under `unknown`, which
    is the honest label: guessing a type from the text at this point would be a second,
    unlabeled classifier in the middle of the metrics.
    """
    wanted = {value for value in (slug, url) if value}
    if not wanted:
        return None
    directory = Path(cfg.path("paths.out_dir")) / "curation"
    for path in sorted(directory.glob("*.jsonl"), reverse=True):  # ISO dates sort newest first
        try:
            lines = path.read_text(encoding="utf-8").splitlines()
        except OSError:
            continue
        for line in lines:
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue
            if {row.get("slug"), row.get("url")} & wanted and row.get("article_type"):
                return str(row["article_type"])
    return None
