"""Stage 3: ask the model which sentences become cards.

The model may only return sentence indices. `PlannerResponse` has no field that accepts
card text, so a hallucinated quote cannot survive deserialisation, and `check_plan()`
rejects structurally impossible answers (unknown indices, overlaps, too many sentences)
*inside* the Gemini call so the client retries with the reason instead of shipping a
deck the validators would refuse.

`heuristic_plan()` is the offline twin: same output type, no model, no key. It is what
`--offline` uses and what the pipeline tests plan with, so stages 4-8 can be exercised
end to end without paying for a call.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from riffle.config import Config
from riffle.deck.models import ArticleSpan, DeckPlan, PlanError, SpanError
from riffle.genai import GeminiClient, SchemaViolation
from riffle.prompts import PromptBook
from riffle.textutil import clean_section_title, squash
from riffle.wiki.models import Article

#: Openings that make a card read as if it were cut out of the middle of a story. The
#: validator treats these as W-CARD-021 (a flag, not an error), so the planner avoids
#: them where it can. Connective openings are *not* listed here: for those the planner
#: asks the validator itself, so the two can never disagree.
#
PRONOUN_OPENERS = (
    "he", "she", "it", "they", "them", "his", "her", "their", "this", "that",
    "these", "those", "there", "here", "both", "each", "such",
)


class StrictModel(BaseModel):
    """Reject any key the prompt was not asked for.

    A model that returns `text` alongside `start`/`end` is telling us it tried to
    write the card; that is a schema failure, not something to ignore.
    """

    model_config = ConfigDict(extra="forbid")


class CardRange(StrictModel):
    start: int = Field(ge=1)
    end: int = Field(ge=1)
    role: Literal["setup", "turn", "payoff"] | None = None


class ChapterResponse(StrictModel):
    title: str
    section: str = ""
    arc_note: str = ""
    cards: list[CardRange] = Field(min_length=1)

    @field_validator("title")
    @classmethod
    def _title_not_blank(cls, value: str) -> str:
        if not squash(value):
            raise ValueError("chapter title is blank")
        return value.strip()


class PlannerResponse(StrictModel):
    title: str
    teaser: str
    chapters: list[ChapterResponse] = Field(min_length=1)

    def to_plan(self) -> DeckPlan:
        return DeckPlan.from_response(self.model_dump())


@dataclass
class PlanResult:
    """A plan plus the provenance needed to log it."""

    plan: DeckPlan
    source: str  # "model" | "offline"
    attempts: int = 0
    cost_usd: float | None = None
    model: str = ""
    prompt_sha: str = ""


def plan_limits(cfg: Config) -> dict[str, int]:
    return {
        "max_sentences_per_card": int(cfg.get("cards.max_sentences_per_card", 3)),
        "target_min_cards": int(cfg.get("cards.target_min_cards", 12)),
        "target_max_cards": int(cfg.get("cards.target_max_cards", 30)),
        "chapter_min": int(cfg.get("cards.chapter_min", 3)),
        "chapter_max": int(cfg.get("cards.chapter_max", 8)),
    }


def check_plan(article: Article, cfg: Config) -> Any:
    """Build the `check=` callback the client applies before accepting a response."""
    limits = plan_limits(cfg)
    last = article.last_sentence_id
    # One canonical form on both sides of the contract: `numbered_lines()` renders the
    # same cleaned title (and labels an untitled section `(lead)`), so the model can only
    # name a section by these strings — `check_plan` accepts exactly these strings.
    titles = [clean_section_title(section.title) for section in article.sections]
    sections = {title for title in titles if title}
    if "" in titles:
        sections.add("(lead)")

    def check(response: PlannerResponse) -> None:
        plan = response.to_plan()
        cards = [(start, end) for chapter in plan.chapters for (start, end) in chapter.cards]
        if not cards:
            raise SchemaViolation("the plan has no cards")
        for start, end in cards:
            if end < start:
                raise SchemaViolation(f"range {start}..{end} is backwards (end before start)")
            if start < 1 or end > last:
                raise SchemaViolation(
                    f"range {start}..{end} is outside the article; sentence ids run 1..{last}"
                )
            if end - start + 1 > limits["max_sentences_per_card"]:
                raise SchemaViolation(
                    f"range {start}..{end} has {end - start + 1} sentences; "
                    f"the limit is {limits['max_sentences_per_card']}"
                )
            try:
                # A card is one span of one paragraph, and `ArticleSpan.from_article` is the only place that
                # definition lives. Checking it here rather than letting `build_deck` raise means
                # the model is told what it did wrong and gets another try, instead of the whole
                # run dying on a plan that was one boundary away from legal.
                ArticleSpan.from_article(article, start, end)
            except SpanError as exc:
                raise SchemaViolation(str(exc)) from exc
        previous_end = 0
        for index, (start, end) in enumerate(cards, 1):
            if start <= previous_end:
                raise SchemaViolation(
                    f"card {index} starts at S{start} but card {index - 1} ends at "
                    f"S{previous_end}; cards must not overlap or go backwards"
                )
            previous_end = end
        if cards[0][0] != 1:
            raise SchemaViolation(
                f"card 1 starts at S{cards[0][0]}; it must be the article's first sentence"
            )
        if not limits["chapter_min"] <= len(plan.chapters) <= limits["chapter_max"]:
            raise SchemaViolation(
                f"{len(plan.chapters)} chapters; the range is "
                f"{limits['chapter_min']}..{limits['chapter_max']}"
            )
        unknown = [chapter.section for chapter in plan.chapters if chapter.section]
        missing = [name for name in unknown if name not in sections]
        if missing:
            raise SchemaViolation(
                f"unknown section(s) {missing}; the article has {sorted(sections)}"
            )

    return check


def plan_deck(
    article: Article,
    client: GeminiClient,
    cfg: Config,
    prompts: PromptBook | None = None,
) -> PlanResult:
    """Ask the planner model for a deck plan. Raises on unrecoverable failure."""
    del prompts  # the client owns the prompt book
    limits = plan_limits(cfg)
    subject = article.subject or article.title
    outcome = client.call(
        prompt="planner",
        response_model=PlannerResponse,
        role="pro",
        revision=article.revision_id,
        stage="plan",
        temperature=float(cfg.get("gemini.temperature.planner", 0.3)),
        check=check_plan(article, cfg),
        variables={
            "title": article.title,
            "subject": subject,
            "sentence_count": article.last_sentence_id,
            "numbered_sentences": article.numbered_lines(),
            "hard_rules": client.prompts.partial("hard_rules")[0],
            **limits,
        },
    )
    return PlanResult(
        plan=outcome.value.to_plan(),
        source="model",
        attempts=outcome.attempts,
        cost_usd=outcome.cost_usd,
        model=outcome.model,
        prompt_sha=client.prompts.get("planner").sha,
    )


# --- offline planning ----------------------------------------------------------


def _first_word(text: str) -> str:
    match = re.match(r"[\w'\u2019-]+", squash(text))
    return match.group(0).lower() if match else ""


def opens_badly(text: str) -> bool:
    """True when a card starting here would trip E-CARD-005.

    Delegates to the validator's own vocabulary: the planner must not maintain a second
    list of connectives that the gate can disagree with.
    """
    from riffle.deck.validate import opening_connective

    return bool(opening_connective(text))


def opens_on_pronoun(text: str) -> bool:
    """True when a card starting here reads as a pronoun without an antecedent.

    This is W-CARD-021, a flag rather than an error, so the planner avoids it where it
    can but is not obliged to.
    """
    return _first_word(text) in PRONOUN_OPENERS


def _paragraph_groups(article: Article) -> list[list[Any]]:
    """Sentences in source order, cut at paragraph boundaries.

    A card never spans two paragraphs: stage 2 assigns ids across the article, so a
    two-paragraph range would quote straight through a section heading.
    """
    groups: list[list[Any]] = []
    key = None
    for sentence in article.sentences:
        here = (sentence.section_index, sentence.para_id)
        if here != key:
            key = here
            groups.append([])
        groups[-1].append(sentence)
    return groups


# `validate` imports PlanError from this module, so the planner borrows the
# validator's judgement lazily to avoid an import cycle.
def _narratable(sentence_text: str, cfg: Config) -> bool:
    from riffle.deck.validate import fragment_reasons

    return not fragment_reasons(sentence_text, cfg)


def heuristic_plan(article: Article, cfg: Config) -> PlanResult:
    """Deterministic plan: short consecutive runs inside one paragraph.

    Not as good as the model — it cannot judge what is interesting — but it obeys every
    hard rule, which makes it usable as the `--offline` path and as the fixture for
    stages 4-8. Every candidate card is checked with the validator's own rules before it
    is emitted, so an offline deck never fails stage 5 for planning reasons; sentences
    the heuristics cannot place legally are skipped rather than forced into a card.
    """
    limits = plan_limits(cfg)
    max_words = int(cfg.get("cards.max_words_per_card", 90))
    max_sents = max(1, limits["max_sentences_per_card"])
    target = max(1, min(2, max_sents))

    def quotable(start: int, end: int) -> str | None:
        """The card text if `(start, end)` passes the rules, else None.

        Checked the way stage 5 checks it: the card as a whole, and every sentence in it
        on its own, because a card of two fragments is still two fragments.
        """
        text = article.text_for(start, end)
        if not text or len(text.split()) > max_words or not _narratable(text, cfg):
            return None
        for sid in range(start, end + 1):
            sentence = article.by_id(sid)
            if sentence is None or not _narratable(sentence.text, cfg):
                return None
        return text

    cards: list[tuple[int, int]] = []
    last_end = 0
    for group in _paragraph_groups(article):
        index = 0
        while index < len(group):
            run = [group[index].id]
            # Grow right: a dependent sentence must join this card, otherwise stop at
            # the target size. Never grow past what the validators would accept.
            while len(run) < max_sents and index + len(run) < len(group):
                nxt = group[index + len(run)]
                if len(run) >= target and not (opens_badly(nxt.text) or opens_on_pronoun(nxt.text)):
                    break
                if quotable(run[0], nxt.id) is None:
                    break
                run.append(nxt.id)
            # Rule 4: a card may not open on a dangling connective or pronoun. Take the
            # sentence before it when that is free, so the card introduces itself.
            first = article.text_for(run[0], run[0]) or ""
            dependent = opens_badly(first) or opens_on_pronoun(first)
            if dependent and len(run) < max_sents and run[0] - 1 > last_end:
                before = article.by_id(run[0] - 1)
                if (
                    before is not None
                    and (before.para_id, before.section_index)
                    == (group[index].para_id, group[index].section_index)
                    and quotable(run[0] - 1, run[-1]) is not None
                ):
                    run.insert(0, run[0] - 1)
            index += len(run)
            text = quotable(run[0], run[-1])
            if text is None:
                continue
            if run[0] <= last_end:
                raise PlanError(
                    f"offline planner produced overlapping ranges ({last_end},) and {(run[0], run[-1])}"
                )
            cards.append((run[0], run[-1]))
            last_end = run[-1]
    if not cards:
        raise PlanError(f"article {article.slug!r} has no sentences to plan from")
    cards = _thin(cards, limits, article, cfg)

    return PlanResult(
        plan=DeckPlan(
            title=article.title,
            teaser=_teaser(article),
            chapters=_chapters(article, cards, limits),
        ),
        source="offline",
    )


def _thin(
    cards: list[tuple[int, int]], limits: dict[str, int], article: Article, cfg: Config
) -> list[tuple[int, int]]:
    """Keep a long article inside the card budget by sampling evenly.

    The offline planner quotes every paragraph, so a 10k-word article would produce
    hundreds of cards. Taking an even spread preserves order, adjacency and chapter
    grouping, which is all the later stages need from a fixture deck; choosing *which*
    sentences are worth a card is the model's job in stage 3.
    """
    maximum = limits["target_max_cards"]
    if len(cards) <= maximum:
        return cards
    step = len(cards) / maximum
    max_words = int(cfg.get("cards.max_words_per_card", 90))
    fixed: list[tuple[int, int]] = []
    for start, end in (cards[int(i * step)] for i in range(maximum)):
        end = min(end, article.last_sentence_id)
        # Sampling leaves gaps, and a gap can strand a connective ("Finally, ...") away
        # from the sentence it responds to (hard rule 4). Pull the predecessor in when it
        # is still free and legal; otherwise drop the card rather than plan an illegal one.
        sentence = article.by_id(start)
        dependent = sentence is not None and (opens_badly(sentence.text) or opens_on_pronoun(sentence.text))
        if dependent and end - start + 1 < limits["max_sentences_per_card"]:
            predecessor = article.by_id(start - 1)
            free = start - 1 > (fixed[-1][1] if fixed else 0)
            same_paragraph = (
                predecessor is not None
                and (sentence.para_id, sentence.section_index)
                == (predecessor.para_id, predecessor.section_index)
            )
            grown = article.text_for(start - 1, end) if free and same_paragraph else None
            if grown is None or len(grown.split()) > max_words or not _narratable(grown, cfg):
                continue
            start -= 1
        fixed.append((start, end))
    return fixed


def _teaser(article: Article) -> str:
    """First sentence, trimmed to the teaser length the app allows."""
    first = article.sentences[0].text if article.sentences else article.title
    teaser = squash(first)
    return teaser if len(teaser) <= 140 else teaser[:137].rsplit(" ", 1)[0] + "\u2026"


def _chapters(article: Article, cards: list[tuple[int, int]], limits: dict[str, int]):
    """Group cards by section, then force the count into chapter_min..chapter_max."""
    from riffle.deck.models import ChapterPlan

    by_section: list[tuple[str, str, list[tuple[int, int]]]] = []
    for start, end in cards:
        sentence = article.by_id(start)
        key = sentence.section if sentence else ""
        if by_section and by_section[-1][1] == key:
            by_section[-1][2].append((start, end))
        else:
            by_section.append((key, key, [(start, end)]))

    chapters = [list(group) for group in by_section]
    while len(chapters) < limits["chapter_min"]:
        biggest = max(range(len(chapters)), key=lambda i: len(chapters[i][2]))
        group = chapters[biggest]
        if len(group[2]) < 2:
            break  # cannot split further without breaking the rules
        middle = len(group[2]) // 2
        chapters[biggest : biggest + 1] = [
            [group[0], group[1], group[2][:middle]],
            [group[0], group[1], group[2][middle:]],
        ]
    while len(chapters) > limits["chapter_max"]:
        smallest = min(range(len(chapters) - 1), key=lambda i: len(chapters[i][2]) + len(chapters[i + 1][2]))
        left, right = chapters[smallest], chapters[smallest + 1]
        chapters[smallest : smallest + 2] = [[left[0], left[1], left[2] + right[2]]]

    return [
        ChapterPlan(title=section or "Lead", section=section, arc_note="", cards=group)
        for section, _key, group in chapters
    ]
