# Riffle deck pipeline

Python pipeline that turns a Wikipedia article into a deck of cards. Each card is 1-3
consecutive sentences taken **verbatim** from the article, in source order. Gemini picks
sentence *indices*, never text, so code can enforce the rules mechanically.

Spec: [`../docs/v2/riffle-deck-pipeline.md`](../docs/v2/riffle-deck-pipeline.md)

## Status

| Phase | Spec stage | Status |
|---|---|---|
| 0 | scaffolding: config, prompt book, Gemini client (cache/retry/schema), event log writers, CLI | done |
| 1 | stage 2 — fetch and clean | done |
| 2 | stage 4 — deterministic validators | done |
| 3 | stage 3 — deck planning | done |
| 4 | stage 5 — LLM reader-test judge | done |
| 5 | stage 6 — repair loop | done |
| 6 | stage 7+8 — quality pass, deck JSON | planned |
| 7 | stage 1 — topic curation | planned |
| 8 | stage 9 — drop-rate tracking, metrics, `riffle report` | planned |
| 9 | golden set + baseline run | planned |

## Layout

```
riffle-pipeline/
  config/default.yaml   model names, thresholds, card limits
  src/riffle/
    cli.py              `riffle` entrypoint
    config.py           yaml + RIFFLE_* env overrides
    prompts/            versioned prompt files (+ partials/hard_rules.v1.md)
    genai.py            cache, retries/backoff, strict JSON schema
    tracking.py         append-only JSONL event log, stage timing, cost totals
    wiki/               stage 2: fetch + clean + sentence splitting
    deck/
      models.py         deck/card/span models, verbatim span cutting
      validate.py       stage 4: deterministic validators
      plan.py           stage 3: deck planning (Pro) + offline planner
      judge.py          stage 5: reader-test judge (Flash), no-lookahead re-checks
      repair.py         stage 6: repair loop (extend, shift, insert, drop)
      quality.py        stage 7: deck-level quality pass
    curation/           stage 1: topic curation
    metrics.py          stage 9: metrics + thresholds
  tests/
```

## Setup

```bash
cd riffle-pipeline
uv sync --extra nlp              # .venv + google-genai, pysbd, spaCy
python -m spacy download en_core_web_sm
```

spaCy is optional: without it the fragment check falls back to a conservative
heuristic (the offline mode of the Gemini client also removes the API key from the
picture, so the whole pipeline can be exercised in tests).

## Running

```bash
uv run riffle doctor                    # config / prompts / key / spaCy
uv run riffle fetch --url <article>     # stage 2 artifact
uv run riffle plan --article <json>     # stage 3 + 4: plan, gate, write deck.json
uv run riffle validate <deck.json>      # stage 4 on its own
uv run riffle judge <deck.json>         # stage 5: reader test, card by card
uv run riffle repair <deck.json>        # stage 6: repair loop -> deck.repaired.json
uv run riffle build --url <article>     # stages 2-8, once implemented
uv run riffle report --by article_type  # stage 9 metrics, once implemented
uv run pytest -q
```

## Stage 5 and 6 semantics

- **Placeholder verdicts are not failures.** `judge --offline` echoes stage 4's flags, and a
  flag means "this might be dangling, ask a reader". `repair` ignores verdicts no model
  wrote, so a regex false positive can never delete verbatim history.
- **A repaired card is not a judged card.** Repairs answering a model's complaint are
  counted until a re-judge clears them; a deck that runs out of rounds with unconfirmed
  repairs comes back `review_queue` — written to disk, never counted as published. When the
  rounds end with repairs in flight the loop buys one more read and one more round instead
  of cutting the deck: on the Chernobyl deck that turned a 53% coverage loss into 7%.
- **`extend_back` and `shift_start` are inverses**, so the loop remembers every range a card
  has held and refuses to hand back what it just cut. Without that it oscillates and spends
  a whole-deck re-judge undoing itself.
- **A complaint with nothing deterministic behind it does not drop the card.** If all four
  strategies fail on a purely model-raised failure the card is kept and listed in
  `kept_despite_complaint`.
- A repair that would leave fewer than `publishing.min_final_cards` is refused rather than
  reported as a success, because that row feeds `deck_discard_rate`.

## Output

One JSON file per deck under `out/decks/<slug>.json`, an append-only event log at
`out/events.jsonl`, cached Gemini responses under `out/cache/`. Schema: spec stage 8.
