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
| 6 | stage 7+8 — quality pass, deck JSON | done |
| 7 | stage 1 — topic curation | done |
| 8 | wiring — `riffle build` chains stages 2-8 under one run id | done |
| 9 | stage 9.3-9.5 — metrics, decision thresholds, `riffle report` | done |
| 10 | stage 9.2 — rewrite-fixable diagnostic, §9.5's dropped-card sample | done |
| 11 | stage 9.3 baseline: the golden set, `riffle golden`, hard constraints re-checked | done |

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
      diagnostics.py    stage 9.2: "would one substitution have saved this card?" (counted, never applied)
      quality.py        stage 7: deck-level quality pass (arc/flow/hook/redundancy)
      output.py         stage 8: the published document (spec section 8 shape)
    curation/
      sources.py        stage 1: candidate pools (featured, good, pageviews)
      score.py          stage 1: AI-free pre-filter + narrative-potential score
    metrics.py          stage 9: metrics + thresholds
    golden.py           stage 9.3: the golden set, its acceptance lines and its baseline
  config/golden.yaml    the 20 articles the baseline is measured on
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

### Running from the app repo

The repo root bootstraps this environment with `bash scripts/setup-riffle-pipeline.sh`
(`--nlp` adds spaCy) and exposes the loop as npm scripts: `npm run deck:once` (one pass)
and `npm run deck:loop` (continuous). Both run `.venv/bin/riffle loop` from this directory.
The Gemini API key is read from `.env` beside this directory or at the repo root. Published
decks land in `out/published/`, where a running dev server imports them on its next pass
(`docs/v2/riffle-deck-app-bridge.md`); `npm run deck:import -- riffle-pipeline/out/published`
is the explicit one-off.

## Running

```bash
uv run riffle doctor                    # config / prompts / key / spaCy
uv run riffle curate --per-source 5     # stage 1: score a pool -> out/curation/<date>.jsonl
uv run riffle curate --title "Kossuth"  # stage 1: score a shortlist you made yourself
uv run riffle fetch --url <article>     # stage 2 artifact
uv run riffle plan --article <json>     # stage 3 + 4: plan, gate, write deck.json
uv run riffle validate <deck.json>      # stage 4 on its own
uv run riffle judge <deck.json>         # stage 5: reader test, card by card
uv run riffle repair <deck.json>        # stage 6: repair loop -> deck.repaired.json
uv run riffle repair <deck.json> --diagnostic-sample-rate 1.0   # stage 6 + stage 9.2 on every lost card
uv run riffle quality <deck.json>       # stage 7: rate the finished deck -> quality.json
uv run riffle publish <deck.json>       # stage 8: the app's document -> out/published/<slug>.json
uv run riffle build --url <article>     # stages 2-8 in one command (add --skip-quality to save a call)
uv run riffle report                   # stage 9: metrics and threshold flags from the event log
uv run riffle report --since 2026-11-01 --by article_type --snapshot
uv run riffle report --sample 20        # stage 9.5: the dropped cards a person should read
uv run riffle golden                    # stage 9.3: run the 20-article set, print its metrics
uv run riffle golden --only science     # one article_type, to see where the drops cluster
uv run riffle golden --record config/golden-baseline.json
uv run riffle golden --compare config/golden-baseline.json --fail-on-regression
uv run pytest -q
```

## Stage 1 semantics

- **Pools are sources, not stages.** Featured, Good and Pageviews all produce the same
  `Candidate`, and `build_sources` reads the list from `curation.sources`; an unconfigured pool
  name is an error rather than a silent gap. A source you type (`--title`) is a pool too, so a
  shortlist from anywhere else needs no code change.
- **Every pool's titles are merged before anything is fetched.** A Featured article that is
  also in the day's top 100 arrives from three places; scoring it three times would triple its
  weight in the counts stage 9 makes about the pool.
- **The cheap gate runs first.** The pre-filter needs one fetch and no model, so nothing goes to
  Gemini that code could have rejected for free. `riffle curate --per-source 5` on the live
  pools kept 1 of 9: five were too short, three scored below the threshold.
- **`gcmsort=timestamp` matters.** The category API's default order is alphabetical, which means
  a pool of 50 is always the same handful of punctuation titles. Newest-edited is how this API
  approximates "promoted this month".
