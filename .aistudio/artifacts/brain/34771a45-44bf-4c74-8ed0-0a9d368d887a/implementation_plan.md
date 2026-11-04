# SmartScroll Implementation Plan: PRD Alignment Audit & Architecture

## Executive Summary
This implementation plan establishes a comprehensive path to align the SmartScroll application with the revised Product Requirements Document (`docs/smartscroll_prd.md`), incorporating user preferences:
1. **Cloud SQL PostgreSQL Database**: Provisioning Cloud SQL Developer Edition via the required standard flow, configured with Drizzle ORM, connection pooling (`pg.Pool`), and schemas for users, topics, content cards, and telemetry events.
2. **60-Second Ingestion Buffer (Telemetry Queue)**: An in-memory write buffer on the Express backend that queues swipe dwell times, citation clicks, and impression events, flushing them in transactional bulk batches to PostgreSQL every 60 seconds.
3. **Auto-Authentication & Device Identity Layer**: Server-issued anonymous JSON Web Tokens (JWT) minted on first scroll and persisted in local device storage. Auth enables persistent `seenIds` deduplication, personal dwell profiles, and saved offline collections, with an optional escalation path to Google OAuth.
4. **Lenient Depth Harvesting Gate**: A calibrated article quality filter that ensures genuine narrative depth while preserving esoteric articles, strange phenomena, and niche hoaxes without discarding them due to rigid word-count limits.
5. **Dynamic Slotting Matrix & Feed Multiplexing**: Exact alignment of Slots 1–5 (Top 5%, 5–10%, Control, 10–20%, Control) and Slot 6+ four-category round-robin multiplexing.
6. **North Star Metric (Depth Conversion Rate - DCR)**: Telemetry and UI support for tracking deep-dive sheet expansions, citation verification clicks, and saved bookmarks.

---

## 1. PRD Alignment Audit & Gap Analysis

| PRD Section | Requirement | Current Codebase State | Alignment Action |
| :--- | :--- | :--- | :--- |
| **§ 1.1 DCR Metric** | Primary North Star: Depth Conversion Rate (deep-dive expand, citation click, bookmark export). | Only tracks swipe dwell & impressions in memory/JSON. | Add explicit telemetry events for `DEEP_DIVE_EXPAND`, `CITATION_CLICK`, and `TOPIC_SAVE`; calculate DCR. |
| **§ 2 & § 3.1 Auth** | Auto-auth via server-issued device JWT on first scroll; optional escalation to OAuth. | Pure client-side `localStorage.getItem('smartscroll_user_id')` with no JWT handshake or escalation. | Implement `/api/auth/handshake` issuing signed JWT tokens; verify on telemetry and sync endpoints; support Google Sign-In escalation. |
| **§ 3.1 Storage** | PostgreSQL database with relational schemas; 60s batch write telemetry buffer. | In-memory JSON files (`data/metrics.json`, `data/contentPool.json`). | Check Cloud SQL eligibility, prompt user consent UI, provision Cloud SQL Postgres, setup Drizzle ORM schemas, and implement 60s flush buffer. |
| **§ 2 Depth Gate** | Topic depth validation ($\ge 1,500$ words, $\ge 3$ sub-sections, link degree $\ge 10$). | Only checks paragraph counts ($\ge 2$ paragraphs, $\ge 50$ chars). | Implement calibrated filter (e.g. $\ge 500$ words, $\ge 2$ structural sections) per user decision to preserve esoteric topics. |
| **§ 4.1 Curation** | Curated seeds across 4 categories; header dictionary filtering; exclude hardcoded ghost ships. | Contains seeds and regexes, but category naming and seed lists need exact sync with `Unsolved problems in history`. | Sync category seeds in `server/contentPool.ts` and `wikipediaService.ts` matching the PRD categories while replacing ghost ships. |
| **§ 4.2 & § 4.3 Slotting** | Laplace smoothing ($\frac{swipes + 1}{impressions + 2}$), 24h fatigue decay, exact Hook Zone (Slots 1–5 brackets) + Category Multiplexing (Slot 6+). | Basic Laplace and decay exist; slot brackets require exact bracket partitioning (0–5%, 5–10%, Control, 10–20%, Control, then round-robin). | Refactor `server/feedEngine.ts` to strictly adhere to the PRD slotting distribution and multiplexing rules. |
| **§ 5 Data Sanitization** | Regex stripping (`/\[\d+\]\|\[citation needed\]/g`), interface cleanup, fallback guard (`section: 1`). | Partial regex cleanup in card parser. | Standardize regex pipeline in Wikipedia parser with Section 1 fallback guard. |

