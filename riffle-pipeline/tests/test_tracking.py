"""Event log writers: append-only, required fields, guarded vocabularies."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from riffle.tracking import (
    FAILURE_CODES,
    EventLog,
    new_run_id,
    read_events,
    stage_timer,
    write_json,
)


@pytest.fixture
def log(tmp_path: Path) -> EventLog:
    return EventLog(
        tmp_path / "events.jsonl", run_id="run1", slug="chernobyl", revision_id="111", article_type="event"
    )


def rows(path: Path):
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def test_every_row_carries_the_required_envelope(log, tmp_path):
    log.card_planned(index=1, start=0, end=1, chapter="Setup")
    row = rows(tmp_path / "events.jsonl")[0]
    for key in ("run_id", "slug", "revision_id", "article_type", "stage", "timestamp"):
        assert key in row, key
    assert row["run_id"] == "run1" and row["stage"] == "plan" and row["event"] == "card_planned"


def test_log_is_append_only(log, tmp_path):
    log.card_planned(index=1, start=0, end=1)
    first = (tmp_path / "events.jsonl").read_text()
    log.card_dropped(index=2, reason_codes=["OPENING_PRONOUN"], strategies_tried=["extend_back"], iteration=1)
    assert (tmp_path / "events.jsonl").read_text().startswith(first)
    assert len(rows(tmp_path / "events.jsonl")) == 2


def test_failure_codes_are_the_spec_list(log, tmp_path):
    log.card_failed(index=3, reason_codes=list(FAILURE_CODES), caught_by="deterministic", iteration=0)
    row = rows(tmp_path / "events.jsonl")[-1]
    assert sorted(row["reason_codes"]) == sorted(FAILURE_CODES)
    assert row["stage"] == "validate" and row["caught_by"] == "deterministic"


def test_judge_caught_failures_land_in_the_judge_stage(log, tmp_path):
    log.card_failed(index=2, reason_codes=["INNER_PRONOUN"], caught_by="judge", iteration=1)
    assert rows(tmp_path / "events.jsonl")[-1]["stage"] == "judge"


def test_unknown_codes_stages_events_strategies_and_outcomes_are_rejected(log):
    with pytest.raises(ValueError, match="unknown failure codes"):
        log.card_failed(index=1, reason_codes=["MADE_UP"], caught_by="judge", iteration=0)
    with pytest.raises(ValueError, match="unknown repair strategy"):
        log.repair_attempted(index=1, strategy="rewrite", succeeded=True, iteration=0)
    with pytest.raises(ValueError, match="unknown deck outcome"):
        log.deck_outcome(outcome="shipped", cards_planned=1, cards_final=1)
    with pytest.raises(ValueError, match="unknown stage"):
        log.emit("gossip", "deck_run")


def test_repair_and_drop_events_record_their_fields(log, tmp_path):
    log.repair_attempted(index=2, strategy="extend_back", succeeded=True, iteration=1)
    log.card_dropped(
        index=3, reason_codes=["UNRESOLVED_ENTITY"], strategies_tried=["extend_back", "drop"], iteration=2
    )
    log.deck_outcome(outcome="truncated", cards_planned=10, cards_final=6, reason="card 7 failed twice")
    stored = rows(tmp_path / "events.jsonl")
    assert stored[0]["strategy"] == "extend_back" and stored[0]["succeeded"] is True
    assert stored[1]["strategies_tried"] == ["extend_back", "drop"]
    assert stored[2]["outcome"] == "truncated" and stored[2]["cards_final"] == 6


def test_none_fields_are_omitted_not_written(log, tmp_path):
    log.card_planned(index=1, start=0, end=0, chapter=None)
    assert "chapter" not in rows(tmp_path / "events.jsonl")[0]


def test_read_events_skips_corrupt_lines(tmp_path):
    path = tmp_path / "events.jsonl"
    path.write_text('{"a": 1}\nnot json\n\n{"a": 2}\n')
    assert read_events(path) == [{"a": 1}, {"a": 2}]
    assert read_events(tmp_path / "missing.jsonl") == []


def test_buffered_rows_are_flushed_on_demand(tmp_path):
    log = EventLog(tmp_path / "events.jsonl", flush=False, slug="x")
    log.card_planned(index=1, start=0, end=1)
    assert not (tmp_path / "events.jsonl").exists()
    assert len(log.drain()) == 1
    assert len(rows(tmp_path / "events.jsonl")) == 1


def test_stage_timer_records_latency_and_extra_fields(log, tmp_path):
    with stage_timer(log, "fetch", sentences=42) as payload:
        payload["cost_usd"] = 0.0
    row = rows(tmp_path / "events.jsonl")[-1]
    assert row["event"] == "deck_run" and row["sentences"] == 42 and row["latency_ms"] >= 0


def test_run_ids_are_distinct():
    assert new_run_id() != new_run_id()


def test_write_json_is_atomic_and_sorted(tmp_path):
    path = write_json(tmp_path / "nested" / "deck.json", {"b": 1, "a": {"d": 2, "c": 3}})
    assert path.read_text().splitlines()[:3] == ["{", '  "a": {', '    "c": 3,']
    assert not list(tmp_path.glob("**/*.tmp"))
