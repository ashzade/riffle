"""Stage 9.3 metrics, read out of the event log.

Diagnostic only, like the rest of section 9: nothing here changes a published card, and
nothing here decides what gets published. It answers one question — what does Rule 1 cost
us — so that question can be answered from data instead of from feel.

The log is append-only and predates some of the vocabulary, so the reader accepts the
aliases it actually contains (`card` and `card_index`, `codes` and `reason_codes`) rather
than pretending history is tidier than it is. A row's meaning is decided by which of the
spec's fields it fills, never by trusting one spelling.
"""

from __future__ import annotations

import json
import statistics
from collections import Counter, defaultdict
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .tracking import FAILURE_CODES, REPAIR_STRATEGIES

OUTCOMES = ("published", "truncated", "discarded", "review_queue")

#: How a deck's repairs are weighted when comparing quality scores. A deck where a quarter
#: of the cards needed a second look is not the same measurement as one that passed as
#: planned, and lumping them together would hide exactly the effect worth seeing.
HEAVY_REPAIR_SHARE = 0.25


def _pick(row: dict[str, Any], *names: str, default: Any = None) -> Any:
    """First field present under any of `names`.

    The event log has drifted spelling across phases; a metric must not silently read a
    missing field as zero, which is why presence is checked with `in` rather than `or`.
    """
    for name in names:
        if name in row and row[name] is not None:
            return row[name]
    return default


def _codes(row: dict[str, Any]) -> list[str]:
    value = _pick(row, "reason_codes", "codes", "failure_codes", default=[])
    if isinstance(value, str):
        value = [part.strip() for part in value.split(",")]
    return [code for code in value if code]


@dataclass
class DeckRun:
    """One `run_id`'s worth of events, reduced to what section 9.3 counts.

    Fields are filled by whichever rows the run actually wrote. A run that stopped at
    stage 3 has no judge rows, and its rates are computed from what is there — the
    missing measurements stay `None` instead of becoming zeroes that flatter the run.
    """

    run_id: str
    slug: str | None = None
    revision_id: str | None = None
    article_type: str | None = None
    first_timestamp: float = 0.0
    outcome: str | None = None
    outcome_reason: str | None = None
    cards_planned: int = 0
    first_pass_cards: int | None = None
    cards_final: int | None = None
    coverage_loss: float | None = None
    quality_overall: float | None = None
    quality_source: str | None = None
    cost_usd: float = 0.0
    stages: set[str] = field(default_factory=set)
    failed_before_repair: set[int] = field(default_factory=set)
    dropped_cards: dict[int, list[str]] = field(default_factory=dict)
    dropped_records: list[dict[str, Any]] = field(default_factory=list)
    repair_attempts: Counter = field(default_factory=Counter)
    repair_successes: Counter = field(default_factory=Counter)
    repaired_cards: set[int] = field(default_factory=set)
    first_failure_codes: Counter = field(default_factory=Counter)
    fixable: dict[int, bool] = field(default_factory=dict)
    #: card -> the whole §9.2 verdict, for §9.5's human sample; `fixable` is the ratio's input.
    fixable_verdicts: dict[int, dict[str, Any]] = field(default_factory=dict)
    failures_by_stage: Counter = field(default_factory=Counter)
    judge_findings: int = 0
    range_violations: int = 0
    stopped_before_deck: bool = False

    @property
    def _drop_entries(self) -> list[dict[str, Any]]:
        if self.dropped_records:
            return self.dropped_records
        return [
            {"card_index": index, "codes": codes, "sentence_range": None}
            for index, codes in sorted(self.dropped_cards.items())
        ]

    @property
    def is_deck_attempt(self) -> bool:
        """A deck was actually planned. Runs that died on a stage error are not evidence
        about Rule 1: a 503 from Gemini says nothing about whether cards may be verbatim.
        """
        return self.cards_planned > 0

    @property
    def drop_rate(self) -> float | None:
        if not self.cards_planned:
            return None
        return len(self._drop_entries) / self.cards_planned

    @property
    def first_pass_rate(self) -> float | None:
        """Cards that were clean on the first look, over cards planned (spec 9.3)."""
        if not self.cards_planned:
            return None
        if self.first_pass_cards is not None:
            return self.first_pass_cards / self.cards_planned
        # Older runs did not record the count, so derive it from the first-pass failures:
        # a card that failed before any repair was attempted is, by definition, not a
        # first-pass card.
        return (self.cards_planned - len(self.failed_before_repair)) / self.cards_planned

    @property
    def repair_share(self) -> float | None:
        if not self.cards_planned:
            return None
        return len(self.repaired_cards) / self.cards_planned

    @property
    def heavily_repaired(self) -> bool:
        share = self.repair_share
        return bool(share is not None and share >= HEAVY_REPAIR_SHARE)

    @property
    def top_failure_code(self) -> str | None:
        """The code most often behind this deck's drops (spec 9.5's one-line summary)."""
        counter: Counter = Counter()
        for entry in self._drop_entries:
            counter.update(entry["codes"])
        if not counter:
            counter.update(self.first_failure_codes)
        return counter.most_common(1)[0][0] if counter else None

    @property
    def fixable_share(self) -> float | None:
        """Of the cards this run dropped, how many a substitution would have saved (9.2)."""
        if not self.fixable:
            return None
        return sum(1 for value in self.fixable.values() if value) / len(self.fixable)

    def one_line(self) -> str:
        """Spec 9.5: `slug | planned N | first-pass M | final K | outcome | top failure code`."""
        return " | ".join(
            [
                self.slug or self.run_id,
                f"planned {self.cards_planned}",
                f"first-pass {self.first_pass_cards if self.first_pass_cards is not None else '?'}",
                f"final {self.cards_final if self.cards_final is not None else '?'}",
                self.outcome or "unfinished",
                self.top_failure_code or "none",
            ]
        )


