"""Stage 7: the deck-level quality pass (spec section 7).

Four dimensions — narrative arc, card-to-card flow, hook strength, redundancy — each 0-10,
weighted into one number that decides whether the deck publishes or waits for a person.

Two decisions in this module are deliberate:

*The weights live in config, not in the model.* The reviewer returns four sub-scores and
code combines them, so `quality.min_score` means the same thing from run to run and a
model that likes its own average cannot move the threshold.

*Only a model's score can hold a deck back.* Offline scoring is mechanical (it measures
what code can see) and is labelled as such; a regex cannot tell whether a story goes
anywhere, so `QualityResult.passed` never refuses a deck on a placeholder's numbers.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from ..config import Config
from ..genai import GeminiClient, SchemaViolation
from .judge import FAILURE_BY_RULE, render_cards
from .models import Deck

#: The spec's four dimensions, in the order the prompt asks for them.
DIMENSIONS = ("arc", "flow", "hook", "redundancy")

#: Used when config omits a weight. Mirrors `quality.weight_*` in config/default.yaml.
DEFAULT_WEIGHTS = {"arc": 0.35, "flow": 0.30, "hook": 0.20, "redundancy": 0.15}

#: The spec's flow codes: ways one card fails to carry the reader into the next. Stage 7
#: is not re-checking them; the offline proxy counts them as the closest mechanical reading
#: of "flow". Keyed by code rather than rule id so it cannot drift with the numbering.
FLOW_CODES = frozenset(
    {"OPENING_CONNECTIVE", "OPENING_PRONOUN", "INNER_PRONOUN", "FRAGMENT", "UNINTRODUCED_DEFINITE"}
)


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class QualityResponse(StrictModel):
    """The prompt's shape: four scores and notes. No overall — code weighs them."""

    arc: float = Field(ge=0, le=10)
    flow: float = Field(ge=0, le=10)
    hook: float = Field(ge=0, le=10)
    redundancy: float = Field(ge=0, le=10)
    notes: list[str] = Field(default_factory=list)


@dataclass
class QualityResult:
    """Stage 7's output: the four scores, the weighted number, and who produced them."""

    scores: dict[str, float]
    overall: float
    min_score: float
    source: str = "model"  # "model" | "offline"
    model: str = ""
    notes: list[str] = field(default_factory=list)
    cost_usd: float = 0.0
    prompt_sha: str = ""

    @property
    def passed(self) -> bool:
        """Below the threshold goes to the review queue instead of publishing.

        A placeholder's numbers cannot put a deck in that queue: it measures prose with
        word counts, and rejecting real decks on that basis would be a false alarm with a
        metric attached.
        """
        if self.source != "model":
            return True
        return self.overall >= self.min_score

    def to_dict(self) -> dict[str, Any]:
        """What lands in `validation.scores` (spec section 8)."""
        return {
            **{dimension: self.scores[dimension] for dimension in DIMENSIONS},
            "overall": self.overall,
            "min_score": self.min_score,
            "passed": self.passed,
            "source": self.source,
            "model": self.model,
            "notes": list(self.notes),
        }

    @property
    def reason(self) -> str:
        if self.passed:
            return f"quality {self.overall} >= {self.min_score} ({self.source})"
        weak = [dimension for dimension in DIMENSIONS if self.scores[dimension] < self.min_score]
        return (
            f"quality {self.overall} below {self.min_score}"
            + (f"; weakest: {', '.join(weak)}" if weak else "")
        )


def weights(cfg: Config) -> dict[str, float]:
    out = dict(DEFAULT_WEIGHTS)
    for dimension in DIMENSIONS:
        value = cfg.get(f"quality.weight_{dimension}", None)
        if value is not None:
            out[dimension] = float(value)
    return out


def weighted(scores: dict[str, float], cfg: Config) -> float:
    """Weighted mean of the four dimensions, renormalised over whatever was scored.

    Renormalising matters: a reviewer that returns three of four dimensions should not have
    its deck failed because a key was dropped, and weights that sum to less than 1 would
    otherwise cap the achievable score.
    """
    table = weights(cfg)
    present = {key: value for key, value in table.items() if key in scores}
    total = sum(present.values())
    if not total:
        return 0.0
    return round(sum(scores[key] * weight for key, weight in present.items()) / total, 2)


def render_history(history: str, repairs: list[dict[str, Any]]) -> str:
    """What stage 6 did to this deck, so the reviewer knows a hole may be a cut, not a gap."""
    lines: list[str] = []
    if repairs:
        fixed = sum(1 for attempt in repairs if attempt.get("succeeded"))
        lines.append(f"Repaired after validation: {fixed} card(s) were extended, moved or added.")
    if history:
        lines.append(history)
    return "\n".join(lines) or "Built in one pass; nothing was repaired or dropped."


def history_from_report(report: dict[str, Any] | None) -> str:
    """One paragraph about what stage 6 did, from its report.

    The reviewer needs this because a deck the loop cut short has a hole near the end.
    Without knowing the hole was a cut, it scores the same wound twice — once as a broken
    arc, once as a broken flow — and the deck is quietly failed for a decision already made.
    """
    if not report:
        return ""
    lines: list[str] = []
    status = report.get("status")
    if status:
        lines.append(f"The repair loop ended: {status}.")
    dropped = [row for row in report.get("dropped", []) if row.get("reason") == "dropped"]
    if dropped:
        lines.append(f"{len(dropped)} card(s) were removed to keep the rest comprehensible.")
    if report.get("truncated_at"):
        lines.append(f"The deck was cut short after card {report['truncated_at']}.")
    if report.get("kept_despite_complaint"):
        lines.append(
            f"A reader complained about {len(report['kept_despite_complaint'])} card(s) that "
            f"could not be repaired without losing their introduction."
        )
    return " ".join(lines)


