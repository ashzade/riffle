# Phase 2: Content Ingestion, Narrative Ordering & Strict Safety

## Objective
Upgrade Riffle's ingestion and content-processing pipeline to enforce strict safety rules (zero violence/atrocity/death; zero living-person biographies), assemble **5–8 cards in natural narrative order** (`Setup -> Turn -> Consequence`), extract full-article chapters for **Keep reading**, auto-expand single-card items, label folklore/disputed topics, and integrate **Cleveland Museum of Art (CC0)** and **NASA APOD** alongside **Wikipedia**.

---

## Global Guardrails for This Phase
- **Strict Violence/Atrocity/Death Exclusion**: Any topic categorized under or substantially about violence, atrocity, war crimes, massacres, murder, suicide, serial killers, terrorism, or death must be **hard-rejected** (no content-note exceptions).
- **Zero Living-Person Biographies**: Reject all biographies of living people (check Wikipedia categories like `Living people`, `births` without `deaths`, infoboxes, and text patterns).
- **No Unrelated Fallback Images**: Delete any second-pass image assignment loop that attaches gallery images to unrelated cards. Reject logos, flags, maps-as-icons, and generic icons unless they are the primary subject.
- **No Revision Provenance**: Strip/omit all revision IDs during parsing.

> **Superseded in part — 2026-12-07, `specs/adr/ADR-0004-sensitive-subject-content-note-tier.md`.** The "Strict Violence/Atrocity/Death Exclusion" guardrail above is superseded: violence/atrocity/death/mass-casualty topics are eligible with a structured `contentNote` and strict non-graphic media (vision §6.3). The hard-reject list narrows to: living-person biographies, serial killers, mass/school shootings, suicide/self-harm, pornographic/erotic content, sexual abuse/child abuse, graphic gore. The other guardrails in this phase are unaffected; the revision-provenance guardrail is rescoped by ADR-0005 — see below.

> **Guardrail rescoped — 2026-12-07, `specs/adr/ADR-0005-source-revision-provenance.md`.** "Strip/omit all revision IDs during parsing" stands for the app's own sourcing parsers. The riffle-pipeline deck path is a separate system with its own contract: it records `revision_id` in every published document (vision §6.4 P0), and imported cards carry it in `metadata.sourceRevisionId`.

---

## Implementation Tasks

### 1. Harden Eligibility & Safety Gate
- Create a dedicated `evaluateTopicEligibility(rawArticle)` validator used across all ingestion sources and archive migrations:
  - **Living Person Filter**: Reject if categories/metadata indicate a living person (e.g., `Category:Living people`, living birth-year indicators without death year, contemporary living subjects).
  - **Violence / Atrocity / Death Filter**: Expand keyword, category, and lead-text classifiers to block violence, atrocity, death, homicide, torture, disasters with mass casualties, and morbid subjects.
  - **Minimum Depth Gate**: Require sufficient vetted passages to build a hook + at least 5 distinct cards (or eligible for auto-expansion).

### 2. Narrative Ordering (`5–8` Cards) & Full-Article Chapter Extraction
- Refactor the article parser so it preserves the source article's structural order (`Lead` -> ordered `H2`/`H3` sections):
  - **Hook Card (Slide 0)**: Craft a sharp, complete-sentence hook (`<= 45` words) with a verified subject image (or `mediaType: 'none'` if none qualifies).
  - **Initial Deck (`5–8` Cards)**: Select high-interest passages across the article's progression and **sort them strictly by their original section/paragraph order** (`Setup -> Turn -> Consequence`) rather than shuffling by surprise score.
  - **Chapter Continuation Storage**: Package the remaining vetted `H2`/`H3` sections of the article into ordered `topicChapters` entries so **Keep reading** can load the rest of the story sequentially in the same card format.

### 3. Auto-Expand Single-Card Verbatim Items
- For single-paragraph verbatim items (`Simple Wikipedia`, `English Wikipedia` stubs/summaries, `Cleveland Museum of Art` object notes):
  - Automatically fetch the full structured English Wikipedia article sections (or paired historical/artistic context sections) at ingestion time so every feed entry launches as a complete `5+` card narrative deck.

### 4. Fact-Specific Media Verifier & Video Support
- Ensure media is attached to a card **only** when the image/video caption, filename, or section context directly corresponds to that specific card's fact.
- Remove any round-robin or fallback loop that assigns spare gallery images to unillustrated text cards; leave unillustrated cards as `mediaType: 'none'` (Text Card).
- Support embeddable open video cards (e.g., Wikimedia Commons / NASA video / `youtube-nocookie` verified educational embeds) with CC0/CC-BY/Public Domain attribution metadata.

### 5. Dispute / Myth Detector & Secondary Sources (`CMA CC0` + `NASA APOD`)
- **Myth / Legend / Disputed Labeling**: Inspect article categories and lead phrasing (e.g., `urban legend`, `folklore`, `mythology`, `disputed`, `hoax`, `unverified`, `apocryphal`) to assign `disputeLabel`: `'Legend' | 'Disputed' | 'Myth' | null`.
- **Curated Secondary Sources**: Trim noisy third-party feeds and retain/implement clean ingesters for:
  1. **Wikipedia** (Primary: Featured Articles, Good Articles, DYK, and curated topical categories).
  2. **Cleveland Museum of Art Open Access API** (CC0 artworks + rich curatorial provenance/story expanded into `5+` narrative cards).
  3. **NASA APOD** (Public domain astronomy imagery + scientific explanation expanded with linked Wikipedia context into `5+` narrative cards).
- **Related Topic Graph**: Compute `3–5` strongly related active archive topic IDs per topic (by shared tags, category, and entity overlap).

---

## Verification & Exit Criteria
- [ ] Unit tests confirm living people (e.g., living actors/athletes/politicians) and violence/atrocity/death topics are strictly rejected.
- [ ] Unit tests confirm generated deck cards follow original section order (`Setup -> Turn -> Consequence`), hooks are `<= 45` words, and unillustrated cards have `mediaType: 'none'` rather than unrelated fallback images.
- [ ] Unit tests confirm `disputeLabel` accurately tags folklore/disputed articles and `topicChapters` captures remaining article sections.
- [ ] Typecheck and build pass.