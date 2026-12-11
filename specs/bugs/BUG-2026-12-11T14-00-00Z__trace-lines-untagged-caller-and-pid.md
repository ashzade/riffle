# BUG-2026-12-11T14-00-00Z — resolution trace lines carry no caller tag and no pid, so the log cannot attribute its own lines

**Date:** 2026-12-11
**Severity:** medium
**Priority:** P2
**Scope:** `server/mediaResolver.ts` (`appendResolutionTraceLog` — the single writer), `server/types.ts` (`MediaTrace`), `scripts/media-funnel-report.ts`, `logs/media_resolution.jsonl`
**Status:** fixed — 2026-12-11, branch fix/trace-caller-tagging (RED: caller/pid `undefined` on both call paths → GREEN: 2/2 in tests/traceCallerTagging.test.ts)
**Story:** fix
**Origin:** follow-up chore implementing the landed recommendations of BUG-2026-12-11T12-56-00Z (tag trace lines by caller) and BUG-2026-12-11T04-22-00Z (pid/runId per log line)

## Symptom

Every line in `logs/media_resolution.jsonl` is written by one of two call paths
in `server/mediaResolver.ts` with no distinguishing field:

- `resolveMediaForCard()` — the real card resolver (hook / interactive).
- `searchMediaCandidates()` — the ranked candidate-list search used by the gap
  engine's fact/chapter fills (`server/mediaGaps.ts`) and by content-pool
  gap-filling (`server/contentPool.ts`). It shares the same log via the same
  writer.

Because the gap engine's searches are structurally low-yield (they retry
already-empty slots, skip video adapters, and exclude used media), ~90% of
post-Nov-21 lines are gap-search churn. The headline text_dominant% metric
therefore measures log composition, not resolver health — it "surged" from
7–14% to 54–85% with no resolver regression (proven in
BUG-2026-12-11T12-56-00Z §1–§2). Separately, several dev instances share
`logs/` and `data/`, and without a pid the lines cannot be attributed to a
writer (BUG-2026-12-11T04-22-00Z §2 caveat: chains inferred from periodicity,
not directly).

## Root cause

`appendResolutionTraceLog()` stamps only `ts` on each line
(`server/mediaResolver.ts`); the trace object it serializes
(`MediaTrace` in `server/types.ts`) has no caller or process field, and no
call site supplies one. Both call paths therefore produce indistinguishable
lines.

## Fix (additive fields, stamped at the single writer)

1. `server/mediaResolver.ts` — `appendResolutionTraceLog(trace, caller)` now
   takes a required `caller: 'resolver' | 'gap-search'` and stamps
   `caller` + `pid: process.pid` on the JSON line itself. The parameter is
   required (no default), so any future writer path must declare its identity.
   The two call sites pass their path tag: `finish()` in
   `resolveMediaForCard` → `'resolver'`; `searchMediaCandidates` →
   `'gap-search'` (this tag also covers content-pool fills, which route
   through the same search writer — the writer sits inside the search, so the
   two are not distinguishable at the log layer without deeper plumbing).
2. `server/types.ts` — `MediaTrace` gains optional `caller` / `pid` fields,
   documented as writer-stamped and never present on the compact trace
   persisted on a card (the writer stamps them on the log line only;
   `truncateTrace()` output on cards is unchanged).
3. `scripts/media-funnel-report.ts` — 8-line "By caller" tally next to the
   outcome distribution; pre-fix lines with no tag aggregate as `untagged`,
   so the report keeps working unchanged on historical logs (additive fields
   only; no existing output removed).

No config layers, no new abstractions, no change to the log's schema for
readers that ignore the new fields (`server/sourceOutcomes.ts` and the funnel
report parse named fields only).

## Test

`tests/traceCallerTagging.test.ts` (node:test + tsx, per the
tests/youtubeGateRejections.test.ts pattern — cascade fetches stubbed to
benign 404s):

- `resolveMediaForCard` → the appended line carries `caller: 'resolver'` and
  `pid === process.pid`.
- `searchMediaCandidates` → the appended line carries `caller: 'gap-search'`
  and `pid === process.pid`.
- RED confirmed on the pre-fix writer (both assertions `undefined`), GREEN
  after: 2 pass / 0 fail.

Preflight: `npm run typecheck && npm run lint && npm test` — see the commit /
land record.

## How to tell the lines apart (for analysts)

Every line written after this fix carries:

```json
{"ts":"…","caller":"resolver","pid":33009,…}
{"ts":"…","caller":"gap-search","pid":33009,…}
```

- `caller: 'resolver'` — a real card resolution; only these should feed
  resolver-health metrics (text_dominant%, tier mix, video share).
- `caller: 'gap-search'` — candidate searches for gap fills (gap engine +
  content-pool fills); treat as fill-churn, not resolver verdicts.
- Lines with no `caller` field predate this fix; classify them with the
  step-signature heuristic from BUG-2026-12-11T12-56-00Z §1 (≥2 commons steps
  = resolver-style, exactly 1 = gap-search-style).
- `pid` attributes each line to the writing process, so concurrent instances
  sharing `logs/` are separable per line.
- `npm run media:funnel` prints a "By caller" split automatically.

## Explicitly out of scope

- Bounding the gap retry loop / persisting attempt history across instances
  (BUG-2026-12-11T12-56-00Z rec 2–4).
- Distinguishing gap-engine from content-pool fills within `'gap-search'`
  (would require threading caller identity through `searchMediaCandidates`
  options; no metric needs it today).
- `runId` (a per-boot uuid) — `pid` covers the sibling ticket's attribution
  need at zero cost; a runId adds lifecycle state for no current consumer.

## Evidence index

- `server/mediaResolver.ts` — `appendResolutionTraceLog` (single writer),
  `finish()` in `resolveMediaForCard`, `searchMediaCandidates` tail.
- `server/mediaGaps.ts:573`, `server/contentPool.ts:2676` — the two callers
  of `searchMediaCandidates`.
- `scripts/media-funnel-report.ts` — consumer; "By caller" tally.
- `specs/bugs/BUG-2026-12-11T12-56-00Z__textdom-surge-nov21-gap-engine-trace-mix.md`
  — rec 1 (caller tag).
- `specs/bugs/BUG-2026-12-11T04-22-00Z__daily-ingest-volume-collapse-dec-5.md`
  — rec 2 (pid/runId).