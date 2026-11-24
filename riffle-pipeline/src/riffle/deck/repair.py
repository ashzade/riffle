"""Stage 6: the repair loop.

A failing card gets up to `repair.max_iterations` rounds of four strategies, in the order
the spec gives them, from least to most destructive:

1. ``extend_back``  pull in the sentence(s) that introduce the missing referent
2. ``shift_start``  start after a sentence that cannot stand as an opener
3. ``insert_intro`` add a new card before it, made of the source sentences that name
                    the entity the card leans on
4. ``drop``         remove the card

Three properties hold the loop together.

**Repairs edit the plan, never the deck.** A card is a sentence range and its text is
always cut from the article, so "extend backwards by one sentence" is a new range, not a
new sentence. Nothing here can invent article text: the constraint that makes verbatim
provable (hard constraint 1) applies to repairs too.

**Every attempt is validated against the whole deck.** Dropping card 7 changes card 8's
previous card, and inserting a card changes the chapter count and every later index. A
trial is accepted only when the target card is clean *and* nothing else regressed —
compared by (rule id, sentence range) rather than card index, so renumbering cannot
disguise a new problem as an old one.

**A repaired card is not a judged card.** The loop can only check a repair against the
deterministic validators; whether a reader now follows the card needs the judge again.
Callers pass `rejudge` to do that between iterations, or re-judge the result afterwards.

**Nothing is "fixed" by making the deck unpublishable.** A repair that drops the deck
under `publishing.min_final_cards` is refused, and a run that ends short of it reports
`discarded` rather than `published` — the event log drives drop-rate metrics, so a
shrunken deck recorded as a success would hide exactly the failures stage 9 counts.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field, replace
from typing import Any

from ..config import Config
from ..deck.models import Deck, DeckPlan, PlanError, Problems, SpanError, build_deck
from ..rules import BY_ID
from ..textutil import squash, word_count
from ..tracking import REPAIR_STRATEGIES, EventLog
from ..wiki.models import Article
from .judge import FAILURE_BY_RULE, JudgeResult
from .validate import definite_references, validate_deck

#: Spec section 6, in the order the strategies must be tried.
STRATEGIES = REPAIR_STRATEGIES

#: Codes a span change can plausibly address (spec section 9.1).
REPAIRABLE_CODES = {
    "OPENING_CONNECTIVE",
    "OPENING_PRONOUN",
    "INNER_PRONOUN",
    "UNINTRODUCED_DEFINITE",
    "UNRESOLVED_ENTITY",
    "FRAGMENT",
    "REFERENCES_SKIPPED_MATERIAL",
}

#: Complaints about a reference the reader cannot resolve. Widening a card only counts as
#: a repair for these if the sentences it gained actually name the thing that was missing.
REFERENCE_CODES = {"UNINTRODUCED_DEFINITE", "UNRESOLVED_ENTITY", "OPENING_PRONOUN", "INNER_PRONOUN"}

#: Deck-wide findings the loop cannot fix by moving cards around.
UNREPAIRABLE_RULES = {"E-CARD-010", "E-CARD-013", "E-CARD-903", "E-CARD-904", "E-CARD-905"}


@dataclass
class Failure:
    """Why a card is in the loop, and who noticed.

    Identity is the card's *sentence range*, not its index: indexes move under insert and
    drop, and a failure tracker keyed by index would blame the wrong card after a repair.
    """

    span: tuple[int, int]
    codes: list[str] = field(default_factory=list)
    caught_by: str = "judge"  # "judge" | "deterministic"
    evidence: list[str] = field(default_factory=list)
    card: int | None = None

    @property
    def repairable(self) -> bool:
        return bool(set(self.codes) & REPAIRABLE_CODES)

    def to_dict(self) -> dict[str, Any]:
        return {
            "card": self.card,
            "sentence_range": list(self.span),
            "codes": self.codes,
            "caught_by": self.caught_by,
        }


@dataclass
class RepairAttempt:
    card: int
    strategy: str
    iteration: int
    succeeded: bool
    before: tuple[int, int]
    after: tuple[int, int] | None = None
    detail: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "card": self.card,
            "strategy": self.strategy,
            "iteration": self.iteration,
            "succeeded": self.succeeded,
            "sentence_range": list(self.before),
            "repaired_range": list(self.after) if self.after else None,
            "detail": self.detail,
        }


@dataclass
class DroppedCard:
    """A card the loop could not save; the spec's `card_dropped` row."""

    card: int
    span: tuple[int, int]
    text: str
    codes: list[str]
    tried: list[str]
    caught_by: str = "judge"
    reason: str = "unrepairable"

    def to_dict(self) -> dict[str, Any]:
        return {
            "card": self.card,
            "sentence_range": list(self.span),
            "text": self.text,
            "codes": self.codes,
            "strategies_tried": self.tried,
            "caught_by": self.caught_by,
            "reason": self.reason,
        }


