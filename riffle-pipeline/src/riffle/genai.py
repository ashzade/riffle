"""Gemini client: response cache, retries with backoff, strict JSON schemas.

Spec (engineering requirements):
  * cache every call keyed by (model, prompt hash, article revision)
  * idempotent + resumable
  * retries with backoff, strict JSON validation (reject + retry on schema
    violations or out-of-range indices)
  * log per-stage cost and latency

``offline=True`` (or ``RIFFLE_OFFLINE=1``) routes calls through an injected
``stub`` callable so the pipeline is testable without network or an API key.
"""

from __future__ import annotations

import hashlib
import json
import logging
import random
import re
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any, Generic, TypeVar

from pydantic import BaseModel, ValidationError

from .config import Config
from .prompts import PromptBook
from .tracking import EventLog

log = logging.getLogger("riffle.genai")

T = TypeVar("T", bound=BaseModel)


class GeminiError(Exception):
    """Transport-level failure after all retries."""


class SchemaViolation(Exception):
    """Model output that fails the schema or a caller's index-range check.

    Carries the message we feed back to the model on the retry turn.
    """

    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


def _reason(exc: BaseException | None) -> str:
    """Google's quota text is paragraphs of links; the operator wants the sentence about quota.

    Splitting at the first full stop loses it, since the status line comes first, so the links go
    and the rest is kept to one readable line.
    """
    text = re.sub(r"https?://\S+", "", str(exc or ""))
    text = re.sub(r"\s+", " ", text).strip()
    return text if len(text) <= 240 else text[:240].rsplit(" ", 1)[0] + " ..."


def is_model_unavailable(exc: BaseException) -> bool:
    """True when the *model* is the problem, not the request.

    google-genai raises ``APIError`` with ``code``/``status_code``. A 402 (prepay
    depleted), 403 (model not enabled for the project) or 404 (unknown id) is answered
    the same way on every retry, so the caller should try the next model in the chain
    instead of burning the backoff budget.
    """
    code = getattr(exc, "code", None) or getattr(exc, "status_code", None)
    try:
        if code is not None and int(code) in (402, 403, 404):
            return True
    except (TypeError, ValueError):
        pass
    text = str(exc)
    return bool(
        re.search(
            r"\b(402|403|404)\b|PAYMENT_REQUIRED|PERMISSION_DENIED|NOT_FOUND"
            r"|payment required|prepayment|credits are depleted|permission denied"
            r"|not found|not available|unsupported generation method",
            text,
            re.I,
        )
    )


def is_quota_exhausted(exc: BaseException) -> bool:
    """True when 429 meant "this meter is empty", not "come back in a minute".

    A saturated minute and an exhausted quota arrive under the same status, and the difference is
    the whole decision: retrying a busy model is right, retrying an empty one burns the backoff
    budget on an answer that cannot change until Google resets the meter. The free tier says so in
    its own words.
    """
    return bool(
        re.search(
            r"exceeded your current quota|free_tier|free tier|check your plan and billing",
            str(exc),
            re.I,
        )
    )


def is_model_busy(exc: BaseException) -> bool:
    """True when the model answered "not right now": 503 high demand, a rate-limit 429.

    An *exhausted* quota is not this; see :func:`is_quota_exhausted`, which is checked first.

    Deliberately separate from :func:`is_model_unavailable`. A billing or model-id problem is
    answered identically forever, so that one leaves a model for good; a capacity spike clears,
    so the model is retried - but the second saturated answer is a better moment to try the other
    model in the chain than a third backoff on one that is already saying it is full.
    """
    code = getattr(exc, "code", None) or getattr(exc, "status_code", None)
    try:
        if code is not None and int(code) in (429, 503):
            return True
    except (TypeError, ValueError):
        pass
    return bool(
        re.search(r"\b(429|503)\b|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|rate limit", str(exc), re.I)
    )


@dataclass
class Usage:
    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0

    def cost_usd(self, price: Mapping[str, float] | None) -> float | None:
        if not price:
            return None
        return round(
            self.input_tokens / 1e6 * float(price.get("input", 0.0))
            + self.output_tokens / 1e6 * float(price.get("output", 0.0)),
            6,
        )

    def as_dict(self) -> dict[str, Any]:
        return {
            "input_tokens": self.input_tokens,
            "output_tokens": self.output_tokens,
            "total_tokens": self.total_tokens,
        }


@dataclass
class CallOutcome(Generic[T]):
    model: str
    prompt: str
    prompt_version: int
    value: T
    usage: Usage
    cost_usd: float | None
    latency_ms: float
    attempts: int
    cache_hit: bool
    raw_text: str = field(default="", repr=False)
    repair_note: str | None = None


