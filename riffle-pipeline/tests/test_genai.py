"""Gemini client: offline stub, strict schemas, retries, cache, cost/latency."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from pydantic import BaseModel, Field

from riffle.config import Config
from riffle.genai import (
    CallOutcome,
    GeminiClient,
    GeminiError,
    SchemaViolation,
    Usage,
    is_model_busy,
    is_model_unavailable,
    is_quota_exhausted,
    schema_for,
)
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
                    "model_fallbacks": ["flash-model"],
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


class ApiError(Exception):
    """Shaped like google-genai's APIError: the client reads `.code` off it."""

    def __init__(self, code: int, message: str):
        super().__init__(f"{code} {message}")
        self.code = code


def transport_for(answers):
    """A transport whose answers are keyed by *model*, since a model is what fails.

    Answers are consumed in order per model; the last one repeats, which is how a model that
    stays saturated or stays dead is expressed.
    """
    seen: list[str] = []
    taken: dict[str, int] = {}

    def transport(model, request):
        seen.append(model)
        items = answers[model]
        index = min(taken.get(model, 0), len(items) - 1)
        taken[model] = index + 1
        item = items[index]
        if isinstance(item, Exception):
            raise item
        return TransportResponse(json.dumps(item))

    transport.models = seen
    return transport


def test_a_field_named_title_survives_schema_cleaning(cfg):
    """`_clean` strips the JSON Schema `title` keyword, and must not eat a *field* called title.

    The planner's response has `title` at both the deck and chapter level, and stripping it from
    `properties` while `required` still names it produced a schema every model rejects:
    400 "schema at top-level requires unspecified property 'title'".
    """
    schema = schema_for(Plan)
    assert "title" in schema["properties"]
    assert schema["$defs"]["Card"]["properties"].keys() == {"start", "end"}
    for node in (schema, *schema["$defs"].values()):
        assert set(node.get("required", [])) <= set(node.get("properties", {}))


def test_the_title_keyword_is_still_stripped(cfg):
    """Pydantic labels every property with a `title`; the API grammar does not want it."""
    schema = schema_for(Plan)
    assert "title" not in schema
    for spec in schema["properties"].values():
        assert "title" not in spec
    assert "$schema" not in schema


def test_a_model_the_key_cannot_serve_is_skipped_at_once(cfg, prompts):
    """402/403/404 are answered identically on every retry, so the next model is tried at once."""
    good = {"title": "t", "cards": [{"start": 1, "end": 2}]}
    transport = transport_for({
        "pro-model": [ApiError(404, "NOT_FOUND")],
        "flash-model": [good],
    })
    client = GeminiClient(cfg, prompts, offline=False, transport=transport, sleep=lambda s: None)
    outcome = client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "S1"}, revision="r1", stage="plan"
    )
    assert outcome.model == "flash-model"
    assert transport.models == ["pro-model", "flash-model"]  # no retry on a dead model


def test_a_saturated_model_is_tried_again_before_switching(cfg, prompts):
    """503 "high demand" can clear, but a second one means use the other model."""
    busy = ApiError(503, "UNAVAILABLE high demand")
    good = {"title": "t", "cards": [{"start": 1, "end": 2}]}
    transport = transport_for({"pro-model": [busy, busy, good], "flash-model": [good]})
    client = GeminiClient(cfg, prompts, offline=False, transport=transport, sleep=lambda s: None)
    outcome = client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "S1"}, revision="r1", stage="plan"
    )
    assert outcome.model == "flash-model"
    assert transport.models == ["pro-model", "pro-model", "flash-model"]


def test_saturation_on_every_model_still_fails(cfg, prompts):
    busy = ApiError(503, "UNAVAILABLE high demand")
    transport = transport_for({"pro-model": [busy], "flash-model": [busy]})
    client = GeminiClient(cfg, prompts, offline=False, transport=transport, sleep=lambda s: None)
    with pytest.raises(GeminiError, match="503"):
        client.call(
            prompt="planner", response_model=Plan, variables={"sentences": "S1"}, revision="r1", stage="plan"
        )
    assert set(transport.models) == {"pro-model", "flash-model"}  # both were given a chance


def test_busy_and_unavailable_are_different_questions():
    assert is_model_busy(ApiError(503, "This model is experiencing high demand"))
    assert is_model_busy(RuntimeError("429 RESOURCE_EXHAUSTED: rate limit"))
    assert not is_model_busy(ApiError(404, "NOT_FOUND"))
    assert is_model_unavailable(ApiError(402, "PAYMENT_REQUIRED"))
    # A model that is not enabled for the project will never start serving it, so "busy" must
    # not claim a retry could help.
    assert not is_model_busy(ApiError(403, "PERMISSION_DENIED: model not enabled"))


QUOTA_ERROR = ApiError(
    429,
    "RESOURCE_EXHAUSTED. {'error': {'code': 429, 'message': 'You exceeded your current quota, "
    "please check your plan and billing details. Quota exceeded for metric: "
    "generativelanguage.googleapis.com/generate_content_free_tier_requests, limit 20'",
)


