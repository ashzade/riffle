"""Stage 6: source-grounded chapter label resolution (v2 single pipeline).

Rules:
1. If the first card of a chapter sits under a new Wikipedia section heading,
   use that cleaned heading.
2. Otherwise, if the planner proposes a short label, accept it ONLY if it
   appears as a case-insensitive substring of the beat's source text or
   section heading (e.g. "Epic of Gilgamesh"). Composed labels such as
   "Alexander Romance & Qur'an" are rejected unless literally in the source.
3. Otherwise return None (no label).
4. Suppress generic headings (Detail N, Legacy, In popular culture, Overview,
   Lead, etc.) and any label identical to the article title.
"""

from __future__ import annotations

import re

from riffle.textutil import clean_section_title, squash

_GENERIC_HEADING_RE = re.compile(
    r"^(?:"
    r"lead|\(lead\)|overview|introduction|intro|summary|fact|facts|"
    r"detail\s*\d*|background|legacy|in\s+popular\s+culture|popular\s+culture|"
    r"misc|miscellaneous|other|see\s+also|references|external\s+links|"
    r"notes|further\s+reading"
    r")$",
    re.IGNORECASE,
)

_DETAIL_SUFFIX_RE = re.compile(r"^.+?\s+[—–-]\s+detail\s*\d+$", re.IGNORECASE)


def clean_label(raw: str | None, article_title: str = "") -> str | None:
    """Clean a candidate label, returning None when generic or matching the article title."""
    if not raw:
        return None
    cleaned = clean_section_title(raw)
    cleaned = re.sub(r"^Category:\s*", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\[[^\]]*\]", "", cleaned)
    cleaned = squash(cleaned)
    if not cleaned:
        return None
    if _GENERIC_HEADING_RE.match(cleaned):
        return None
    if _DETAIL_SUFFIX_RE.match(cleaned):
        return None
    if article_title and cleaned.lower() == squash(article_title).lower():
        return None
    return cleaned


def resolve_chapter_label(
    *,
    section_title: str | None,
    previous_section_title: str | None,
    proposed_title: str | None,
    source_text: str,
    article_title: str = "",
) -> str | None:
    """Resolve a chapter transition label strictly under the v2 Stage 6 rules."""
    cleaned_section = clean_label(section_title, article_title)
    prev_cleaned = clean_label(previous_section_title, article_title) if previous_section_title else None

    # Rule 1: new Wikipedia section heading wins automatically.
    if cleaned_section and cleaned_section.lower() != (prev_cleaned or "").lower():
        return cleaned_section

    # Rule 2: planner-proposed label is accepted ONLY if it is a literal
    # case-insensitive substring of the beat's source text or section heading.
    cleaned_proposed = clean_label(proposed_title, article_title)
    if cleaned_proposed:
        needle = cleaned_proposed.lower()
        haystack = f"{source_text} {section_title or ''}".lower()
        if needle in haystack:
            return cleaned_proposed

    # Rule 3: no label when neither rule passes.
    return None