@dataclass
class RepairOutcome:
    """What the loop ended up with. `status` uses the spec's `deck_outcome` vocabulary."""

    deck: Deck
    plan: DeckPlan
    status: str  # "published" | "truncated" | "discarded"
    reason: str
    iterations: int
    attempts: list[RepairAttempt] = field(default_factory=list)
    dropped: list[DroppedCard] = field(default_factory=list)
    cards_planned: int = 0
    first_pass_cards: int = 0
    remaining: list[Failure] = field(default_factory=list)
    kept: list[Failure] = field(default_factory=list)
    truncated_at: int | None = None
    unverified_repairs: int = 0

    @property
    def repairs(self) -> list[RepairAttempt]:
        return [attempt for attempt in self.attempts if attempt.succeeded]

    @property
    def cards_dropped(self) -> int:
        return len(self.dropped)

    @property
    def coverage_loss(self) -> float:
        """1 - final/planned (spec 9.3), the number the decision thresholds are set on."""
        return 0.0 if not self.cards_planned else 1 - self.deck.card_count / self.cards_planned

    def success_rate_by_strategy(self) -> dict[str, dict[str, int]]:
        """`repair_success_rate` per strategy (spec 9.3): attempted vs. succeeded."""
        rates: dict[str, dict[str, int]] = {
            strategy: {"attempted": 0, "succeeded": 0} for strategy in STRATEGIES
        }
        for attempt in self.attempts:
            bucket = rates.setdefault(attempt.strategy, {"attempted": 0, "succeeded": 0})
            bucket["attempted"] += 1
            bucket["succeeded"] += int(attempt.succeeded)
        return rates

    def to_dict(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "reason": self.reason,
            "iterations": self.iterations,
            "cards_planned": self.cards_planned,
            "cards_final": self.deck.card_count,
            "first_pass_cards": self.first_pass_cards,
            "cards_dropped": self.cards_dropped,
            "coverage_loss": round(self.coverage_loss, 4),
            "truncated_at": self.truncated_at,
            "unverified_repairs": self.unverified_repairs,
            "repairs": [attempt.to_dict() for attempt in self.attempts],
            "dropped": [card.to_dict() for card in self.dropped],
            "remaining": [failure.to_dict() for failure in self.remaining],
            "kept_despite_complaint": [failure.to_dict() for failure in self.kept],
            "success_rate_by_strategy": self.success_rate_by_strategy(),
        }


# --- failure sets --------------------------------------------------------------------


def failures_from(deck: Deck, problems: Problems, verdicts: JudgeResult | None = None) -> list[Failure]:
    """Merge what the code found with what the judge found, keyed by sentence range.

    Only *errors* enter on the validators' own account. A flag — "this definite might be
    dangling" — is stage 4 asking stage 5 to look, not a failure, and treating it as a
    failure would let a regex false positive drop a card the reader follows perfectly. A
    flag does ride along on a card the judge failed anyway, where its message is useful
    evidence for the strategies.
    """
    by_span: dict[tuple[int, int], Failure] = {}
    notes: dict[tuple[int, int], list[tuple[str, str]]] = {}

    def bucket(card_index: int) -> Failure | None:
        if not 1 <= card_index <= deck.card_count:
            return None
        card = deck.cards[card_index - 1]
        return by_span.setdefault((card.start, card.end), Failure((card.start, card.end), card=card_index))

    def note(failure: Failure, code: str, message: str) -> None:
        if code not in failure.codes:
            failure.codes.append(code)
        clean = squash(message)
        if clean and clean not in failure.evidence:
            failure.evidence.append(clean)

    for problem in problems.items:
        if problem.card_index is None or problem.rule_id in UNREPAIRABLE_RULES:
            continue
        code = FAILURE_BY_RULE.get(problem.rule_id)
        if code is None:
            continue
        card = deck.cards[problem.card_index - 1]
        span = (card.start, card.end)
        if problem.severity != "error":
            notes.setdefault(span, []).append((code, problem.message))
            continue
        failure = bucket(problem.card_index)
        if failure is not None:
            failure.caught_by = "deterministic"
            note(failure, code, problem.message)

    # A model's verdict is the only thing that can put a card in the loop on its own
    # account. The placeholder judge echoes stage 4's flags, and a flag says "this might be
    # dangling, ask a reader": acting on one would let a regex false positive delete verbatim
    # history. Anything the placeholder could find is already in `problems`.
    read_by_a_model = verdicts is not None and verdicts.source == "model"
    for verdict in verdicts.failing if read_by_a_model else ():
        failure = bucket(verdict.card)
        if failure is None:
            continue
        failure.caught_by = "judge"
        for code in verdict.codes:
            if code not in failure.codes:
                failure.codes.append(code)
        for item in verdict.evidence:
            clean = squash(item)
            if clean and clean not in failure.evidence:
                failure.evidence.append(clean)
        # Stage 4 spotted these and asked for a reader's opinion; stage 5 gave one.
        for code, message in notes.get(failure.span, ()):
            note(failure, code, message)

    return [by_span[span] for span in sorted(by_span)]


