# ADR-0004 — Sensitive-subject policy: content-note tier wins over the phase-doc hard ban

- **Status:** Accepted
- **Date:** 2026-12-07
- **Story:** C2 ruling from the documentation audit (`docs/hermes/04-documentation-analysis.md` §3, finding C2; flagged "pin the ruling" in `docs/hermes/02-test-edge-case-matrix.md:239`). Owner ruled 2026-12-07: the content-note tier (option A).
- **Supersedes:** `docs/v2/phases/phase_0_master_index_execution_guide.md` Global Guardrail #2 ("no content-note exceptions") and the "Strict Violence/Atrocity/Death Exclusion" guardrail in `docs/v2/phases/phase_2_content_ingestion_narrative_ordering_strict_safety.md`. It does **not** amend the canonical commitment `docs/v2/riffle-new-vision.md` §6.3 — this ruling confirms it.
- **Method:** every `file:line` read from this repository at commit 79b46bc on `main`.

## Context

Two contradictory policies for violence/atrocity/death topics were both acted on:

- **Canonical commitment — the tier.** `docs/v2/riffle-new-vision.md:111` (§6.3): "topics involving violence, atrocity or death may be included only with a content note and no graphic imagery." Owner-confirmed in `docs/v2/v2-feedback.md:12` ("Replace the strict hard-ban … with a content-note tier plus strict suppression of graphic imagery") and Decision 1 (`docs/v2/v2-feedback.md:60-64`), which explicitly rejects "Keeping the blanket ban (fails the vision doc)".
- **Stricter plan-doc rule — the ban.** `phase_0_master_index_execution_guide.md:10` (guardrail #2) and `phase_2_content_ingestion_narrative_ordering_strict_safety.md:9`: "Zero topics categorized as violence, atrocity, or death (**no content-note exceptions**)." The phase docs are dated 2026-11-24 — five days *after* the confirmed decision (2026-11-19) and after the code implementing the tier (`server/eligibility.ts`, 2026-11-20). They trace to the "Riffle V1 Evolution Blueprint" (`phase_0:3`), which is not in the repo. No record exists of the owner re-confirming the stricter rule; the audit flagged the conflict as unresolved.
- **Shipped behavior implements the tier.** Advisory tier at `server/eligibility.ts:475-500`: violence/atrocity categories and mass-casualty disasters set `contentNote` + `sensitiveFlags`, with graphic-media suppression downstream. The narrow hard-ban list at `server/eligibility.ts:86-90`: serial killers, mass/school shootings, suicide/self-harm, pornographic/erotic content, sexual abuse/child abuse. Pinned by `tests/phase2.test.ts:45-67` (massacre/torture admitted with note; serial killer rejected) and `tests/v1Audit.test.ts:80-88`.
- **The ban was applied once, by hand.** `phase_7_launch_archive_scale_and_ops.md:63-67` retired "Sture Bergwall" (the Thomas Quick false-confession story) with `retireReason: 'safety_review_violence_text'` explicitly because "the strict guardrail (master index #2 … *no* content-note exceptions) wins". The retirement's only stated justification is the now-superseded guardrail.

## Decision

**Two-tier content safety is the standing policy: the hard-ban list is rejected unconditionally; every other violence/atrocity/death/mass-casualty topic is eligible with a structured `contentNote` and strict non-graphic media. The "no content-note exceptions" wording in the phase docs is superseded and must not be re-applied.**

Applies to:

- Ingestion eligibility (`server/eligibility.ts`), the archive safety sweep and stats (`scripts/safetySweep.ts`, `scripts/archiveStats.ts`), and any future content-source integration.
- Safety retirements/rejections: must cite the hard-ban list below or a graphic-media violation — never "violence/atrocity/death" as a category.

Does **not** apply to:

- The hard-ban list, which this ADR leaves unchanged: living-person biographies; serial killers; mass/school shootings; suicide/self-harm; pornographic/erotic content; sexual abuse/child abuse; graphic gore/nudity (vision §6.5).
- The "no graphic imagery" half of §6.3 — it remains fully in force (non-graphic images, or text-only cards when no safe image passes).

## Acceptance criteria (pin the ruling)

1. `tests/phase2.test.ts` ("admits factual historical violence with contentNote and rejects serial killers") and `tests/v1Audit.test.ts` pass unchanged — together they pin both tiers. Any change to either list must keep them green or update them in the same change.
2. No phase/plan/epic doc may reassert "no content-note exceptions" without a superseding ADR.
3. Any future move of a category between the ban list and the advisory tier gets a new ADR number — an accepted ADR is never edited to change its meaning (per `specs/adr/README.md`).

## Consequences

- The archive may contain sensitive-history topics served with a content note and non-graphic imagery (or text-only cards) — e.g. historical massacre, war-crime, and mass-casualty disaster topics.
- **Not true yet:** the "Sture Bergwall" retirement has **not** been undone by this ADR. Its justification was the superseded ban, so re-adjudication is pending the owner's content call. Note for whoever executes it: `npm run archive:safety -- --restore` only restores sweep retirements (`server/safetySweep.ts:134` — `retiredReason = 'safety_sweep'`); the review retirement (`safety_review_violence_text`) requires `archiveStore.restoreTopic(id)` (`server/archiveStore.ts:1143`) on the row found by title.
- The phase-7 archive-stats safety report stays flag-only ("never auto-retires") — unchanged.
- The dwell-weight ruling (ADR-0003) and the phase_3 supersession are unaffected; this record stands alone.

## Alternatives considered

- **Reinstate the hard ban (the phase-doc policy):** rejected — contradicts canonical vision §6.3 and the owner's confirmed Decision 1; would require rewriting the brand commitment, reworking `eligibility.ts` and its pinned tests, and retroactively invalidating every sensitive-history topic already admitted.
- **Narrower tier (move more categories — e.g. terrorism, war crimes — into the ban list):** deferred — no evidence the current split is wrong; can be adopted later as a new ADR amending the ban list without re-opening the tier question.