def schema_for(model: type[BaseModel]) -> dict[str, Any]:
    """JSON Schema for ``response_json_schema``.

    Local ``$ref`` removal is unnecessary (the SDK resolves ``$defs``), but we
    do strip ``additionalProperties`` noise so the API does not reject it.
    """
    raw = model.model_json_schema()
    return _clean(raw)


# Keys whose *children are schemas* are maps of field name -> schema; everywhere else a dict's
# keys are JSON Schema keywords. `title` means two different things depending on which side of
# that line it is on, and stripping it as a keyword inside a properties map deletes a real field
# from the schema while `required` still names it - which the API rejects with 400 "schema at
# top-level requires unspecified property 'title'".
_FIELD_MAPS = ("properties", "$defs", "patternProperties")
_KEYWORDS = ("title", "$schema")


def _clean(node: Any, *, in_fields: bool = False) -> Any:
    if isinstance(node, dict):
        if in_fields:
            return {name: _clean(schema) for name, schema in node.items()}
        return {
            key: (_clean(value, in_fields=True) if key in _FIELD_MAPS else _clean(value))
            for key, value in node.items()
            if key not in _KEYWORDS
        }
    if isinstance(node, list):
        return [_clean(item) for item in node]
    return node


def _fenced_json(text: str) -> str:
    """Strip ```json fences some models add even in JSON mode."""
    match = re.search(r"```(?:json)?\s*(.*?)```", text, re.DOTALL)
    return match.group(1).strip() if match else text.strip()