- **The score is a ranking, not a permission.** A 9 does not let anything skip stages 4-7; the
  threshold only decides what is worth the cost of building. Rows are appended per candidate as
  the pool is walked — including the rejects and the fetch failures — because §1 asks for the
  scores to be stored, and the rejected articles are the half you tune against.
- **`article_type` is asked for here** (§9.1 groups every metric by it, and no later stage sees
  the whole article cheaply). It is stored per slug in the curation file, and `_events()` joins
  it back onto every later stage's rows from there (see Stage 9 semantics).
- **A high score costs the full article fetch.** Curation reads an article through stage 2 to
  get word counts and headings that mean the same thing as they do downstream; if pool scanning
  ever gets big, the cheap way to fix it is a `prop=extracts` variant of the fetcher, not a
  different pre-filter.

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

## Stage 9 semantics

- **The log is the source of truth, and it is read, not rewritten.** §9.1 is append-only, so
  earlier phases' spellings (`card`, `codes`) stay in the file and `metrics.py` normalises them
  at read time. A metric that only understood today's writers would report yesterday's runs as
  zeros.
- **A run that never planned a deck is not evidence about Rule 1.** `deck_discard_rate` counts
  decks that were planned; a run that died on a 503, a schema violation or a fetch error is
  counted separately as `run_failure_rate`. Mixing them would make a capacity incident look
  like the verbatim rule failing, and someone would go and loosen a validator.
- **A number is not a zero.** `first_pass_card_rate`, `rewrite_fixable_share` and the quality
  delta report `no data` when nothing was measured, and §9.4's bands have a gap between
  "fine" and "breach" that the report leaves unlisted rather than inventing a verdict for.
- **`quality_score_delta` compares model-scored decks only.** The offline proxies measure word
  counts, so including them would put a metric about prose next to a metric about length.
- **`article_type` is joined from the curation file at read time.** Stage 1 tags it, the deck
  artifact does not carry it, and section 8's published shape is fixed, so `--article-type`
  overrides and the lookup covers the normal path. An article nobody curated reports under
  `unknown` rather than being re-classified by a second, unlabeled model.
- **`riffle report` only reads, and only exits non-zero when asked.** `--fail-on-breach` is
  for a scheduled run; a person reading the numbers gets 0 and the table. `--snapshot` writes
  `out/metrics/<ISO week>.json` so the week-over-week line has something to compare against,
  and `--sample N` writes the dropped cards §9.5 asks a human to eyeball.

## Stage 9.2 semantics

- **The answer is counted, never applied.** No text from the diagnostic reaches a published
  card, and it runs after the loop and after `repair.json` is written, so it cannot shape the
  thing it measures. If it could, the ratio would be evidence about a deck it had edited.
- **What it decides is a config decision.** A high fixable share means the judge and the
  validators are too strict for this corpus and their thresholds should move; a low one means
  Rule 1 is costing real coverage and should stay. That is why `unfixable_reason` is required to
  name the surviving code, and why a "fixable" with no substitution named is thrown away rather
  than counted: nobody could check it afterwards.
- **Dropped *and* repaired cards are asked about.** §9.1 counts both populations, and the spec
  wants the fixable share of each; `kind` on the row keeps them apart. Cards are located by
  sentence range rather than by index, because the loop renumbers the deck after every drop.
- **A review-queue deck is included, a discarded deck is not.** Every `card_dropped` row counts
  in §9.1's drop rate whatever the deck's fate, so the ratio is measured over the same
  population; a discarded deck contributes no card-level signals to either.
- **Sampling is keyed on `slug:revision:kind:card`.** Rerunning a deck asks about the same
  cards, so the golden set's numbers are reproducible; a new revision samples afresh. 1.0 is
  what the golden set uses; `diagnostics.sample_rate` (0.2) is what normal runs pay.
- **A diagnostic that breaks cannot lose a deck.** Each card's call is guarded on its own and an
  unusable response is counted in `errors`, so the worst case is a smaller denominator. Offline
  runs and `diagnostics.rewrite_fixable: false` say so on the `diag:` line rather than printing
  a 0% that would read like a finding.
- **§9.5's sample joins the log to the artifacts.** §9.1's rows deliberately hold no prose, so
  `--sample` reads `repair.json` and the surviving deck beside it for the card text, what was
  tried and the cards before it. Artifacts are looked for in `decks/<slug>/` under the log's own
  directory (or `--decks`), in either the deck or the published-document shape; a flat
  single-deck folder is only read when its slug matches, and a drop whose files are gone stays in
  the sample with `missing_artifacts: true`, because a cleaned-up file should shrink what can be
  read, not silently shrink the sample.

