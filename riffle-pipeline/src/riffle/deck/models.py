"""Deck domain objects.

Cards are *derived* data: a card is a span of article sentences and its text is
always rebuilt from the article. Hard constraint 1 says Gemini returns only
indices, so nothing in this module can accept model-written card text — the only
way to get a `Card` is `ArticleSpan.from_article()`.

Every span carries the revision it was cut from, so a published deck can be shown
to still match the article it claims to quote (E-CARD-001 / E-CARD-903).
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from riffle.textutil import squash, word_count
from riffle.wiki.models import Article, Sentence


class SpanError(ValueError):
    """A sentence range that the article cannot produce a card from."""


class PlanError(ValueError):
    """A planner response that is not usable (wrong shape, unknown fields)."""


@dataclass(frozen=True)
class ArticleSpan:
    """A verbatim run of article sentences, identified by sentence id."""

    article_slug: str
    revision_id: str
    start: int
    end: int
    text: str
    section: str = ""
    section_index: int = -1

    @classmethod
    def from_article(cls, article: Article, start: int, end: int) -> ArticleSpan:
        """Cut `start..end` (inclusive sentence ids) out of the article.

        The ids must exist and sit in one paragraph of one section: a card is read
        aloud as a single breath, so a range that crosses a paragraph boundary is not a
        card with a break in it, it is two cards that were never meant to be one. The
        check lives here so stage 3 can reject an illegal plan and ask the model again
        before stage 4 has to discard the deck (`deck/plan.check_plan`).
        """
        by_id = {s.id: s for s in article.sentences}
        if start > end:
            raise SpanError(f"empty range {start}..{end}")
        missing = [i for i in range(start, end + 1) if i not in by_id]
        if missing:
            raise SpanError(f"range {start}..{end} has no sentence {missing[0]} in {article.slug}")
        first = by_id[start]
        boundary = next(
            (i for i in range(start + 1, end + 1)
             if by_id[i].section_index != first.section_index or by_id[i].para_id != first.para_id),
            None,
        )
        if boundary is not None:
            # Localize the boundary: this message is retry feedback (deck/plan.py),
            # so it must name WHERE the illegal break is, or the model keeps guessing.
            other = by_id[boundary]
            number1, section1 = _paragraph_position(article, first)
            number2, section2 = _paragraph_position(article, other)
            raise SpanError(
                f"range {start}..{end} spans more than one paragraph: "
                f"{first.label} sits in paragraph {number1} of {section1}, "
                f"{other.label} starts paragraph {number2} of {section2} — "
                f"keep a card inside one paragraph"
            )
        return cls(
            article_slug=article.slug,
            revision_id=article.revision_id,
            start=start,
            end=end,
            text=article.text_for(start, end),
            section=first.section,
            section_index=first.section_index,
        )

    def replay(self, article: Article) -> str:
        """Re-read the span from the article (the E-CARD-903 check)."""
        return article.text_for(self.start, self.end)

    @property
    def sentence_ids(self) -> list[int]:
        return list(range(self.start, self.end + 1))

    @property
    def word_count(self) -> int:
        return word_count(self.text)

    def to_dict(self) -> dict[str, Any]:
        return {
            "article_slug": self.article_slug,
            "revision_id": self.revision_id,
            "sentence_range": [self.start, self.end],
            "text": self.text,
            "section": self.section,
        }


@dataclass
class EditRecord:
    """One logged text modification (spec: rule id, offsets, removed text, reason).

    `start`/`end` index the pre-edit sentence; `source_start`/`source_end` index the
    raw wikitext paragraph and are -1 when the mapping could not be verified.
    `verified` is False when replaying the record does not reproduce the cleaned text.
    """

    rule_id: str
    start: int
    end: int
    removed: str
    reason: str
    source_start: int = -1
    source_end: int = -1
    sentence_id: int | None = None
    #: False when replaying this record against the pre-edit text does not produce the
    #: cleaned text (offsets drifted); the validator turns that into E-CARD-901.
    verified: bool = True
    #: True when stage 2 emitted a record without rule_id/start/end/removed/reason.
    incomplete: bool = False

    @classmethod
    def from_mapping(cls, data: dict[str, Any], sentence_id: int | None = None) -> EditRecord:
        missing = [k for k in ("rule_id", "start", "end", "removed", "reason") if k not in data]
        if missing:
            raise PlanError(f"edit record is missing {missing}: {data!r}")
        return cls(
            rule_id=str(data["rule_id"]),
            start=int(data["start"]),
            end=int(data["end"]),
            removed=str(data["removed"]),
            reason=str(data["reason"]),
            source_start=int(data.get("source_start", -1)),
            source_end=int(data.get("source_end", -1)),
            sentence_id=sentence_id if sentence_id is not None else data.get("sentence_id"),
            verified=bool(data.get("verified", True)),
        )

    def apply(self, text: str) -> str:
        """Remove this edit's span from `text` (used to prove records are complete)."""
        if not (0 <= self.start <= self.end <= len(text)):
            return text
        return (text[: self.start] + text[self.end:]).replace("  ", " ").strip()

    def to_dict(self) -> dict[str, Any]:
        return {
            "rule_id": self.rule_id,
            "start": self.start,
            "end": self.end,
            "removed": self.removed,
            "reason": self.reason,
            "source_start": self.source_start,
            "source_end": self.source_end,
            "sentence_id": self.sentence_id,
            "verified": self.verified,
        }