def score_deck(
    deck: Deck,
    client: GeminiClient,
    cfg: Config,
    *,
    history: str = "",
) -> QualityResult:
    """Rate a finished deck. Reads it; never modifies it."""
    subject = deck.article.subject or deck.title
    outcome = client.call(
        prompt="quality",
        response_model=QualityResponse,
        role="pro",
        revision=deck.revision_id,
        stage="quality",
        temperature=float(cfg.get("gemini.temperature.quality", 0.0)),
        check=_refuse_partial_scores,
        variables={
            "title": deck.title,
            "subject": subject,
            "card_count": deck.card_count,
            "chapter_count": len(deck.chapters),
            "history": render_history(history, deck.repairs),
            "cards": render_cards(deck),
        },
    )
    scores = {dimension: float(getattr(outcome.value, dimension)) for dimension in DIMENSIONS}
    return QualityResult(
        scores=scores,
        overall=weighted(scores, cfg),
        min_score=float(cfg.get("quality.min_score", 6.0)),
        source="model",
        model=outcome.model,
        notes=list(outcome.value.notes),
        cost_usd=float(outcome.cost_usd or 0.0),
        prompt_sha=client.prompts.get("quality").sha,
    )


def _refuse_partial_scores(response: QualityResponse) -> None:
    """A deck cannot be weighed on three dimensions out of four.

    The schema makes the keys required, but a model that ran out of room returns what it
    got; defaulting a missing score to the middle of the range would publish a deck on an
    number nobody gave it.
    """
    missing = [dimension for dimension in DIMENSIONS if getattr(response, dimension) is None]
    if missing:
        raise SchemaViolation(f"missing score(s): {', '.join(missing)}")


# --- offline placeholder -----------------------------------------------------------


def offline_scores(deck: Deck, cfg: Config) -> QualityResult:
    """Mechanical stand-ins so stage 7 can be exercised without a key.

    Each proxy measures something code can genuinely see and is documented as such. They
    are deliberately capped below 10 and labelled `source="offline"`: they exist to prove
    the plumbing carries scores, and never to judge prose.
    """
    cards = deck.cards
    if not cards:
        return QualityResult(
            scores={dimension: 0.0 for dimension in DIMENSIONS},
            overall=0.0,
            min_score=float(cfg.get("quality.min_score", 6.0)),
            source="offline",
            notes=["offline: the deck has no cards"],
        )

    broken = {
        problem.card_index
        for problem in deck.problems.items
        if FAILURE_BY_RULE.get(problem.rule_id) in FLOW_CODES and problem.card_index is not None
    }
    flow = 10.0 * (1 - len(broken) / len(cards))

    pairs = list(zip(cards, cards[1:], strict=False))
    repeated = sum(1 for before, after in pairs if _overlap(before.text, after.text) >= 0.35)
    redundancy = 10.0 * (1 - repeated / len(pairs)) if pairs else 10.0

    subject = (deck.article.subject or deck.title).lower()
    hook = 8.0 if subject and subject in cards[0].text.lower() else 4.0

    sections = {card.span.section for card in cards if card.span.section}
    in_article = {section.title for section in deck.article.sections}
    arc = 10.0 * (len(sections & in_article) / len(in_article)) if in_article else 5.0

    scores = {
        "arc": round(arc, 1),
        "flow": round(flow, 1),
        "hook": hook,
        "redundancy": round(redundancy, 1),
    }
    return QualityResult(
        scores=scores,
        overall=weighted(scores, cfg),
        min_score=float(cfg.get("quality.min_score", 6.0)),
        source="offline",
        notes=[
            f"offline: flow from {len(broken)} card(s) with flow-rule findings",
            f"offline: redundancy from {repeated} repeating pair(s)",
            f"offline: arc from {len(sections)} of {len(in_article)} article sections",
        ],
    )


def _overlap(left: str, right: str) -> float:
    """Jaccard overlap of the two cards' content words.

    Cards are verbatim and cannot repeat a sentence, so a high word overlap between
    neighbours means the same event is being retold — the shape redundancy takes off for.
    """
    before, after = set(_content_words(left)), set(_content_words(right))
    union = before | after
    return len(before & after) / len(union) if union else 0.0


def _content_words(text: str) -> list[str]:
    stop = {
        "a", "also", "an", "and", "are", "as", "at", "after", "before", "been", "because",
        "but", "by", "during", "for", "from", "had", "has", "have", "he", "her", "his",
        "however", "in", "into", "is", "it", "its", "of", "on", "or", "out", "over", "same",
        "she", "so", "than", "that", "the", "their", "them", "then", "there", "these",
        "this", "to", "up", "was", "were", "what", "when", "where", "which", "while",
        "who", "whom", "with", "would",
    }
    return [
        word
        for word in "".join(char if char.isalnum() else " " for char in text.lower()).split()
        if len(word) > 3 and word not in stop
    ]


# --- reading it back ---------------------------------------------------------------


def quality_from_dict(data: dict[str, Any]) -> QualityResult:
    """Load `quality.json` written by a previous run (stage 8 needs the scores)."""
    scores = {dimension: float(data["scores"][dimension]) for dimension in DIMENSIONS}
    return QualityResult(
        scores=scores,
        overall=float(data["overall"]),
        min_score=float(data.get("min_score", 6.0)),
        source=str(data.get("source", "model")),
        model=str(data.get("model", "")),
        notes=[str(note) for note in data.get("notes", [])],
        cost_usd=float(data.get("cost_usd", 0.0)),
    )


def apply_scores(deck: Deck, result: QualityResult) -> Deck:
    """Store the scores on the deck, which is what section 8 puts in `validation.scores`."""
    deck.scores = result.to_dict()
    return deck
