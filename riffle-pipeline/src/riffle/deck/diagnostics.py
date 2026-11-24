"""Stage 9.2: the rewrite-fixable diagnostic.

For every card the repair loop dropped or had to rewrite, one extra Flash call answers a single
question: *would substituting a name for a pronoun have saved this card, without adding a fact?*
The answer is counted and never applied — no text from here reaches a published card, which is
the acceptance line in the spec.

What it decides is a config decision, not an editorial one (§6, §9.2). If most drops are fixable
by substitution, the judge and the validator are too strict for this corpus and their thresholds
should move; if they are not, the verbatim rule is costing real coverage and should stay. Because
the answer changes what gets tuned, this runs *after* the loop and after the deck is written: a
diagnostic that could influence the repair it is measuring would be worthless.

Sampling is keyed on the deck's identity, so rerunning a deck asks about the same cards while a
new revision (new article, new plan) samples afresh.
"""

from __future__ import annotations

import random
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from ..config import Config
from .models import ArticleSpan, Deck, DeckPlan, SpanError


class SubstitutionVerdict(BaseModel):
    """§9.2's response, with `fixable_by_substitution` required.

    A missing field is a schema violation rather than a "no": the metric this feeds counts
    fixable drops against all drops, and silently defaulting the answer would look like evidence
    that the verbatim rule is costing coverage.
    """

    model_config = ConfigDict(extra="forbid")

    fixable_by_substitution: bool
    fixable_by_substitution_detail: str = Field(default="", description="e.g. replace 'He' with 'Kossuth'")
    unfixable_reason: str = ""


@dataclass(frozen=True)
class DiagnosticTarget:
    """One card the diagnostic may be asked about, with the context the prompt needs."""

    card_id: int
    text: str
    codes: tuple[str, ...]
    kind: str  # "dropped" | "repaired"
    tried: tuple[str, ...] = ()
    prior: tuple[str, ...] = ()
    #: position in the plan, i.e. the numbering the prior cards and stage 5's verdicts use. None
    #: when the card cannot be placed, which costs the prior-card context and nothing else.
    plan_position: int | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "card_id": self.card_id,
            "text": self.text,
            "codes": list(self.codes),
            "kind": self.kind,
            "tried": list(self.tried),
            "prior": list(self.prior),
        }


@dataclass
class DiagnosticSummary:
    """What the pass cost and what it concluded, for the stage's own report."""

    asked: int = 0
    answered: int = 0
    errors: int = 0
    sample_rate: float = 0.0
    prompt_version: int = 0
    prompt_hash: str = ""
    verdicts: list[dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "asked": self.asked,
            "answered": self.answered,
            "errors": self.errors,
            "sample_rate": self.sample_rate,
            "prompt_version": self.prompt_version,
            "prompt_hash": self.prompt_hash,
            "verdicts": list(self.verdicts),
        }


def plan_spans(plan: DeckPlan) -> list[tuple[int, int]]:
    """The deck's card ranges in reading order, as the planner laid them out."""
    return [(start, end) for chapter in plan.chapters for start, end in chapter.cards]


def _plan_position(spans: Sequence[tuple[int, int]], span: Sequence[int]) -> int | None:
    """Where a sentence range came from in the plan, as a 1-based position.

    Exact for a card the loop never touched. A repaired card covers more sentences than the one
    it replaced, so it is matched to the plan range it overlaps: the position is the card's
    origin, which is the numbering the prior cards and the judge's verdicts are written in.
    """
    if len(span) != 2:
        return None
    start, end = int(span[0]), int(span[1])
    for position, (plan_start, plan_end) in enumerate(spans, start=1):
        if (plan_start, plan_end) == (start, end):
            return position
    overlapping = [
        position
        for position, (plan_start, plan_end) in enumerate(spans, start=1)
        if plan_start <= end and start <= plan_end
    ]
    return overlapping[0] if overlapping else None