@dataclass
class Card:
    index: int  # 1-based position in the deck
    span: ArticleSpan
    chapter: int = 1
    edits: list[EditRecord] = field(default_factory=list)
    role: str = ""  # "setup" | "turn" | "payoff" (v2 single-pipeline contract)

    @property
    def start(self) -> int:
        return self.span.start

    @property
    def end(self) -> int:
        return span_end(self.span)

    @property
    def text(self) -> str:
        return self.span.text

    @property
    def sentences(self) -> int:
        return self.span.end - self.span.start + 1

    def to_dict(self) -> dict[str, Any]:
        """The card as written to deck.json.

        `span` is stored whole (slug + revision + range + text) because that is what
        makes a published deck checkable against the article it claims to quote.
        """
        out = {
            "index": self.index,
            "chapter": self.chapter,
            "span": self.span.to_dict(),
            "edits": [e.to_dict() for e in self.edits],
        }
        if self.role:
            out["role"] = self.role
        return out


def span_end(span: ArticleSpan) -> int:
    return span.end


@dataclass
class Chapter:
    index: int
    title: str
    section: str = ""
    arc_note: str = ""
    cards: list[Card] = field(default_factory=list)
    image: dict[str, Any] | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "index": self.index,
            "title": self.title,
            "section": self.section,
            "arc_note": self.arc_note,
            "image": self.image,
            "cards": [c.to_dict() for c in self.cards],
        }


@dataclass
class Problem:
    """One validator finding. `severity` is "error" (blocks publishing) or
    "flag" (hand to the LLM judge, which is the only thing that can decide it)."""

    rule_id: str
    message: str
    severity: str = "error"
    card_index: int | None = None
    sentence_id: int | None = None

    def __str__(self) -> str:
        where = f" card {self.card_index}" if self.card_index else ""
        if self.sentence_id:
            where += f" (S{self.sentence_id})"
        return f"[{self.severity}] {self.rule_id}{where}: {self.message}"


@dataclass
class Problems:
    items: list[Problem] = field(default_factory=list)

    def add(self, rule_id: str, message: str, *, severity: str | None = None,
            card_index: int | None = None, sentence_id: int | None = None) -> None:
        """Record a finding. The rule id must exist in riffle.rules, and its severity
        comes from the registry, so a code cannot silently change meaning."""
        from riffle import rules

        rule = rules.BY_ID.get(rule_id)
        if rule is None:
            raise KeyError(f"unregistered rule id {rule_id!r} (add it to riffle/rules.py)")
        if severity not in (None, rule.severity):
            raise ValueError(f"{rule_id} is registered as {rule.severity!r}, not {severity!r}")
        self.items.append(
            Problem(rule_id=rule_id, message=message, severity=rule.severity,
                    card_index=card_index, sentence_id=sentence_id)
        )

    @property
    def errors(self) -> list[Problem]:
        return [p for p in self.items if p.severity == "error"]

    @property
    def flags(self) -> list[Problem]:
        return [p for p in self.items if p.severity == "flag"]

    @property
    def passed(self) -> bool:
        return not self.errors

    @property
    def codes(self) -> dict[str, int]:
        counts: dict[str, int] = {}
        for p in self.items:
            counts[p.rule_id] = counts.get(p.rule_id, 0) + 1
        return counts

    def extend(self, other: Problems) -> None:
        self.items.extend(other.items)

    def to_dict(self) -> dict[str, Any]:
        return {
            "passed": self.passed,
            "codes": self.codes,
            "items": [
                {
                    "rule_id": p.rule_id,
                    "severity": p.severity,
                    "message": p.message,
                    "card": p.card_index,
                    "sentence": p.sentence_id,
                }
                for p in self.items
            ],
        }