def runs_from_events(rows: Iterable[dict[str, Any]]) -> dict[str, DeckRun]:
    """Group event rows by `run_id` and reduce each group.

    The last write wins for fields a run records more than once (stage 8 restates
    `cards_final` after stage 6 already reported it), which is what the log's append-only
    contract asks for: the newest row is the newest fact, not a contradiction.
    """
    runs: dict[str, DeckRun] = {}
    for row in rows:
        run_id = _pick(row, "run_id")
        if not run_id:
            continue
        run = runs.setdefault(run_id, DeckRun(run_id=run_id))
        stage = _pick(row, "stage", default="")
        event = _pick(row, "event", default="")
        run.stages.add(stage)
        run.first_timestamp = min(run.first_timestamp or float("inf"), float(row.get("timestamp", 0.0)))
        for attribute, names in (
            ("slug", ("slug",)),
            ("revision_id", ("revision_id",)),
            ("article_type", ("article_type",)),
        ):
            value = _pick(row, *names)
            if value:
                setattr(run, attribute, value)
        run.cost_usd += float(_pick(row, "cost_usd", default=0.0) or 0.0)

        if event == "card_planned":
            run.cards_planned += 1
        elif event == "card_failed":
            index = _pick(row, "card_index", "card")
            codes = _codes(row)
            if index is not None:
                if int(_pick(row, "iteration", default=0) or 0) == 0:
                    run.failed_before_repair.add(int(index))
            run.first_failure_codes.update(codes)
            run.failures_by_stage[stage or "unknown"] += 1
            if "RANGE_VIOLATION" in codes:
                run.range_violations += 1
            if stage == "judge":
                run.judge_findings += 1
        elif event == "repair_attempted":
            strategy = _pick(row, "strategy", default="unknown")
            run.repair_attempts[strategy] += 1
            if _pick(row, "succeeded", default=False):
                run.repair_successes[strategy] += 1
                index = _pick(row, "card_index", "card")
                if index is not None:
                    run.repaired_cards.add(int(index))
        elif event == "card_dropped":
            index = _pick(row, "card_index", "card")
            codes = _codes(row)
            if index is not None:
                run.dropped_cards[int(index)] = codes
            run.dropped_records.append(
                {
                    "card_index": int(index) if index is not None else None,
                    "codes": codes,
                    "sentence_range": _pick(row, "sentence_range"),
                }
            )
        elif event == "rewrite_fixable":
            index = _pick(row, "card_index", "card")
            verdict = _pick(row, "fixable_by_substitution", default=None)
            if index is not None and isinstance(verdict, bool):
                run.fixable[int(index)] = verdict
                run.fixable_verdicts[int(index)] = {
                    "fixable": verdict,
                    "substitution": _pick(row, "detail", default="") or "",
                    "unfixable_reason": _pick(row, "unfixable_reason", default="") or "",
                    "kind": _pick(row, "kind", default="") or "",
                }
        elif event == "deck_outcome":
            outcome = _pick(row, "outcome")
            if outcome in OUTCOMES:
                run.outcome = outcome
                run.outcome_reason = _pick(row, "reason")
                reason = (run.outcome_reason or "").lower()
                if "failed:" in reason:
                    # The stage raised (planning failed, building failed, fetch failed) and
                    # recorded the run as discarded. Kept countable, but not as a drop.
                    run.stopped_before_deck = True
            for attribute, names in (
                ("cards_planned", ("cards_planned",)),
                ("first_pass_cards", ("first_pass_cards",)),
                ("cards_final", ("cards_final",)),
                ("coverage_loss", ("coverage_loss",)),
                ("quality_overall", ("overall", "quality_overall")),
                ("quality_source", ("quality_source",)),
            ):
                value = _pick(row, *names)
                if value is not None:
                    setattr(run, attribute, value)
            # `cards` means "cards in the deck as it stood at this stage", so which field it
            # fills depends on who wrote it. A plan-stage row cannot report a final count.
            cards = _pick(row, "cards")
            if cards is not None:
                if stage == "output":
                    run.cards_final = int(cards)
                elif stage in ("repair", "quality") and run.cards_final is None:
                    run.cards_final = int(cards)
                elif run.cards_planned == 0:
                    run.cards_planned = int(cards)

    return runs


