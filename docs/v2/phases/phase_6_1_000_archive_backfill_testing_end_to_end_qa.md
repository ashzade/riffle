# Phase 6: 1,000+ Archive Backfill, Testing & End-to-End QA

## Objective
Execute and verify an idempotent **archive backfill & expansion pipeline** to populate PostgreSQL (and the local JSON backup snapshot) toward Riffle's **1,000+ permanent, narrative-ordered, safety-vetted topic archive**, and run comprehensive automated and live-browser QA across all V1 requirements.

---

## Global Guardrails for This Phase
- **Idempotency**: Running the backfill script multiple times must safely upsert/enrich existing topics without creating duplicates or breaking existing topic IDs.
- **Strict Safety Audit**: Every single topic in the final archive (including legacy/curated seed topics) must pass the updated safety validator—zero living-person biographies, zero violence/atrocity/death topics, and zero revision provenance stored.
- **Source Link & Media Integrity**: Verify `Wiki ↗` / `sourceUrl` is valid on every topic, and verify zero unrelated fallback images exist on text-only cards.

> **Safety-audit clause rescoped — 2026-12-07, `specs/adr/ADR-0005-source-revision-provenance.md`.** "Zero revision provenance stored" stands for the archive schema — no revision columns. Pipeline-deck cards carry `metadata.sourceRevisionId` by design (vision §6.4 P0). The living-person and violence/atrocity criteria of this audit are unchanged.

---

## Implementation Tasks

### 1. Build Idempotent Archive Backfill & Enrichment CLI (`scripts/backfill-archive.ts` or equivalent)
Create a runnable script (`npm run archive:backfill`) that performs the following steps safely in batches:
1. **Audit & Migrate Legacy Curated/Pool Topics**:
   - Run all existing topics through `evaluateTopicEligibility`. Soft-retire (`retiredAt = now()`) or exclude any legacy topic that violates the living-person or violence/atrocity/death rules.
   - Auto-expand any existing single-card items into full `5–8` card narrative decks + `topicChapters`.
   - Backfill `disputeLabel` (`Legend` / `Disputed` / `Myth` / `null`) and `publishedAt`.
2. **Harvest Vetted Topics Toward `1,000+` Target**:
   - Pull from curated Wikipedia Featured Articles, Good Articles, vital/educational categories (History, Science, Art & Architecture, Natural World, Engineering, Language, Space, Archaeology), plus **Cleveland Museum of Art (CC0)** and **NASA APOD**.
   - Process through the Phase 2 narrative parser (`Hook <= 45 words`, `5–8` ordered facts, `topicChapters`, fact-specific media verification).
   - Persist directly to PostgreSQL.
3. **Rebuild Related Topic Links & JSON Backup Snapshot**:
   - Ensure every active topic has `3–5` valid, active `relatedTopicIds`.
   - Export the updated archive to the local JSON backup snapshot so fresh environments can hydrate immediately without external API delays.

### 2. Automated Unit & Integration Test Suite
Add or update tests verifying every V1 invariant:
- **Content Safety**: Living-person biographies and violence/atrocity/death topics are blocked across ingestion and backfill.
- **Narrative & Media Rules**: Decks contain `5–8` cards in section order; hooks are `<= 45` words; unillustrated cards have `mediaType: 'none'`.
- **Ranking & Telemetry**: Active `dwellMs` and `hook_viewed_3s` boost ranking; `source_click` / `wiki_click` has `0` impact on quality score or DCR; variety guard prevents `>= 3` consecutive same-category rows.
- **Feed & Share Flows**: Today's Topic is pinned at index 0; `publishedAt > since` topics appear immediately after Today's Topic; retired topic IDs return `{ status: 'retired' }`.

### 3. Live Browser End-to-End QA (Desktop `>768px` & Mobile `<768px`)
Start the production/dev server and verify in a real headless browser:
1. **First-Time vs. Returning Visit**: Row 0 Intro renders on first visit only; reload skips Row 0 and lands on **Today's Topic** with zero inline swipe/thumbs tip banners.
2. **Deck Reading & Keep Reading**: Swipe horizontally through all slides; verify topic title, deck counter, dispute badge (where applicable), and existing `Wiki ↗` link on every slide; click **Keep reading** and verify additional chapters load smoothly.
3. **Related Topics & Saved Drawer**: Tap a Related Topic, verify **"← Back to feed"** returns to the originating row, toggle **Save**, reload, and open the **Saved** drawer to verify persistence and device-only notice.
4. **Retired Link & Layout Check**: Open `/?t=retired-test-id` and verify the friendly archived-topic landing card; inspect mobile (`390x844`) and desktop (`1440x900`) viewports for zero horizontal overflow, `>= 44px` tap targets, and clean typography.

---

## Verification & Exit Criteria
- [ ] `npm run archive:backfill` runs cleanly, reports safety rejection counts and total active archive size, and updates the JSON backup snapshot.
- [ ] All unit and integration tests pass (`npm test`).
- [ ] Typecheck (`npm run check` / `tsc`) and production build (`npm run build`) pass with zero errors.
- [ ] Live browser QA passes on both desktop and mobile viewports.