---

## 2. Architecture & Technical Design

### 2.1 Database & ORM Layer (Cloud SQL PostgreSQL + Drizzle)
- **Eligibility & Consent**: Follow `cloudsql-setup` skill guidelines (`CheckFeatureEligibility` RPC $\rightarrow$ `show_aistudio_ui` for user consent $\rightarrow$ `CreateInstance` RPC).
- **Drizzle Schema (`src/db/schema.ts`)**:
  - `users`: `id` (serial PK), `device_token` (text unique), `firebase_uid` (text nullable unique), `created_at`, `last_active_at`.
  - `topics`: `id` (text PK, e.g. wiki slug), `title`, `category`, `extract`, `section_title`, `word_count`, `section_count`, `verified_media_url`, `media_type`, `created_at`.
  - `cards`: `id` (text PK), `topic_id` (FK to topics), `card_type` (`statement_twist`, `deep_dive_sheet`, `timeline`), `content` (jsonb), `total_impressions` (integer default 0), `total_swipes` (integer default 0), `engagement_score` (real), `final_rank_score` (real), `updated_at`.
  - `telemetry_events`: `id` (serial PK), `user_id` (FK to users), `card_id` (text), `event_type` (`IMPRESSION`, `SWIPE`, `DWELL`, `DEEP_DIVE_EXPAND`, `CITATION_CLICK`, `TOPIC_SAVE`), `dwell_ms` (integer), `timestamp` (timestamp with timezone).
- **Connection Pooling (`src/db/index.ts`)**:
  - Use `pg.Pool` with lazy connection and object configuration: `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`.

### 2.2 Telemetry Ingestion Buffer (60-Second Batch Writes)
- `server/telemetryQueue.ts`:
  - In-memory event array receiving incoming telemetry via `/api/telemetry/event` and `/api/telemetry/batch`.
  - Timer executes every 60,000ms (and flushes on process termination).
  - Bulk inserts events into PostgreSQL `telemetry_events` in a single transaction.
  - Updates running counters on `cards` table (`total_impressions`, `total_swipes`, `engagement_score`).

### 2.3 Device Auto-Authentication & Account Escalation
- `server/auth.ts`:
  - Middleware for issuing and verifying HMAC SHA-256 JWT tokens.
  - Endpoint `POST /api/auth/device-handshake`: Client sends existing token from `localStorage` or requests a new one. Server mints signed JWT with `deviceId` and claims.
  - Endpoint `POST /api/auth/escalate`: Merges anonymous device history and bookmarks into authenticated Firebase/Google account upon user sign-in.

### 2.4 Feed Engine Refactoring (PRD § 4.2 & § 4.3)
- **Metrics Calculation**:
  - Laplace Score: `(swipes + 1) / (impressions + 2)`
  - Decay: `EngagementScore / ((daysSinceAdded + 1) ** 1.2)`
- **Dynamic Slotting Matrix**:
  - Slot 1: Random pick from Top 5% ranking pool.
  - Slot 2: Random pick from 5%–10% ranking pool.
  - Slot 3: Control pick (newly harvested / unranked cards).
  - Slot 4: Random pick from 10%–20% ranking pool.
  - Slot 5: Control pick (unranked cards).
  - Slot 6+: Round-robin multiplexing across the four core categories:
    `Biographical Intrigue` $\rightarrow$ `Scientific Phenomena` $\rightarrow$ `Cultural Myths` $\rightarrow$ `Historical Anomalies`.
- **Client Deduplication (`seenIds`)**:
  - Server removes any card whose ID matches `seenIds` in request payload before assembling the slots.

### 2.5 Lenient Topic Depth Harvester & Category Sync
- **Depth Quality Filter**:
  - Lenient threshold: $\ge 500$ words, $\ge 2$ structural sections, non-stub verification.
  - Exclusion heuristic: Exclude standard chronological celebrity bios; prioritize structural events, mysteries, hoaxes, and discoveries.
