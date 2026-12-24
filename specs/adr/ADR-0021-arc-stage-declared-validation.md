# ADR-0021 — LLM-declared arc stage with one repair retry

Status: Accepted | Date: 2026-12-23 | Numbered: 0021 | Story: t_0e023588 | Supersedes: — (amends the positional arc stamping in ADR-0020)

## Context — what was true in the repo when this decision was recorded

- ADR-0020 made the LLM's returned fact order final on the AI-curated path, but `arcStage` was still stamped positionally/keyword-derived in `validateLlmFacts` (`server/contentPool.ts`), so the published stage did not reflect the curator's declared narrative role.
- The prompt already asked for a narrative arc and forward chronology, but nothing validated the result; a backwards or stage-incoherent deck published silently.

## Decision

1. The curation response schema requires an `arcStage` (`background` | `event` | `outcome`) per fact, and prompt rule 6 requires stages to be non-decreasing, include at least one `event`, never start with `outcome`, and keep explicit years non-decreasing.
2. `validateArcOrder` (`server/aiCurator.ts`) checks the declared arc after grounding and the minimum-fact check: missing/invalid stage, decreasing rank, first fact `outcome`, no `event`, or explicit first-year regression (undated facts interleaved freely).
3. A violation triggers exactly one repair retry: the adapter is re-called once with the original prompt plus a repair instruction naming the specific violation, then parse → grounding → length → arc validation re-run. A second violation falls back to the deterministic deck (`usedLlm: false`, `fallbackReason: 'arc_order_invalid'`, no throw). The transport-retry loop (`maxRetries`) is unchanged and separate. `skip: true` returns before arc validation.
4. `validateLlmFacts` preserves a present, valid declared `arcStage` instead of positional stamping, falling back to ADR-0020 positional stamping only when absent/invalid.

## Consequences

- Downstream consumers (`archiveDeck`, `feedService`) see the curator's validated declaration rather than a heuristic re-derivation.
- One extra adapter call at most per invocation; persistent arc violations degrade to the deterministic deck rather than publishing an incoherent arc.
- The curator must now declare a stage for every fact; omissions count as violations, not as "unspecified".

## Alternatives considered

- **Re-sort or heuristic gate.** Rejected: ADR-0020 established that re-sorting discards editorial intent; a heuristic cannot recover the curator's intended role.
- **No retry.** Rejected: a single misordered fact is cheap to fix and most violations are transient declaration errors.
- **Retry until valid.** Rejected: unbounded retries burn quota and can loop forever; exactly one repair keeps cost bounded and the fallback deterministic.
