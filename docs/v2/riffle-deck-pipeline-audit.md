# Audit: `riffle-deck-pipeline` Spec vs. Current Implementation

**Date:** 2026-11-24  
**Reference Spec:** `docs/v2/riffle-deck-pipeline.md` (and bridge notes in `docs/v2/riffle-deck-app-bridge.md`)  
**Scope:** Python deck pipeline (`riffle-pipeline/`) and Node/TypeScript app bridge (`server/deckPipeline/`, `server/contentPool.ts`, `server/archiveDeck.ts`, `src/services/feedService.ts`, `Dockerfile`, `.github/workflows/ci.yml`)

---

## Executive Verdict

The architecture cleanly separates the hermetic Python pipeline (`riffle-pipeline/`) from the Node/TypeScript app bridge (`server/deckPipeline/`, `src/services/feedService.ts`), enforces the spec's core **verbatim-by-index** guarantee (Hard Constraints 1–2), implements the isolated no-lookahead reader re-check (`judge.py`), maintains an append-only JSONL event log plus the counterfactual §9.2 diagnostic (`diagnostics.py`), and protects imported decks from app-side re-chunking via `metadata.deckProvenance: 'riffle-pipeline'`.

However, **the implementation is not yet bug-free or production-complete**:
1. **A hard validator/config deadlock (`E-CARD-006`)** blocks truncation and 8–11 card repaired decks from publishing.
2. **A deterministic lede edit/replay contradiction (`E-LEDE-004` vs `E-CARD-901`)** and colliding `E-LEDE-*` rule IDs cause validation failures when lede pronoun replacement fires.
3. **The repair loop bypasses Stage 5 judge vetoes** via `_corroborated()` / `kept_despite_complaint`.
4. **Stage 9 logging & metrics have accounting bugs** (premature `deck_outcome` rows mid-build, index-collision overwrites in `dropped_cards`, `--since` ignored on `--sample`/`--by`, cache-key `revision=""` in diagnostics, stale prompt strategy/code names).
5. **Pre-existing CI failures (`npm run typecheck` fails on `tests/v1Alignment.test.ts`)** and **app/deployment gaps** (missing `scripts/setup-riffle-pipeline.sh`, Postgres archive provenance loss, Docker runtime omission of `riffle-pipeline/`).

---

## 1. Spec Coverage Matrix

