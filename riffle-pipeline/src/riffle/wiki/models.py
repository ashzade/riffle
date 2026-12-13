"""Data model for a cleaned article (spec stage 2 output).

Sentences are the unit every later stage talks about, so they get stable
1-based ids (``S12`` in the planner prompt, ``12`` in a card range).
"""

from __future__ import annotations

import re
from dataclasses import asdict, dataclass, field
from typing import Any

from ..textutil import clean_section_title, slugify


@dataclass
class Sentence:
    """One segmented sentence of the article.

    `char_start`/`char_end` index the cleaned paragraph, which is exactly
    `" ".join(text of every sentence sharing this (section_index, para_id))` —
    so a sentence is locatable without storing the paragraph twice. `source_text`
    is the raw wikitext it came from (None when cleanup changed nothing), which is
    what makes stage 2 auditable.
    """

    id: int
    text: str
    section: str
    para_id: int
    section_index: int = 0
    section_path: str = ""
    char_start: int = 0
    char_end: int = 0
    source_text: str | None = None
    edits: list[dict] = field(default_factory=list)
    #: `text` before stage 2 edited it, or None when nothing was removed. Validators
    #: replay `edits` against this to prove the log is complete (E-CARD-901).
    original: str | None = None

    @property
    def label(self) -> str:
        """The token the model must quote back: ``S12``."""
        return f"S{self.id}"

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> Sentence:
        return cls(
            id=int(raw["id"]),
            text=raw["text"],
            section=raw.get("section", ""),
            para_id=int(raw.get("para_id", 0)),
            section_index=int(raw.get("section_index", 0)),
            section_path=raw.get("section_path", ""),
            char_start=int(raw.get("char_start", 0)),
            char_end=int(raw.get("char_end", 0)),
            source_text=raw.get("source_text"),
            # `original` is what the edit log is measured against; dropping it here would
            # make every edited sentence look like its offsets drifted.
            original=raw.get("original"),
            edits=[dict(e) for e in raw.get("edits", [])],
        )


@dataclass
class Section:
    index: int
    title: str
    level: int
    path: str = ""
    para_start: int = 0
    para_end: int = 0
    is_lead: bool = False
    image_titles: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> Section:
        return cls(
            index=int(raw["index"]),
            title=raw["title"],
            level=int(raw.get("level", 1)),
            path=raw.get("path", ""),
            para_start=int(raw.get("para_start", 0)),
            para_end=int(raw.get("para_end", 0)),
            is_lead=bool(raw.get("is_lead", False)),
            image_titles=list(raw.get("image_titles", [])),
        )


@dataclass
class ImageRef:
    """Image metadata only (spec stage 2): the pipeline never downloads bytes."""

    title: str
    section: str
    url: str = ""
    thumb_url: str = ""
    width: int = 0
    height: int = 0
    caption: str = ""
    license: str = ""
    attribution: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> ImageRef:
        return cls(
            title=raw["title"],
            section=raw.get("section", ""),
            url=raw.get("url", ""),
            thumb_url=raw.get("thumb_url", "") or raw.get("url", ""),
            width=int(raw.get("width", 0) or 0),
            height=int(raw.get("height", 0) or 0),
            caption=raw.get("caption", ""),
            license=raw.get("license", ""),
            attribution=raw.get("attribution", ""),
        )


@dataclass
class Article:
    title: str
    page: str
    url: str
    revision_id: str
    language: str = "en"
    sections: list[Section] = field(default_factory=list)
    sentences: list[Sentence] = field(default_factory=list)
    images: list[ImageRef] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    subject: str = ""  # rule 4/6: the entity the article is about
    lifespan: str = ""  # rule 1: what was found (and removed) in the lede bracket
    word_count: int = 0
    fetched_at: float = 0.0

    @property
    def slug(self) -> str:
        return slugify(self.title or self.page)

    @property
    def first_sentence_id(self) -> int:
        return self.sentences[0].id if self.sentences else 0

    def by_id(self, sentence_id: int) -> Sentence | None:
        if 1 <= sentence_id <= len(self.sentences):
            candidate = self.sentences[sentence_id - 1]
            return candidate if candidate.id == sentence_id else None
        return None

    def text_for(self, start: int, end: int) -> str | None:
        """Verbatim card text rebuilt from inclusive 1-based sentence ids."""
        picked = [self.by_id(i) for i in range(start, end + 1)]
        if any(p is None for p in picked) or not picked:
            return None
        return " ".join(p.text for p in picked)

    def sections_by_title(self) -> dict[str, Section]:
        return {s.title: s for s in self.sections}

    @property
    def last_sentence_id(self) -> int:
        return self.sentences[-1].id if self.sentences else 0

    def numbered_lines(self) -> str:
        """Article rendered for the planner: `[S12] text`, grouped by section.

        Paragraph breaks inside a section render as a blank line, because the
        validator rejects a card that spans two paragraphs and the model can only
        avoid that if the rendering shows where the paragraphs end.
        """
        lines: list[str] = []
        current: str | None = None
        group: tuple[int, int] | None = None
        for sentence in self.sentences:
            if sentence.section != current:
                current = sentence.section
                lines.append("")
                lines.append(f"## {clean_section_title(current) or '(lead)'}")
                group = None  # the section heading already separated this paragraph
            here = (sentence.section_index, sentence.para_id)
            if group is not None and here != group:
                lines.append("")
            group = here
            lines.append(f"[{sentence.label}] {sentence.text}")
        return "\n".join(lines).strip()

    def to_dict(self) -> dict[str, Any]:
        return {
            "title": self.title,
            "page": self.page,
            "url": self.url,
            "revision_id": self.revision_id,
            "language": self.language,
            "slug": self.slug,
            "word_count": self.word_count,
            "subject": self.subject,
            "lifespan": self.lifespan,
            "fetched_at": self.fetched_at,
            "warnings": list(self.warnings),
            "notes": list(self.notes),
            "sections": [s.to_dict() for s in self.sections],
            "sentences": [s.to_dict() for s in self.sentences],
            "images": [i.to_dict() for i in self.images],
        }

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> Article:
        return cls(
            title=raw["title"],
            page=raw.get("page", raw["title"]),
            url=raw.get("url", ""),
            revision_id=str(raw.get("revision_id", "")),
            language=raw.get("language", "en"),
            sections=[Section.from_dict(s) for s in raw.get("sections", [])],
            sentences=[Sentence.from_dict(s) for s in raw.get("sentences", [])],
            images=[ImageRef.from_dict(i) for i in raw.get("images", [])],
            warnings=list(raw.get("warnings", [])),
            notes=list(raw.get("notes", [])),
            subject=raw.get("subject", ""),
            lifespan=raw.get("lifespan", ""),
            word_count=int(raw.get("word_count", 0) or 0),
            fetched_at=float(raw.get("fetched_at", 0.0) or 0.0),
        )


_SLUG_STRIP = re.compile(r"[^a-z0-9\-]+")


def slug_from_title(title: str) -> str:
    return _SLUG_STRIP.sub("", title.lower().replace(" ", "-")) or "untitled"
