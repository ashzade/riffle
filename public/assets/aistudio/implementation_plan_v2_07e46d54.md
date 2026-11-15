# Wikipedia & Archive Snippet Quality Upgrade (v2)

Riffle currently builds topic cards by pulling a single Wikipedia section or walking paragraphs sequentially and splitting on raw punctuation. This lets title fragments (*"Where in the World Is Carmen Sandiego?"*, labeled OUTCOME) and NASA APOD footer boilerplate (*"Tomorrow's picture: meteors through Orion."*, labeled PRIMARY RECORD) appear as standalone facts.

This upgrade replaces text-splitting with structure-aware extraction, adds a structural quality gate (not just a blacklist), ranks topics before extracting from them, selects diverse high-surprise facts, uses an LLM as the primary curator at harvest time (with grounding checks and a deterministic fallback), and adds a measurement loop so "interesting" can be tracked instead of guessed.

- **Decision A — LLM-primary at harvest, deterministic always available**: Harvesting is offline, so latency is irrelevant and one call per article is cheap. The LLM curates when configured; the deterministic pipeline is the fallback on missing key, rate limit, error, or failed grounding checks, and is also what serves live user requests.
- **Decision B — Reject rather than rewrite**: Text is only altered in provably safe ways. Anything that would need a guessed referent is dropped or paired with its preceding sentence.
- **Decision C — Topic quality gates snippet quality**: Some articles do not contain seven great facts. Topics are scored first, and low-scoring topics are skipped before extraction.
- **Decision D — Measure it**: A labeled evaluation set and feedback logging ship with the change, so scoring weights are fit to data instead of hand-tuned.

## 1. Overview & Core Concept

- **What It Does**: Replaces sequential, single-section sentence slicing with a pipeline that (1) chooses worthwhile topics, (2) extracts paragraph candidates from the full article structure, (3) gates them structurally, (4) scores them for surprise, (5) selects a diverse set, and (6) optionally has an LLM curate and label them. Shared across Wikipedia pool harvesting, client live discovery, and pre-narrated archive feeds (NASA APOD, DPLA, Wikipedia DYK).
- **Target Audience / Persona**: Curious readers swiping through Riffle's card decks on mobile and desktop who expect each slide to deliver a surprising, coherent, self-contained insight.
- **Key Value**: Eliminates non-facts (bare titles, newsletter footers, metadata) and surfaces the most compelling material, including twists and anomalies buried deep in long articles.

## 2. User Experience & Visual Design

- **Key User Flows**:
  1. **Card Deck Reading**: Every card from the Narrative Hook through the fact cards to Key Takeaways is self-contained prose. No footers, bare titles, or fragments.
  2. **Live Discovery & "Load More Facts"**: Searches, related-topic chips, and extra-fact loads use the same shared extraction and gate. If a deterministic deck is served first, background curation upgrades it for later views.
  3. **Seamless Fallback**: Layouts, typography, and pacing are identical whether the LLM or the deterministic engine produced the deck.
- **Visual Identity & Theme**: Unchanged. Warm parchment cards `#F7F5EE`, deep forest ink `#10231A`, emerald/amber accents, display headlines, uppercase monospace focus tags, and `DM Sans` body copy.
- **Card Labels**: Labels (e.g., OUTCOME, PRIMARY RECORD) are now derived from the card's content or its source section, not its slot in the deck. When no label is confidently assignable, the card uses a neutral **FACT** label. Position in the deck never forces a role.
- **Copy Density**: Target roughly 120–240 characters per fact card, trimmed at sentence boundaries, never mid-sentence.
- **Interactive Feedback & Motion**: Swipe physics, progress dots, and loading states are unchanged. Thumbs up/down now feed the quality loop (Decision 10). Topics that cannot yield enough high-scoring facts are quietly skipped.

## 3. Key Product Decisions & Trade-Offs

### Decision 1 — Rank Topics Before Extracting From Them
- *Chosen Approach*: Compute a **Topic Quality Score** before any snippet work, using cheap signals: Good/Featured status, article length, number of language editions, recent pageviews, and presence of hook-style sections (Controversy, Mystery, Investigation, Discovery, Legacy). Skip topics below a threshold; prioritize the rest for harvesting.
- *Why*: A game-show or discography article may not contain seven strong facts no matter how good the extractor is. Choosing better inputs removes much of the problem cheaply.
- *Alternatives Considered*: Relying on the 5-fact floor alone (kept as a backstop, but it only catches failures after the work is done).

