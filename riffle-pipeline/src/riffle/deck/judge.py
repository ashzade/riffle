"""Stage 5: the LLM reader-test judge.

Stage 4 can prove a card is verbatim, in order, and within budget. It cannot tell
whether the card *makes sense* to someone hearing it after cards 1..N-1 and nothing
else. That is the reader test, and only a model can run it.

Two things about the spec are load-bearing here:

* **No lookahead.** A verdict for card N may only use cards 1..N. Asking for the whole
  deck in one call is cheap but lets the model see the answer to a question the reader
  has not been asked yet, so every failure is re-checked with an isolated call that
  physically cannot contain a later card (``judge_card``). A failure that disappears in
  isolation is lookahead leakage and is discarded.
* **The judge cannot edit.** Its output is a verdict per card, mapped onto the spec's
  failure codes. Stage 6 acts on it; nothing here touches the deck.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from ..config import Config
from ..deck.models import Deck
from ..genai import GeminiClient, GeminiError, SchemaViolation
from ..prompts import PromptBook
from ..textutil import squash
from ..tracking import FAILURE_CODES, EventLog

#: Deterministic findings the judge is asked to confirm, translated into the spec's
#: failure vocabulary (section 9.1) so stage 6 and the metrics speak one language.
FAILURE_BY_RULE = {
    "E-CARD-005": "OPENING_CONNECTIVE",
    "W-CARD-020": "OPENING_PRONOUN",
    "W-CARD-021": "OPENING_PRONOUN",
    "W-CARD-022": "UNINTRODUCED_DEFINITE",
    "E-CARD-011": "FRAGMENT",
    "E-CARD-004": "RANGE_VIOLATION",
    "E-CARD-013": "RANGE_VIOLATION",
    "E-CARD-002": "RANGE_VIOLATION",
}

#: Anything the judge reports that is not one of the categories above. It is still one of
#: the spec's codes, so a judge failure always maps to a metric.
JUDGE_ONLY = "UNRESOLVED_ENTITY"

#: v2 reader-test reason codes mapped onto section 9.1's tracking codes.
JudgeReasonCode = Literal[
    "unresolved_reference",
    "cold_start",
    "non_adjacent_connective",
    "subject_jump",
    "redundant",
]

REASON_CODE_TO_FAILURE: dict[str, str] = {
    "unresolved_reference": "UNRESOLVED_ENTITY",
    "cold_start": "UNRESOLVED_ENTITY",
    "non_adjacent_connective": "OPENING_CONNECTIVE",
    "subject_jump": "UNRESOLVED_ENTITY",
    "redundant": "UNRESOLVED_ENTITY",
}

assert (
    set(FAILURE_BY_RULE.values())
    | set(REASON_CODE_TO_FAILURE.values())
    | {JUDGE_ONLY}
    <= set(FAILURE_CODES)
), "the judge may only report the failure codes the spec defines (section 9.1)"


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CardVerdict(StrictModel):
    """The spec's per-card shape: `{card, passes, unresolved_entities, bad_pronouns,
    bad_definites, notes}`.

    `card` is a deck position, not a sentence id, and there is exactly one verdict per
    card — a judge that skips a card is refused, because a missing verdict would read as
    a pass and publish an unjudged deck.
    """

    card: int = Field(ge=1)
    passes: bool
    reason_code: JudgeReasonCode | None = None
    unresolved_entities: list[str] = Field(default_factory=list)
    bad_pronouns: list[str] = Field(default_factory=list)
    bad_definites: list[str] = Field(default_factory=list)
    notes: str = ""

    @field_validator("card")
    @classmethod
    def _one_based(cls, value: int) -> int:
        if value < 1:
            raise ValueError("card indexes are 1-based")
        return value

    @field_validator("unresolved_entities", "bad_pronouns", "bad_definites")
    @classmethod
    def _trim(cls, values: list[str]) -> list[str]:
        return [squash(value) for value in values if squash(value)]

    @field_validator("notes")
    @classmethod
    def _short(cls, value: str) -> str:
        value = squash(value)
        return value if len(value) <= 400 else value[:397] + "..."

    def evidence(self) -> list[str]:
        return self.unresolved_entities + self.bad_pronouns + self.bad_definites

    def failure_codes(self) -> list[str]:
        """Map the verdict onto section 9.1's codes; a fail with no evidence still says
        something, and the repair loop needs to know what."""
        codes: list[str] = []
        if self.unresolved_entities:
            codes.append("UNRESOLVED_ENTITY")
        if self.bad_pronouns:
            codes.append("INNER_PRONOUN")
        if self.bad_definites:
            codes.append("UNINTRODUCED_DEFINITE")
        if self.reason_code:
            mapped = REASON_CODE_TO_FAILURE.get(self.reason_code)
            if mapped and mapped not in codes:
                codes.append(mapped)
        if self.passes:
            return []
        return codes or [JUDGE_ONLY]

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "card": self.card,
            "passes": self.passes,
            "unresolved_entities": self.unresolved_entities,
            "bad_pronouns": self.bad_pronouns,
            "bad_definites": self.bad_definites,
            "notes": self.notes,
        }
        if self.reason_code:
            out["reason_code"] = self.reason_code
        return out


class JudgeResponse(StrictModel):
    verdicts: list[CardVerdict] = Field(min_length=1)
    coherent_arc: bool = True
    arc_notes: str = ""

    @field_validator("arc_notes")
    @classmethod
    def _short_arc_notes(cls, value: str) -> str:
        value = squash(value)
        return value if len(value) <= 400 else value[:397] + "..."


@dataclass
class JudgedCard:
    """One card's final verdict, after the no-lookahead re-check."""

    card: int
    passes: bool
    codes: list[str] = field(default_factory=list)
    evidence: list[str] = field(default_factory=list)
    notes: str = ""
    #: "model" | "offline"; and whether the isolated re-check overruled the deck view.
    source: str = "model"
    confirmed_isolated: bool = False
    overturned_by_isolation: bool = False
    reason_code: str = ""

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "card": self.card,
            "passes": self.passes,
            "codes": self.codes,
            "evidence": self.evidence,
            "notes": self.notes,
            "source": self.source,
            "confirmed_isolated": self.confirmed_isolated,
            "overturned_by_isolation": self.overturned_by_isolation,
        }
        if self.reason_code:
            out["reason_code"] = self.reason_code
        return out


@dataclass
class JudgeResult:
    verdicts: list[JudgedCard]
    source: str  # "model" | "offline"
    model: str = ""
    attempts: int = 0
    isolated_calls: int = 0
    cost_usd: float = 0.0
    prompt_sha: str = ""
    coherent_arc: bool = True
    arc_notes: str = ""

    @property
    def failing(self) -> list[JudgedCard]:
        return [verdict for verdict in self.verdicts if not verdict.passes]

    @property
    def passing(self) -> list[JudgedCard]:
        return [verdict for verdict in self.verdicts if verdict.passes]

    @property
    def passed(self) -> bool:
        return not self.failing

    @property
    def codes(self) -> dict[str, int]:
        counts: dict[str, int] = {}
        for verdict in self.failing:
            for code in verdict.codes:
                counts[code] = counts.get(code, 0) + 1
        return counts

    def verdict_for(self, card_index: int) -> JudgedCard | None:
        for verdict in self.verdicts:
            if verdict.card == card_index:
                return verdict
        return None

    def to_dict(self) -> dict[str, Any]:
        return {
            "source": self.source,
            "model": self.model,
            "attempts": self.attempts,
            "isolated_calls": self.isolated_calls,
            "cost_usd": self.cost_usd,
            "prompt_sha": self.prompt_sha,
            "passed": self.passed,
            "coherent_arc": self.coherent_arc,
            "arc_notes": self.arc_notes,
            "cards_judged": len(self.verdicts),
            "cards_failed": len(self.failing),
            "codes": self.codes,
            "verdicts": [verdict.to_dict() for verdict in self.verdicts],
        }


def judge_result_from_dict(data: dict[str, Any]) -> JudgeResult:
    """Read back a `judge.json` written by `JudgeResult.to_dict()`.

    Stage 6 needs the judge's complaints as data; re-running the model over an unchanged
    deck to get them would pay for a call the pipeline already made. A verdict with no
    card or no pass flag is refused rather than guessed at, because a silently missing
    verdict reads as a pass and publishes an unjudged deck.
    """
    raw = data.get("verdicts")
    if not isinstance(raw, list) or not raw:
        raise ValueError("judge result has no verdicts; run `riffle judge` first")
    verdicts: list[JudgedCard] = []
    for i, item in enumerate(raw, 1):
        if not isinstance(item, dict) or "card" not in item or "passes" not in item:
            raise ValueError(f"verdict {i} needs a card and a passes flag")
        verdicts.append(
            JudgedCard(
                card=int(item["card"]),
                passes=bool(item["passes"]),
                codes=[str(code) for code in item.get("codes", [])],
                evidence=[str(evidence) for evidence in item.get("evidence", [])],
                notes=str(item.get("notes", "")),
                source=str(item.get("source", "model")),
                confirmed_isolated=bool(item.get("confirmed_isolated", False)),
                overturned_by_isolation=bool(item.get("overturned_by_isolation", False)),
                reason_code=str(item.get("reason_code", "")),
            )
        )
    if len({verdict.card for verdict in verdicts}) != len(verdicts):
        raise ValueError("judge result has more than one verdict for a card")
    return JudgeResult(
        verdicts=verdicts,
        source=str(data.get("source", "model")),
        model=str(data.get("model", "")),
        attempts=int(data.get("attempts", 0)),
        isolated_calls=int(data.get("isolated_calls", 0)),
        cost_usd=float(data.get("cost_usd", 0.0)),
        prompt_sha=str(data.get("prompt_sha", "")),
        coherent_arc=bool(data.get("coherent_arc", True)),
        arc_notes=str(data.get("arc_notes", "")),
    )


# --- prompt material -------------------------------------------------------------


def render_cards(deck: Deck, up_to: int | None = None) -> str:
    """The deck as the reader hears it: card by card, in order, with chapter breaks.

    `up_to` truncates the run, which is how the isolated re-check is kept honest — the
    later cards are not in the prompt at all, so they cannot leak into the verdict.
    """
    lines: list[str] = []
    chapter = 0
    for card in deck.cards:
        if up_to is not None and card.index > up_to:
            break
        if card.chapter != chapter:
            chapter = card.chapter
            lines.append(f"\n## Chapter {chapter}: {deck.chapter_of(card).title}")
        lines.append(f"[Card {card.index}] (S{card.span.start}-S{card.span.end}) {card.text}")
    return "\n".join(lines).strip()


def suspicions(deck: Deck) -> str:
    """What the deterministic validators already suspect, per card.

    The judge is not asked to rediscover these; it is asked whether a reader actually
    stumbles. A suspicion the judge dismisses is dropped, and one it confirms becomes a
    failure with a known code.
    """
    lines: list[str] = []
    for problem in deck.problems.flags + deck.problems.errors:
        if problem.card_index is None:
            continue
        code = FAILURE_BY_RULE.get(problem.rule_id, "")
        lines.append(
            f"[Card {problem.card_index}] {problem.rule_id}"
            + (f" ({code})" if code else "")
            + f": {problem.message}"
        )
    return "\n".join(lines) or "(none)"


# --- judging ---------------------------------------------------------------------


def judge_deck(
    deck: Deck,
    client: GeminiClient,
    cfg: Config,
    prompts: PromptBook | None = None,
    events: EventLog | None = None,
) -> JudgeResult:
    """Run the reader test over a built deck. Never modifies the deck.

    `events` is accepted for symmetry with the planner; the caller logs verdicts, so this
    module stays free of I/O like the rest of the deck package.
    """
    del prompts  # the client owns the prompt book
    book = client.prompts
    subject = deck.article.subject or deck.title
    total = deck.card_count
    variables = {
        "title": deck.title,
        "subject": subject,
        "card_count": total,
        "cards": render_cards(deck),
        "suspicions": suspicions(deck),
        "hard_rules": book.partial("hard_rules")[0],
    }

    def check_full(response: JudgeResponse) -> None:
        seen = [verdict.card for verdict in response.verdicts]
        if len(seen) != len(set(seen)):
            raise SchemaViolation(f"duplicate verdicts in {sorted(seen)}")
        missing = sorted(set(range(1, total + 1)) - set(seen))
        if missing:
            raise SchemaViolation(f"no verdict for card(s) {missing}; the deck has {total} cards")
        unexpected = sorted(set(seen) - set(range(1, total + 1)))
        if unexpected:
            raise SchemaViolation(f"verdicts for cards {unexpected}, which the deck does not have")

    outcome = client.call(
        prompt="judge",
        response_model=JudgeResponse,
        role="flash",
        revision=deck.revision_id,
        stage="judge",
        temperature=float(cfg.get("gemini.temperature.judge", 0.0)),
        check=check_full,
        variables=variables,
    )

    verdicts = {verdict.card: verdict for verdict in outcome.value.verdicts}
    cost = float(outcome.cost_usd or 0.0)
    isolated_calls = 0
    #: card -> "confirmed" | "overturned", for the metrics: a judge that contradicts
    #: itself on half its cards is a prompt problem, not a deck problem.
    rechecked: dict[int, str] = {}
    if cfg.get("judge.confirm_failures", True):
        cap = int(cfg.get("judge.max_isolated_calls", 12))
        for index in sorted(verdicts):
            if verdicts[index].passes or isolated_calls >= cap:
                continue
            isolated, isolated_cost = _confirm_in_isolation(deck, client, cfg, index, verdicts[index])
            cost += isolated_cost
            isolated_calls += 1
            if isolated is None:  # the re-check disagreed: it was lookahead, not a defect
                verdicts[index] = CardVerdict(card=index, passes=True, notes="cleared on re-check")
                rechecked[index] = "overturned"
            else:
                verdicts[index] = isolated
                rechecked[index] = "confirmed"

    result = JudgeResult(
        verdicts=[
            JudgedCard(
                card=index,
                passes=verdict.passes,
                codes=verdict.failure_codes(),
                evidence=verdict.evidence(),
                notes=verdict.notes,
                source="model",
                confirmed_isolated=rechecked.get(index) == "confirmed",
                overturned_by_isolation=rechecked.get(index) == "overturned",
                reason_code=verdict.reason_code or "",
            )
            for index, verdict in sorted(verdicts.items())
        ],
        source="model",
        model=outcome.model,
        attempts=outcome.attempts,
        isolated_calls=isolated_calls,
        cost_usd=cost,
        prompt_sha=book.get("judge").sha,
        coherent_arc=outcome.value.coherent_arc,
        arc_notes=outcome.value.arc_notes,
    )
    return result


def _confirm_in_isolation(
    deck: Deck, client: GeminiClient, cfg: Config, index: int, original: CardVerdict
) -> tuple[CardVerdict | None, float]:
    """Re-judge one card with nothing after it in the prompt.

    Returns `(verdict, cost)`. `verdict is None` means the card passed in isolation, i.e.
    the full-deck call answered a question the reader had not been asked yet. A failed
    re-check returns `original`, so an outage cannot launder a flagged card into a pass.
    """
    def check_single(response: JudgeResponse) -> None:
        if len(response.verdicts) != 1 or response.verdicts[0].card != index:
            raise SchemaViolation(f"return exactly one verdict, for card {index}")

    try:
        outcome = client.call(
            prompt="judge_card",
            response_model=JudgeResponse,
            role="flash",
            revision=deck.revision_id,
            stage="judge",
            temperature=float(cfg.get("gemini.temperature.judge", 0.0)),
            check=check_single,
            variables={
                "title": deck.title,
                "subject": deck.article.subject or deck.title,
                "card": index,
                "cards": render_cards(deck, up_to=index),
                "card_text": deck.cards[index - 1].text,
                "suspicions": _suspicions_for(deck, index),
                "hard_rules": client.prompts.partial("hard_rules")[0],
            },
        )
    except GeminiError:
        # The re-check is a guard against false positives, not a gate: if it cannot run,
        # keep the original failure rather than silently publishing an unjudged card.
        return original, 0.0
    single = outcome.value.verdicts[0]
    return (None if single.passes else single), float(outcome.cost_usd or 0.0)


def _suspicions_for(deck: Deck, index: int) -> str:
    lines = [
        f"{problem.rule_id}: {problem.message}"
        for problem in deck.problems.items
        if problem.card_index == index
    ]
    return "; ".join(lines) or "(none)"


# --- offline judging --------------------------------------------------------------


def heuristic_judge(deck: Deck, cfg: Config) -> JudgeResult:
    """Deterministic verdicts, for `--offline` runs and test fixtures.

    This is the code's own judgement, not a model's: a card carrying a rule that only a
    reader can settle (a definite with no antecedent, a pronoun storm) is treated as a
    failure so stage 6 has something real to repair. Errors from stage 4 are not
    re-reported — the gate already owns those.
    """
    del cfg
    codes_by_card: dict[int, list[str]] = {}
    for problem in deck.problems.flags:
        code = FAILURE_BY_RULE.get(problem.rule_id)
        if code:
            codes_by_card.setdefault(problem.card_index or 0, []).append(code)
    verdicts = [
        JudgedCard(
            card=card.index,
            passes=not codes_by_card.get(card.index),
            codes=sorted(set(codes_by_card.get(card.index, []))),
            evidence=[
                squash(problem.message)
                for problem in deck.problems.flags
                if problem.card_index == card.index
            ],
            notes="offline judge: deterministic flags only",
            source="offline",
        )
        for card in deck.cards
    ]
    return JudgeResult(verdicts=verdicts, source="offline")
