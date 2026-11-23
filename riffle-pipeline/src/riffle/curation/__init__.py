"""Stage 1: build a pool of candidate articles and decide which are worth narrating."""

from __future__ import annotations

from riffle.curation.score import (
    ARTICLE_TYPES,
    Assessment,
    CurateResponse,
    article_type_lookup,
    assess,
    assess_all,
    classify,
    heading_lines,
    lead_text,
    offline_score,
    score_article,
    write_assessments,
)
from riffle.curation.sources import (
    FEATURED_CATEGORY,
    GOOD_CATEGORY,
    Candidate,
    CategorySource,
    PageviewsSource,
    build_sources,
    collect,
    merge,
    recent_days,
)

__all__ = [
    "ARTICLE_TYPES",
    "article_type_lookup",
    "Assessment",
    "Candidate",
    "CategorySource",
    "CurateResponse",
    "FEATURED_CATEGORY",
    "GOOD_CATEGORY",
    "PageviewsSource",
    "assess",
    "assess_all",
    "build_sources",
    "classify",
    "collect",
    "heading_lines",
    "lead_text",
    "merge",
    "offline_score",
    "recent_days",
    "score_article",
    "write_assessments",
]