| Spec Section | Status | Implementation Notes |
|---|---|---|
| **Hard Constraints 1–2** (index-only reconstruction, 1–3 sentences, ascending non-overlapping) | **Implemented** | `StrictModel` (`extra="forbid"`) in `plan.py`, `ArticleSpan.from_article` in `models.py`, and `E-CARD-001..004`/`013` in `validate.py`. |
| **Hard Constraint 3** (Card 1 intro at S1 or usable equivalent) | **Partial** | `plan.py:139` & `validate.py:595-603` strictly require `S1` with no plain-text unusable-S1 skip fallback; `E-CARD-009` checks subject mention. |
| **Hard Constraint 4** (Reader test: entities, pronouns, definites, connectives, fragments) | **Partial / Buggy** | Connectives (`E-CARD-005`), pronoun flags (`W-CARD-021`), definites (`W-CARD-022`), and fragments (`E-CARD-011`) exist, but `spaCy` is optional/uninstalled, `judge.v1.md:38` contradicts same-card pronouns on Card 1, and `repair.py` can publish judge-rejected cards. |
| **Hard Constraint 5** (No references to skipped material) | **Implemented (LLM)** | Handled by Stage 5 judge (`judge.py`) and Stage 6 repair loop (`REFERENCES_SKIPPED_MATERIAL`). |
| **Stage 1: Topic curation** | **Partial** | Pluggable `CategorySource` (Featured, Good) + `PageviewsSource` (`curation/sources.py`), pre-filter (`fetch.py:239-250`), Flash scoring + `article_type` (`curation/score.py`). No `Category:Living people` prefilter in Python despite `docs/v2/riffle-deck-app-bridge.md:120`. |
| **Stage 2: Fetch & clean** | **Buggy (`E-LEDE-004`)** | `pysbd` segmentation (`sentences.py`), section images + attribution (`fetch.py`), `clean_lede` (`lede.py`). Opening-pronoun substitution (`E-LEDE-004`) breaks `replay_edits` (`E-CARD-901`). |
| **Stage 3: Deck planning** | **Model divergence** | Structured schema, `temperature: 0.3`, numbered sentences + `hard_rules` partial (`plan.py`), but `pro_model` is `gemini-3.6-flash` in `config/default.yaml:10` rather than a Gemini Pro model. |
| **Stage 4: Deterministic validators** | **Buggy (`E-CARD-006`)** | `validate.py` implements checks cleanly, but `E-CARD-006` enforces `target_min_cards: 12` as a hard error, breaking `publishing.min_final_cards: 8` and `min_cards_after_truncation: 5`. Also falls back to regex fragment detection when `spaCy` is absent. |
| **Stage 5: LLM reader-test judge** | **Implemented (minor prompt conflict)** | Whole-deck pass + isolated no-lookahead re-check (`judge.py`, max 12 isolated calls). `prompts/judge.v1.md:38` over-penalizes same-card pronouns in Card 1. |
| **Stage 6: Repair loop** | **Buggy** | Runs all 4 strategies in order (`extend_back`, `shift_start`, `insert_intro`, `drop`), max 3 rounds, full re-validation and re-judge. Flawed by `_corroborated()` keeping judge-failing cards, `E-CARD-006` blocking 5–11 card truncation/publish, and `_try()` returning `bool` (`True`). |
| **Stage 7: Deck quality pass** | **Model divergence** | 4 weighted scores (`arc`, `flow`, `hook`, `redundancy`) with review queue below `6.0` (`quality.py`). Config routes `role="pro"` to `gemini-3.6-flash`. |
| **Stage 8: Output & App Bridge** | **Mostly Implemented** | Document schema (`output.py`), strict TS parser + safety gate + pool write lock (`server/deckPipeline/`, `server/contentPool.ts`), `publishedDeckToStatementCards()` (`src/services/feedService.ts`). Gaps in Postgres archive round-trip, missing setup script, and Docker production delivery. |
| **Stage 9: Tracking & §9.2–9.5** | **Buggy** | Append-only JSONL (`tracking.py`), counterfactual diagnostic (`diagnostics.py`), `riffle report` (`metrics.py`, `cli.py`). Has cache-key `revision` bug, prompt drift (`rewrite_fixable.v1.md`), duplicate `deck_outcome` rows per `build`, dropped-card index collision, and `--since` gaps. |
| **Engineering Reqs & Tests/Acceptance** | **Partial** | Versioned prompts, cache, retries/cost tracking exist. However, no `golden-baseline.json` is recorded yet, no weekly snapshot automation exists, `npm run typecheck` fails on `main`, and the Node container lacks `uv`/`pytest` to execute Python tests locally. |

---

## 2. Detailed Findings — Correctness Bugs ("Implemented Properly?")

### P0 — Critical Logic & Gate Defects

1. **Config & Validator Deadlock (`E-CARD-006` breaks `min_final_cards` & truncation)**
   - `riffle-pipeline/config/default.yaml:86,132,135` sets `cards.target_min_cards: 12`, `publishing.min_final_cards: 8`, and `publishing.min_cards_after_truncation: 5`.
   - `riffle-pipeline/src/riffle/deck/validate.py:613-618` emits **`E-CARD-006`** (`severity="error"`, `rules.py:92`) whenever `deck.card_count < cards.target_min_cards` (12).
   - **Impact:**
     - In `repair.py:820-830`, truncation checks `if truncated is not None and not truncated.problems.errors:` — so any truncated deck with 5–11 cards hits `E-CARD-006` and is rejected into `"discarded"`.
     - In `repair.py:430`, `Repairer` allows drops down to `self.min_cards = 8`, and `cmd_publish` (`cli.py:947`) re-runs `validate_deck(deck, cfg)`. Any deck finishing with 8–11 cards fails `deck.problems.passed` and gets diverted to `"review_queue"` (`output.py:130-131`), making `min_final_cards: 8` and `min_cards_after_truncation: 5` unreachable.

2. **`E-LEDE-004` vs. `E-CARD-901` Self-Contradiction & `rules.py` ID Collision**
   - `riffle-pipeline/src/riffle/wiki/lede.py:230-241` replaces an opening pronoun on sentence 1 with `name` (e.g., `"He"` -> `"Kossuth"`) and logs `E-LEDE-004` with `removed="He"`.
   - `riffle-pipeline/src/riffle/deck/validate.py:55-71, 660-667` (`replay_edits`) only blanks covered spans to `" "` without inserting replacements. Whenever `E-LEDE-004` fires, `replayed` omits `name` and triggers **`E-CARD-901`** (`the edit log does not reproduce the cleaned sentence`), failing validation. (Replacing a pronoun with `name` also goes beyond Hard Constraint 1's verbatim extraction / spec Stage 2's deletion-only lede cleanup.)
   - Separately, `riffle-pipeline/src/riffle/rules.py:67-80` defines `E-LEDE-001`..`006` with completely different meanings (e.g., `E-LEDE-001` = pronunciation guide still present, `E-LEDE-004` = citation markers not removed, `E-LEDE-006` = leading meta sentence remains) than `lede.py:179-181`.