def collect_targets(
    deck: Deck,
    plan: DeckPlan,
    outcome: Any,
    *,
    codes_by_card: Mapping[int, Sequence[str]] | None = None,
) -> list[DiagnosticTarget]:
    """Dropped cards and cards a successful repair changed, each with the cards before it.

    Everything is located by *sentence range*, because that is the only identifier the repair
    loop, the plan and the judge agree on: the deck renumbers itself each time a card is dropped,
    so `card` on a repair attempt is an index into a deck that no longer exists by the end of the
    run. The position found here is the plan position, which is what the prior cards and
    `codes_by_card` (stage 5's numbering) are keyed by; the id written on the row stays the one
    §9.1 logged, so the two can be joined.

    Where a neighbour survived, its current (repaired) text is used: that is what a reader of the
    published deck would actually have seen before this card.
    """
    spans = plan_spans(plan)
    article = deck.article
    codes_by_card = dict(codes_by_card or {})
    by_plan: dict[int, Any] = {}
    for card in deck.cards:
        position = _plan_position(spans, (card.start, card.end))
        if position is not None:
            by_plan.setdefault(position, card)

    def text_at_plan(position: int) -> str:
        survivor = by_plan.get(position)
        if survivor is not None:
            return survivor.text
        start, end = spans[position - 1]
        try:
            return ArticleSpan.from_article(article, start, end).text
        except (SpanError, ValueError, KeyError, IndexError):
            return ""

    def prior_of(position: int) -> tuple[str, ...]:
        if position < 1 or position > len(spans):
            return ()
        return tuple(text for i in range(1, position) if (text := text_at_plan(i)))

    targets: list[DiagnosticTarget] = []
    seen: set[tuple[int, str]] = set()

    for dropped in getattr(outcome, "dropped", []) or []:
        logged = int(getattr(dropped, "card", 0) or 0)
        span = getattr(dropped, "span", None) or getattr(dropped, "sentence_range", None)
        # Without a span there is nothing to locate, so the logged index is the best guess; it is
        # exact whenever no earlier card was dropped, which is the common case.
        position = _plan_position(spans, span) if span else (logged or None)
        key = position or logged
        if (key, "dropped") in seen:
            continue
        seen.add((key, "dropped"))
        text = str(getattr(dropped, "text", "") or "") or (
            text_at_plan(position) if position else ""
        )
        codes = tuple(getattr(dropped, "codes", ()) or ()) or tuple(codes_by_card.get(key or 0, ()))
        targets.append(
            DiagnosticTarget(
                card_id=logged,
                text=text,
                codes=codes,
                kind="dropped",
                tried=tuple(getattr(dropped, "tried", ()) or getattr(dropped, "strategies_tried", ()) or ()),
                prior=prior_of(position) if position else (),
                plan_position=position,
            )
        )

    for attempt in getattr(outcome, "repairs", []) or []:
        if not getattr(attempt, "succeeded", False):
            continue
        position = _plan_position(spans, getattr(attempt, "before", ()) or ())
        key = position or int(getattr(attempt, "card", 0) or 0)
        if (key, "repaired") in seen:
            continue
        if position is not None and position in by_plan:
            survivor = by_plan[position]
        else:
            # The range the loop moved to is not in the plan (an inserted intro, a card that
            # grew past its origin); use the deck-time index it was logged under.
            survivor = next((card for card in deck.cards if card.index == attempt.card), None)
        if survivor is None:
            # The card the loop rewrote did not survive to the end, so the drop entry above is
            # the one to ask about; two rows for one card would double-count the same failure.
            continue
        seen.add((key, "repaired"))
        targets.append(
            DiagnosticTarget(
                card_id=int(getattr(attempt, "card", 0) or 0),
                text=survivor.text,
                codes=tuple(codes_by_card.get(key, ())),
                kind="repaired",
                tried=(str(attempt.strategy),),
                prior=prior_of(position) if position else (),
                plan_position=position,
            )
        )
    return targets


def sample_targets(
    targets: Sequence[DiagnosticTarget], *, seed: str, rate: float
) -> list[DiagnosticTarget]:
    """Deterministic sample of the targets for one deck.

    Keyed on the deck's identity and the card, not on a shared RNG, so two runs of the same deck
    ask about the same cards while different decks sample independently. `rate` of 1.0 (the golden
    set) asks about everything; 0.0 (diagnostics off) costs nothing.
    """
    if rate >= 1:
        return list(targets)
    if rate <= 0:
        return []
    return [
        target
        for target in targets
        if random.Random(f"{seed}:{target.kind}:{target.card_id}").random() < rate
    ]