def test_an_exhausted_quota_moves_to_the_next_model_without_retrying_the_first(tmp_path, prompts, cfg):
    """The fallback chain exists for a key that cannot serve a model; an empty meter is that case."""
    good = {"title": "t", "cards": [{"start": 1, "end": 2}]}
    transport = transport_for({"pro-model": [QUOTA_ERROR], "flash-model": [good]})
    client = GeminiClient(cfg, prompts, offline=False, transport=transport, sleep=lambda s: None)
    outcome = client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "S1"}, revision="r1", stage="plan"
    )
    assert outcome.model == "flash-model"
    assert transport.models == ["pro-model", "flash-model"]


def test_an_exhausted_quota_stops_rather_than_burning_the_backoff_budget(tmp_path, cfg):
    """With no model left, say what ran out; retrying an empty meter cannot change the answer."""
    root = tmp_path / "single"
    (root / "config").mkdir(parents=True)
    (root / "prompts").mkdir(parents=True)
    (root / "config" / "test.yaml").write_text(
        json.dumps(
            {
                "gemini": {
                    "flash_model": "flash-model",
                    "pro_model": "pro-model",
                    "model_fallbacks": [],
                    "retry": {"max_attempts": 3, "base_delay_seconds": 0.0, "max_delay_seconds": 8.0},
                },
                "paths": {"cache_dir": "out/cache", "prompts_dir": "prompts"},
            }
        )
    )
    (root / "prompts" / "planner.v1.md").write_text(PROMPT)
    solo = Config.load(root / "config" / "test.yaml", env={})
    book = PromptBook(solo.path("paths.prompts_dir"))
    transport = transport_for({"pro-model": [QUOTA_ERROR]})
    slept: list[float] = []
    client = GeminiClient(solo, book, offline=False, transport=transport, sleep=slept.append)
    with pytest.raises(GeminiError, match="quota for pro-model is exhausted") as raised:
        client.call(
            prompt="planner", response_model=Plan, variables={"sentences": "S1"}, revision="r1", stage="plan"
        )
    assert transport.models == ["pro-model"]  # one attempt, not the whole budget
    assert not slept
    # The operator needs the reason, not Google's wall of links.
    assert "check your plan and billing" in str(raised.value)


def test_an_exhausted_meter_and_a_busy_minute_are_different_questions():
    assert is_quota_exhausted(QUOTA_ERROR)
    # A rate limit clears on its own; the backoff that waits it out is the right response.
    assert not is_quota_exhausted(ApiError(429, "RESOURCE_EXHAUSTED: rate limit, try again in 5s"))
    assert not is_quota_exhausted(ApiError(503, "UNAVAILABLE. high demand"))


def _capturing_client(cfg, prompts, responses):
    """A stubbed client that records the *user turn* of every attempt, so a retry can be read."""
    queue = list(responses)
    requests: list[str] = []

    def stub(model, request):
        requests.append(request["user"])
        item = queue.pop(0) if len(queue) > 1 else queue[0]
        if isinstance(item, Exception):
            raise item
        return item

    client = GeminiClient(cfg, prompts, offline=True, stub=stub, sleep=lambda s: None)
    client.requests = requests
    return client


def test_a_check_rejection_is_sent_back_as_feedback(cfg, prompts):
    """Retrying a rejected plan with the identical prompt is a coin flip; telling the model
    what it got wrong is the reason the check exists."""
    def check(plan: Plan):
        if any(card.end > 10 for card in plan.cards):
            raise SchemaViolation("card end 99 is out of range")

    client = _capturing_client(
        cfg, prompts,
        [{"title": "t", "cards": [{"start": 1, "end": 99}]}, {"title": "t", "cards": [{"start": 1, "end": 2}]}],
    )
    outcome = client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "S1"},
        revision="r1", stage="plan", check=check,
    )
    assert outcome.attempts == 2
    assert "rejected" not in client.requests[0]
    assert "card end 99 is out of range" in client.requests[1]


def test_a_rejection_raised_by_the_generate_seam_is_sent_back_too(cfg, prompts):
    """The stub/transport path can raise SchemaViolation itself; it gets the same treatment so
    no code path silently re-asks the same question 4 times."""
    client = _capturing_client(
        cfg, prompts,
        [SchemaViolation("the numbers are wrong"), {"title": "t", "cards": [{"start": 1, "end": 2}]}],
    )
    outcome = client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "S1"}, revision="r1", stage="plan"
    )
    assert outcome.attempts == 2
    assert "the numbers are wrong" in client.requests[1]


def test_a_cached_answer_the_check_now_rejects_is_recomputed(cfg, prompts):
    """A check is code's opinion, and it can tighten underneath a cached response.

    The planner's range rules used to live only in `build_deck`, so a legal-then-illegal plan
    reached the cache; replaying it raised straight out of `call` instead of asking again.
    """
    bad = {"title": "t", "cards": [{"start": 1, "end": 99}]}
    good = {"title": "t", "cards": [{"start": 1, "end": 2}]}

    def check(plan: Plan):
        if any(card.end > 10 for card in plan.cards):
            raise SchemaViolation("card end 99 is out of range")

    client = GeminiClient(
        cfg, prompts, offline=False, transport=transport_for({"pro-model": [bad, good]}),
        sleep=lambda s: None,
    )
    first = client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "S1"}, revision="r1", stage="plan"
    )
    assert first.value.cards[0].end == 99 and not first.cache_hit

    second = client.call(
        prompt="planner", response_model=Plan, variables={"sentences": "S1"},
        revision="r1", stage="plan", check=check,
    )
    assert not second.cache_hit, "the stale entry must be treated as no entry at all"
    assert second.value.cards[0].end == 2
