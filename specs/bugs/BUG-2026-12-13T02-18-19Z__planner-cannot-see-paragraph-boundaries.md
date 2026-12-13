# BUG-2026-12-13T02-18-19Z — planner cannot see paragraph boundaries; stage-3 planning dies on articles of every length

**Date:** 2026-12-13
**Severity:** high
**Priority:** P1 (dominant failure class of the backup content pipeline: 0 published decks in 17 loop attempts)
**Scope:** `riffle-pipeline/src/riffle/wiki/models.py` (`Article.numbered_lines`), `riffle-pipeline/src/riffle/prompts/planner.v1.md` → new `planner.v2.md`, `riffle-pipeline/src/riffle/deck/models.py` (`ArticleSpan.from_article` SpanError)
**Status:** fixed — 2026-12-13, branch fix/planner-paragraph-boundaries
**Story:** fix/planner-paragraph-boundaries

## Symptom

Stage 3 planning dies with `planner v1 failed after 4 attempts: range
X..Y spans more than one paragraph` on articles of EVERY length — long
(Cleopatra, 470 sentences), mid-length (Great Fire of London, 258), and
short multi-paragraph ledes alike. The loop ledger
(`riffle-pipeline/out/loop/ledger.json`, gitignored) showed **0 published
decks in 17 attempts since 2026-11-23**: mary-queen-of-scots,
battle-of-plum-point-bend, little-nemo-1911-film, the-sinking-of-the-
lusitania, Conformity Gate (second pass), Cleopatra 4/4, Great Fire 4/4,
Jesus attempts 2-3. Short single-paragraph articles plan fine (Antiochus
XI, 65 sentences — 15 cards, stages 3-7 passed), which is why the failure
looked like a "long article" problem when it was not.

This is the difference between a loop that dies at stage 3 and a loop that
publishes; it blocks the DC1 repair (owner decision 2026-12-11,
`docs/AUDIT_REPORT.md` §5.3).

## Root cause

One sentence: **three pieces of the reject-and-retry design did not fit
together — the validator enforces a rule the planner cannot see, in a
rendering that hides it, with feedback that does not localize it.**

1. **The validator is correct.** `deck/models.py` `ArticleSpan.from_article`
   requires a card to sit in one paragraph of one section (the "single
   breath" product rule); `deck/plan.py` `check_plan` turns violations into
   `SchemaViolation`s inside the Gemini call, `genai.py` retries up to
   `gemini.retry.max_attempts` (4), then the build dies at stage 3.
2. **The planner never saw the boundaries.** `wiki/models.py`
   `numbered_lines()` rendered `## Section` headers and `[Snn] text` lines;
   within a section, paragraph breaks were invisible. Evidence: Cleopatra
   range 109..110 = S109 (para 2) → S110 (para 3), same section
   "Relationship with Julius Caesar" — a boundary the rendering did not
   show. The system prompt (`planner.v1.md`) listed the rejection reasons
   (nonexistent sentence, overlap, max-sentence limit) but omitted the
   paragraph rule — the one that actually fires.
3. **The retry feedback could not localize the boundary.** `genai.py`
   `_with_correction` appended "Your previous reply was rejected: range
   109..110 spans more than one paragraph" — the model was not told WHERE
   the boundary was, so attempts kept guessing (Cleopatra attempt 3 range
   98..100, attempt 4 range 109..110 — different ranges, same violation).

`check_plan`'s own comment states the design intent the broken pieces
defeated: "the model is told what it did wrong and gets another try,
instead of the whole run dying on a plan that was one boundary away from
legal."

## Origin

Design, not regression: the paragraph rule and the retry loop shipped
together (phases 2-3 of the pipeline build), but the planner-facing
rendering was written to group by section only, and the prompt's rejection
list was written before the paragraph rule was the dominant rejection.
The defect only became visible once the loop ran at volume — 17 attempts,
0 publications, every attempt the same failure class.

## Fix

Minimal, three pieces — the validator itself is NOT weakened:

1. `wiki/models.py` `numbered_lines()`: render a blank line between
   consecutive sentences whose `(section_index, para_id)` group changes
   within a section. Section-heading separators are unchanged; a
   one-paragraph section gains nothing. Consumers: the planner-prompt
   variable (`deck/plan.py`), `cli.py` fetch display, and the
   `TestPrompt` fixture rendering — no fixture change was needed because
   the `test_plan.py` ARTICLE fixture has one paragraph per section (the
   existing tests pin exactly that, and a new control test keeps it true).
2. New `prompts/planner.v2.md` — version bumped, `planner.v1.md` untouched
   (prompts/README.md: contents hash into the Gemini cache key; the loader
   picks the highest version). Adds the paragraph rule to the rejection
   list and states that paragraphs within a section are separated by blank
   lines. Everything else is identical. `tests/test_cli.py` doctor pins the
   version set, updated on purpose for the planner bump.
3. `deck/models.py` `ArticleSpan.from_article` SpanError: localize the
   boundary — name the first sentence on each side and the section, e.g.
   "range 109..110 spans more than one paragraph: S109 sits in paragraph 2
   of 'Relationship with Julius Caesar', S110 starts paragraph 3 of
   'Relationship with Julius Caesar' — keep a card inside one paragraph".
   This is the retry feedback `check_plan` was designed to deliver.

Not in scope (deliberately not bundled): weakening the paragraph rule;
judge/repair prompt changes (stage-6 repairs succeeded on Antiochus — no
evidence they need it); raising `gemini.retry.max_attempts`; the
over-sentence-limit planner flake (Jesus attempt 4: its feedback is
already actionable); anything in `server/` or `src/` (app side).

## Verification (RED/GREEN)

New tests pinning the contract:

- `tests/test_plan.py::TestNumberedLines` — a blank line renders between
  paragraphs of one section; a one-paragraph section gains no blank lines
  (control); section headings undisturbed (control).
- `tests/test_plan.py::TestPrompt` — the planner prompt is on version 2
  and states the paragraph rule plus where the boundaries are visible.
- `tests/test_deck_models.py::TestSpans` — the SpanError names the
  boundary sentences, paragraph numbers, and section, for both an
  intra-section paragraph boundary and a section-crossing range.

- **RED (pre-fix, working tree on main-based branch before the code
  change):** `env -u PYTHONPATH uv run --frozen python -m pytest` over the
  five contract tests → **5 failed** (rendering had no paragraph break;
  prompt on v1 with no paragraph rule; SpanError message carried no
  localization), 2 controls passed as expected.
- **GREEN (post-fix):** targeted `tests/test_plan.py tests/test_deck_models.py`
  → **71 passed**; full suite `python -m pytest -q` → **558 passed, 0
  failed**; `ruff check .` → **All checks passed**.
- No live loop build was run (Gemini quota is shared with the deployed
  app; the operator re-runs the loop after landing). The contract gate is
  the unit tests: the paragraph rule is enforced by
  `ArticleSpan.from_article`, which is unchanged in behavior — only its
  message — and the rendering/prompt changes are what the tests pin.

## Notes

- `pytest` is not a console script in the riffle venv; the suite runs via
  `env -u PYTHONPATH uv run --frozen python -m pytest -q` (the `env -u`
  guards against an agent-injected `PYTHONPATH` that breaks the venv's
  pydantic, observed 2026-12-12).
- The v2 prompt still advises pulling in the sentence before a
  pronoun-opening sentence; the paragraph rule now explicitly overrides it
  at a blank line. If stage-3 failures persist after the operator's rerun
  with a different signature, the ledger's `planner v2 failed` message will
  now carry the localized boundary and can be diagnosed directly.