- **Category Seeds**:
  1. *Historical Anomalies & Mysteries*: `Category:Historical_mysteries`, `Category:Anomalies`, `Category:Lost_cities_and_towns`, `Category:Unsolved_problems_in_history` (replacing hardcoded ghost ships).
  2. *Scientific Phenomena & Oddities*: `Category:Fringe_science`, `Category:Accidental_discoveries`, `Category:Unexplained_phenomena`, `Category:Cryptids`.
  3. *Biographical Intrigue & High Drama*: `Category:Lists_of_unusual_deaths`, `Category:Impostors`, `Category:Hermits`, `Category:People_who_disappeared_mysteriously`.
  4. *Cultural Myths, Hoaxes, & Lore*: `Category:Common_misconceptions`, `Category:Mythological_objects`, `Category:Literary_hoaxes`, `Category:Urban_legends`.
- **Section Header Dictionary**:
  - Case-insensitive search: `misconception`, `discovery`, `controversy`, `legend`, `myth`, `purpose`, `hoax`, `legacy`, `curse`, `origin`.
  - Fallback: Capture `section: 1` if no matching header found.

### 2.6 UX & Depth Conversion Features
- **Depth Actions**:
  - Citation verification button linking to primary Wikipedia / Smithsonian record.
  - Deep Dive expansion sheet providing full narrative context.
  - Save/Bookmark button to store articles in an offline collection.
- **Conversion Tracking**:
  - Client fires DCR telemetry events upon interacting with depth features.

---

## 3. Phased Implementation Roadmap

### Phase 1: Database Setup & Drizzle Configuration
1. Check Cloud SQL feature eligibility via `rpc_action CheckFeatureEligibility`.
2. Present Cloud SQL setup UI via `show_aistudio_ui` (`ui_type: "cloudsql_setup"`).
3. Upon user confirmation, provision instance with `CreateInstance`.
4. Install `drizzle-orm`, `drizzle-kit`, `pg`, `@types/pg`.
5. Create schema definition `src/db/schema.ts` and connection pool `src/db/index.ts`.
6. Run database migration / schema push.

### Phase 2: Telemetry Ingestion Queue & Auth Layer
1. Implement JWT device handshake and auth middleware in `server/auth.ts`.
2. Implement in-memory 60-second batch queue in `server/telemetryQueue.ts`.
3. Connect Express endpoints `/api/auth/device-handshake`, `/api/telemetry/event`, and `/api/telemetry/batch`.
4. Integrate device JWT storage in `src/services/telemetryService.ts`.

### Phase 3: Feed Recommendation Engine & Harvester Alignment
1. Refactor `server/feedEngine.ts` to implement exact PRD Slotting Matrix (Slots 1–5 + Slot 6+ Multiplexing).
2. Update category seeds and header dictionary in `server/contentPool.ts`.
3. Implement lenient depth validation ($\ge 500$ words, $\ge 2$ sections, structural event check).
4. Integrate regex sanitization (`/\[\d+\]|\[citation needed\]/g`, interface artifact cleanup, fallback to Section 1).

### Phase 4: UI Alignment, Saved Collections & DCR Tracking
1. Ensure full-bleed responsive cards, native video controls, and dynamic typography.
2. Add "Save to Collection" functionality and offline bookmark view.
3. Wire depth interaction events (`DEEP_DIVE_EXPAND`, `CITATION_CLICK`, `TOPIC_SAVE`) to measure Depth Conversion Rate.
4. Verify compilation and end-to-end user flow.

---

## 4. Verification Plan

1. **Compilation & Linting**:
   - Run `compile_applet` and verify no TypeScript or bundle errors.
2. **Database Verification**:
   - Confirm Cloud SQL connection and verify table schemas (`users`, `topics`, `cards`, `telemetry_events`).
3. **Telemetry Ingestion Test**:
   - Simulate card scroll and dwell events; verify 60s batch writes commit without latency impact on feed requests.
4. **Feed Matrix Test**:
   - Verify Slots 1–5 match ranking brackets (Top 5%, 5–10%, Control, 10–20%, Control) and Slot 6+ alternates across the 4 categories.
5. **Deduplication Test**:
   - Verify `seenIds` in client requests prevents cards from repeating.
6. **Depth Conversion Test**:
   - Verify expanding deep dives and clicking citations triggers DCR events.
