# ADR-0022 — Verbatim index-only curation, Hook + 3-Act arc, local context continuity, and 15-card app cap

Status: Accepted | Date: 2026-12-24 | Numbered: 0022 | Story: AiCurator audit remediation | Supersedes: tightening/paraphrase assumptions and partial-arc validation in ADR-0020 and ADR-0021; raises the app-chunked `MAX_FACTS` cap in ADR-0007 from 10 to 15 (ADR-0007, ADR-0020, and ADR-0021 remain intact on disk)

## Context — what was true in the repo when this decision was recorded

- `server/aiCurator.ts` instructed the LLM to *"select and lightly tighten 6 to 8"* facts, modeled paraphrased rewrites in few-shot examples, and accepted any rewrite passing loose token/number/entity overlap (`verifyFactGrounding`, `>= 0.55` containment). That contradicted `PRODUCT.md` authenticity positioning and the owner's verbatim-Wikipedia requirement.
- Card 0 (`hookSection.rawText`) was built mechanically from the lead summary in `server/contentPool.ts` before `curateArticleWithAi` ran, so the curator never selected an intrigue-focused hook.
- `validateArcOrder` (`server/aiCurator.ts`) checked non-decreasing `background | event | outcome` and required only one `event`; decks missing Act I (`background`) or Act III (`outcome`) passed, and `attempt.accepted.slice(0, 8)` ran *after* validation.
- Context/pronoun checks ran per card in isolation (`UNRESOLVED_OPENER_RE` at line start only; `findMidSceneContextJump` on sentence 0 only, disabled by any arbitrary capitalized token in `earlierInCard`) without checking cumulative local context from the hook or prior card.
- `runDeterministicPipeline` (`src/utils/snippetPipeline.ts`) truncated `shortlisted` to the top 20 candidates by surprise score, starving Act I setup and Act III resolution passages before the LLM saw them.
- `server/aiCurator.ts` re-sorted `candidates.slice(0, 20)` internally, did not reject duplicate `sourceCandidateIndex` values before arc validation, and its single repair retry bypassed `waitForRateLimitSlot`, `isAiCurationInCooldown`, and 429 cooldown opening.
- App-chunked decks were capped at `MAX_FACTS = 10` (`server/textUtils.ts`), which is tight for multi-act stories needing variable cards across Hook + Act I + Act II + Act III.

## Decision

1. **Verbatim index-only selection:** The curation response schema omits `text`. The LLM selects candidates strictly by `sourceCandidateIndex`, and the server hydrates prose verbatim from its immutable candidate table. `verifyFactGrounding` enforces exact verbatim equality (whitespace-normalized) as defense-in-depth, rejecting paraphrases.
2. **Hook + 3-Act arc completeness:** `curateArticleWithAi` accepts an optional verbatim `hook.sourceCandidateIndex` for Card 0 (falling back to the lead summary when omitted). Body cards must satisfy the 3-act rule using the persisted `ArcStage` values (`background` = Act I Setup, `event` = Act II Confrontation/Turn, `outcome` = Act III Resolution/Outcome): stages are non-decreasing, **all three acts have at least one card**, explicit anchor years never regress, and no body card overlaps Card 0.
3. **Strict local context continuity:** Every non-hook card must be understandable from itself, Card 0 (hook), or the immediately preceding card (`card[i - 1]`). `validateNarrativeContext` checks every sentence in each body card for unresolved pronouns, relative/demonstrative openers without local/prior referents, reactive mid-scene predicates (not silenced by unrelated capitalized words), and unintroduced definite anaphoric references; Card `i - 2` and earlier are outside the lookback window.
4. **Act-aware shortlist & canonical indexing:** `buildActAwareShortlist` selects up to 40 candidates balanced across early, middle, and late reading-order buckets plus top surprise hooks, sorted strictly by `sourceOrder`. Both `curateArticleWithAi` and `validateLlmFacts` validate unique integer indices against this exact presented order.
5. **App-chunked deck cap raised to 15:** `MAX_FACTS` in `server/textUtils.ts` increases from `10` to `15` (5 floor, 15 ceiling) so 3-act decks can allocate as many cards as necessary per act without post-validation slicing. Pipeline-published decks remain untouched (12–30 target, riding whole via `deckProvenance`). Validated AI-curated decks pass `keepAuthoredCards: true` to `standardizeFacts` so downstream assembly never splits, drops, or trims a validated 3-act arc.
6. **Hardened repair retry:** The single repair retry shares the rate-limit waiter, cooldown guard, 429 cooldown opening, and transient retry logic with the primary call, and sends every concrete validation failure back to the model.

**In scope:**
- `server/aiCurator.ts`, `server/contentPool.ts`, `server/textUtils.ts`, `server/chronology.ts`, `src/utils/snippetPipeline.ts`
- `PRODUCT.md` deck-bounds line and AI-curation description
- Tests covering verbatim selection, 3-act completeness, local context window, shortlist balance, repair retry resilience, and the `MAX_FACTS = 15` cap

**Out of scope:**
- Changing the Gemini model allowlist (`server/aiModels.ts`) or migrating off `generateContent`
- Changing `riffle-pipeline` card-count targets (12–30) or `ArcStage` enum values in Postgres/archive storage
- Rewriting accepted ADRs ADR-0007, ADR-0020, or ADR-0021

## Consequences

- Paraphrasing, invented numbers, and pronoun deletion on the AI-curated path are eliminated by construction.
- Decks missing Act I, Act II, or Act III, or containing unintroduced references outside `{card, hook, card[i-1]}`, never publish via the LLM path; after one repair retry they degrade to deterministic fallback with an explicit `fallbackReason`.
- Validated app-chunked decks may carry 5–15 body cards (+ hook + summary) instead of 5–10; callers and tests checking `MAX_FACTS` observe 15.

## Alternatives considered

- **LLM echoes verbatim text with substring verification.** Rejected: models drop commas or pronouns during copying, causing unnecessary fallback churn and extra output tokens.
- **Keep `MAX_FACTS = 10`.** Rejected by owner decision: 10 cards can be too tight for nuanced 3-act narratives needing multiple setup, escalation, and resolution beats.
- **Full-deck cumulative lookback (cards `0..i-1`).** Rejected by owner decision: horizontal swipe readers should only need the current card, the hook, or the immediately preceding card to follow the story.