### Decision 2 — HTML-Structured Candidate Extraction (No Raw-Text Splitting)
- *Chosen Approach*: Fetch article HTML (REST `page/html`), parse it, and take `<p>` elements from prose sections only. Skip infoboxes, tables, lists, captions, navboxes, and excluded sections (`References`, `External links`, `See also`, `Further reading`, `Cast`, `Track listing`, `Filmography`, `Episodes`, `Bibliography`). The unit is the paragraph; if trimming is needed, cut at a sentence boundary found with an abbreviation- and title-aware segmenter.
- *Why*: Parsing structure removes most metadata and list artifacts before any regex runs, and avoids the title-with-`?` split problem as a class rather than a case. Disambiguators such as "(game show)" are stripped before any title comparison.
- *Alternatives Considered*: Protecting titles containing `?`/`!` in a text splitter (retained as a secondary safeguard inside the segmenter, but not the primary defense).

### Decision 3 — Structural Quality Gate With Logged Reject Reasons
- *Chosen Approach*: Every candidate must pass all of:
  - Contains a finite verb (lightweight POS check).
  - At least ~8 words and within the character bounds.
  - At least 40% of its tokens do not appear in the article title (rejects title echoes).
  - Is not predominantly digits, names, or separators (rejects metadata, coordinates, ISBN/DOI, schedules, episode counts, name lists).
  - Does not begin with an unresolved pronoun or dangling conjunction (see Decision 5).
  - Does not match known boilerplate markers (`Tomorrow's picture:`, `Authors & editors:`, `Image Credit:`, `Free Lecture:`). This remains as a backstop, not the main defense.
  
  Each rejection records a reason code (`title_echo`, `no_verb`, `too_short`, `metadata`, `dangling_pronoun`, `boilerplate`) for debugging and for tuning.
- *Why*: A blacklist only catches patterns already seen. A structural gate catches "this is not a fact" in general.

