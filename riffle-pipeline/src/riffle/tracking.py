"""Append-only event log + per-stage cost/latency log (spec stage 9.1).

Only the writers live here; metrics and the report CLI land with stage 9.
"""

from __future__ import annotations

import json
import os
import time
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

STAGES = (
    "curation",
    "fetch",
    "plan",
    "validate",
    "judge",
    "repair",
    "quality",
    "output",
    "diagnostic",
)

EVENTS = (
    "card_planned",
    "card_failed",
    "repair_attempted",
    "card_dropped",
    "deck_outcome",
    "deck_run",
    # Chained `riffle build` rows: each stage logs what it saw, and only `publish` writes
    # the terminal `deck_outcome`, so one run reports exactly one outcome.
    "gate_checked",
    "scored",
    # §9.2's counterfactual. It is an event and never a mutation: the diagnostic measures
    # what a substitution would have saved, and the deck it wrote about is untouched.
    "rewrite_fixable",
)

#: Spec section 9.1. RANGE_VIOLATION "should be near zero; treat any
#: occurrence as a bug".
FAILURE_CODES = (
    "OPENING_CONNECTIVE",
    "OPENING_PRONOUN",
    "INNER_PRONOUN",
    "UNINTRODUCED_DEFINITE",
    "UNRESOLVED_ENTITY",
    "FRAGMENT",
    "REFERENCES_SKIPPED_MATERIAL",
    "RANGE_VIOLATION",
)

REPAIR_STRATEGIES = ("extend_back", "shift_start", "insert_intro", "drop")

_DETERMINISTIC_CAUGHT_BY = "deterministic"


def new_run_id() -> str:
    return uuid.uuid4().hex[:12]


def _atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


@dataclass
class EventLog:
    """JSONL, one row per event, never overwritten.

    ``flush=False`` batches rows in memory (used by tests); rows are appended
    with O_APPEND so concurrent writers cannot interleave partial lines.
    """

    path: Path
    run_id: str = field(default_factory=new_run_id)
    slug: str | None = None
    revision_id: str | None = None
    article_type: str | None = None
    flush: bool = True
    rows: list[dict[str, Any]] = field(default_factory=list)

    def emit(self, stage: str, event: str, **fields: Any) -> dict[str, Any]:
        if stage not in STAGES:
            raise ValueError(f"unknown stage {stage!r}; expected one of {STAGES}")
        if event not in EVENTS:
            raise ValueError(f"unknown event {event!r}; expected one of {EVENTS}")
        row: dict[str, Any] = {
            "run_id": self.run_id,
            "slug": self.slug,
            "revision_id": self.revision_id,
            "article_type": self.article_type,
            "stage": stage,
            "event": event,
            "timestamp": time.time(),
        }
        row.update({k: v for k, v in fields.items() if v is not None})
        if self.flush:
            self._append(row)
        else:
            self._buffer(row)
        return row

    def card_planned(self, *, index: int, start: int, end: int, chapter: str | None = None) -> dict:
        return self.emit("plan", "card_planned", card_index=index, start=start, end=end, chapter=chapter)

    def card_failed(
        self,
        *,
        index: int,
        reason_codes: list[str],
        caught_by: str,
        iteration: int,
        detail: str | None = None,
    ) -> dict:
        unknown = [c for c in reason_codes if c not in FAILURE_CODES]
        if unknown:
            raise ValueError(f"unknown failure codes: {unknown}")
        return self.emit(
            "validate" if caught_by == _DETERMINISTIC_CAUGHT_BY else "judge",
            "card_failed",
            card_index=index,
            reason_codes=reason_codes,
            caught_by=caught_by,
            iteration=iteration,
            detail=detail,
        )

    def repair_attempted(
        self, *, index: int, strategy: str, succeeded: bool, iteration: int, note: str | None = None
    ) -> dict:
        if strategy not in REPAIR_STRATEGIES:
            raise ValueError(f"unknown repair strategy {strategy!r}")
        return self.emit(
            "repair",
            "repair_attempted",
            card_index=index,
            strategy=strategy,
            succeeded=succeeded,
            iteration=iteration,
            note=note,
        )

    def card_dropped(
        self,
        *,
        index: int,
        reason_codes: list[str],
        strategies_tried: list[str],
        iteration: int,
    ) -> dict:
        return self.emit(
            "repair",
            "card_dropped",
            card_index=index,
            reason_codes=reason_codes,
            strategies_tried=strategies_tried,
            iteration=iteration,
        )

    def deck_outcome(
        self,
        *,
        outcome: str,
        cards_planned: int,
        cards_final: int,
        reason: str | None = None,
    ) -> dict:
        if outcome not in ("published", "truncated", "discarded", "review_queue"):
            raise ValueError(f"unknown deck outcome {outcome!r}")
        return self.emit(
            "output",
            "deck_outcome",
            outcome=outcome,
            cards_planned=cards_planned,
            cards_final=cards_final,
            reason=reason,
        )

    def rewrite_fixable(
        self,
        *,
        index: int,
        fixable: bool,
        kind: str,
        detail: str = "",
        reason: str = "",
        codes: list[str] | None = None,
        strategies_tried: list[str] | None = None,
        url: str = "",
        article_type: str | None = None,
        prompt_version: int | None = None,
        prompt_hash: str | None = None,
    ) -> dict:
        """§9.2's diagnostic row: would one substitution have saved this card?

        Counted, never applied. `kind` is "dropped" or "repaired" — the two things the spec asks
        about — and the row keeps `article_type` per run so §9.1's grouping works even when a
        single report spans articles the curation file never labelled.
        """
        return self.emit(
            "diagnostic",
            "rewrite_fixable",
            card_index=index,
            fixable_by_substitution=fixable,
            detail=detail,
            unfixable_reason=reason,
            kind=kind,
            reason_codes=codes or [],
            strategies_tried=strategies_tried or [],
            url=url,
            article_type=article_type if article_type is not None else self.article_type,
            prompt_version=prompt_version,
            prompt_hash=prompt_hash,
        )

    # -- internals ----------------------------------------------------------
    def _buffer(self, row: dict[str, Any]) -> None:
        self.rows.append(row)

    def _append(self, row: dict[str, Any]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with open(self.path, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")

    def drain(self) -> list[dict[str, Any]]:
        """Flush and return buffered rows (only when ``flush=False``)."""
        rows, self.rows = self.rows, []
        for row in rows:
            self._append(row)
        return rows


def read_events(path: Path) -> list[dict[str, Any]]:
    """Read a JSONL event log, skipping blank/corrupt lines."""
    if not Path(path).exists():
        return []
    rows: list[dict[str, Any]] = []
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    return rows


@contextmanager
def stage_timer(log: EventLog, stage: str, **extra: Any) -> Iterator[dict[str, Any]]:
    """Time a stage and write one ``deck_run`` row with latency/cost.

    The yielded dict is mutable so the caller can add ``tokens``/``cost_usd``.
    """
    started = time.time()
    payload: dict[str, Any] = {"latency_ms": None}
    payload.update(extra)
    try:
        yield payload
    finally:
        payload["latency_ms"] = round((time.time() - started) * 1000, 1)
        log.emit(stage, "deck_run", **payload)


def write_json(path: Path, payload: dict[str, Any]) -> Path:
    """Atomic JSON write (deck output, cache entries, metric snapshots)."""
    _atomic_write_text(path, json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n")
    return path
