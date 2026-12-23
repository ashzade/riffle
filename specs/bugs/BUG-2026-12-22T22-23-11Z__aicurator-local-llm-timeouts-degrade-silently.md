# BUG-2026-12-22T22-23-11Z — AiCurator local-LLM timeouts degrade silently to deterministic fallback

**Date:** 2026-12-22
**Severity:** medium
**Priority:** P2
**Scope:** `server/aiCurator.ts` (local adapter + `curateArticleWithAi` retry classification), `tests/aiCuratorLocal.test.ts`, `tests/aiCuratorFallback.test.ts`
**Status:** fixed — 2026-12-22, branch `riffle-riffle-ops/t_cd0ddfb1-fix-aicurator-local-llm-timeouts-retry-t` (Story: t_cd0ddfb1)
**Story:** t_cd0ddfb1

## Symptom

Local LLM curation (`AI_CURATION_LOCAL_URL`, oMLX) timed out and silently degraded
to deterministic fallback: `deterministic fallback: llm_error:The operation was aborted due to timeout`
observed live for "Aquatic ape hypothesis" and "Kryptos". The local model measured
57s idle / 88s contended for ~1,200 tokens (~14–21 tok/s, `reasoning_tokens` ~1197).

## Root cause

1. `DEFAULT_LOCAL_TIMEOUT_MS` was 120_000 — under the contended ~88s + prompt
   overhead for a reasoning model burning most tokens on hidden reasoning.
2. `isRetryableStatusError` only retried HTTP 5xx. An `AbortSignal.timeout()`
   `AbortError` ("The operation was aborted due to timeout") was treated as
   terminal, so the existing backoff retry never ran.
3. No reasoning suppression was sent: the backend defaulted to effort `xhigh`.

## Live probe (2026-12-22, `127.0.0.1:8000`)

`GET /v1/models`: `meta-models/Muse-Glimmer-1.5-30B-GGUF:INT4-Q4_K`,
`reasoning.thinks=true`, efforts `["low","medium","high","xhigh"]`, default `xhigh`
— no `"none"` listed. Tiny `chat/completions` probes (`max_tokens: 8`):

| Field | HTTP | Result |
|---|---|---|
| `reasoning_effort: "none"` | 200 | `reasoning_tokens: 0`, content `"Hi!"` — **accepted, suppresses** |
| `chat_template_kwargs: {enable_thinking: false}` | 200 | `reasoning_tokens: 0` — also accepted |
| `think: false` | 200 | `reasoning_tokens: 5`, content `null` — accepted but did **not** suppress |
| `reasoning_effort: "low"` | 200 | still reasoned (`reasoning_tokens: 5`) |

Fix sends `reasoning_effort: "none"` only (verified acceptance, not assumed from
the `/v1/models` efforts list). The existing HTTP-400 fallback retry now drops
both `response_format` and `reasoning_effort` for backends that reject either.

## Fix

- `DEFAULT_LOCAL_TIMEOUT_MS` 120_000 → 300_000 (still under the 600_000 cap;
  `AI_CURATION_LOCAL_TIMEOUT_MS` env override behaviour unchanged).
- `isRetryableStatusError` now also treats `AbortError`/`TimeoutError` names and
  abort/timeout messages as retryable, using the existing exponential backoff
  (retry, then graceful fallback — never a throw).
- Local adapter sends `reasoning_effort: "none"` on every chat completion,
  dropped only on the 400 retry.

## Verification

- `tests/aiCuratorLocal.test.ts` + `tests/aiCuratorFallback.test.ts`: 11/11 pass
  (new: timeout retried once then graceful fallback; adapter asserts
  `reasoning_effort: "none"` on the first attempt and its absence on the 400 retry).
- `npm run typecheck` clean; `npm run lint` 0 errors (1 pre-existing warning).