### Decision 4 — Surprise Scoring With Penalties, Selected via MMR
- *Chosen Approach*: Score each surviving candidate as rewards minus penalties.
  - **Rewards**: concrete specifics that are *meaningful* (a quantity attached to a claim, not a bare date range), causal or contrast structure (*because*, *despite*, *instead*, *contrary to*), discovery/anomaly verbs used in a claim, hook-section context, and **novelty relative to the lead paragraph** (semantic distance from the article's generic summary, using embeddings where available, otherwise TF-IDF distance).
  - **Penalties**: definitional openers (*"X is an American…"*), date-only sentences, name lists, broadcast/release/production details, restatement of the lead, and keyword hits inside otherwise dry text.
  - **Selection**: Use **Maximal Marginal Relevance** to pick facts that are diverse in *content*, not merely spread across sections. Apply a **minimum score threshold**. A deck that cannot reach the threshold with at least 5 facts is skipped, so a high count of weak facts never passes.
- *Why*: Keywords like "however" and "discovered" appear constantly in dry prose, and digits and entities favor exactly the metadata we are trying to remove. Penalties and a novelty term address both.

### Decision 5 — Conservative Pronoun and Opener Handling
- *Chosen Approach*: If a candidate starts with a pronoun or a connective (*He*, *It*, *This*, *However,* …), either (a) prepend the immediately preceding sentence from the same paragraph as context if the combined length fits, or (b) drop the candidate. Never substitute a guessed referent. Safe edits only: strip citation markers, collapse whitespace, remove leading discourse markers that do not change meaning.
- *Why*: Regex-based pronoun resolution can silently change facts.

### Decision 6 — Whitelist Handling of Pre-Narrated Archives
- *Chosen Approach*:
  - **NASA APOD**: Take only the first one to two sentences of the `explanation` field. Truncate everything from the first boilerplate marker onward, and treat the remainder as untrusted. Discard anything that does not pass the structural gate.
  - **DPLA / DYK**: Same gate. DYK hooks are already editorially chosen, so they are prioritized (Decision 7).
- *Why*: A whitelist ("take only this known-good region") is more robust than enumerating every footer format.

### Decision 7 — Prefer Human-Curated Hooks as Primary Sources and Examples
- *Chosen Approach*: Treat Did You Know hooks, Featured article blurbs, and lead paragraphs of Good/Featured articles as first-class candidates that receive a source bonus. Use a small set of these as few-shot examples in the LLM prompt to define what "interesting" means for Riffle.
- *Why*: Editors have already done part of the selection work.

### Decision 8 — LLM as Primary Curator at Harvest, With Grounding and a Deterministic Fallback
- *Chosen Approach*: During background harvesting, when an API key is configured and the feature flag is on, send the article's top ~20 shortlisted candidates (plus section titles) to the model in one call per article, requesting structured JSON. The model:
  - selects and lightly tightens the 6–8 best self-contained facts,
  - assigns each a content-derived label (or `FACT`),
  - may return `skip: true` if the article lacks strong material.
  
  **Grounding checks run on every output before acceptance**: every number and named entity must appear in the source passage, and token or n-gram overlap with a source candidate must exceed a threshold. Any card failing grounding is discarded; if fewer than 5 remain, fall back to the deterministic selection for that article.
  
  For **live searches**, the deterministic result is served immediately and the article is queued for background curation, so the next view is better. The client never calls the LLM directly.
  
  **Configuration**: `GEMINI_API_KEY`, `ENABLE_AI_SNIPPET_CURATION`, and `AI_CURATION_MODEL` (model name is an env var, not hardcoded; verify the model ID against current Google documentation before release, since the `gemini-4-hydrogen` ID in v1 could not be confirmed). Rate-limit handling uses exponential backoff and a configurable requests-per-minute ceiling; quota numbers are not hardcoded, as free-tier limits change.
- *Why*: Harvest is offline, so the LLM's cost and latency are acceptable and its editorial judgment is the best available "interestingness" signal. Grounding checks keep it from inventing facts.

### Decision 9 — One Shared Extraction Module
- *Chosen Approach*: Ship the segmenter, gate, and scorer as a single module consumed by both server and client (or expose a cached server endpoint for live discovery and keep the client thin). No parallel re-implementations.
- *Why*: Mirrored logic in two codebases drifts, and drift reintroduces the bugs this change fixes.

### Decision 10 — Measure Quality and Close the Loop
- *Chosen Approach*:
  - Log every thumbs up/down with the card's features, score, source, section, and label.
  - Build a labeled set of ~200 snippets (interesting / neutral / bad) and report **precision@k** for every scoring change.
  - Use feedback and the labeled set to fit scoring weights rather than hand-tuning.
  - Add an LLM-as-judge regression check on a fixed sample of articles so changes to the gate or scorer are compared on quality, not only on passing tests.
- *Why*: The v1 test plan verified mechanics but not whether cards were interesting.

### Decision 11 — Versioned, Asynchronous Pool Cleanup
- *Chosen Approach*: Add a `quality_version` field to stored topics. On startup, the cleaner re-validates only records below the current version, runs asynchronously so startup is not blocked, prunes individual bad facts, drops topics that fall below the floor or score threshold (so background refresh replaces them), and logs removal stats (counts by reject reason).
- *Why*: Avoids reprocessing the whole pool on every boot and makes cleanup outcomes observable.

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

- **Architecture & Data Flow**:

```
┌─────────────────────────────────────────────────────────────────────────┐
│ Topic Selection                                                         │
│  • Topic Quality Score: Good/Featured, length, language editions,       │
│    pageviews, hook-style sections                                       │
│  • Skip low-scoring topics before any extraction                        │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ Sources                                                                 │
│  • Wikipedia article HTML (prose <p> only; no infobox/table/list/caption)│
│  • Editorially chosen hooks: DYK, Featured blurbs, Good/Featured leads  │
│  • Pre-narrated archives: APOD (first 1–2 explanation sentences only),  │
│    DPLA                                                                 │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ Candidate Extraction (shared module)                                    │
│  1. Strip HTML noise, citations, boilerplate tails                      │
│  2. Paragraph unit; trim at abbreviation/title-aware sentence boundary  │
│  3. Conservative opener handling (add prior sentence or drop)           │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ Structural Quality Gate (reject reasons logged)                         │
│  • Finite verb, min length, ≥40% non-title tokens                       │
│  • Not metadata / list / name-run; boilerplate backstop                 │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ Scoring & Selection                                                     │
│  • Rewards (meaningful specifics, causal/contrast, novelty vs. lead,    │
│    hook context, curated-source bonus) minus penalties                  │
│  • MMR for content diversity; minimum score threshold                   │
└──────────────────────────┬───────────────────────┬──────────────────────┘
                           │ Harvest, key + flag   │ Live requests, or
                           │ present               │ fallback
                           ▼                       ▼
┌─────────────────────────────────┐     ┌─────────────────────────────────┐
│ LLM Curator (model from env)    │     │ Deterministic Selector          │
│ • Picks/tightens 6–8 from top   │     │ • Top MMR picks                 │
│   ~20; content-derived labels   │     │ • Content-derived labels or     │
│ • May return skip               │     │   neutral FACT                  │
│ • Grounding check on every card │     │ • Queues article for background │
│   (fail → fallback)             │     │   curation                      │
└──────────────────────────┬──────┘     └──────────┬──────────────────────┘
                           └───────────┬───────────┘
                                       ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ Pool Cleaner & Delivery Layer                                           │
│  • Versioned (quality_version), async re-validation of JSON pool + DB   │
│  • Enforce ≥5 facts above score threshold, dedup, media pairing         │
│  • Deliver decks to Feed Engine & live discovery                        │
│  • Log feedback with features for precision@k and weight fitting        │
└─────────────────────────────────────────────────────────────────────────┘
```

- **Data Model & State**:
  - Card and fact schemas stay backward-compatible. New optional fields: `quality_version` (topic), `score` and `label_source` (fact), `reject_reason` (log only, not stored on cards).
  - Existing pool entries are cleaned in place and persisted to the JSON pool and relational cache without destructive migrations.
  - Environment variables: `GEMINI_API_KEY` (already in `.env.example`), `ENABLE_AI_SNIPPET_CURATION`, `AI_CURATION_MODEL`, optional `AI_CURATION_MAX_RPM`. Missing key or disabled flag means a silent no-op.
- **Interactive Component & Handler Mapping**:
  - **Server Pool Initialization & Refresh**: topic scoring, HTML extraction, gate, scoring/MMR, optional LLM curation with grounding, versioned async scrubbing; serves decks via existing `/api/feed` and share endpoints.
  - **Pre-Narrated Ingestion**: APOD whitelist truncation, then the same gate and threshold before the 5-fact floor check.
  - **Client Live Discovery & "Load More Facts"**: consumes the shared module (or a cached server endpoint). Serves the deterministic deck immediately and triggers background curation. No LLM calls from the client.
  - **Feedback Logging**: thumbs up/down events recorded with card features for evaluation.
- **Verification**:
  - *Unit tests*: title-with-question not split; "(game show)" disambiguator stripped for title comparison; APOD truncation at first marker; each reject reason fires on a crafted example; pronoun-opening candidates are dropped or context-prefixed, never rewritten; MMR avoids near-duplicates; startup cleaner honors `quality_version`; LLM fallback on missing key, `429`, error, and failed grounding; grounding rejects a card with an unsourced number.
  - *Regression fixtures*: the two production failures (Carmen Sandiego title card, APOD "Tomorrow's picture" card) as permanent tests.
  - *Quality evaluation*: precision@k on the ~200-item labeled set for every scoring change; LLM-as-judge comparison on a fixed article sample; track thumbs-down rate before and after rollout.

## 5. Suggested Rollout Order

1. **Immediate fixes**: structural gate, APOD whitelist, title-aware segmentation, and regression fixtures for the two known failures. Ship the versioned cleaner so legacy bad cards disappear.
2. **Structure and selection**: HTML paragraph extraction, scoring with penalties, MMR, score threshold, content-derived labels.
3. **Topic ranking**: Topic Quality Score and pre-extraction skipping.
4. **Measurement**: feedback logging and labeled set, then fit scoring weights.
5. **LLM curation**: harvest-time curator with grounding, skip option, and background upgrade for live topics.
6. **Client consolidation**: move live discovery onto the shared module or cached endpoint and remove the duplicated logic.
