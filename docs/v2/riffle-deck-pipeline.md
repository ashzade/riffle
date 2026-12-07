# Riffle deck pipeline: implementation spec

## Goal

Build a Python pipeline (use the `google-genai` SDK) that turns a Wikipedia article into a deck of "cards." Each card is 1-3 consecutive sentences, taken verbatim from the article in source order. Decks open with a plain-terms introduction and read as a continuous story where each card makes sense given only the cards before it.

**Core design choice:** Gemini picks sentence indices, never text. This makes it impossible for the model to paraphrase or invent content, and it lets code enforce the rules mechanically.

## Hard constraints (enforced in code, not just in prompts)

1. Card text is reconstructed from the source by sentence index. Gemini returns only indices, and the code never accepts model-written card text.
2. Each card is 1-3 consecutive sentences (`start..end`, `end - start <= 2`), and cards appear in ascending source order with no overlap.
3. **Card 1** is the article's opening sentence, or its equivalent if the first sentence is a fragment or unusable (e.g., a disambiguation hatnote). It must say what or who the subject is, plus when and where where applicable.
4. **Reader test** for every card N, given only cards 1..N-1:
   - Every person, place, group, and thing mentioned is identifiable.
   - No pronouns (he, she, they, it, his, her, their, this, that) unless the referent is named in the same card or the immediately preceding card.
   - No definite references ("the Claimant", "the perpetrator", "the elderly Bogle") to things not introduced earlier in the deck.
   - No opening connective (However, Therefore, As a result, Also, Meanwhile, Instead, Then, etc.) unless the sentence it responds to is the last sentence of the previous card, meaning the previous card's `end == this card's start - 1`.
   - Every sentence has its own subject, with no fragments like "Was angry that...".
5. A card never refers to material that was skipped. Skipping is fine, but the card must stand without it.

## Pipeline stages

### 1. Topic curation

- Build a candidate pool from Wikipedia: Featured and Good Articles, plus the Pageviews API for popular articles. Make sources pluggable so other open sources (Wikisource, Simple Wikipedia, etc.) can be added later.
- Pre-filter without AI: minimum length (~1,500 words), at least 3 sections, not a list or disambiguation page.
- Send title + lead + section headings to Gemini Flash. It returns a score (1-10) and a one-line reason for **narrative potential**: conflict, change over time, surprise, a human protagonist, stakes, or a resolution. Return structured JSON via `response_schema`.
- Keep articles above a threshold and store the scores for tuning.

### 2. Fetch and clean

- Pull plain text with section structure (the MediaWiki API with `explaintext`, or parsed wikitext).
- Strip citation markers, footnotes, templates, and "See also / References / External links" sections.
- Split into sentences with `pysbd` or spaCy, and handle abbreviations ("St.", "U.S.", initials) carefully. Build `sentences[i] = {id, text, section, para_id}`.
- Fetch images per section with captions and license/attribution, and store them as metadata only.
- Optional lede cleanup: strip pronunciation guides and bracketed birth/death-date clutter from sentence 0 deterministically, and log that you did it.

### 3. Deck planning (Gemini Pro)

Send the article as numbered sentences (`[S12] text...`) grouped by section. Ask for:

- `title` and a one-line `teaser` (the narrative hook, stored as deck metadata, not as a card).
- `chapters`: 3-8 chapters, each with a short title, a `section` reference, and an ordered list of cards given as `{start, end}` sentence indices.
- A one-sentence `arc_note` per chapter (setup, rising tension, turning point, resolution) so the arc can be inspected.

Prompt requirements:

- Card 1 must be the introduction (rule 3).
- Choose consecutive runs of sentences and prefer starting cards at sentences that are self-contained.
- Prefer the extra sentence over a dangling pronoun: if sentence 40 starts with "He", extend the range backwards to include sentence 39, where the person is named.
- Favor moments with stakes, turning points, and vivid specifics. Skip dry lists and procedural detail.
- Target roughly 12-30 cards per deck, with no padding.
- Include the full rules from the constraints section in the system prompt.
- Use temperature around 0.3 and structured JSON output.

### 4. Deterministic validators (cheap, run first)

- **Range checks** (constraints 1 and 2).
- **Opening connective:** regex on the first word(s) of the card against a connective list. Allowed only when the adjacency condition in rule 4 holds.
- **Opening pronoun flag:** if a card's first sentence begins with or heavily features a pronoun/demonstrative, flag it for the LLM judge.
- **Fragment check:** use a spaCy dependency parse and require a subject (`nsubj` / `nsubjpass` / expletive) and a finite verb in every sentence.
- **Definite reference flag:** detect "the + Capitalized noun" and "the + role noun" patterns and flag them for the judge.

### 5. LLM reader-test judge (Gemini Flash)

- Give the judge the deck so far, card by card, in order. For each card N, instruct it to evaluate using **only cards 1..N-1 plus card N**, and return JSON:
  `{card, passes, unresolved_entities: [], bad_pronouns: [], bad_definites: [], notes}`
- For failing cards, rerun an isolated per-card check (card N plus prior cards only) to rule out lookahead leakage from the full-deck view.

### 6. Repair loop (max 3 iterations)

For each failing card, try in order:

1. **Extend backwards** by up to 2 sentences to pull in the introduction of the referent, while keeping the 3-sentence cap and no overlap.
2. **Shift the start** forward past a bad opening sentence, if the remaining sentences still pass.
3. **Add an earlier card** that introduces the entity (a new card from the source, inserted in order).
4. **Drop the card**, then re-run validation on the following card, since its "previous card" has changed.

Re-validate the whole deck after every repair, because dropping or editing a card can break its neighbors. If a deck still fails after 3 iterations, truncate at the last passing card or discard the deck, and log the reason.

### 7. Deck-level quality pass (Gemini Pro)

Rate the final deck on:

- Narrative arc
- Card-to-card flow
- Hook strength
- Redundancy

Store the scores. Decks below the threshold go to a review queue instead of publishing.

### 8. Output

One JSON file per deck:

```json
{
  "slug": "",
  "source_url": "",
  "revision_id": "",
  "license": "CC BY-SA 4.0",
  "title": "",
  "teaser": "",
  "chapters": [
    {
      "title": "",
      "image": {"url": "", "caption": "", "attribution": ""},
      "cards": [
        {"sentence_range": [12, 13], "text": "..."}
      ]
    }
  ],
  "validation": {
    "passed": true,
    "repairs": [],
    "scores": {},
    "tracking": {
      "cards_planned": 0,
      "first_pass_cards": 0,
      "cards_dropped": 0,
      "cards_final": 0,
      "outcome": "published",
      "failure_codes": {}
    }
  }
}
```

Keep `revision_id` and attribution. CC BY-SA 4.0 requires attribution and share-alike — credit, licence, link, indicate changes — but not literally a revision ID. The recorded revision is what makes attribution durable: it pins the exact article version credited, so the credit survives later rewrites or deletion, and it answers vision §6.4's recorded-version requirement (`specs/adr/ADR-0005-source-revision-provenance.md`).

### 9. Drop-rate tracking (is verbatim too restrictive?)

Rule 1 (verbatim, source order) is fixed. The goal of this stage is to measure its cost so you can tell from data whether it is starving the product of decks or cards. This stage is **diagnostic only**: nothing here changes published card text.

#### 9.1 Event log

Write an append-only event log (JSONL or SQLite, one row per event) for every deck run. Never overwrite. Each row has `run_id`, `slug`, `revision_id`, `article_type` (biography / event / science / place / other, tagged at curation), `stage`, `timestamp`, plus the fields below.

| Event | Fields |
|---|---|
| `card_planned` | card index, `start`, `end`, planner's chapter |
| `card_failed` | card index, **failure reason codes** (below), which validator caught it (deterministic or judge), iteration number |
| `repair_attempted` | card index, strategy (`extend_back`, `shift_start`, `insert_intro`, `drop`), succeeded (bool) |
| `card_dropped` | card index, final failure reason codes, strategies already tried |
| `deck_outcome` | `published` / `truncated` / `discarded` / `review_queue`, cards planned, cards final, reason |

**Failure reason codes** (a card can have several):

- `OPENING_CONNECTIVE`
- `OPENING_PRONOUN`
- `INNER_PRONOUN` (pronoun with no referent in the same or previous card)
- `UNINTRODUCED_DEFINITE`
- `UNRESOLVED_ENTITY`
- `FRAGMENT`
- `REFERENCES_SKIPPED_MATERIAL`
- `RANGE_VIOLATION` (should be near zero; treat any occurrence as a bug)

#### 9.2 Rewrite-fixable diagnostic (the key signal)

Raw drop rate alone doesn't tell you whether rewriting would help. Some drops are inherent to the article (dry text, no narrative), and some are caused purely by verbatim. To separate them:

- For every card that is **dropped** or that needed a repair, run one extra Gemini Flash call as a diagnostic. Give it the card, the prior cards, and the failure codes. Ask for JSON: `{fixable_by_substitution: bool, fixable_by_substitution_detail: "e.g. replace 'He' with 'Kossuth'", unfixable_reason: ""}`.
- `fixable_by_substitution` is true only if swapping a pronoun, definite, or connective for a named referent, or deleting an opening connective, would make the card pass without adding new facts.
- Store the result in the event log. **Never apply it to output.** It is a counterfactual measurement.
- Make the diagnostic switchable (`diagnostics.rewrite_fixable: true/false`) and sampled (`sample_rate`, default 1.0 on the golden set, 0.2 in production) to control cost.

#### 9.3 Metrics

Compute per run, per `article_type`, and rolling over the last N decks:

| Metric | Definition |
|---|---|
| `first_pass_card_rate` | cards passing all validators before any repair / cards planned |
| `card_drop_rate` | cards dropped after repair / cards planned |
| `repair_success_rate` | by strategy: successful / attempted |
| `deck_discard_rate` | discarded decks / decks attempted |
| `deck_truncation_rate` | truncated decks / decks attempted |
| `coverage_loss` | 1 − (final cards / planned cards), per deck, with median and p90 |
| `median_final_cards` | median cards per published deck vs. the 12-30 target |
| `failure_code_mix` | share of each failure reason code among dropped cards |
| `rewrite_fixable_share` | share of dropped cards where `fixable_by_substitution` is true |
| `quality_score_delta` | deck-level quality score of verbatim decks that survive vs. decks with heavy repair |

#### 9.4 Decision thresholds

Put these in config, since the right values depend on your product. Defaults to start with:

| Signal | Verbatim is probably **fine** | Verbatim is probably **too restrictive** |
|---|---|---|
| `deck_discard_rate` | < 10% | > 20% |
| `card_drop_rate` | < 15% | > 30% |
| `median_final_cards` | ≥ 12 | < 10 |
| `rewrite_fixable_share` of dropped cards | < 40% | > 60% |
| Dominant failure codes | spread out, or tied to dry articles | `OPENING_PRONOUN`, `INNER_PRONOUN`, `OPENING_CONNECTIVE`, `UNINTRODUCED_DEFINITE` make up > 60% of drops |

Interpretation guide:

- **High drop rate and high `rewrite_fixable_share`**: verbatim is the bottleneck. This is the strongest argument for the constrained rewrite option later.
- **High drop rate and low `rewrite_fixable_share`**: the problem is the source articles or the planner prompt (candidate selection, chunk choice), not Rule 1. Tune curation and planning instead.
- **High drop rate concentrated in one `article_type`**: restrict curation away from that type, or accept lower yield there.
- **Low drop rate but low `quality_score_delta`**: decks pass the validators but read poorly, so look at the repair strategies (heavy `extend_back` can create bloated, redundant cards).

#### 9.5 Reporting

- Provide a CLI command, `riffle report [--since DATE] [--by article_type]`, that prints the metrics table above and flags any threshold breach.
- Emit a one-line summary per deck run in the logs: `slug | planned N | first-pass M | final K | outcome | top failure code`.
- Save weekly snapshots of the metrics to a file so you can see trends as you tune the prompts and validators.
- Export a sample of 20 dropped cards (card text, prior-card context, failure codes, the diagnostic verdict) so you can read them yourself and judge whether the drops are fair.

## Engineering requirements

- Cache every Gemini call keyed by (model, prompt hash, article revision). Make the pipeline idempotent and resumable.
- Use retries with backoff, and validate JSON strictly (reject and retry on schema violations or out-of-range indices).
- Make model names, thresholds, and card limits configurable. Use Flash for scoring and judging and Pro for planning, and check current Gemini model names in the docs.
- Log per-stage cost and latency per deck.
- Keep prompts in versioned files, not inline strings.

## Tests and acceptance

- Unit tests for the validators using hand-written passing and failing cards (e.g., "However, he left." after a non-adjacent card must fail).
- A golden set of ~20 articles (mix of biography, event, science, place). Report the pass rate of the deterministic validators and judge on first pass versus after repair.
- Success criteria: 100% of published cards satisfy the hard constraints, and a human spot-check of 10 decks finds zero unresolved pronouns or definite references.
- Tracking tests: simulate a deck run with known failures and assert that the event log, the failure codes, and the computed metrics (`card_drop_rate`, `deck_discard_rate`, `coverage_loss`) match the expected values. Assert that the rewrite-fixable diagnostic never modifies published card text.
- Run the full golden set once the pipeline works and record the baseline metrics from section 9.3. Treat that run as the reference point for judging every later prompt or validator change.

---

## Design decisions to settle before handoff

- **Hook vs. rule 1.** The vision says decks open with a narrative hook, but the first card must be a plain-terms intro. This spec treats the hook as a `teaser` shown above the deck. Alternatively, card 2 could be the most dramatic moment, with the story then rewinding to chronological order. That breaks source order, so it is not built in.
- **Light rewriting.** Decided: Rule 1 stays, and cards are always verbatim. Strictly verbatim cards will sometimes fail the reader test with no clean repair, and those decks get dropped. Section 9 measures how often that happens and how often a simple substitution would have fixed it. If the thresholds in 9.4 are breached, revisit a constrained rewrite step (e.g., replacing a pronoun with its referent), flagged in the output.