3. **Repair Loop Bypasses Judge Vetoes (`_corroborated` / `kept_despite_complaint`)**
   - `riffle-pipeline/src/riffle/deck/repair.py:640-661, 734-758`: `_drop()` refuses to remove any card whose failure came from `caught_by == "judge"` unless Stage 4 emitted a matching deterministic error or flag (`_corroborated()`).
   - When `extend_back`, `shift_start`, and `insert_intro` fail or are refused, `_try()` moves uncorroborated judge failures into `self.kept`, removes them from `self.failures`, and `_gate()` (`lines 780-781`) marks the deck **`"published"`** — shipping cards the reader-test judge explicitly rejected (failing the spec acceptance bar: *"zero unresolved pronouns or definite references"*).
   - Minor type bug in `repair.py:733`: `_try()` returns `True` (`bool`) instead of `"fixed"` despite its `-> str` return annotation (`line 671`).

4. **`tests/v1Alignment.test.ts` Fails `npm run typecheck` and `npm test`**
   - Observed running `npm run typecheck`:
     - `tests/v1Alignment.test.ts(7,21)`: `Module '"../server/contentPool.js"' has no exported member 'rankGroupsDeficitFirst'.`
     - `tests/v1Alignment.test.ts(307,314,321)`: invalid telemetry event literals `"MEDIA_LOAD_FAILED"` and `"MISSING_MEDIA_IMPRESSION"`.
   - Meanwhile, `npm run lint` passed (0 errors, 53 warnings) and `npx tsx --test tests/deckPipeline.test.ts` passed **34/34** subtests.

### P1 — Stage 9 Diagnostics, Event Log & Metrics Bugs

5. **Diagnostic Cache Always Misses `revision_id` & Prompt Has Strategy/Code Drift**
   - `riffle-pipeline/src/riffle/deck/diagnostics.py:285`: passes `revision=str(getattr(client, "revision", "") or "")` into `client.call(...)`. `GeminiClient` does not maintain a per-deck `.revision` attribute (while `diagnose()` already receives `deck`), so live §9.2 cache keys use `revision=""` instead of `deck.revision_id`.
   - `riffle-pipeline/src/riffle/prompts/rewrite_fixable.v1.md:21-22, 30-33, 39` references a nonexistent repair strategy (`truncate_subsection`) and legacy snake_case failure codes (`sentence_final_quote`, `sentence_too_long`, `non_sentence_fragment`, etc.) rather than `shift_start` / `extend_back` / `insert_intro` / `drop` and §9.1 codes (`OPENING_CONNECTIVE`, `OPENING_PRONOUN`, `INNER_PRONOUN`, `UNINTRODUCED_DEFINITE`, `UNRESOLVED_ENTITY`, `FRAGMENT`, `REFERENCES_SKIPPED_MATERIAL`, `RANGE_VIOLATION`).

6. **Premature / Multiple `deck_outcome` Events in `riffle build`**
   - Under one `run_id`, `cmd_plan` (`cli.py:550-563`) emits `deck_outcome` (`outcome="published"` when Stage 4 passes, before Stages 5–7 run), `cmd_repair` (`cli.py:718`) emits `deck_outcome`, `cmd_quality` (`cli.py:889`) emits `deck_outcome`, and `cmd_publish` (`cli.py:989`) emits `deck_outcome`.
   - If `riffle build` stops at `judge` or `quality`, `events.jsonl` retains a false `"published"` row for that `run_id`. Also `cmd_repair:721` records `cards_final=0` when `outcome.status == "review_queue"` even when `outcome.deck` has cards written to disk.

7. **Metrics & Report Aggregation Flaws (`metrics.py` & `cli.py`)**
   - **`metrics.py:206-209`:** `run.dropped_cards[int(index)] = _codes(row)` keys drops by runtime `card_index`. Because `Repairer` drops sequentially in a mutated deck, later dropped cards can reuse an earlier index and overwrite the previous entry, undercounting `card_drop_rate` and `dropped_cards`.
   - **`metrics.py:304-306`:** `median_final_cards` filters `run.outcome == "published"`, excluding `"truncated"` publishable decks.
   - **`cli.py:1311, 1392` (`cmd_report`):** `--sample` and `--by <key>` re-read `runs_from_events(rows).values()`, ignoring `--since`.
   - **`cli.py:619-628` vs. `tracking.py:111-131`:** `cmd_judge` emits `card_failed` using `card`/`codes` without `iteration`, whereas `tracking.py` defines `card_index`/`reason_codes`/`iteration`.

