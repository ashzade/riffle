# BUG-2026-12-13T03-08-22Z — planner section contract: the `(lead)` wall and markup-carrying titles

**Date:** 2026-12-13
**Severity:** high
**Priority:** P1 (dominant stage-3 blocker after the paragraph-boundaries fix: post-fix loop runs published 0 decks; every attempted article died at stage 3 on section-name rejections)
**Scope:** `riffle-pipeline/src/riffle/textutil.py` (new `clean_section_title`), `riffle-pipeline/src/riffle/wiki/wikitext.py` (`heading_title`), `riffle-pipeline/src/riffle/wiki/models.py` (`Article.numbered_lines`), `riffle-pipeline/src/riffle/deck/plan.py` (`check_plan`)
**Status:** fixed — 2026-12-13, branch fix/planner-section-contract
**Story:** fix/planner-section-contract

## Symptom

After the paragraph-boundaries fix landed (`3eded52`), the post-fix loop
runs (`riffle-pipeline/out/loop/20261213T024138Z-pass1/logs/`,
`20261213T025230Z*`, gitignored) published 0 decks. Every article attempted
died at stage 3 on `check_plan`'s section check, now that plans survive the
paragraph check:

- Conformity Gate, attempt 4 (FINAL): `unknown section(s) ['(lead)']` — no
  paragraph violations at all this pass; the `(lead)` wall alone killed it.
- Cleopatra, attempt 3: `unknown section(s) ['(lead)', '(lead)', '(lead)', '(lead)']`.
- Jesus, attempts 1 and 4: `unknown section(s) ['(lead)', ...]` — and also
  `Teachings and miracles`, which the validator rejected only because the
  article's stored title was
  `'<span class="anchor" id="Teachings and preachings"></span> Teachings and miracles'`.
  Cleopatra's section list carries the same class of artifact
  (`'Liberators' civil war<span class="anchor" id="..."></span>'`).

## Root cause

Two contract gaps between what the planner READS and what `check_plan`
ACCEPTS:

1. **The `(lead)` label is unnameable.** `Article.numbered_lines()`
   (`wiki/models.py`) renders an untitled lead section as `## (lead)`
   (`f"## {current or '(lead)'}"`). `check_plan` (`deck/plan.py`) validated
   `chapter.section` against `{section.title for section in article.sections}`
   — the lead section's title is `''`, so `'(lead)'` was never valid. The
   check skips empty values, so `''` would pass, but nothing in the prompt or
   the rendering tells the model that; the only string it sees is `(lead)`.
   `(lead)` was already the established display label elsewhere
   (`deck/models.py` `_paragraph_position`: `sentence.section or '(lead)'`),
   which is why the model kept proposing it.
2. **Titles the model reads carry display markup it will clean away.**
   `sentence.section` IS `section.title` (`wiki/sentences.py:152`), and some
   titles retain raw heading markup from the parser: `heading_title`
   (`wiki/wikitext.py`) ran `tidy(strip_templates(strip_links(title)))` but
   never stripped HTML tags, so
   `<span class="anchor" id="..."></span>` artifacts reached the stored
   title. The model naturally normalizes what it reads; the validator
   rejected the normalized form.

Why this surfaced now: `check_plan` runs the card-span checks before the
section check, so pre-fix runs died on paragraph violations first and never
reached the section wall. `3eded52` moved plans past paragraph; the section
contract is the next gate. No existing check was weakened — the fix makes
the contract consistent, not looser.

## Fix

One canonical form, established at parse time and enforced at both contract
boundaries, via a single helper `textutil.clean_section_title()` (strip HTML
tags, collapse whitespace):

1. **Parse time — `wikitext.heading_title`** wraps its result in
   `clean_section_title`. Chosen over render+validate-time-only because
   `Section.title` / `sentence.section` have other consumers that need the
   same form: `chapter_image` (`deck/output.py`) matches
   `ImageRef.section` against `chapter.section`, and the stage-7 arc score
   (`deck/quality.py`) compares `card.span.section` against the section
   titles. Canonicalizing at the source keeps all of them consistent with
   one change; render+validate-time canonicalization would have left
   image matching broken for markup-carrying articles.
2. **The planner's view — `Article.numbered_lines`** renders
   `clean_section_title(current) or '(lead)'`, so a stale `article.json`
   fetched before the fix still renders clean (idempotent on fresh data).