# -- 9.3 ------------------------------------------------------------------


def _ratio(numerator: float, denominator: float) -> float | None:
    return numerator / denominator if denominator else None


def _median(values: list[float]) -> float | None:
    return statistics.median(values) if values else None


def _p90(values: list[float]) -> float | None:
    """Nearest-rank percentile, not an interpolation: with 20 decks in a week, inventing a
    value between two measurements would report a precision the sample does not have.
    """
    if not values:
        return None
    ordered = sorted(values)
    rank = max(1, -(-0.9 * len(ordered) // 1))  # ceil(0.9 n), the nearest-rank definition
    return ordered[min(len(ordered), int(rank)) - 1]


def summarise(runs: Iterable[DeckRun]) -> dict[str, Any]:
    """The section 9.3 table for a set of runs."""
    all_runs = list(runs)
    runs = [run for run in all_runs if run.is_deck_attempt]
    incomplete = [run for run in all_runs if not run.is_deck_attempt]
    planned = sum(run.cards_planned for run in runs)
    dropped = sum(len(run._drop_entries) for run in runs)
    attempts_by_strategy = run_repair_rates(runs)
    successes = Counter()
    for run in runs:
        successes.update(run.repair_successes)
    attempted = sum(attempts_by_strategy.values())
    succeeded = sum(successes.values())
    outcomes = Counter(run.outcome for run in runs if run.outcome)

    first_pass = [run.first_pass_rate for run in runs if run.first_pass_rate is not None]
    drop_rates = [run.drop_rate for run in runs if run.drop_rate is not None]

    def coverage_of(run: DeckRun) -> float | None:
        if not run.cards_planned or run.cards_final is None:
            return None
        if run.coverage_loss is not None:
            return float(run.coverage_loss)
        return 1.0 - run.cards_final / run.cards_planned

    coverage = [value for value in (coverage_of(run) for run in runs) if value is not None]
    finals = [
        float(run.cards_final)
        for run in runs
        if run.cards_final is not None and run.outcome in ("published", "truncated")
    ]

    code_counts: Counter = Counter()
    for run in runs:
        for entry in run._drop_entries:
            code_counts.update(entry["codes"])
    counted = "dropped cards"
    if not code_counts:
        # Nothing was dropped in this window, so the only failure evidence left is what the
        # validators caught on cards that survived. Labelled by `failure_code_basis` rather
        # than silently reported as a drop mix.
        for run in runs:
            code_counts.update(run.first_failure_codes)
        counted = "cards that failed at any stage"
    total_codes = sum(code_counts.values())
    code_mix = {code: _ratio(count, total_codes) for code, count in code_counts.items()}

    fixable_values = [value for run in runs for value in run.fixable.values()]
    scored = [run for run in runs if run.quality_overall is not None and run.quality_source == "model"]
    clean_decks = [run.quality_overall for run in scored if not run.heavily_repaired]
    heavy_decks = [run.quality_overall for run in scored if run.heavily_repaired]

    return {
        "decks": len(runs),
        "decks_with_outcome": sum(outcomes.values()),
        # Denominators for 9.4's deck-level rates: "attempted" means a deck was planned.
        "decks_attempted": len(runs),
        "runs_stopped_before_a_deck": len(incomplete),
        "run_failure_rate": _ratio(len(incomplete), len(all_runs)),
        "cards_planned": planned,
        # Per-deck rates averaged, not pooled: a 30-card deck and a 4-card deck get one
        # vote each, which is the unit the thresholds were written against.
        "first_pass_card_rate": _mean(first_pass),
        "card_drop_rate": _ratio(dropped, planned),
        "drop_rate_median": _median(drop_rates),
        "repair_success_rate": _ratio(succeeded, attempted),
        "repair_success_rate_by_strategy": {
            strategy: _ratio(successes.get(strategy, 0), attempts)
            for strategy, attempts in sorted(attempts_by_strategy.items())
        },
        "deck_outcomes": dict(sorted(outcomes.items())),
        "deck_discard_rate": _ratio(outcomes.get("discarded", 0), len(runs)),
        "deck_truncation_rate": _ratio(outcomes.get("truncated", 0), len(runs)),
        "review_queue_rate": _ratio(outcomes.get("review_queue", 0), len(runs)),
        "deck_outcome_reasons": dict(
            sorted(
                Counter(
                    run.outcome_reason
                    for run in runs
                    if run.outcome in ("discarded", "truncated") and run.outcome_reason
                ).items(),
                key=lambda item: -item[1],
            )[:5]
        ),
        "coverage_loss": {"median": _median(coverage), "p90": _p90(coverage)},
        "median_final_cards": _median(finals),
        "failure_code_mix": dict(sorted(code_mix.items(), key=lambda item: -item[1])),
        "failure_code_counts": dict(sorted(code_counts.items(), key=lambda item: -item[1])),
        "failure_code_basis": counted,
        "rewrite_fixable_share": _ratio(sum(1 for value in fixable_values if value), len(fixable_values)),
        "rewrite_fixable_samples": len(fixable_values),
        "quality_score_delta": {
            "lightly_repaired_mean": _mean(clean_decks),
            "heavily_repaired_mean": _mean(heavy_decks),
            "delta": _delta(clean_decks, heavy_decks),
            "scored_decks": len(scored),
            "note": "model-scored decks only; offline proxies are excluded by quality_source",
        },
        "cost_usd": round(sum(run.cost_usd for run in runs), 6),
        # Spec 9.1: RANGE_VIOLATION "should be near zero; treat any occurrence as a bug".
        "range_violations": sum(run.range_violations for run in runs),
        "unknown_failure_codes": sorted(set(code_counts) - set(FAILURE_CODES)),
        "unknown_strategies": sorted(set(attempts_by_strategy) - set(REPAIR_STRATEGIES)),
    }


def run_repair_rates(runs: Iterable[DeckRun]) -> dict[str, int]:
    attempts: Counter = Counter()
    for run in runs:
        attempts.update(run.repair_attempts)
    return dict(attempts)


def _mean(values: list[float]) -> float | None:
    return sum(values) / len(values) if values else None


def _delta(high: list[float], low: list[float]) -> float | None:
    clean, repaired = _mean(high), _mean(low)
    return None if clean is None or repaired is None else round(clean - repaired, 3)


def group_by(runs: Iterable[DeckRun], key: str) -> dict[str, dict[str, Any]]:
    """Section 9.3's "per `article_type`" cut. `key` is a DeckRun attribute name."""
    buckets: dict[str, list[DeckRun]] = defaultdict(list)
    for run in runs:
        value = getattr(run, key, None) if key != "outcome" else run.outcome
        buckets[str(value if value not in (None, "") else "unknown")].append(run)
    return {name: summarise(group) for name, group in sorted(buckets.items())}


# -- 9.4 ------------------------------------------------------------------

#: Defaults from the spec's table. Four shapes a signal can take, named after which side is
#: the problem: `max`/`min` is the breach, `fine_below`/`fine_above` is the comfortable band,
#: and between the two the signal is neither, which the report leaves unlisted rather than
#: inventing a verdict for.
DEFAULT_THRESHOLDS = {
    "deck_discard_rate": {"max": 0.20, "fine_below": 0.10},
    "card_drop_rate": {"max": 0.30, "fine_below": 0.15},
    "median_final_cards": {"min": 10.0, "fine_above": 12.0},
    "rewrite_fixable_share": {"max": 0.60, "fine_below": 0.40},
    "pronoun_definite_drop_share": {"max": 0.60},
}

#: `thresholds.<signal>_bad_min` is a ceiling; `_ok_max` is the comfortable band below it.
#: The config's flat names predate the report and are kept: a tuned deployment's file still
#: reads, and one suffix table is easier to check against the spec than two vocabularies.
_SUFFIXES = {"bad_min": "max", "bad_max": "min", "ok_max": "fine_below", "ok_min": "fine_above"}

#: The four codes section 9.4 names as the "verbatim is the bottleneck" signal.
PRONOUN_CODES = ("OPENING_PRONOUN", "INNER_PRONOUN", "OPENING_CONNECTIVE", "UNINTRODUCED_DEFINITE")


def thresholds_for(cfg) -> dict[str, dict[str, Any]]:
    """Section 9.4's bands, with `thresholds:` from the config layered over the defaults."""
    flat = cfg.get("thresholds", {}) or {}
    rules_by_signal: dict[str, dict[str, Any]] = {}
    for signal, defaults in DEFAULT_THRESHOLDS.items():
        rule = dict(defaults)
        for suffix, field_name in _SUFFIXES.items():
            key = f"{signal}_{suffix}"
            if key in flat:
                rule[field_name] = float(flat[key])
        rules_by_signal[signal] = rule
    return rules_by_signal


def findings(
    metrics: dict[str, Any], thresholds: dict[str, dict[str, Any]] | None = None
) -> list[dict[str, Any]]:
    """Every threshold the metrics breach, and every one they sit in the "fine" band of.

    The verdict is a list, not a bool: section 9.4's whole point is that the signals disagree
    often enough that reading them is the job.
    """
    out: list[dict[str, Any]] = []

    def check(name: str, value, rule: dict[str, Any]) -> None:
        if value is None:
            out.append({"signal": name, "value": None, "state": "no data", "detail": "nothing measured yet"})
            return
        ceiling, floor = rule.get("max"), rule.get("min")
        breach, comfort = None, None
        if ceiling is not None and value > ceiling:
            breach = f"above {ceiling}"
        elif floor is not None and value < floor:
            breach = f"below {floor}"
        elif "fine_below" in rule and value < rule["fine_below"]:
            comfort = f"below {rule['fine_below']}"
        elif "fine_above" in rule and value >= rule["fine_above"]:
            comfort = f"at or above {rule['fine_above']}"
        if breach:
            out.append(
                {
                    "signal": name,
                    "value": value,
                    "state": "verbatim probably too restrictive",
                    "detail": breach,
                }
            )
        elif comfort:
            out.append({"signal": name, "value": value, "state": "fine", "detail": comfort})

    check("deck_discard_rate", metrics.get("deck_discard_rate"), thresholds["deck_discard_rate"])
    check("card_drop_rate", metrics.get("card_drop_rate"), thresholds["card_drop_rate"])
    check("median_final_cards", metrics.get("median_final_cards"), thresholds["median_final_cards"])
    check(
        "rewrite_fixable_share",
        metrics.get("rewrite_fixable_share") if metrics.get("rewrite_fixable_samples") else None,
        thresholds["rewrite_fixable_share"],
    )
    check(
        "pronoun_definite_drop_share",
        pronoun_code_share(metrics),
        thresholds["pronoun_definite_drop_share"],
    )
    return out


def pronoun_code_share(metrics: dict[str, Any]) -> float | None:
    """Share of failures carrying a code in the pronoun/definite/connective family (9.4's last row).

    Read from the counts, never from the published shares: adding the rounded floats would
    make the figure depend on how many codes happened to be in the mix.
    """
    counts = metrics.get("failure_code_counts") or {}
    total = sum(counts.values())
    if not total:
        return None
    return sum(count for code, count in counts.items() if code in PRONOUN_CODES) / total


def interpretation(metrics: dict[str, Any], threshold_findings: list[dict[str, Any]]) -> list[str]:
    """Section 9.4's interpretation guide, applied to one set of numbers."""
    notes: list[str] = []
    drop = metrics.get("card_drop_rate")
    fixable = metrics.get("rewrite_fixable_share") if metrics.get("rewrite_fixable_samples") else None
    if drop is None:
        notes.append("No drop data yet: no run in this window reached the repair loop.")
        return notes
    breach = any(item["state"].startswith("verbatim probably") for item in threshold_findings)
    if drop >= 0.30 and fixable is None:
        notes.append(
            "Drop rate is high and the rewrite-fixable diagnostic has not been sampled, so "
            "the cause is unknown; run repair with --diagnose before touching Rule 1."
        )
    elif drop >= 0.30 and fixable is not None and fixable >= 0.60:
        notes.append("High drop rate with a high fixable share: verbatim is the bottleneck.")
    elif drop >= 0.30 and fixable is not None:
        notes.append(
            "High drop rate with a low fixable share: the articles or the planner prompt "
            "are the problem, not Rule 1."
        )
    elif breach:
        notes.append("One signal is out of band while the drop rate is not; read it against the article mix.")
    else:
        notes.append("Within the bands section 9.4 calls fine.")
    types = metrics.get("by_article_type") or {}
    worst = sorted(
        (
            (name, row["card_drop_rate"])
            for name, row in types.items()
            if row.get("card_drop_rate") is not None
        ),
        key=lambda item: -item[1],
    )
    if len(worst) > 1 and worst[0][1] >= 2 * max(worst[1][1], 0.01):
        notes.append(
            f"Drops concentrate in `{worst[0][0]}` ({worst[0][1]:.0%}); "
            "restrict curation there or accept the yield."
        )
    delta = (metrics.get("quality_score_delta") or {}).get("delta")
    if delta is not None and delta <= 0 and drop < 0.15:
        notes.append("Cards pass but the repaired decks score lower: look at how much `extend_back` adds.")
    return notes


def report(rows: Iterable[dict[str, Any]], cfg, *, since: float | None = None) -> dict[str, Any]:
    """Everything `riffle report` prints, in one dictionary."""
    runs = [run for run in runs_from_events(rows).values() if since is None or run.first_timestamp >= since]
    metrics = summarise(runs)
    if not any(run.is_deck_attempt for run in runs):
        return {
            "runs": len(runs),
            "window": {"since": since, "until": 0.0},
            "thresholds": thresholds_for(cfg),
            "metrics": metrics,
            "findings": [
                {
                    "signal": "any",
                    "value": None,
                    "state": "no data",
                    "detail": "no deck was planned in this window",
                }
            ],
            "interpretation": ["Nothing to read yet: this window has no deck that reached the validators."],
            "runs_detail": [],
        }
    metrics["dropped_cards"] = sum(len(run._drop_entries) for run in runs)
    metrics["by_article_type"] = group_by(runs, "article_type")
    metrics["by_outcome"] = group_by(runs, "outcome")
    rules = thresholds_for(cfg)
    verdict = findings(metrics, rules)
    return {
        "runs": len(runs),
        "window": {"since": since, "until": max((run.first_timestamp for run in runs), default=0.0)},
        "thresholds": rules,
        "metrics": metrics,
        "findings": verdict,
        "interpretation": interpretation(metrics, verdict),
        "runs_detail": [
            {
                "run_id": run.run_id,
                "slug": run.slug,
                "article_type": run.article_type,
                "outcome": run.outcome,
                "cards_planned": run.cards_planned,
                "first_pass_cards": run.first_pass_cards,
                "cards_final": run.cards_final,
                "dropped": len(run._drop_entries),
                "top_failure_code": run.top_failure_code,
                "cost_usd": round(run.cost_usd, 6),
                "one_line": run.one_line(),
            }
            for run in sorted(runs, key=lambda item: item.first_timestamp)
        ],
    }


def dropped_card_sample(runs: Iterable[DeckRun], limit: int = 20) -> list[dict[str, Any]]:
    """Spec 9.5's sample from the log alone: which cards went missing, and what we concluded.

    The log records measurements, not content, so there is no card text here. Use
    :func:`dropped_card_report` to read the artifacts alongside it, which is what §9.5 actually
    asks for and what `riffle report --sample` writes.
    """
    sample: list[dict[str, Any]] = []
    for run in sorted(runs, key=lambda item: -item.first_timestamp):
        for entry in run._drop_entries:
            index = entry["card_index"]
            item: dict[str, Any] = {
                "run_id": run.run_id,
                "slug": run.slug,
                "article_type": run.article_type,
                "card_index": index,
                "codes": entry["codes"],
                "deck": f"decks/{run.slug}/deck.json" if run.slug else None,
                "diagnostic": run.fixable_verdicts.get(index) if index is not None else None,
            }
            if entry.get("sentence_range") is not None:
                item["sentence_range"] = entry["sentence_range"]
            sample.append(item)
            if len(sample) >= limit:
                return sample
    return sample


def _deck_slug(folder: Path) -> str:
    """The slug a folder's deck belongs to, from whichever artifact states it."""
    for name in ("deck.repaired.json", "deck.json", "repair.json"):
        raw = _read_json(folder / name)
        if isinstance(raw, dict) and raw.get("slug"):
            return str(raw["slug"])
    return ""


def _deck_folder(root: Path | None, slug: str | None) -> tuple[Path | None, dict[str, Any]]:
    """Where a slug's artifacts are, and its `repair.json` body, or (None, {}).

    Two layouts are real: `riffle build` writes `decks/<slug>/`, and a single-deck run pointed at
    its own directory writes `repair.json` right there. The flat form is only accepted when the
    deck inside it *is* this slug — otherwise a drop from one article would be printed with
    another article's text, which is worse than an honest gap.
    """
    if root is None:
        return None, {}
    if slug:
        folder = root / slug
        if folder.is_dir():
            return folder, _as_dict(_read_json(folder / "repair.json"))
    if root.is_dir() and (not slug or _deck_slug(root) in ("", slug)):
        for name in ("deck.repaired.json", "deck.json", "repair.json"):
            if (root / name).exists():
                return root, _as_dict(_read_json(root / "repair.json"))
    return None, {}


def _as_dict(raw: Any) -> dict[str, Any]:
    return raw if isinstance(raw, dict) else {}


def _read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _card_text(card: Mapping[str, Any]) -> str:
    """A card's words, in either shape it is written in.

    `deck.json` keeps `text` on the card; the stage 8 document keeps the whole article span
    under `span`, which is where its text is. Reading the wrong key silently empties the prior
    cards, and an empty context is the one thing §9.5's sample cannot afford.
    """
    span = card.get("span")
    return str(card.get("text") or (span.get("text") if isinstance(span, dict) else "") or "")


def _cards_of(raw: Any) -> list[dict[str, Any]]:
    if not isinstance(raw, dict):
        return []
    return [
        card
        for chapter in raw.get("chapters", [])
        if isinstance(chapter, dict)
        for card in chapter.get("cards", [])
    ]


def dropped_card_report(
    runs: Iterable[DeckRun],
    *,
    limit: int = 20,
    decks_dir: Path | str | None = None,
) -> list[dict[str, Any]]:
    """Spec 9.5: card text, prior-card context, failure codes and the diagnostic verdict.

    Joined from the deck artifacts because the event log deliberately holds none of that prose;
    `read_from` is relative to the `decks_dir` that was passed in. A flat single-deck directory is
    found as well as a `decks/<slug>/` tree (see :func:`_deck_folder`).
    A drop whose `repair.json` has been cleaned up still appears, with `text: null` and a note:
    §9.5's point is to let someone read the drops of a period, and a missing file should shrink
    what they can read, not silently drop the row from the sample.
    """
    root = Path(decks_dir) if decks_dir is not None else None
    report: list[dict[str, Any]] = []
    for entry in dropped_card_sample(runs, limit=limit):
        slug = entry.get("slug")
        folder, artifacts = _deck_folder(root, slug)
        position = entry["card_index"]
        entry_range = entry.get("sentence_range")
        verdict = entry.get("diagnostic") or {}

        dropped_raw = artifacts.get("dropped", []) if artifacts else []
        dropped_rows = [row for row in dropped_raw if isinstance(row, dict)]
        drop = next(
            (
                row
                for row in dropped_rows
                if entry_range is not None and row.get("sentence_range") == entry_range
            ),
            None,
        )
        if drop is None:
            drop = next((row for row in dropped_rows if row.get("card") == position), {})

        prior: list[str] = []
        source = None
        for name in ("deck.repaired.json", "deck.json"):
            cards = _cards_of(_read_json(folder / name)) if folder is not None else []
            if not cards:
                continue
            prior = [
                text
                for card in cards
                if int(card.get("index", 0) or 0) < position and (text := _card_text(card))
            ]
            here = folder.name if (root is None or folder == root) else str(folder.relative_to(root))
            source = f"{here}/{name}"
            break

        entry.update(
            {
                "text": drop.get("text"),
                "sentence_range": drop.get("sentence_range"),
                "strategies_tried": drop.get("strategies_tried", []),
                "caught_by": drop.get("caught_by"),
                "prior_cards": prior,
                "read_from": source or (str(folder) if folder is not None else None),
                "missing_artifacts": not drop,
                "diagnostic": verdict or None,
            }
        )
        report.append(entry)
    return report
