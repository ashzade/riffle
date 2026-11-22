# Riffle deck pipeline (concise spec)

Python pipeline using the `google-genai` SDK. Turns a Wikipedia article into a deck of cards: 1-3 consecutive sentences each, **verbatim, in source order**. Gemini returns sentence indices only, never card text.

## Invariants (enforce in code, not just prompts)

1. Card text is rebuilt from the source by index. Model-written text is never accepted.
2. Card = `start..end` with `end - start <= 2`. Cards ascend in source order, no overlap.
3. Card 1 is the article's opening sentence (or its equivalent if the lede is unusable). It says what or who the subject is, plus when and where.
4. Reader test for card N, given only cards 1..N-1 and card N:
   - Every person, place, group and thing is identifiable.
   - No pronouns (he, she, they, it, his, her, their, this, that) unless the referent is in the same card or the immediately preceding card.
   - No definite references ("the Claimant") before introduction.
   - No opening connective (However, Therefore, As a result, Also, Meanwhile, Instead, Then) unless `prev.end == this.start - 1`.
   - Every sentence has its own subject. No fragments.
5. A card never refers to skipped material.

## Build order (one phase per session; each ends with passing tests and a commit)

### Phase 1: Fetch and clean
- MediaWiki `explaintext` with section structure. Strip citations, templates, See also / References / External links.
- Split sentences with `pysbd` (handle "St.", "U.S.", initials). Output `sentences[i] = {id, text, section, para_id}` to disk.
- Store per-section images with caption, license and attribution as metadata only.
- Optional deterministic lede cleanup (pronunciation guides, bracketed dates), logged.

### Phase 2: Validators (no AI)
- Range checks (invariants 1-2).
- Opening connective regex, with the adjacency exception.
- Fragment check via spaCy: every sentence needs `nsubj`/`nsubjpass`/expletive plus a finite verb.
- Flags for the judge: opening or heavy pronoun use, "the + Capitalized/role noun" patterns.
- Unit tests with hand-written pass and fail cards (e.g., "However, he left." after a non-adjacent card must fail).

### Phase 3: Planner (Gemini Pro)
- Input: numbered sentences (`[S12] text`) grouped by section. Temperature ~0.3, structured JSON.
- Output: `title`, `teaser` (the hook, deck metadata, not a card), 3-8 chapters, each with `title`, `section`, `arc_note` and ordered cards as `{start, end}`.
- Prompt rules: include the invariants; card 1 is the intro; prefer consecutive runs that start at self-contained sentences; extend backwards to include the referent rather than start on a dangling pronoun; favor stakes, turning points and vivid specifics; skip lists and procedure; aim for 12-30 cards.

### Phase 4: Judge and repair
- Judge (Gemini Flash): for each card N, evaluate using only cards 1..N-1 plus N. Return `{card, passes, unresolved_entities, bad_pronouns, bad_definites, notes}`. Re-check failures in isolation to rule out lookahead leakage.
- Repair loop, max 3 iterations, trying in order: extend back up to 2 sentences; shift start forward; insert an earlier introducing card; drop the card.
- Re-validate the whole deck after every repair. If it still fails, truncate at the last passing card or discard, and log why.

### Phase 5: Curation
- Candidate pool: Featured/Good Articles plus the Pageviews API. Sources are pluggable.
- Non-AI pre-filter: ≥1,500 words, ≥3 sections, not a list or disambiguation page.
- Flash scores narrative potential (1-10 plus a one-line reason) from title, lede and headings. Keep articles above a configurable threshold.

### Phase 6: Quality pass and output
- Pro rates the final deck on arc, flow, hook strength and redundancy. Below-threshold decks go to a review queue.
- Write one JSON per deck:

```json
{
  "slug": "", "source_url": "", "revision_id": "", "license": "CC BY-SA 4.0",
  "title": "", "teaser": "",
  "chapters": [{"title": "", "image": {"url": "", "caption": "", "attribution": ""},
    "cards": [{"sentence_range": [12, 13], "text": "..."}]}],
  "validation": {"passed": true, "repairs": [], "scores": {},
    "tracking": {"cards_planned": 0, "first_pass_cards": 0, "cards_dropped": 0,
                 "cards_final": 0, "outcome": "published", "failure_codes": {}}}
}
```

### Phase 7: Drop-rate tracking (is verbatim too restrictive?)
Diagnostic only; it never changes published text.

- **Event log** (append-only JSONL or SQLite): `card_planned`, `card_failed`, `repair_attempted`, `card_dropped`, `deck_outcome`, each tagged with `run_id`, `slug`, `revision_id`, `article_type`.
- **Failure codes:** `OPENING_CONNECTIVE`, `OPENING_PRONOUN`, `INNER_PRONOUN`, `UNINTRODUCED_DEFINITE`, `UNRESOLVED_ENTITY`, `FRAGMENT`, `REFERENCES_SKIPPED_MATERIAL`, `RANGE_VIOLATION` (any occurrence is a bug).
- **Rewrite-fixable diagnostic:** for each dropped or repaired card, a sampled Flash call returns `{fixable_by_substitution, detail}`: would swapping a pronoun, definite or connective for a named referent make it pass without adding facts? Logged only, never applied. Config: `diagnostics.rewrite_fixable`, `sample_rate`.
- **Metrics** (per run, per `article_type`, rolling): `first_pass_card_rate`, `card_drop_rate`, `repair_success_rate` by strategy, `deck_discard_rate`, `deck_truncation_rate`, `coverage_loss` (median, p90), `median_final_cards`, `failure_code_mix`, `rewrite_fixable_share`.
- **Default thresholds** (configurable). Verbatim is probably too restrictive if: discard rate > 20%, card drop rate > 30%, median final cards < 10, `rewrite_fixable_share` > 60%, or pronoun/connective/definite codes make up > 60% of drops.
- **Reading the results:**
  - High drops and high fixable share: Rule 1 is the bottleneck.
  - High drops and low fixable share: fix curation or the planner prompt.
  - Drops concentrated in one article type: restrict curation away from it.
- **Reporting:** `riffle report [--since DATE] [--by article_type]` prints metrics and flags breaches; one summary line per deck; weekly snapshots; export 20 dropped cards with context for manual review.

## Engineering requirements
- Cache every Gemini call by (model, prompt hash, revision). Idempotent and resumable.
- Retries with backoff. Strict JSON validation; reject and retry on schema errors or out-of-range indices.
- Model names, thresholds and card limits in config. Flash for scoring and judging, Pro for planning. Check current Gemini model names in the docs.
- Log per-stage cost and latency per deck.
- LLM prompts live in versioned files, not inline strings.

## Acceptance
- Validator unit tests pass; tracking tests assert metrics match a simulated run and that the diagnostic never alters card text.
- Golden set of ~20 articles (biography, event, science, place): report first-pass vs. post-repair pass rates and record the baseline metrics.
- 100% of published cards meet the invariants; a manual spot-check of 10 decks finds zero unresolved pronouns or definites.