def ask_variables(target: DiagnosticTarget, title: str) -> dict[str, Any]:
    """The prompt's user turn. `tried_line` is blank when nothing was attempted, so the template
    does not read "Strategies tried: " for a card the loop dropped without trying anything."""
    return {
        "title": title,
        "card": target.card_id,
        "kind": target.kind,
        "codes": ", ".join(target.codes) or "unknown",
        "tried_line": (
            f"Strategies the repair loop tried: {', '.join(target.tried)}" if target.tried else ""
        ),
        "text": target.text,
        "prior": "\n".join(f"- {line}" for line in target.prior) or "(none - this is the first card)",
    }


def assess(
    cfg: Config,
    target: DiagnosticTarget,
    client: Any,
    *,
    title: str = "",
    revision: str = "",
    prompt_name: str = "rewrite_fixable",
    version: int = 1,
) -> SubstitutionVerdict:
    """One diagnostic call. The client caches, retries and validates against the response model.

    A response that is schema-valid but says "fixable" without naming the substitution is
    rejected here: §9.5 asks a human to read these, and the point of the metric is what the
    substitution would be.
    """
    variables = ask_variables(target, title)
    # the same hard-rules block the planner and the judge are given, because the question here is
    # "would this substitution break a rule?" and it cannot be answered without them
    variables["hard_rules"] = client.prompts.partial("hard_rules")[0]
    outcome = client.call(
        prompt=prompt_name,
        prompt_version=version,
        response_model=SubstitutionVerdict,
        role="flash",
        revision=revision or str(getattr(client, "revision", "") or ""),
        # the client records one row per call under this stage name, and STAGES is a closed set
        # ("diagnostic"); the prompt name goes in the payload. Passing the prompt name here made
        # every diagnostic call raise inside the client's own logging.
        stage="diagnostic",
        temperature=float(cfg.get("gemini.temperature.rewrite_fixable", 0.0)),
        variables=variables,
    )
    response = outcome.value if hasattr(outcome, "value") else outcome
    if response.fixable_by_substitution and not response.fixable_by_substitution_detail.strip():
        raise ValueError("the diagnostic says fixable but names no substitution")
    return response


def diagnose(
    cfg: Config,
    *,
    deck: Deck,
    plan: DeckPlan,
    outcome: Any,
    client: Any,
    events: Any = None,
    url: str = "",
    article_type: str | None = None,
    codes_by_card: Mapping[int, Sequence[str]] | None = None,
    rate: float | None = None,
    seed: str | None = None,
    prompt_name: str = "rewrite_fixable",
    version: int | None = None,
) -> DiagnosticSummary:
    """Run the sampled diagnostic calls and write one `rewrite_fixable` row per card asked about.

    A single bad response skips that card's diagnostic and counts it, rather than taking a
    finished deck down over an answer that only feeds a metric.
    """
    book = client.prompts
    prompt = book.get(prompt_name) if version is None else book.get(prompt_name, version)
    sample_rate = float(cfg.get("diagnostics.sample_rate", 1.0) if rate is None else rate)
    targets = sample_targets(
        collect_targets(deck, plan, outcome, codes_by_card=codes_by_card),
        seed=seed or f"{deck.slug}:{deck.revision_id}",
        rate=sample_rate,
    )

    summary = DiagnosticSummary(
        asked=len(targets),
        sample_rate=sample_rate,
        prompt_version=prompt.version,
        prompt_hash=prompt.sha,
    )
    for target in targets:
        try:
            verdict = assess(
                cfg,
                target,
                client,
                title=deck.title,
                revision=deck.revision_id,
                prompt_name=prompt_name,
                version=prompt.version,
            )
        except Exception:  # noqa: BLE001 - a diagnostic is a counter, not a gate
            # Anything the model, the template or the client does wrong skips this card's answer
            # and is counted. A metric must never be able to lose a deck that already passed.
            summary.errors += 1
            continue
        row = {
            "card_id": target.card_id,
            "kind": target.kind,
            "fixable": verdict.fixable_by_substitution,
            "detail": verdict.fixable_by_substitution_detail,
            "unfixable_reason": verdict.unfixable_reason,
        }
        summary.verdicts.append(row)
        if events is not None:
            events.rewrite_fixable(
                index=target.card_id,
                fixable=row["fixable"],
                kind=target.kind,
                detail=row["detail"],
                reason=row["unfixable_reason"],
                codes=list(target.codes),
                strategies_tried=list(target.tried),
                url=url,
                article_type=article_type,
                prompt_version=prompt.version,
                prompt_hash=prompt.sha,
            )
        summary.answered += 1
    return summary
