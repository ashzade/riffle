# Phase 1: Permanent PostgreSQL Archive & Schema

## Objective
Replace Riffle's rotating ~150-topic memory/JSON pool with a permanent, non-evicting **PostgreSQL** archive (using the project's existing `Drizzle ORM` setup) backed by an exportable JSON seed/snapshot fallback. Ensure shared topic URLs never 404 by supporting soft retirement (`retiredAt`) and deterministic daily featured topic scheduling (`dailyFeatures`).

---

## Global Guardrails for This Phase
- **No Revision Provenance**: Do not add columns or fields for source article revision IDs.
- **No Eviction**: Remove all logic that deletes or rotates out older topics at 180 entries or on a 24-hour timer.
- **Preserve Existing IDs**: Existing topic IDs must remain valid so previously shared links (`/?t=<id>`) continue to resolve.

> **Guardrail rescoped — 2026-12-07, `specs/adr/ADR-0005-source-revision-provenance.md`.** "Do not add columns or fields for source article revision IDs" stands for this phase's Postgres tables — they gain no revision column. Pipeline-deck cards carry `metadata.sourceRevisionId` in the content pool and the existing archive `metadata` jsonb (`src/db/schema.ts:48`); recorded provenance is not a schema change.

---

## Implementation Tasks

### 1. Extend Drizzle Database Schema (`shared/schema.ts` or equivalent)
Inspect the existing PostgreSQL / Drizzle schema and extend or create the following tables:
- **`topics`**:
  - Ensure columns exist for: `id` (primary key), `title`, `category`, `tags` (JSONB/array), `sourceName` (e.g., `'Wikipedia'`, `'Cleveland Museum of Art'`, `'NASA APOD'`), `sourceLabel` (e.g., `'Wiki'`), `sourceUrl`, `disputeLabel` (`'Legend' | 'Disputed' | 'Myth' | null`), `relatedTopicIds` (JSONB array of 3–5 topic IDs), `publishedAt` (timestamp, indexed), and `retiredAt` (nullable timestamp, indexed).
- **`topicCards` (or structured JSONB + chapters table)**:
  - Store the initial deck slides (`slideIndex`, `type`: `'hook' | 'fact' | 'summary'`, `headline`, `body`, `mediaType`: `'image' | 'video' | 'none'`, `mediaUrl`, `mediaAttribution`, `quote`, `sourceLabel`, `sourceUrl`).
- **`topicChapters`**:
  - Store ordered post-deck article continuations (`id`, `topicId` FK, `chapterIndex`, `sectionTitle`, `passages` JSONB array, `mediaUrl`, `mediaType`, `mediaAttribution`) so `/api/topics/:id/chapters` can stream remaining sections deterministically without loading entire articles upfront.
- **`dailyFeatures`**:
  - `featureDate` (primary key, `YYYY-MM-DD` UTC string), `topicId` (FK to `topics.id`), `createdAt`.
- **Telemetry & Bookmarks**:
  - Ensure `telemetryEvents` supports `dwellMs` (integer), `hookViewed3s` (boolean), `sessionId` (text), and `refShare` (boolean/text).
  - Ensure device-scoped bookmarks (`deviceId`, `topicId`, `savedAt`) exist in PostgreSQL.

### 2. Build the Archive Repository & In-Memory Index
- Create or refactor the archive storage service so PostgreSQL is the source of truth:
  - Hydrate an in-memory index on server boot for fast feed assembly, refreshing cleanly when ingestion adds new topics.
  - Implement indexed queries for:
    1. **Active topics** (`retiredAt IS NULL`).
    2. **New topics since timestamp** (`retiredAt IS NULL AND publishedAt > since`).
    3. **Single topic lookup by ID** (returning active topics normally, and returning `{ status: 'retired', topic }` when `retiredAt IS NOT NULL` rather than 404).
    4. **Chapter pagination** (`getTopicChapters(topicId, afterIndex, limit)`).
    5. **Deterministic Today's Topic** (`getOrAssignDailyFeature(utcDateStr)`): If `dailyFeatures` has an entry for `YYYY-MM-DD`, return it; otherwise deterministically select a high-quality, non-retired, illustrated topic not recently featured and persist it in `dailyFeatures`.

### 3. Remove Pool Eviction & Add JSON Snapshot Fallback
- Locate and delete any pool cap (`180` topics) or 24-hour destructive rotation jobs.
- Implement a JSON snapshot export/import helper (`data/archive-snapshot.json` or existing seed path):
  - On boot, if PostgreSQL `topics` is empty, automatically hydrate from the local JSON seed/snapshot.
  - Provide a helper to export the current PostgreSQL archive to the JSON backup file.

---

## Verification & Exit Criteria
- [ ] Drizzle schema pushes/migrates cleanly against PostgreSQL.
- [ ] Restarting the server preserves all stored topics and Today's Topic for the current UTC date.
- [ ] Unit tests verify: (a) topics beyond 200+ entries are never evicted, (b) `publishedAt > since` returns only newer active topics, and (c) looking up a topic with `retiredAt` set returns a structured retired payload instead of throwing 404.
- [ ] Typecheck and build succeed without errors.