@dataclass
class ChapterPlan:
    """A chapter as the planner asked for it: titles plus sentence ranges only."""

    title: str
    section: str
    arc_note: str
    cards: list[tuple[int, int]]
    roles: list[str] = field(default_factory=list)


@dataclass
class DeckPlan:
    """What the planner is allowed to say: metadata, chapter titles, indices.

    There is no field here for card text, by design.
    """

    title: str
    teaser: str
    chapters: list[ChapterPlan]

    @classmethod
    def from_response(cls, data: dict[str, Any]) -> DeckPlan:
        if not isinstance(data, dict):
            raise PlanError(f"planner returned {type(data).__name__}, expected an object")
        for key in ("title", "teaser", "chapters"):
            if key not in data:
                raise PlanError(f"planner response is missing {key!r}")
        chapters: list[ChapterPlan] = []
        raw_chapters = data["chapters"]
        if not isinstance(raw_chapters, list) or not raw_chapters:
            raise PlanError("`chapters` must be a non-empty list")
        for i, ch in enumerate(raw_chapters, 1):
            if not isinstance(ch, dict):
                raise PlanError(f"chapter {i} is not an object")
            cards = ch.get("cards")
            if not isinstance(cards, list) or not cards:
                raise PlanError(f"chapter {i} ({ch.get('title')!r}) has no cards")
            ranges: list[tuple[int, int]] = []
            roles: list[str] = []
            for j, card in enumerate(cards, 1):
                if not isinstance(card, dict):
                    raise PlanError(f"chapter {i} card {j} is not an object")
                if "start" not in card or "end" not in card:
                    raise PlanError(f"chapter {i} card {j} needs start and end sentence ids")
                try:
                    start, end = int(card["start"]), int(card["end"])
                except (TypeError, ValueError) as exc:
                    raise PlanError(f"chapter {i} card {j}: start/end must be integers") from exc
                unexpected = sorted(set(card) - {"start", "end", "role"})
                if unexpected:
                    # Constraint 1: text is reconstructed by index, so anything else a
                    # model puts on a card is rejected rather than ignored — otherwise a
                    # paraphrased card under another name (`quote`, `content`) could pass
                    # every other check and publish words that are not Wikipedia's.
                    raise PlanError(
                        f"chapter {i} card {j} sent {unexpected}; a card is only ever "
                        f"a start and an end sentence id (plus optional role), never text"
                    )
                role = card.get("role")
                if role is not None and role != "" and role not in ("setup", "turn", "payoff"):
                    raise PlanError(
                        f"chapter {i} card {j} has invalid role {role!r}; expected setup, turn, or payoff"
                    )
                ranges.append((start, end))
                roles.append(str(role) if role else "")
            chapters.append(
                ChapterPlan(
                    title=str(ch.get("title", f"Chapter {i}")),
                    section=str(ch.get("section", "")),
                    arc_note=str(ch.get("arc_note", "")),
                    cards=ranges,
                    roles=roles,
                )
            )
        return cls(title=str(data["title"]), teaser=str(data["teaser"]), chapters=chapters)


