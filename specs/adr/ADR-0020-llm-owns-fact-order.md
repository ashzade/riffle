# ADR-0020 — The LLM's returned fact order is final on the AI-curated path

Status: Accepted | Date: 2026-12-23 | Numbered: 0020 | Story: owner-approved decision 2026-12-23 (riffle-ops brief `brief-adr0020-llm-order.md`) | Supersedes: — (amends the LLM-path re-sort in `docs/v2/phases/phase_2.md` task 1; the fallback deck's source-order claim there remains authoritative)

## Context — what was true in the repo when this decision was recorded

- **LLM facts were re-sorted twice:** `fetchWikipediaCard` mapped `aiResult.facts` to `RiffleFact`, then `reorderFactsToSourceOrder` re-anchored them by `sourceCandidateIndex` source order, then the unconditional `orderFactsChronologically` re-sorted by arc stage and year. The LLM's prompt rule 6 (`server/aiCurator.ts:173`) already asked for narrative-arc / forward-chronological order — an instruction the code then overrode.
- **The deterministic fallback was already chronology-ordered:** the unconditional `orderFactsChronologically` call applied to `pipeline.selected` as well, so the fallback deck's arc/chronology behaviour was never broken.
- **The 2026-12-13 narrative-arch audit's "chronology unwired" claim is stale:** chronology was wired at `server/contentPool.ts:1139` (pre-change numbering) for both paths. This ADR records that correction; the audit document itself is left unedited.
- **Downstream consumers read `arcStage`:** `archiveDeck` and `feedService` consume the stamped stage; any ordering change must stamp it without re-sorting the LLM path.

## Decision

1. On the AI-curated path (`usedLlm && facts.length >= MIN_FACTS`), the LLM's returned fact order is the final published order. No `reorderFactsToSourceOrder` and no `orderFactsChronologically` call applies to LLM-curated cards.
2. Before mapping to `RiffleFact`, each fact's `sourceCandidateIndex` is validated (`validateLlmFacts`, `server/contentPool.ts:492`): integer, in range of `pipeline.shortlisted`, unique across the card. Failures are dropped (logged with the drop count); if fewer than `MIN_FACTS` survive, the deterministic fallback takes over.
3. Kept LLM facts get `arcStage` stamped from their position in the LLM order via `classifyArcStage` + the shared `positionalStage` prior (`server/chronology.ts`), preserving downstream consumers without reordering.
4. The deterministic fallback deck keeps its current ordering untouched: `pipeline.selected` mapped, then `orderFactsChronologically` (`server/contentPool.ts:1174`). `reorderFactsToSourceOrder` and `orderFactsChronologically` remain exported and tested.

## Consequences

- The LLM is now accountable for narrative order: prompt rule 6 (`server/aiCurator.ts:173`) is sharpened to state the response order is the final published order. Grounding, labelling, and media assignment are unchanged.
- A malformed anchor no longer silently re-anchors via token overlap on the LLM path; it drops the fact, and enough drops degrade the card to the deterministic deck rather than publishing a short deck.
- `validateLlmFacts` is the single validation/stamping seam; tests live in `tests/aiCuratorOrder.test.ts`.

## Alternatives considered

- **Keep source-order re-sort only.** Rejected: source order is article-section order, not necessarily narrative order, and it still discarded the LLM's editorial sequencing.
- **Keep chronology re-sort only.** Rejected: a keyword/year heuristic cannot recover editorial intent the LLM already produced; it is the wrong tool once a curator owns the order.
- **Trust LLM order with no validation.** Rejected: an out-of-range or duplicate anchor would corrupt downstream candidate references; validation is cheap and the fallback already exists.
