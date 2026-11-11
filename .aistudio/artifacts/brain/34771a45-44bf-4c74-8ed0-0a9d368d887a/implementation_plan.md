# Pre-Narrated Media Feed Expansion & Architecture Hardening

Expand the pre-narrated media feed pipeline (NASA APOD, Library of Congress, Wikimedia DYK, and DPLA) to higher harvest volume and pool capacity, wire the verified DPLA API key with the correct v2 schema, and fix the PostgreSQL bookmark foreign key synchronization.

### User Review & Critical Decisions

> [!IMPORTANT]
> **Summary of Confirmed Directives:**
> - **Harvest Volume & Pool Sizing**: Confirmed to expand harvest volume and pool size beyond the original 120-card cap. The pool size will be expanded (`POOL_SIZE_MIN = 120`, `POOL_SIZE_MAX = 180`), and `PRE_NARRATED_CAP` increased to 80 cards (~45% of the total pool).
> - **DPLA Integration & Key**: User provided DPLA API key (`fff21085bdc820c3808737df8456525e`). Live endpoint probing revealed two API defects in the previous fetcher draft (`rows` parameter unrecognized by DPLA v2, and `q=*` rejected). The fetcher will use `page_size`, `sourceResource.type=image`, curated topic queries, and correct `docs[]` schema mapping.
> - **PostgreSQL Bookmark Constraint**: Pre-narrated cards and background harvests will be synced to the PostgreSQL `topics` table with matching primary keys (`topics.id = card.id`), resolving the `user_bookmarks_topic_id_topics_id_fk` 500 error when users bookmark cards.

---

### 1. Overview & Core Concept

- **What It Does**: SmartScroll ingests high-authority editorial narratives and visual assets from four external sources (NASA APOD, Library of Congress Free-to-Use collections, Wikimedia "Did You Know", and the Digital Public Library of America). The cards are normalized into standard SmartScroll cards and served in the infinite feed with zero client-side architectural fragmentation.
- **Target Audience / Persona**: Users seeking intellectually stimulating, visually striking micro-learning cards pairing human-written editorial narratives with high-definition historical photography, cosmic imagery, and museum artifacts.
- **Key Value**: Delivers professional, human-curated narratives directly to users without LLM hallucination, expands visual diversity (Space, History, Culture, Art), and ensures seamless cloud bookmarking and persistence.

---

### 2. User Experience & Visual Design

- **Key User Flows**:
  1. *Vertical Feed Discovery*: The user scrolls through the 5-slot matrix feed. Pre-narrated cards (APOD galaxy images, Library of Congress historical maps, DYK trivia hooks, DPLA archival photographs) appear naturally mixed with Wikipedia articles.
  2. *Card Swiping & Narrative Flow*: The first card (hook card) displays the full-bleed high-definition archival image with an attribution badge (e.g. `NASA APOD (Public Domain)` or `DPLA / Liverpool Public Library`). Subsequent horizontal swipes present text-dominant fact cards with key insights, preventing visual repetition.
  3. *Cloud Bookmarking*: The user taps the bookmark icon on any topic row. The bookmark is saved locally in state and synced to PostgreSQL (`/api/bookmarks`). The bookmark appears under the user's saved list without database foreign key errors.

- **Visual Identity & Theme**:
  - *Color Palette & Tokens*: Dark slate canvas (`bg-slate-950`), subtle borders (`border-slate-800`), high-contrast typographic hierarchy with amber accents (`text-amber-400` for `PRIMARY RECORD` focus tags, `text-cyan-400` for scientific topics).
  - *Attribution Badges*: Rendered in `SmartScrollMediaViewer` via semi-transparent frosted pills (`bg-black/60 backdrop-blur-md text-slate-300 text-xs px-2.5 py-1 rounded-full`).
  - *Single-Image Pacing*: The hook card is visual-dominant; fact cards default to clean text-dominant editorial cards to maintain reading cadence and eliminate duplicate image flashes.

---

### 3. Key Product Decisions & Trade-Offs

- **Decision 1: Pool Sizing & Harvest Volume Expansion**
  - *Chosen Approach*: Increase `POOL_SIZE_MIN` from 80 to 120, `POOL_SIZE_MAX` from 120 to 180, and `PRE_NARRATED_CAP` from 40 to 80. Increase per-source harvest batch sizes (APOD: up to 10; LoC: up to 24 across 3 collections; DYK: up to 15; DPLA: up to 20 across historical/scientific queries).
  - *Why*: Accommodates the user's directive to expand harvest volume while maintaining an ample balance of Wikipedia deep-dives (100–120 cards) and pre-narrated visual gems (60–80 cards).
  - *Alternatives Considered*: Raising pool size to 500+ would increase JSON write overhead on disk and dev server memory. 180 cards provides 36 full 5-slot viewports before repeating.

