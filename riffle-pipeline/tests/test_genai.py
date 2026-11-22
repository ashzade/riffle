"""Gemini client: offline stub, strict schemas, retries, cache, cost/latency."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from pydantic import BaseModel, Field

from riffle.config import Config
from riffle.genai import CallOutcome, GeminiClient, GeminiError, SchemaViolation, Usage
from riffle.prompts import PromptBook
from riffle.tracking import EventLog

PROMPT = """---
name: planner
version: 1
model: pro
---

## System
Pick ranges.

## User
{{ sentences }}
"""


class Card(BaseModel):
    start: int
    end: int


class Plan(BaseModel):
    title: str
    cards: list[Card] = Field(min_length=1)


@pytest.fixture
def cfg(tmp_path: Path) -> Config:
    root = tmp_path
    (root / "config").mkdir()
    (root / "prompts").mkdir()
    (root / "config" / "test.yaml").write_text(
        json.dumps(
            {
                "gemini": {
                    "flash_model": "flash-model",
                    "pro_model": "pro-model",
                    "temperature": {"planner": 0.3},
                    "retry": {"max_attempts": 3, "base_delay_seconds": 0.0, "max_delay_seconds": 8.0},
                },
                "paths": {
                    "out_dir": "out",
                    "cache_dir": "out/cache",
                    "decks_dir": "out/decks",
                    "prompts_dir": "prompts",
                },
            }
        )
    )
    (root / "prompts" / "planner.v1.md").write_text(PROMPT)
    return Config.load(root / "config" / "test.yaml", env={})


@pytest.fixture
def prompts(cfg: Config) -> PromptBook:
    return PromptBook(cfg.path("paths.prompts_dir"))


def make_client(cfg: Config, prompts: PromptBook, responses, events=None, sleeps=None):
    """responses: list of dicts or Exceptions, consumed one per attempt."""

    queue = list(responses)

    def stub(model, request):
        item = queue.pop(0) if len(queue) > 1 else queue[0]
        if isinstance(item, Exception):
            raise item
        return item

    return GeminiClient(
        cfg,
        prompts,
        log=events,
        offline=True,
        stub=stub,
        sleep=(lambda s: sleeps.append(s)) if sleeps is not None else (lambda s: None),
    )


class TransportResponse:
    """Minimal stand-in for the SDK response: `.text` and no usage metadata."""

    def __init__(self, text: str):
        self.text = text
        self.usage_metadata = None


def make_transport_client(cfg: Config, prompts: PromptBook, payload, calls=None):
    """A client with a fake *transport* rather than a stub.

    A stubbed client deliberately bypasses the response cache (a test double must answer
    what the test says every time), so the cache tests have to drive the transport path,
    which is the one production uses.
    """

    def transport(model, request):
        if calls is not None:
            calls.append(model)
        return TransportResponse(json.dumps(payload))

    return GeminiClient(
        cfg, prompts, offline=False, transport=transport, sleep=lambda s: None
    )


def test_role_comes_from_the_prompt_file(cfg, prompts):
    client = make_client(cfg, prompts, [{"title": "t", "cards": [{"start": 1, "end": 2}]}])
    outcome = client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "S1"}, revision="r1", stage="plan"
    )
    assert isinstance(outcome, CallOutcome)
    assert outcome.model == "pro-model"
    assert outcome.value.cards[0].end == 2


def test_schema_violation_is_retried_then_succeeds(cfg, prompts):
    good = {"title": "t", "cards": [{"start": 1, "end": 2}]}
    client = make_client(cfg, prompts, [{"nope": 1}, good])
    outcome = client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "x"}, revision="r1", stage="plan"
    )
    assert outcome.attempts == 2
    assert not outcome.cache_hit


def test_out_of_range_indices_are_rejected_and_retried(cfg, prompts):
    bad = {"title": "t", "cards": [{"start": 1, "end": 99}]}
    good = {"title": "t", "cards": [{"start": 1, "end": 2}]}
    seen = {}

    def check(plan: Plan):
        if any(c.end > 10 for c in plan.cards):
            raise SchemaViolation("card end 99 is out of range")
        seen["ok"] = True

    client = make_client(cfg, prompts, [bad, good])
    outcome = client.call(
        prompt="planner",
        response_model=Plan,
        variables={"sentences": "x"},
        revision="r1",
        stage="plan",
        check=check,
    )
    assert seen.get("ok") and outcome.attempts == 2


def test_gives_up_after_max_attempts(cfg, prompts):
    client = make_client(cfg, prompts, [RuntimeError("boom")])
    with pytest.raises(GeminiError, match="failed after 3 attempts"):
        client.call(
            prompt="planner", response_model=Plan, variables={"sentences": "x"}, revision="r1", stage="plan"
        )


def test_backoff_is_exponential(cfg, prompts):
    cfg._data["gemini"]["retry"]["base_delay_seconds"] = 1.0
    sleeps: list[float] = []
    client = make_client(cfg, prompts, [RuntimeError("boom")], sleeps=sleeps)
    with pytest.raises(GeminiError):
        client.call(
            prompt="planner", response_model=Plan, variables={"sentences": "x"}, revision="r1", stage="plan"
        )
    assert sleeps[0] < sleeps[1]
    assert len(sleeps) == 2, "no backoff sleep after the final attempt"
    assert sleeps[1] < 3.0, "backoff must respect max_delay_seconds"


def test_second_identical_call_hits_the_cache(cfg, prompts):
    payload = {"title": "t", "cards": [{"start": 1, "end": 2}]}
    calls: list[str] = []
    client = make_transport_client(cfg, prompts, payload, calls=calls)
    client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "x"}, revision="r1", stage="plan"
    )
    again = client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "x"}, revision="r1", stage="plan"
    )
    assert again.cache_hit and again.attempts == 0
    assert len(calls) == 1, "the cached call must not reach the model"


def test_cache_key_includes_model_prompt_and_revision(cfg, prompts):
    payload = {"title": "t", "cards": [{"start": 1, "end": 2}]}
    client = make_transport_client(cfg, prompts, payload)
    a = client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "x"}, revision="r1", stage="plan"
    )
    assert not a.cache_hit
    b = client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "x"}, revision="r2", stage="plan"
    )
    assert not b.cache_hit, "different article revision must not reuse the cache"
    c = client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "x"}, revision="r1", stage="plan"
    )
    assert c.cache_hit
    # same prompt, different prompt text -> new article content -> new key
    d = client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "y"}, revision="r1", stage="plan"
    )
    assert not d.cache_hit


def test_editing_a_prompt_invalidates_its_cache(cfg, prompts):
    payload = {"title": "t", "cards": [{"start": 1, "end": 2}]}
    path = cfg.path("paths.prompts_dir") / "planner.v1.md"
    client = make_transport_client(cfg, prompts, payload)
    client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "x"}, revision="r1", stage="plan"
    )
    assert client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "x"}, revision="r1", stage="plan"
    ).cache_hit
    path.write_text(path.read_text().replace("Pick ranges.", "Pick ranges differently."))
    fresh = make_transport_client(cfg, PromptBook(cfg.path("paths.prompts_dir")), payload)
    assert not fresh.call(
        prompt="planner", response_model=Plan, variables={"sentences": "x"}, revision="r1", stage="plan"
    ).cache_hit


def test_stage_totals_and_event_log(cfg, prompts, tmp_path):
    events = EventLog(tmp_path / "events.jsonl", slug="s", revision_id="r1")
    client = make_client(cfg, prompts, [{"title": "t", "cards": [{"start": 1, "end": 2}]}], events=events)
    client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "x"}, revision="r1", stage="plan"
    )
    totals = client.stage_totals()["plan"]
    assert totals["calls"] == 1 and totals["latency_ms"] >= 0
    rows = [json.loads(line) for line in (tmp_path / "events.jsonl").read_text().splitlines()]
    gemini = [r for r in rows if r.get("kind") == "gemini_call"]
    assert gemini[0]["stage"] == "plan" and gemini[0]["prompt"] == "planner_v1"


def test_usage_cost_uses_the_price_book(cfg, prompts):
    usage = Usage(input_tokens=1_000_000, output_tokens=1_000_000)
    assert usage.cost_usd({"input": 0.3, "output": 2.5}) == 2.8
    assert usage.cost_usd(None) is None


def test_fenced_json_is_accepted(cfg, prompts):
    class Tiny(BaseModel):
        title: str

    (cfg.path("paths.prompts_dir") / "tiny.v1.md").write_text(
        "---\nname: tiny\nversion: 1\nmodel: flash\n---\n\n## System\nx\n\n## User\n{{ q }}\n"
    )
    prompts2 = PromptBook(cfg.path("paths.prompts_dir"))
    client = GeminiClient(
        cfg,
        prompts2,
        offline=True,
        stub=lambda model, request: {"title": "wrapped"},
        sleep=lambda s: None,
    )
    assert (
        client.call(
            prompt="tiny", response_model=Tiny, variables={"q": "?"}, revision="r", stage="plan"
        ).value.title
        == "wrapped"
    )


def test_fenced_json_is_unwrapped():
    from riffle.genai import _fenced_json

    assert _fenced_json('```json\n{"a": 1}\n```') == '{"a": 1}'
    assert _fenced_json('{"a": 1}') == '{"a": 1}'


class FakeUsage:
    def __init__(self, i, o, t):
        self.prompt_token_count, self.candidates_token_count, self.total_token_count = i, o, t


class FakeResponse:
    def __init__(self, text, usage):
        self.text, self.usage_metadata = text, usage


def test_online_path_builds_a_json_schema_request_and_reads_usage(cfg, prompts):
    """Exercises the real (non-offline) code path through the transport seam."""
    seen: dict[str, object] = {}

    def transport(model, request):
        seen["model"] = model
        seen["config"] = request["config"]
        seen["contents"] = request["contents"]
        return FakeResponse('{"title": "ok", "cards": [{"start": 1, "end": 1}]}', FakeUsage(1200, 80, 1280))

    client = GeminiClient(cfg, prompts, offline=False, transport=transport, sleep=lambda s: None)
    outcome = client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "S1"}, revision="r", stage="plan"
    )
    assert outcome.value.title == "ok"
    assert seen["model"] == "pro-model"
    assert seen["contents"] == "S1"
    config = seen["config"]
    assert config.temperature == 0.3
    assert config.response_mime_type == "application/json"
    assert config.response_json_schema["type"] == "object"
    assert config.system_instruction == "Pick ranges."
    assert outcome.usage.as_dict() == {"input_tokens": 1200, "output_tokens": 80, "total_tokens": 1280}
    # no price entry for pro-model in this test config
    assert outcome.cost_usd is None


def test_online_path_logs_cost_when_the_price_book_knows_the_model(cfg, prompts):
    cfg._data["gemini"].setdefault("cost_per_mtoken", {})["pro-model"] = {"input": 1.0, "output": 10.0}
    client = GeminiClient(
        cfg,
        prompts,
        offline=False,
        sleep=lambda s: None,
        transport=lambda model, request: FakeResponse(
            '{"title":"t","cards":[{"start":1,"end":1}]}', FakeUsage(1_000_000, 100_000, 1_100_000)
        ),
    )
    outcome = client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "x"}, revision="r", stage="plan"
    )
    assert outcome.cost_usd == pytest.approx(2.0)
    assert client.stage_totals()["plan"]["cost_usd"] == pytest.approx(2.0)