## Golden set semantics

- **The set runs `riffle build`, not a copy of it.** `riffle golden` calls the CLI per article with
  its own run id, so a flag that works only when typed by hand is caught here, and the chain a
  baseline measures is the chain that publishes decks.
- **Each run gets its own directory** (`out/golden/<utc>/`) with its own event log, decks,
  published documents and per-article build logs, plus the `config.yaml` overlay that says so. The
  report reads only the run ids this command started: the log is append-only, so a second golden
  run into the same folder must not report four decks when it ran two. `paths.cache_dir` is left
  shared, because the Gemini cache is keyed by model, prompt and revision — a rerun of the baseline
  is therefore idempotent and cheap.
- **Acceptance is re-checked, not re-claimed.** The spec's "100% of published cards satisfy the
  hard constraints" is computed by running stage 4's deterministic validators over the decks this
  set published. A pipeline that believed its own output was valid would otherwise report itself
  as passing.
- **A run that measured nothing cannot become the baseline.** If every article failed (a 503 for
  the whole run is the common case), or if no deck was published, the command exits non-zero and
  refuses `--record`: a reference point made of `no data` makes every later comparison a
  comparison against nothing.
- **`--compare` needs a direction per metric.** `card_drop_rate` rising is a regression,
  `first_pass_card_rate` rising is not; the tolerance (`golden.tolerance`) is relative because
  rates at 20 decks are noisy. Metrics whose sign is not safe to assert — the coverage-loss
  distribution, `quality_score_delta`, the failure-code mix — are printed, not judged.
- **The manifest is YAML so that each article carries the reason it is in the set.** Twenty
  articles across the four curation types; unknown `article_type` values are refused rather than
  pooled into `other`, since §9.4's "drops concentrated in one type" is only actionable if the
  groups are real. When a number moves, the note beside an entry says whether the set got harder
  or the pipeline got worse.

## Stage 7 and 8 semantics

- **The reviewer does not set its own pass mark.** The model returns four sub-scores; the
  weights and `quality.min_score` are config, so the threshold means the same thing from run
  to run and `overall` is a forbidden response key. A response missing a dimension is a
  schema violation rather than a defaulted number.
- **Only a model's score can hold a deck back.** `riffle quality --offline` produces
  mechanical proxies labelled `source="offline"`, which measure what code can see and never
  fail a deck: a regex cannot tell whether a story goes anywhere.
- **The reviewer is told what the repair loop did.** A deck the loop cut short has a hole near
  the end; without knowing the hole was a cut, flow and arc punish the same wound twice.
- **The published document is not the deck.** `deck.json` keeps provenance spans, edit
  journals and validator findings for whoever debugs a run; the section 8 document shrinks
  every card to `sentence_range` and `text` and carries only `validation.passed`,
  `repairs`, `scores` and `tracking`.
- **`passed` is one signal from one place:** `validation.passed` is
  `outcome in (published, truncated)`, so the app never has to know that a hard-constraint
  gate and a quality gate exist upstream. `truncated` publishes — that is what truncating is
  for — and stage 9 counts it as the cost of Rule 1.
- **A deck that cannot publish is never written to `out/published/`.** It lands beside its
  `deck.json` as `review-queue.json` for a person to read.
- **Stage reports must match the deck they describe.** `publish` compares the card counts in
  `repair.json` and `quality.json` against the deck in front of it and ignores (out loud) a
  report from another generation, rather than pasting someone else's counters onto a document.

## Output

Working artifacts per deck under `out/decks/<slug>/` (`article.json`, `deck.json`,
`judge.json`, `deck.repaired.json`, `repair.json`, `quality.json`, and `review-queue.json`
when the deck did not pass). Stage 1's shortlist is `out/curation/<date>.jsonl`, one line per
candidate scored: it is deliberately *not* in `events.jsonl`, which §9.1 defines as a log of
deck runs and every §9.3 metric divides by. Published decks go to `out/published/<slug>.json` in the shape of
spec section 8. The append-only event log is `out/events.jsonl` and cached Gemini responses
are under `out/cache/`, keyed by model + prompt hash + revision, which is what makes a rerun
of the whole chain finish in seconds.