8. **Over-Strict Card 1 Clause in Judge Prompt**
   - `riffle-pipeline/src/riffle/prompts/judge.v1.md:38` instructs: *"Card 1 has no earlier cards, so any pronoun or definite in it is unexplained."* That conflicts with Hard Constraint 4, which explicitly permits pronouns whose referent appears earlier **in the same card** (e.g., sentence 2 of a multi-sentence Card 1).

---

## 3. Detailed Findings — Completeness & Delivery Gaps ("Implemented Fully?")

1. **Model Configuration Mismatch (`default.yaml:9-10`)**
   - Spec asks for Flash for scoring/judging and Pro for planning. `config/default.yaml:9-10` configures `flash_model: gemini-3.5-flash-lite` and `pro_model: gemini-3.6-flash` (so planning in `plan.py:171` and quality in `quality.py:178` run on `3.6-flash`, not a Pro model). Additionally, `curation/score.py:180` uses `role="flash"` (`3.5-flash-lite`), contradicting the comment in `default.yaml:6-7` stating curation uses `gemini-3.6-flash`.
2. **spaCy Dependency Parse Disabled by Default (`pyproject.toml:18-20`, `default.yaml:121`, `ci.yml:38-40`)**
   - `spaCy` is an optional extra (`nlp`) and omitted in `uv sync --frozen` CI runs, so Stage 4's fragment validator (`validate.py:332-357`) falls back to its conservative regex heuristic (`_verb_candidates`, `_has_subject`), allowing subtle syntactic fragments to pass Stage 4 unless caught later by the judge.
3. **Missing `Category:Living people` Prefilter in Python (`fetch.py:239-250`)**
   - `riffle-pipeline/src` does not fetch article categories or filter `Category:Living people` during curation/fetch (contrary to `docs/v2/riffle-deck-app-bridge.md:120`). Currently only the TypeScript import bridge (`server/deckPipeline/index.ts:432-447`) prevents living-person decks from entering the pool.
4. **Missing Golden Baseline & Weekly Automation**
   - `config/golden.yaml` (20 articles) and `riffle golden` are implemented, but no `golden-baseline.json` exists in `riffle-pipeline/config/`, and no scheduled workflow runs weekly `riffle report --snapshot` or golden checks.
5. **App Bridge & Production Container Delivery Gaps**
   - **Missing setup script:** `server/deckPipeline/buildLoop.ts:74` references `scripts/setup-riffle-pipeline.sh`, which does not exist in `scripts/`.
   - **Empty path in import report (`server/deckPipeline/index.ts:478`):** `report.imported.push({ path: '', ... })` leaves `path` blank instead of recording `filePath`.
   - **Archive round-trip drops provenance (`server/archiveDeck.ts:337-342`):** Documented `TODO` — permanent Postgres archive hydration drops `metadata.deckProvenance`, causing archived pipeline decks to be re-subjected to app-side filtering/trimming if loaded from Postgres instead of `contentPool.json`.
   - **Production runtime disconnect (`Dockerfile`, `server.ts:361-364`):** `Dockerfile` does not copy `riffle-pipeline/` (or `out/published/`), and production disables `DECK_AUTOREIMPORT` / `RIFFLE_LOOP` by default, so deployed containers only serve pipeline decks if pre-baked into `data/contentPool.json` or explicitly mounted and enabled.

---

## 4. Prioritized Plan of Recommended Changes

### Phase 1 — P0 Correctness & Gate Fixes (Unblock Clean Deck Publishing & CI)

1. **Decouple planning target count from publishing/truncation minimum (`validate.py`, `default.yaml`, `rules.py`, `repair.py`)**
   - Raise `E-CARD-006` only when `deck.card_count < publishing.min_cards_after_truncation` (or `min_final_cards` for non-truncated decks at `cmd_publish`), and emit a flag (e.g., `W-CARD-026` registered in `rules.py`) when between `min_final_cards` and `cards.target_min_cards` (12).
   - Ensure `repair.py:830` does not reject 5–11 card truncated decks via `E-CARD-006`.