def plan_from_deck(deck: Deck) -> DeckPlan:
    """The plan a deck was built from, read back off the deck itself.

    Stage 6 repairs plans, not text, and `riffle repair` has to work on a deck.json whose
    plan was never kept on disk. A plan holds only titles and sentence ranges, and a deck
    carries both, so the reconstruction is lossless for everything the loop may edit.
    """
    return DeckPlan(
        title=deck.title,
        teaser=deck.teaser,
        chapters=[
            ChapterPlan(
                title=chapter.title,
                section=chapter.section,
                arc_note=chapter.arc_note,
                cards=[(card.start, card.end) for card in chapter.cards],
                roles=[card.role for card in chapter.cards],
            )
            for chapter in deck.chapters
        ],
    )


def _paragraph_position(article: Article, sentence: Sentence) -> tuple[int, str]:
    """(1-based paragraph number within its section, quoted section label).

    Only called on the SpanError path, so the O(n) scan is not on any hot path.
    Paragraphs are numbered by first appearance within the section, so a gap in
    the stored `para_id` values cannot skip a number.
    """
    seen: list[int] = []
    for candidate in article.sentences:
        if candidate.section_index == sentence.section_index and candidate.para_id not in seen:
            seen.append(candidate.para_id)
    return seen.index(sentence.para_id) + 1, f"'{sentence.section or '(lead)'}'"


def _edits_for(article: Article, start: int, end: int) -> list[EditRecord]:
    records: list[EditRecord] = []
    for sentence in article.sentences:
        if start <= sentence.id <= end:
            for edit in sentence.edits:
                try:
                    records.append(EditRecord.from_mapping(edit, sentence_id=sentence.id))
                except PlanError as exc:
                    # An incomplete record is a stage 2 bug, but the validator has to
                    # be the one to say so (E-CARD-901) rather than the build crashing.
                    records.append(EditRecord(
                        rule_id=str(edit.get("rule_id", "")),
                        start=-1, end=-1, removed="", reason=str(exc),
                        sentence_id=sentence.id, verified=False, incomplete=True,
                    ))
    return records


@dataclass
class Deck:
    """A built deck: metadata, chapters, cards, and the findings about it."""

    slug: str
    title: str
    teaser: str
    chapters: list[Chapter]
    article: Article
    problems: Problems = field(default_factory=Problems)
    source_url: str = ""
    revision_id: str = ""
    language: str = "en"
    attribution: str = ""
    repairs: list[dict[str, Any]] = field(default_factory=list)
    scores: dict[str, Any] = field(default_factory=dict)

    @property
    def license(self) -> str:
        """Wikipedia's licence for article text (spec section 8).

        A property rather than a field: it is a fact about the source, not a value the
        pipeline chooses, so it cannot be left blank or edited into something else.
        """
        return "CC BY-SA 4.0"

    @property
    def cards(self) -> list[Card]:
        return [c for ch in self.chapters for c in ch.cards]

    @property
    def card_count(self) -> int:
        return len(self.cards)

    def chapter_of(self, card: Card) -> Chapter:
        for ch in self.chapters:
            if card in ch.cards:
                return ch
        raise ValueError(f"card {card.index} belongs to no chapter")

    def previous_of(self, card: Card) -> Card | None:
        cards = self.cards
        return cards[card.index - 2] if card.index > 1 else None

    def to_dict(self) -> dict[str, Any]:
        return {
            "slug": self.slug,
            "source_url": self.source_url,
            "revision_id": self.revision_id,
            "license": self.license,
            "language": self.language,
            "attribution": self.attribution,
            "title": self.title,
            "teaser": self.teaser,
            "chapters": [ch.to_dict() for ch in self.chapters],
            "validation": {
                "passed": self.problems.passed,
                "repairs": self.repairs,
                "scores": self.scores,
                "problems": self.problems.to_dict(),
            },
        }


def _records_from(raw: list[dict[str, Any]]) -> list[EditRecord]:
    out: list[EditRecord] = []
    for item in raw:
        try:
            out.append(EditRecord.from_mapping(item))
        except PlanError:
            continue  # validate_deck reports these as E-CARD-901
    return out


def _span_from_dict(data: dict[str, Any]) -> ArticleSpan:
    start, end = data["sentence_range"]
    return ArticleSpan(
        article_slug=data["article_slug"],
        revision_id=data["revision_id"],
        start=int(start),
        end=int(end),
        text=data["text"],
        section=data.get("section", ""),
    )