3. **The validator — `check_plan`** builds its valid set from
   `clean_section_title(section.title)`, drops empty titles, and adds the
   `'(lead)'` alias exactly when an untitled section exists (`"" in
   titles`) — mirroring the rendering condition, so the set and the rendered
   headings agree by construction. The rejection message now lists the
   accepted (clean) names, previously polluted with `''` and raw markup.

Downstream trace for `chapter.section` (why the `'(lead)'` label is safe):
`chapter.section` flows plan → `DeckPlan.from_response` → `build_deck` →
`Chapter.section` (`deck/models.py`) and is used in exactly two places.
(a) `chapter_image` (`deck/output.py`): it is compared against
`ImageRef.section` to auto-attach the article section's image; a
`'(lead)'`-labelled chapter simply does not auto-match an untitled lead's
images (previously the whole plan was rejected, so this is not a
regression). (b) The published document (`build_document`, spec stage 8):
`section` is NOT in the serialized chapter — the document carries only
`title`, `image` and `cards`. The app side confirms it: `server/` reads no
chapter `section` (its `hookSection` is built from `document.title`), and
`src/` never reads one. So `'(lead)'` as a chapter label is display-only —
verified, not assumed.

Not in scope (deliberately not bundled): raising `gemini.retry.max_attempts`
(see Notes); the paragraph rule (fixed in `3eded52`); the over-sentence-limit
planner flake (its feedback is already actionable); judge/repair prompts;
anything in `server/` or `src/` (app side). The planner prompt was NOT
bumped: the model already proposes `(lead)` unprompted — the rendered string
drives its behaviour — and after the fix the prompt's only section-facing
statement (`section it comes from`) is now true of everything it can read.

## Verification (RED/GREEN)

New tests pinning the contract:

- `tests/test_plan.py::TestSectionContract` — a plan naming the lead chapter
  `'(lead)'` passes `check_plan`; `'(lead)'` is rejected when no untitled
  section exists (control); anchor-span markup renders clean in
  `numbered_lines()` and the clean form passes `check_plan`; a genuinely
  unknown section is still rejected (control); a card-span violation is still
  reported before the section check, so the check order is preserved
  (control).
- `tests/test_wikitext.py::test_heading_title_strips_anchor_span_markup` —
  parse-time canonicalization for both the leading-span and trailing-span
  shapes seen in the evidence logs.

- **RED (pre-fix, branch `fix/planner-section-contract` before the code
  change):** `env -u PYTHONPATH uv run --frozen python -m pytest
  tests/test_plan.py::TestSectionContract
  tests/test_wikitext.py::test_heading_title_strips_anchor_span_markup -q`
  → **3 failed, 3 passed** — the `(lead)` plan rejected, `numbered_lines()`
  rendering `## <span class="anchor" ...>` raw, `heading_title` keeping the
  span; the three controls (titled-lead rejection, unknown-section
  rejection, span-before-section order) passed as expected.
- **GREEN (post-fix):** targeted `tests/test_plan.py tests/test_deck_models.py
  tests/test_wikitext.py` → **104 passed**; full suite
  `env -u PYTHONPATH uv run --frozen python -m pytest -q` → **564 passed, 0
  failed**; `env -u PYTHONPATH uv run --frozen ruff check .` → **All checks
  passed**.
- No live loop build was run (Gemini quota is shared with the deployed app;
  the operator re-runs the loop after landing). The unit tests are the
  contract gate; the offline `--offline` path is unchanged (its `_chapters`
  keeps `section=''`, which `check_plan` already skipped).

## Notes

- `gemini.retry.max_attempts` (currently 4) may be tight: in the post-fix
  evidence Conformity Gate spent attempts 2-3 on actionable sentence-limit
  rejections and attempt 4 on `(lead)` — with `(lead)` fixed, 4 attempts may
  still be tight on mid-size articles. Raising it is an owner cost decision,
  deliberately not bundled here.
- Article JSONs fetched before this fix keep their markup-carrying stored
  titles; the render+validate-side `clean_section_title` calls make the
  contract hold for those too (idempotent on freshly fetched data), so a
  `riffle plan --article` rerun against a stale `article.json` does not
  resurrect the wall.
- `pytest` must be run as `python -m pytest` under `env -u PYTHONPATH uv run
  --frozen` (the console-script spawn fails on this machine; the `env -u`
  guards against an agent-injected `PYTHONPATH` breaking the venv's pydantic).