class GeminiClient:
    def __init__(
        self,
        cfg: Config,
        prompts: PromptBook,
        *,
        log: EventLog | None = None,
        offline: bool | None = None,
        stub: Callable[[str, dict[str, Any]], dict[str, Any]] | None = None,
        transport: Callable[[str, dict[str, Any]], Any] | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ):
        self.cfg = cfg
        self.prompts = prompts
        self.events = log
        self.offline = cfg.offline if offline is None else offline
        self.stub = stub
        self._transport = transport
        self._sleep = sleep
        self.cache_enabled = bool(cfg.get("cache.enabled", True))
        self.cache_dir = cfg.path("paths.cache_dir")
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self._client = None
        self._stage_totals: dict[str, dict[str, float]] = {}
        if not self.offline and transport is None:
            from google import genai  # imported lazily: tests never need the SDK

            api_key = cfg.api_key
            if not api_key:
                raise GeminiError("GEMINI_API_KEY is not set (or use offline mode)")
            self._client = genai.Client(api_key=api_key)

    # -- public API ---------------------------------------------------------
    def model_for(self, role: str) -> str:
        if role == "pro":
            return self.cfg.pro_model
        if role == "flash":
            return self.cfg.flash_model
        raise ValueError(f"unknown model role {role!r}")

    def model_chain(self, role: str) -> list[str]:
        """Preferred model for the role first, then the configured fallbacks.

        The fallbacks only matter when the key/project cannot serve the preferred model
        (billing-blocked, not enabled, unknown id); see :func:`is_model_unavailable`.
        """
        preferred = self.model_for(role)
        fallbacks = [m for m in (self.cfg.get("gemini.model_fallbacks", []) or []) if m != preferred]
        return [preferred, *fallbacks]

    @property
    def _uses_cache(self) -> bool:
        """A stubbed client is a test double: it must answer what the test says, every
        time, and must not write its fictions to the shared response cache."""
        return self.cache_enabled and self.stub is None

    def call(
        self,
        *,
        prompt: str,
        response_model: type[T],
        variables: Mapping[str, Any],
        role: str | None = None,
        revision: str,
        stage: str,
        temperature: float | None = None,
        check: Callable[[T], None] | None = None,
        prompt_version: int | None = None,
    ) -> CallOutcome[T]:
        """One cached, schema-validated, retried Gemini call.

        ``role`` defaults to whatever the prompt file declares (flash/pro).
        ``check`` may raise :class:`SchemaViolation` to reject output that is
        schema-valid but wrong (e.g. sentence indices out of range); the call
        is retried with the reason appended to the user turn.
        """
        resolved = self.prompts.get(prompt, prompt_version)
        role = role or resolved.model_role
        system_text, user_text = resolved.render(**dict(variables))
        chain = self.model_chain(role)
        chain_index = 0
        model = chain[0]
        if temperature is None:
            temperature = self.cfg.get(f"gemini.temperature.{prompt}", None)
            if temperature is None:
                temperature = self.cfg.get("gemini.temperature.planner", 0.3) if role == "pro" else 0.0
        schema = schema_for(response_model)

        key = self._cache_key(
            model=model,
            prompt=resolved.name,
            prompt_version=resolved.version,
            prompt_sha=resolved.sha,
            system=system_text,
            user=user_text,
            schema=schema,
            temperature=temperature,
            revision=str(revision),
        )
        cached = self._cache_get(key)
        if cached is not None:
            try:
                value = response_model.model_validate_json(cached["response_text"])
                if check:
                    check(value)
                usage = Usage(**cached.get("usage", {}))
                outcome = CallOutcome(
                    model=cached.get("model", model),
                    prompt=resolved.name,
                    prompt_version=resolved.version,
                    value=value,
                    usage=usage,
                    cost_usd=usage.cost_usd(self.cfg.cost_per_mtoken(cached.get("model", model))),
                    latency_ms=0.0,
                    attempts=0,
                    cache_hit=True,
                    raw_text=cached["response_text"],
                )
                self._record(stage, outcome)
                return outcome
            except (ValidationError, SchemaViolation, ValueError) as exc:
                # A check is code's opinion about an answer, and it can change underneath a cached
                # response: a tightened validator must recompute, not crash the run. (A plan that
                # `build_deck` used to reject only after the call is exactly this case.)
                log.warning("cache entry %s no longer valid (%s); recomputing", key[:12], exc)

        attempts, last_error = 0, None
        busy = 0  # saturated answers from the model currently in use
        empty_quota: str | None = None  # set when a model's quota was found exhausted
        max_attempts = int(self.cfg.get("gemini.retry.max_attempts", 4))
        user_prompt = user_text
        while attempts < max_attempts:
            attempts += 1
            retrying = attempts < max_attempts
            started = time.perf_counter()
            try:
                text, usage = self._generate(
                    model=model,
                    system=system_text,
                    user=user_prompt,
                    schema=schema,
                    temperature=temperature,
                )
                latency_ms = (time.perf_counter() - started) * 1000
            except SchemaViolation as exc:
                # Only a stub or a transport seam raises here (production rejects after parsing,
                # below), but the retry gets the same treatment: a second identical request to a
                # caller that just explained why the first was wrong is a wasted call.
                last_error = exc
                log.warning("attempt %d rejected: %s", attempts, exc.message)
                user_prompt = self._with_correction(user_text, exc.message)
                if retrying:
                    self._sleep_backoff(attempts)
                continue
            except Exception as exc:  # noqa: BLE001 - transport errors: retry with backoff
                last_error = exc
                if is_quota_exhausted(exc):
                    # Retrying this model cannot help: the meter is empty until Google resets it.
                    # Another model in the chain has its own quota, so it is worth one try; past
                    # that, stop rather than spend the remaining backoff on the same answer.
                    if chain_index + 1 < len(chain):
                        previous, chain_index = model, chain_index + 1
                        model = chain[chain_index]
                        busy = 0
                        log.warning(
                            "quota for %s is exhausted (%s); falling back to %s",
                            previous,
                            _reason(exc),
                            model,
                        )
                        continue
                    empty_quota = model
                    break
                if is_model_busy(exc):
                    busy += 1
                    if busy >= 2 and chain_index + 1 < len(chain):
                        chain_index += 1
                        model = chain[chain_index]
                        busy = 0
                        log.warning(
                            "model %s is saturated (%s); moving to %s",
                            chain[chain_index - 1],
                            exc,
                            model,
                        )
                        continue  # no backoff: the other model is a separate capacity bucket
                if is_model_unavailable(exc) and chain_index + 1 < len(chain):
                    chain_index += 1
                    model = chain[chain_index]
                    log.warning(
                        "model %s cannot be served by this key (%s); falling back to %s",
                        chain[chain_index - 1],
                        exc,
                        model,
                    )
                    continue  # no backoff: the next model gets an immediate try
                log.warning("attempt %d failed: %s", attempts, exc)
                if retrying:
                    self._sleep_backoff(attempts)
                continue

            try:
                value = response_model.model_validate_json(_fenced_json(text))
            except ValidationError as exc:
                last_error = SchemaViolation(f"output did not match the required JSON schema: {exc}")
                log.warning("attempt %d returned invalid JSON: %s", attempts, exc)
                user_prompt = self._with_correction(user_text, last_error.message)
                if retrying:
                    self._sleep_backoff(attempts)
                continue

            if check is not None:
                try:
                    check(value)
                except SchemaViolation as exc:
                    last_error = exc
                    log.warning("attempt %d rejected: %s", attempts, exc.message)
                    user_prompt = self._with_correction(user_text, exc.message)
                    if retrying:
                        self._sleep_backoff(attempts)
                    continue

            self._cache_put(
                key,
                {
                    "key": key,
                    "model": model,
                    "prompt": resolved.name,
                    "prompt_version": resolved.version,
                    "prompt_sha": resolved.sha,
                    "revision": str(revision),
                    "temperature": temperature,
                    "usage": usage.as_dict(),
                    "response_text": text,
                    "created_at": time.time(),
                },
            )
            outcome = CallOutcome(
                model=model,
                prompt=resolved.name,
                prompt_version=resolved.version,
                value=value,
                usage=usage,
                cost_usd=usage.cost_usd(self.cfg.cost_per_mtoken(model)),
                latency_ms=round(latency_ms, 1),
                attempts=attempts,
                cache_hit=False,
                raw_text=text,
            )
            self._record(stage, outcome)
            return outcome

        if empty_quota is not None:
            raise GeminiError(
                f"{prompt} v{resolved.version}: the quota for {empty_quota} is exhausted, and no "
                f"model in the chain has requests left. Waiting will not help within this run: "
                f"{_reason(last_error)}"
            ) from last_error

        raise GeminiError(
            f"{prompt} v{resolved.version} failed after {attempts} attempts: {last_error}"
        ) from last_error

    def stage_totals(self) -> dict[str, dict[str, float]]:
        """Tokens/cost/latency accumulated per stage for this run."""
        return {stage: dict(totals) for stage, totals in self._stage_totals.items()}

    # -- internals ----------------------------------------------------------
    def _with_correction(self, user_text: str, problem: str) -> str:
        return (
            f"{user_text}\n\n"
            f"Your previous reply was rejected: {problem}\n"
            "Return the JSON again, corrected. Only JSON."
        )

    def _sleep_backoff(self, attempt: int) -> None:
        base = float(self.cfg.get("gemini.retry.base_delay_seconds", 2.0))
        cap = float(self.cfg.get("gemini.retry.max_delay_seconds", 60.0))
        delay = min(cap, base * (2 ** (attempt - 1)))
        delay += random.uniform(0, delay * 0.1)  # jitter
        self._sleep(delay)

    def _generate(
        self,
        *,
        model: str,
        system: str,
        user: str,
        schema: dict[str, Any],
        temperature: float,
    ) -> tuple[str, Usage]:
        if self.offline:
            if self.stub is None:
                raise GeminiError("offline mode requires a stub callable")
            payload = self.stub(model, {"system": system, "user": user, "schema": schema})
            return json.dumps(payload), Usage(0, 0, 0)

        from google.genai import types

        request = {
            "model": model,
            "contents": user,
            "config": types.GenerateContentConfig(
                system_instruction=system,
                temperature=temperature,
                response_mime_type="application/json",
                response_json_schema=schema,
            ),
        }
        if self._transport is not None:
            # test seam: a fake models.generate_content
            response = self._transport(model, request)
        else:
            response = self._client.models.generate_content(
                model=request["model"], contents=request["contents"], config=request["config"]
            )
        text = response.text or ""
        usage_metadata = getattr(response, "usage_metadata", None)
        usage = Usage(
            input_tokens=int(getattr(usage_metadata, "prompt_token_count", 0) or 0),
            output_tokens=int(getattr(usage_metadata, "candidates_token_count", 0) or 0),
            total_tokens=int(getattr(usage_metadata, "total_token_count", 0) or 0),
        )
        return text, usage

    def _cache_key(self, **parts: Any) -> str:
        blob = json.dumps(parts, sort_keys=True, ensure_ascii=False, default=str)
        return hashlib.sha256(blob.encode("utf-8")).hexdigest()

    def _cache_get(self, key: str) -> dict[str, Any] | None:
        if not self._uses_cache:
            # A stubbed client is a test double: it must answer what the test says on
            # every call, not whatever an earlier run left in the shared cache.
            return None
        path = self.cache_dir / f"{key[:2]}" / f"{key}.json"
        if not path.exists():
            return None
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            return None

    def _cache_put(self, key: str, entry: dict[str, Any]) -> None:
        if not self._uses_cache:
            return
        path = self.cache_dir / f"{key[:2]}" / f"{key}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(entry, ensure_ascii=False, indent=2, sort_keys=True), encoding="utf-8")
        tmp.replace(path)

    def _record(self, stage: str, outcome: CallOutcome) -> None:
        totals = self._stage_totals.setdefault(
            stage,
            {
                "calls": 0,
                "cache_hits": 0,
                "input_tokens": 0,
                "output_tokens": 0,
                "cost_usd": 0.0,
                "latency_ms": 0.0,
            },
        )
        totals["calls"] += 1
        totals["cache_hits"] += 1 if outcome.cache_hit else 0
        totals["input_tokens"] += outcome.usage.input_tokens
        totals["output_tokens"] += outcome.usage.output_tokens
        totals["latency_ms"] += outcome.latency_ms
        totals["cost_usd"] += outcome.cost_usd or 0.0
        if self.events is not None:
            self.events.emit(
                stage,
                "deck_run",
                kind="gemini_call",
                prompt=f"{outcome.prompt}_v{outcome.prompt_version}",
                model=outcome.model,
                cache_hit=outcome.cache_hit,
                attempts=outcome.attempts,
                latency_ms=outcome.latency_ms,
                **outcome.usage.as_dict(),
                cost_usd=outcome.cost_usd,
            )