2. **Fix `E-LEDE-004` / `E-CARD-901` & unify `rules.py` lede codes (`lede.py`, `validate.py`, `rules.py`)**
   - Either remove pronoun-to-name rewriting (`E-LEDE-004`) in `clean_lede` so Stage 2 remains strictly deletion-only (matching Hard Constraint 1), or record `replacement` on `EditRecord` and apply replacements inside `replay_edits()` (`validate.py:55-71`).
   - Align `rules.py:67-80` `E-LEDE-001..006` descriptions with the actual codes emitted by `lede.py`.

3. **Honor Stage 5 judge vetoes in `repair.py` & fix `_try()` return type**
   - Remove the `kept_despite_complaint` bypass for judge-failed cards in `repair.py:640-661, 734-758`: if all repair strategies fail on a judge-rejected card, drop it (if `card_count - 1 >= min_cards`) or trigger truncation / `review_queue` rather than marking the deck `"published"`.
   - Change `return True` at `repair.py:733` to `return "fixed"`.

4. **Fix broken TypeScript checks in `tests/v1Alignment.test.ts`**
   - Update `tests/v1Alignment.test.ts` to match current `server/contentPool.ts` exports and `TelemetryEvent` types so `npm run typecheck` and `npm test` pass green on `main`.

### Phase 2 — P1 Prompt, Telemetry & Metrics Fidelity

5. **Fix `diagnostics.py` revision key & align `rewrite_fixable.v1.md` / `judge.v1.md` prompts**
   - Pass `revision=deck.revision_id` from `diagnose()` into `assess(..., revision=deck.revision_id)` (`diagnostics.py:261-292, 337`).
   - Update `prompts/rewrite_fixable.v1.md` to reference actual strategies (`shift_start`, `extend_back`, `insert_intro`, `drop`) and §9.1 failure codes (`OPENING_CONNECTIVE`, `OPENING_PRONOUN`, `INNER_PRONOUN`, `UNINTRODUCED_DEFINITE`, `UNRESOLVED_ENTITY`, `FRAGMENT`, `REFERENCES_SKIPPED_MATERIAL`, `RANGE_VIOLATION`).
   - Clarify `prompts/judge.v1.md:38` so Card 1 allows pronouns/definites introduced earlier *within Card 1 itself* (Hard Constraint 4).

6. **Fix `events.jsonl` & `metrics.py` accounting**
   - In `cli.py` (`cmd_plan` / `cmd_repair` / `cmd_quality`), emit stage-level status or suppress intermediate `deck_outcome` rows during `cmd_build` so only the terminal outcome (`cmd_publish` or an aborting stage) writes `deck_outcome`. Pass `outcome.deck.card_count` when writing `"review_queue"` in `cmd_repair:721`.
   - Key `DeckRun.dropped_cards` by `(sentence_range)` or store a list of drop records in `metrics.py:209` so sequential drops never collide on runtime `card_index`.
   - Include `"truncated"` decks alongside `"published"` when computing `median_final_cards` (`metrics.py:305`), and apply `--since` filtering to `--sample` and `--by` in `cli.py:1311, 1392`.

### Phase 3 — P2 Completeness & Production Delivery

7. **Resolve model assignments & optional `spaCy` enforcement**
   - Decide whether `pro_model` should remain `gemini-3.6-flash` or move to an actual Gemini Pro model, and reconcile `curation/score.py` (`role="flash"`) with the comments in `config/default.yaml:6-7`.
   - Decide whether to enable `nlp` (`spacy` + `en_core_web_sm`) and `require_spacy: true` in production/CI so Stage 4 runs dependency-parse fragment validation per §4.

8. **Add `Category:Living people` early filter & clean up bridge/packaging gaps**
   - Fetch categories in `riffle/wiki/api.py` / `fetch.py` (`prop=categories`) and reject `Category:Living people` in `prefilter_reason()` so the pipeline does not spend ~140 Gemini calls building decks the TS safety gate will refuse.
   - Add `scripts/setup-riffle-pipeline.sh` (referenced by `server/deckPipeline/buildLoop.ts:74`) and fix `report.imported` `path` tracking in `server/deckPipeline/index.ts:478`.
   - Persist `deckProvenance` in `archiveStore` / `archiveDeck.ts` so Postgres-archived pipeline decks retain §8 exemption across restarts.
   - Bundle pre-published decks (or sync `out/published` into runtime storage with `DECK_AUTOREIMPORT=1`) in `Dockerfile`/deploy pipeline, run `riffle golden --record config/golden-baseline.json`, and wire `npm run deploy:check` + `ruff check` into `.github/workflows/ci.yml`.