def _card_from_dict(data: dict[str, Any], index: int, chapter: int) -> Card:
    return Card(
        index=int(data.get("index", index)),
        span=_span_from_dict(data["span"] if "span" in data else data),
        chapter=int(data.get("chapter", chapter)),
        edits=list(_records_from(data.get("edits", []))),  # rebuilt in load_deck()
        role=str(data.get("role") or ""),
    )


@dataclass
class LoadedDeck:
    """A deck read back from disk plus the article it was cut from.

    `deck.json` stores ranges, not offsets into a live article, so revalidating one
    needs the `article.json` that was written beside it (spec: the CLI never re-derives
    anything from prose — it reloads both artefacts and replays the checks).
    """

    deck: Deck
    article: Article


def load_deck(deck_path: str | Path, article_path: str | Path) -> LoadedDeck:
    """Read deck.json + article.json and rebuild a validatable Deck.

    Card edits are re-derived from the reloaded article so E-CARD-901 can replay the
    removal log against the same offsets stage 2 recorded.
    """
    deck_path, article_path = Path(deck_path), Path(article_path)
    raw = json.loads(deck_path.read_text(encoding="utf-8"))
    article = Article.from_dict(json.loads(article_path.read_text(encoding="utf-8")))
    if raw.get("revision_id") and raw["revision_id"] != article.revision_id:
        raise ValueError(
            f"deck was cut from revision {raw['revision_id']} but {article_path} is "
            f"revision {article.revision_id}; re-run the pipeline (E-CARD-905)"
        )
    chapters: list[Chapter] = []
    index = 0
    for ci, ch in enumerate(raw.get("chapters", []), 1):
        cards: list[Card] = []
        for data in ch.get("cards", []):
            index += 1
            card = _card_from_dict(data, index, ci)
            card.edits = _edits_for(article, card.span.start, card.span.end)
            cards.append(card)
        chapters.append(
            Chapter(index=int(ch.get("index", ci)), title=ch.get("title", ""),
                    section=ch.get("section", ""), arc_note=ch.get("arc_note", ""),
                    cards=cards, image=ch.get("image"))
        )
    deck = Deck(
        slug=raw.get("slug", article.slug),
        title=raw.get("title", ""),
        teaser=raw.get("teaser", ""),
        chapters=chapters,
        article=article,
        source_url=raw.get("source_url", article.url),
        revision_id=raw.get("revision_id", article.revision_id),
        language=raw.get("language", article.language),
        attribution=raw.get("attribution", ""),
        repairs=list(raw.get("validation", {}).get("repairs", [])),
        scores=dict(raw.get("validation", {}).get("scores", {})),
    )
    return LoadedDeck(deck=deck, article=article)


def build_deck(article: Article, plan: DeckPlan) -> Deck:
    """Turn a plan into a deck by cutting every card out of the article.

    Raises SpanError if any range is unbuildable, so a malformed plan never becomes
    a partially-quoted deck.
    """
    chapters: list[Chapter] = []
    index = 0
    for ci, chplan in enumerate(plan.chapters, 1):
        cards: list[Card] = []
        for j, (start, end) in enumerate(chplan.cards):
            index += 1
            span = ArticleSpan.from_article(article, start, end)
            role = chplan.roles[j] if j < len(chplan.roles) else ""
            cards.append(
                Card(index=index, span=span, chapter=ci, edits=_edits_for(article, start, end), role=role)
            )
        chapters.append(
            Chapter(index=ci, title=chplan.title, section=chplan.section,
                    arc_note=chplan.arc_note, cards=cards)
        )
    return Deck(
        slug=article.slug,
        title=plan.title,
        teaser=plan.teaser,
        chapters=chapters,
        article=article,
        source_url=article.url,
        revision_id=article.revision_id,
        language=article.language,
        attribution=(
            f'"The {article.title}" by Wikipedia contributors, {article.url}, '
            "CC BY-SA 4.0; article text adapted from Wikipedia, some paragraphs removed."
        ),
    )


# `re` kept in the public surface for validators that pattern-match card text.
_CONNECTIVE_SPLIT = re.compile(r"[\s,;:]+")


def words(text: str) -> Iterable[str]:
    return _CONNECTIVE_SPLIT.split(squash(text))