- **Decision 2: DPLA V2 API Schema & Query Strategy**
  - *Chosen Approach*: Update `fetchDpla` in `server/preNarrated.ts` to use `https://api.dp.la/v2/items?sourceResource.type=image&page_size=25&q={rotatingTopic}&api_key={KEY}`. Parse `data.docs`, extracting `doc.id`, `doc.object` (direct image link), `doc.sourceResource.title`, `doc.sourceResource.description`, and `doc.dataProvider`.
  - *Why*: DPLA v2 strictly rejects `rows` and `q=*` with bad request errors. Querying `sourceResource.type=image` guarantees image availability, and rotating queries (`astronomy`, `history`, `revolution`, `archaeology`) yields diverse topics.
  - *Alternatives Considered*: Requesting only `q=history` produces monotonous content. The rotating category list matches SmartScroll's 4 narrative groups.

- **Decision 3: Canonical Primary Key Alignment for Database Sync**
  - *Chosen Approach*: In `syncCardsToDatabase()` (`server/contentPool.ts`), set `topicId = card.id` directly instead of a title slug. Call `syncCardsToDatabase(newCards)` inside `refreshContentPool()` and `refreshPreNarrated()`.
  - *Why*: The frontend client uses `card.id` as the topic identifier in state and sends `{ topicId: cardId }` to `POST /api/bookmarks`. By storing `topics.id = card.id`, the foreign key constraint `user_bookmarks_topic_id_topics_id_fk` is always satisfied.
  - *Alternatives Considered*: Translating IDs on the client would break existing cached sessions and require client refactoring. Setting `topics.id = card.id` in the backend fixes both cold starts and live bookmarks cleanly.

---

### 4. Technical Architecture & Data Strategy

```
┌────────────────────────────────────────────────────────────────────────┐
│                        PRE-NARRATED INGESTION                          │
│                                                                        │
│  ┌───────────────┐  ┌───────────────┐  ┌───────────────┐  ┌──────────┐ │
│  │   NASA APOD   │  │  Library of   │  │   Wikimedia   │  │   DPLA   │ │
│  │science.nasa.gov  │ Congress JSON │  │   DYK Scraping│  │  API v2  │ │
│  └───────┬───────┘  └───────┬───────┘  └───────┬───────┘  └─────┬────┘ │
│          │                  │                  │                │      │
│          ▼                  ▼                  ▼                ▼      │
│   [ fetchApod ]       [ fetchLoc ]       [ fetchDyk ]     [ fetchDpla ] │
└──────────┼──────────────────┼──────────────────┼────────────────┼──────┘
           │                  │                  │                │
           └──────────────────► [ harvestPreNarrated ] ◄──────────┘
                                        │
                                        ▼ (Normalizer & Validator)
                        ┌───────────────────────────────┐
                        │     buildPreNarratedCard      │
                        │ - splitProtectedSentences     │
                        │ - resolveLeadingPronouns      │
                        │ - meetsQualityThreshold (800+)│
                        │ - facts: text_dominant        │
                        └───────────────┬───────────────┘
                                        │
                                        ▼
                        ┌───────────────────────────────┐
                        │      server/contentPool       │
                        │ - Pool: 120 min / 180 max     │
                        │ - Pre-narrated cap: 80        │
                        │ - Periodic 6h cron & top-up   │
                        │ - Writes to contentPool.json  │
                        └───────┬───────────────┬───────┘
                                │               │
                                ▼               ▼
     ┌─────────────────────────────┐         ┌─────────────────────────────┐
     │      PostgreSQL DB Sync     │         │      Feed Engine API        │
     │ - topics (id = card.id)     │         │ - POST /api/feed            │
     │ - cards (id = card.id)      │         │ - Multiplex 4 groups        │
     │ - user_bookmarks (FK valid) │         │ - 1-in-3 organic ratio      │
     └─────────────────────────────┘         └──────────────┬──────────────┘
                                                            │
                                                            ▼
                                             ┌─────────────────────────────┐
                                             │     React Mobile Client     │
                                             │ - TopicRow / Hook Card      │
                                             │ - Attribution badge pill    │
                                             │ - Text-dominant fact swipes │
                                             │ - Cloud bookmarking toggle  │
                                             └─────────────────────────────┘
```

#### Detailed Verification & Implementation Tasks:
1. **Environment Configuration**:
   - Update `.env` with `DPLA_API_KEY=fff21085bdc820c3808737df8456525e`, `PRE_NARRATED_REFRESH_HOURS=6`, `PRE_NARRATED_CAP=80`.
   - Update `.env.example` with documented keys and defaults.
2. **DPLA Fetcher Refinement (`server/preNarrated.ts`)**:
   - Replace invalid `rows` and `q=*` query parameters with `page_size=20` and dynamic topic queries (`sourceResource.type=image&q=history|astronomy|archaeology|revolution`).
   - Map `doc.object` / `doc.isShownAt`, title array/string, and description array/string.
   - Expand APOD, LoC, and DYK batch fetch sizes.
3. **Pool Sizing & Scheduling (`server/contentPool.ts` & `server.ts`)**:
   - Adjust `POOL_SIZE_MIN = 120`, `POOL_SIZE_MAX = 180`.
   - Update `refreshPreNarrated()` and `refreshContentPool()` to persist new cards to both `contentPool.json` and PostgreSQL `syncCardsToDatabase(newCards)`.
   - Ensure `syncCardsToDatabase()` uses `topicId = card.id`.
4. **Build & Lint Verification**:
   - Execute `compile_applet` and `lint_applet`.
   - Test live harvest with all 4 sources active via `npx tsx`.