# --- plan surgery ------------------------------------------------------------------


def _copy(plan: DeckPlan) -> DeckPlan:
    """A plan with fresh chapter card lists, so a trial never mutates the real one."""
    return replace(
        plan,
        chapters=[replace(chapter, cards=list(chapter.cards)) for chapter in plan.chapters],
    )


def _flat(plan: DeckPlan) -> list[tuple[int, int]]:
    return [(start, end) for chapter in plan.chapters for (start, end) in chapter.cards]


def _locate(plan: DeckPlan, span: tuple[int, int]) -> tuple[int, int]:
    """(chapter index, card index within chapter) for a sentence range."""
    for ci, chapter in enumerate(plan.chapters):
        for pi, card_span in enumerate(chapter.cards):
            if card_span == span:
                return ci, pi
    raise KeyError(f"range {span[0]}..{span[1]} is not in the plan")


def _neighbours(plan: DeckPlan, span: tuple[int, int]) -> tuple[int, int]:
    """(previous card's end, next card's start) around a range, for overlap bounds."""
    flat = _flat(plan)
    position = flat.index(span)
    previous_end = flat[position - 1][1] if position > 0 else 0
    next_start = flat[position + 1][0] if position + 1 < len(flat) else 10**9
    return previous_end, next_start


def _index_of(deck: Deck, span: tuple[int, int]) -> int | None:
    for card in deck.cards:
        if (card.start, card.end) == span:
            return card.index
    return None


def _signatures(deck: Deck, problems: Problems) -> set[tuple[str, Any]]:
    """(rule id, sentence range) per card finding and (rule id, None) per deck finding.

    Keyed by span rather than index so an insert or a drop cannot hide a regression
    behind renumbered cards.
    """
    keys: set[tuple[str, Any]] = set()
    for problem in problems.items:
        if problem.card_index is None:
            keys.add((problem.rule_id, None))
            continue
        card = deck.cards[problem.card_index - 1] if 1 <= problem.card_index <= deck.card_count else None
        keys.add((problem.rule_id, (card.start, card.end) if card else ("card", problem.card_index)))
    return keys


def _overlaps(span: Any, other: tuple[int, int]) -> bool:
    return isinstance(span, tuple) and not (span[1] < other[0] or span[0] > other[1])


def _buildable(article: Article, start: int, end: int, limits: dict[str, int]) -> bool:
    """Can this range be a card at all? Sentence count, word budget, real text."""
    if start < 1 or end < start or (end - start + 1) > limits["max_sentences"]:
        return False
    text = article.text_for(start, end)
    return bool(text and text.strip()) and word_count(text) <= limits["max_words"]


def _referent_names(evidence: Sequence[str]) -> list[str]:
    """Words the failing card needs somebody to have introduced, for ``insert_intro``.

    The judge quotes the words themselves ("the RBMK design", "Shevchenko"); the
    deterministic validator quotes noun phrases. Reducing them to capitalised tokens is
    where a name lives, and searching for the whole phrase would miss it (the source says
    "RBMK-type reactor", the judge says "the RBMK design").
    """
    names: list[str] = []
    stop = {
        "The", "This", "That", "These", "Those", "There", "Their", "They", "It", "Its",
        "He", "She", "Which", "What", "Then", "However", "Also", "Instead",
        "accident", "disaster", "reactor", "plant", "site", "city", "town", "area",
        "team", "crew", "report", "study", "government", "authorities", "scientists",
    }
    for item in evidence:
        cleaned = squash(item).strip("'\".,;:").lower()
        if not cleaned or cleaned in stop:
            continue
        names.append(cleaned)
        for word in cleaned.replace("-", " ").split():
            token = word.strip("'\"().,:;")
            if len(token) > 2 and token not in stop and token not in names:
                names.append(token)
    return names


def _mention_window(
    article: Article, start: int, floor: int, names: Sequence[str], limits: dict[str, int]
) -> tuple[int, int] | None:
    """The shortest run of sentences ending just before the card that names a referent.

    It has to end at `start - 1` so the new card stays adjacent to the one it introduces:
    a gap would break rule 4 for the card after it and re-create the problem being fixed.
    """
    if not names:
        return None
    earliest = max(floor + 1, start - limits["lookback"])
    by_id = {sentence.id: sentence for sentence in article.sentences}
    for candidate_start in range(start - 1, earliest - 1, -1):
        sentence = by_id.get(candidate_start)
        if sentence is None:
            continue
        lowered = sentence.text.lower()
        if not any(name in lowered for name in names):
            continue
        for head in range(candidate_start, earliest - 1, -1):
            if (candidate_start - head + 1) > limits["max_sentences"]:
                break
            if _buildable(article, head, candidate_start, limits):
                return head, candidate_start
        return candidate_start, candidate_start
    return None


# --- the loop ------------------------------------------------------------------------


class Repairer:
    """One pass of the stage 6 loop over one deck.

    `rejudge` is called at the top of each iteration after the first when given, so the
    loop can see whether a repair satisfied the reader test rather than only the regexes.
    Without it the loop trusts the deterministic signature, which is what an offline run
    and the unit tests use.
    """

    def __init__(
        self,
        deck: Deck,
        plan: DeckPlan,
        failures: Iterable[Failure],
        cfg: Config,
        *,
        events: EventLog | None = None,
        rejudge: Callable[[Deck], JudgeResult | None] | None = None,
    ) -> None:
        self.article = deck.article
        self.cfg = cfg
        self.deck = deck
        self.plan = plan
        self.failures = {failure.span: failure for failure in failures}
        self.events = events
        self.rejudge = rejudge
        # Stage 8 refuses a deck shorter than this, so the loop must not "repair" a card
        # by shrinking the deck under the minimum: a drop that leaves an unpublishable
        # deck is a failed repair, not a success.
        self.min_cards = int(cfg.get("publishing.min_final_cards", 8))
        # Every range a card has held during this run, keyed by the range it holds now.
        # `extend_back` and `shift_start` are inverses of each other, so without this the
        # loop undoes its own last repair and pays for another re-judge to discover it.
        self.held: dict[tuple[int, int], set[tuple[int, int]]] = {
            span: {span} for span in self.failures
        }
        #: repairs the judge asked for that no re-judge has confirmed. An unconfirmed
        #: deck goes to the review queue, not to publishing.
        self.unverified = 0
        #: why a re-read could not happen (an outage must not read as a pass)
        self.rejudge_error = ""
        #: the failures that caused the cut, kept because the cut removes them from the deck
        self.cause: list[Failure] = []
        self.limits = {
            "max_sentences": int(cfg.get("cards.max_sentences_per_card", 3)),
            "max_words": int(cfg.get("cards.max_words_per_card", 90)),
            "extend_back": int(cfg.get("repair.extend_back_sentences", 2)),
            "lookback": int(cfg.get("repair.insert_lookback_sentences", 6)),
        }
        self.attempts: list[RepairAttempt] = []
        self.dropped: list[DroppedCard] = []
        #: Cards the judge complained about that the validators do not agree are broken.
        #: They stay in the deck and never drive a truncation.
        self.kept: set[tuple[int, int]] = set()
        self.kept_witness: dict[tuple[int, int], Failure] = {}
        self.iterations = 0
        self.truncated_at: int | None = None
        self.cards_planned = deck.card_count
        repairable = [failure for failure in self.failures.values() if failure.repairable]
        self.first_pass_cards = deck.card_count - len(repairable)

    # -- plumbing ---------------------------------------------------------------

    def _rebuild(self, plan: DeckPlan, *, min_cards: int | None = None) -> Deck | None:
        try:
            deck = build_deck(self.article, plan)
        except (SpanError, PlanError):
            return None
        deck.problems = validate_deck(
            deck, self.cfg, min_cards=self.min_cards if min_cards is None else min_cards
        )
        return deck

    def _emit(self, event: str, **fields: Any) -> None:
        if self.events is not None:
            self.events.emit("repair", event, **fields)

    def _span_problems(self, deck: Deck, span: tuple[int, int]) -> list[Any]:
        index = _index_of(deck, span)
        if index is None:
            return []
        return [problem for problem in deck.problems.items if problem.card_index == index]

    def _current_failures(self) -> list[Failure]:
        """Deterministic findings now, plus judge verdicts for cards not yet re-judged.

        A card whose range changed has no fresh verdict: if the judge ran since, use what
        it said; otherwise keep the old verdict so the loop cannot call a widened card
        fixed just because no regex fires on it.
        """
        fresh = {failure.span: failure for failure in failures_from(self.deck, self.deck.problems)}
        merged = dict(fresh)
        for span, failure in self.failures.items():
            if span in merged or _index_of(self.deck, span) is None:
                continue  # re-derived just now, or the card is gone
            merged[span] = failure
        return [merged[span] for span in sorted(merged)]

    def _accept(
        self, trial: Deck, span: tuple[int, int], *, target: tuple[int, int] | None = None,
        window: tuple[int, int] | None = None,
    ) -> str:
        """Return "" when the trial is good enough to keep, else why it was refused.

        Two things may change: the card under repair (its own findings are the point) and,
        for `insert_intro`, the card that was just added. Anything else appearing on
        another card — a connective that lost its adjacency, a chapter count that went
        out of range, a deck that fell under the minimum size — is a regression and the
        trial is thrown away. That is what "re-validate the whole deck" is for.
        """
        if trial.card_count < self.min_cards:
            return f"deck would fall to {trial.card_count} card(s), below the minimum of {self.min_cards}"
        before = _signatures(self.deck, self.deck.problems)
        allowed = {key for key in before if not _overlaps(key[1], span)}
        for rule, key in _signatures(trial, trial.problems):
            if _overlaps(key, span) or (target is not None and _overlaps(key, target)):
                continue  # the card under repair is judged below, not here
            if window is not None and key == window and BY_ID[rule].severity != "error":
                continue  # an introducer may carry a flag; the judge will look at it
            if (rule, key) in allowed:
                continue
            return f"new problem {rule} at {key}"
        # Where the card under repair ended up: same range for an insert, a new one for a
        # resize. If it is gone, the strategy was `drop` and there is nothing left to check.
        moved = span if _index_of(trial, span) is not None else target
        if moved is None or _index_of(trial, moved) is None:
            return ""
        refusal = self._target_clear(trial, moved)
        if refusal:
            return refusal
        # Only a resize changes what the card says; `insert_intro` leaves it alone, and
        # the text it added is a different card (already found by searching for the name).
        return "" if moved == span else self._addresses(trial, span, moved)

    def _addresses(self, trial: Deck, span: tuple[int, int], new_span: tuple[int, int]) -> str:
        """Does the widened card actually answer the complaint, or just validate?

        Without this, "extend backwards" would happily swallow any neighbour and report a
        fix, because a judge-only complaint has no deterministic rule to re-check. For the
        reference codes the added sentences must mention what the card was missing.
        """
        failure = self.failures.get(span)
        if failure is None or not set(failure.codes) & REFERENCE_CODES:
            return ""
        names = _referent_names(failure.evidence)
        if not names:
            return ""
        index = _index_of(trial, new_span)
        original = _index_of(self.deck, span)
        if index is None or original is None:
            return ""
        before = self.deck.cards[original - 1].text.lower()
        gained = trial.cards[index - 1].text.lower().replace(before, "", 1)
        if any(name in gained for name in names):
            return ""
        return f"the added text does not mention {names[:3]}"

    def _target_clear(self, trial: Deck, span: tuple[int, int]) -> str:
        """Is the repaired card itself now acceptable?

        Errors on the card always block. Flags block only when the rule maps to one of
        the codes this card failed on, so a judge-only failure (nothing to compare
        against) is accepted once the card is error-free — and the re-judge afterwards is
        what decides whether the reader is actually satisfied.
        """
        failure = self.failures.get(span)
        wanted = {
            rule for rule, code in FAILURE_BY_RULE.items() if failure and code in failure.codes
        }
        for problem in self._span_problems(trial, span):
            if problem.severity == "error" and problem.rule_id not in UNREPAIRABLE_RULES:
                return f"card still has {problem.rule_id}"
            if problem.rule_id in wanted:
                return f"card still flagged {problem.rule_id}"
        return ""

    def _record(self, attempt: RepairAttempt) -> None:
        self.attempts.append(attempt)
        self._emit(
            "repair_attempted",
            card=attempt.card,
            strategy=attempt.strategy,
            succeeded=attempt.succeeded,
            iteration=attempt.iteration,
            sentence_range=list(attempt.before),
            repaired_range=list(attempt.after) if attempt.after else None,
            detail=attempt.detail,
        )

    # -- the four strategies, in order -------------------------------------------

    def _extend_back(self, span: tuple[int, int]) -> tuple[DeckPlan | None, str, tuple[int, int] | None]:
        ci, pi = _locate(self.plan, span)
        start, end = self.plan.chapters[ci].cards[pi]
        previous_end, _ = _neighbours(self.plan, span)
        for extra in range(1, self.limits["extend_back"] + 1):
            candidate = (start - extra, end)
            if candidate[0] <= previous_end:
                return None, f"S{start} is already adjacent to the previous card", None
            if not _buildable(self.article, candidate[0], candidate[1], self.limits):
                continue
            plan = _copy(self.plan)
            plan.chapters[ci].cards[pi] = candidate
            return plan, f"start moved S{start} -> S{candidate[0]}", candidate
        return None, "extending back exceeds the sentence or word budget", None

    def _shift_start(self, span: tuple[int, int]) -> tuple[DeckPlan | None, str, tuple[int, int] | None]:
        ci, pi = _locate(self.plan, span)
        start, end = self.plan.chapters[ci].cards[pi]
        if start >= end:
            return None, "single-sentence card has no opening sentence to skip", None
        _, next_start = _neighbours(self.plan, span)
        for candidate_start in range(start + 1, end + 1):
            if candidate_start >= next_start:
                break
            if not _buildable(self.article, candidate_start, end, self.limits):
                continue
            plan = _copy(self.plan)
            plan.chapters[ci].cards[pi] = (candidate_start, end)
            return plan, f"start moved S{start} -> S{candidate_start}", (candidate_start, end)
        return None, "no suffix of the card is buildable", None

    def _insert_intro(self, span: tuple[int, int]) -> tuple[DeckPlan | None, str, tuple[int, int] | None]:
        failure = self.failures[span]
        index = _index_of(self.deck, span)
        evidence = list(failure.evidence)
        if index is not None:
            evidence.extend(definite_references(self.deck.cards[index - 1].text))
        names = _referent_names(evidence)
        if not names:
            return None, "no referent named in the failure evidence", None
        ci, pi = _locate(self.plan, span)
        start, _ = self.plan.chapters[ci].cards[pi]
        previous_end, _ = _neighbours(self.plan, span)
        window = _mention_window(self.article, start, previous_end, names, self.limits)
        if window is None:
            return None, f"nothing before S{start} mentions {names[:3]}", None
        plan = _copy(self.plan)
        plan.chapters[ci].cards.insert(pi, window)
        return plan, f"inserted S{window[0]}-S{window[1]} as an introducer", window

    def _corroborated(self, span: tuple[int, int], failure: Failure) -> bool:
        """Does the deterministic machinery agree that this card is broken?

        Removal is the only irreversible strategy in the loop — it deletes coverage the
        article had. A regex cannot always tell whether a reader follows a sentence, so a
        judge complaint is allowed to move a card's boundaries (those are checked against
        the whole deck and can be refused), but not to cut a card unless stage 4 found a
        real error on it, or flagged the very thing the judge flagged.
        """
        if failure.caught_by != "judge":
            return True
        for problem in self._span_problems(self.deck, span):
            if problem.severity == "error" and problem.rule_id not in UNREPAIRABLE_RULES:
                return True
            if FAILURE_BY_RULE.get(problem.rule_id) in failure.codes:
                return True
        return False

    def _drop(self, span: tuple[int, int]) -> tuple[DeckPlan | None, str, tuple[int, int] | None]:
        ci, pi = _locate(self.plan, span)
        plan = _copy(self.plan)
        plan.chapters[ci].cards.pop(pi)
        if not plan.chapters[ci].cards:
            plan.chapters.pop(ci)
        return plan, "card removed", None

    # -- one card ------------------------------------------------------------------

    def _try(self, span: tuple[int, int], iteration: int) -> str:
        """Return "fixed" or "unresolved"."""
        failure = self.failures[span]
        card_index = _index_of(self.deck, span) or 0
        tried: list[str] = []
        for strategy in STRATEGIES:
            tried.append(strategy)
            plan, detail, after = getattr(self, f"_{strategy}")(span)
            if plan is None:
                self._record(RepairAttempt(card_index, strategy, iteration, False, span, None, detail))
                continue
            held = self.held.get(span, {span}) | {span}
            if after in held and strategy in ("extend_back", "shift_start"):
                # Exactly the range this card already sat at in this run: trying it again
                # would walk the deck back to where the last round started from.
                self._record(
                    RepairAttempt(
                        card_index, strategy, iteration, False, span, after,
                        f"range {after} was already tried for this card in this run",
                    )
                )
                continue
            trial = self._rebuild(plan)
            if trial is None:
                self._record(RepairAttempt(card_index, strategy, iteration, False, span, None, "unbuildable"))
                continue
            refusal = self._accept(
                trial,
                span,
                target=after if strategy in ("extend_back", "shift_start") else None,
                window=after if strategy == "insert_intro" else None,
            )
            if refusal:
                self._record(RepairAttempt(card_index, strategy, iteration, False, span, after, refusal))
                continue
            self._record(RepairAttempt(card_index, strategy, iteration, True, span, after, detail))
            text = self._text(span)
            self.plan = plan
            self.deck = trial
            self.failures.pop(span, None)
            if failure.caught_by == "judge" and strategy != "drop":
                self.unverified += 1
            if strategy in ("extend_back", "shift_start") and after is not None:
                self.held[after] = held | {after}
                self.held.pop(span, None)
            elif strategy == "insert_intro":
                self.held[span] = held
            if strategy == "drop":
                self.dropped.append(
                    DroppedCard(
                        card_index, span, text, failure.codes, tried, failure.caught_by, "dropped"
                    )
                )
                self._emit(
                    "card_dropped",
                    card=card_index,
                    codes=failure.codes,
                    strategies_tried=tried,
                    sentence_range=list(span),
                    caught_by=failure.caught_by,
                    iteration=iteration,
                )
            return "fixed"
        self._emit(
            "card_failed",
            card=card_index,
            codes=failure.codes,
            caught_by=failure.caught_by,
            iteration=iteration,
            detail="every strategy failed or regressed the deck; card left in place",
        )
        return "unresolved"

    def _text(self, span: tuple[int, int]) -> str:
        """The card's text, read before the plan change that removes it."""
        index = _index_of(self.deck, span)
        return self.deck.cards[index - 1].text if index else ""

    # -- the loop ------------------------------------------------------------------

    def run(self) -> RepairOutcome:
        fallback = self.cfg.get("cards.repair_max_iterations", 3)
        max_iterations = int(self.cfg.get("repair.max_iterations", fallback))
        while self.iterations < max_iterations:
            self.iterations += 1
            if self.rejudge is not None and self.iterations > 1:
                if self._rejudge() is not None:
                    self.rejudge_error = ""
            failing = [
                failure
                for failure in self._current_failures()
                if failure.repairable and failure.span not in self.kept
            ]
            if not failing:
                return self._gate("published", self._clean_reason())
            for failure in failing:
                self._emit(
                    "card_failed",
                    card=_index_of(self.deck, failure.span),
                    codes=failure.codes,
                    caught_by=failure.caught_by,
                    iteration=self.iterations,
                )
            for failure in failing:
                if failure.span in self.failures:
                    self._try(failure.span, self.iterations)
        return self._truncate_or_discard(max_iterations)

    def _clean_reason(self) -> str:
        if not self.attempts:
            return "all cards pass"
        reason = f"clean after {len(self.repairs)} repair(s)"
        if self.kept:
            reason += f", {len(self.kept)} complaint(s) left unproven"
        return reason

    def _truncate_or_discard(self, max_iterations: int) -> RepairOutcome:
        remaining = self._remaining_failures()
        if self.unverified and self.rejudge is not None:
            # The last round left repairs nobody has read. Spending one more round on what
            # that read turns up costs a call; cutting the deck short because a model
            # disagreed with a repair it has never seen costs the back half of the story.
            self._rejudge()
            self.iterations += 1
            for failure in self._remaining_failures():
                self._try(failure.span, self.iterations)
            remaining = self._remaining_failures()
        if not remaining:
            return self._gate("published", f"clean after {self.iterations} iteration(s)")
        # Held for the report: after the cut, the failing card is no longer in the deck,
        # so recomputing the cause here would say the deck was truncated for no reason.
        self.cause = remaining
        last_passing = self._last_passing_card(remaining)
        minimum = int(self.cfg.get("publishing.min_cards_after_truncation", 5))
        if last_passing >= self.deck.card_count:
            # Nothing in front of the cut failed — the surviving complaints are deck-wide
            # (too few cards), and a cut that removes no card cannot answer them.
            return self._finish(
                "discarded",
                f"still failing after {max_iterations} iteration(s) with no card whose "
                "removal the cut could act on",
            )
        if last_passing >= minimum:
            keep = {(card.start, card.end) for card in self.deck.cards if card.index <= last_passing}
            trial = _copy(self.plan)
            trial.chapters = []
            for chapter in self.plan.chapters:
                cards = [span for span in chapter.cards if span in keep]
                if cards:
                    trial.chapters.append(replace(chapter, cards=cards))
            truncated = self._rebuild(trial, min_cards=minimum)
            if truncated is not None and not truncated.problems.errors:
                gone = [card for card in self.deck.cards if card.index > last_passing]
                self.plan, self.deck = trial, truncated
                self.truncated_at = last_passing
                culprit = remaining[0]
                for card in gone:
                    # Only the card that forced the cut failed. The rest were never
                    # published, which is a different fact and must not be logged as a
                    # drop attributed to a complaint nobody made about them.
                    first = (card.start, card.end) == culprit.span
                    codes = culprit.codes if first else []
                    tried = list(STRATEGIES) if first else []
                    self.dropped.append(
                        DroppedCard(
                            card.index,
                            (card.start, card.end),
                            card.text,
                            codes,
                            tried,
                            culprit.caught_by if first else "repair",
                            "truncated",
                        )
                    )
                    self._emit(
                        "card_dropped",
                        card=card.index,
                        codes=codes,
                        strategies_tried=tried,
                        sentence_range=[card.start, card.end],
                        caught_by=culprit.caught_by if first else "repair",
                        reason="truncated",
                        iteration=self.iterations,
                    )
                return self._gate(
                    "truncated",
                    f"still failing after {max_iterations} iteration(s); kept the first {last_passing} cards",
                )
        return self._finish(
            "discarded",
            f"still failing after {max_iterations} iteration(s) and only {last_passing} "
            f"card(s) pass in one run (minimum {minimum})",
        )

    def _last_passing_card(self, remaining: Sequence[Failure]) -> int:
        """Highest index such that *every* card up to it is clean.

        Truncating at a run rather than at the last clean card keeps the deck a
        continuous story: cutting card 4 but keeping card 9 would leave the deck with the
        same hole that made card 4 fail.
        """
        bad = {failure.span for failure in remaining}
        index = 0
        for card in self.deck.cards:
            if (card.start, card.end) in bad:
                break
            index = card.index
        return index

    @property
    def repairs(self) -> list[RepairAttempt]:
        return [attempt for attempt in self.attempts if attempt.succeeded]

    def _finish(self, status: str, reason: str) -> RepairOutcome:
        self.deck.repairs = [attempt.to_dict() for attempt in self.repairs]
        return RepairOutcome(
            deck=self.deck,
            plan=self.plan,
            status=status,
            reason=reason,
            iterations=self.iterations,
            attempts=self.attempts,
            dropped=self.dropped,
            cards_planned=self.cards_planned,
            first_pass_cards=self.first_pass_cards,
            remaining=[] if status == "published" else (self.cause or self._remaining_failures()),
            kept=[self.kept_witness[span] for span in sorted(self.kept)] if self.kept else [],
            truncated_at=self.truncated_at,
            unverified_repairs=self.unverified,
        )

    def _gate(self, status: str, reason: str) -> RepairOutcome:
        """Final say on a would-be deck: too short to publish is discarded.

        The loop can legitimately end clean after dropping cards; if what remains is
        under the publishing minimum, reporting `published` would hand stage 8 a deck it
        is going to reject anyway, with an event log that claims success.
        """
        if status == "published" and self.unverified:
            why = f" ({self.rejudge_error})" if self.rejudge_error else ""
            return self._finish(
                "review_queue",
                f"{self.unverified} repair(s) answering the judge were never re-judged; "
                f"deck is structurally clean but unread{why}",
            )
        trunc_floor = int(self.cfg.get("publishing.min_cards_after_truncation", 5))
        if status == "truncated" and self.cards_planned < self.min_cards:
            # A deck that was already under the publishing minimum before the loop ran cannot
            # be rescued by cutting it shorter; the truncation floor is only for decks the
            # loop itself had to trim.
            floor = self.min_cards
        else:
            floor = trunc_floor if status == "truncated" else self.min_cards
        if status in ("published", "truncated") and self.deck.card_count < floor:
            return self._finish(
                "discarded",
                f"{status} at {self.deck.card_count} card(s), below the publishing minimum "
                f"of {floor}",
            )
        return self._finish(status, reason)

    def _rejudge(self) -> JudgeResult | None:
        """Ask stage 5 again, treating an outage as "no news" rather than a crash.

        By now the deck may hold repairs nothing has confirmed; throwing the run away on a
        transport error would lose work that is already valid, while reporting it verified
        would be a lie. So the failure to re-read is recorded and the deck lands in the
        review queue, which is the outcome that says "a person should look at this".
        """
        try:
            verdicts = self.rejudge(self.deck) if self.rejudge is not None else None
        except Exception as exc:  # noqa: BLE001 - any transport or schema failure means unverified
            self.rejudge_error = f"{type(exc).__name__}: {exc}"[:200]
            return None
        if verdicts is not None:
            self.unverified = 0
            self.failures = {
                failure.span: failure
                for failure in failures_from(
                    self.deck, validate_deck(self.deck, self.cfg, min_cards=self.min_cards), verdicts
                )
            }
        return verdicts

    def _remaining_failures(self) -> list[Failure]:
        return [
            failure
            for failure in self._current_failures()
            if failure.repairable and failure.span not in self.kept
        ]


def repair_deck(
    deck: Deck,
    plan: DeckPlan,
    cfg: Config,
    *,
    verdicts: JudgeResult | None = None,
    events: EventLog | None = None,
    rejudge: Callable[[Deck], JudgeResult | None] | None = None,
) -> RepairOutcome:
    """Run the stage 6 loop over a validated deck. Never writes anything itself."""
    min_cards = int(cfg.get("publishing.min_final_cards", 8))
    deck.problems = validate_deck(deck, cfg, min_cards=min_cards)
    failures = failures_from(deck, deck.problems, verdicts)
    return Repairer(deck, plan, failures, cfg, events=events, rejudge=rejudge).run()
