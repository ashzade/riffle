# Riffle V1 Evolution — Sequential Implementation Index

This plan breaks the **Riffle V1 Evolution Blueprint** into **6 sequential, context-sized phases**. Execute them in order; each phase leaves the codebase passing typechecks, unit tests, and build verification before moving to the next.

---

## Global Guardrails (Apply Across All Phases)

1. **Source Links Stay in Place**: Preserve existing `Wiki ↗` / `sourceLabel ↗` buttons in their exact current UI positions across Hook, Fact, and Summary cards. Never count source clicks (`WIKI_CLICK`, `CITATION_CLICK`, `SOURCE_CLICK`) toward quality ranking, engagement velocity, or Depth Conversion Rate (DCR).
2. **Strict Content Safety**: Zero topics categorized as **violence, atrocity, or death** (no content-note exceptions). Zero **biographies of living people**.
3. **No Revision Provenance**: Do not capture, store, or display source article revision IDs.
4. **No Forced Fallback Images**: Only render media on a card when it is verified and genuinely specific to that card/fact. Otherwise, render the high-contrast editorial **Text Card**.
5. **Authentic Editorial Aesthetic**: Preserve Riffle's archival paper palette (`#F7F5EE`), Forest Ink (`#10231A`), Riffle Green (`#1F7A4D`), and Outfit / DM Sans / JetBrains Mono typography. Keep mobile touch targets `>= 44x44px` and top/bottom chrome `< 15%` viewport height.

---

## Execution Sequence

| Order | File | Focus Area | Primary Touchpoints |
| :--- | :--- | :--- | :--- |
| **1** | `phase-1-database-and-archive-store.md` | PostgreSQL permanent storage, schema extensions, JSON backup & non-evicting archive layer | `shared/schema.ts`, Drizzle migrations, storage repository, `dailyFeatures`, retired-topic handling |
| **2** | `phase-2-ingestion-narrative-and-safety.md` | Strict safety filters, narrative ordering (`5–8` cards), chapter extraction, CMA/NASA sources & dispute labels | Ingestion workers, Wikipedia/CMA/NASA parsers, media verifier, backfill script (`1,000+` target) |
| **3** | `phase-3-feed-ranking-and-telemetry.md` | Dwell-weighted ranking, decoupling source clicks, Today's Topic pinning, new-since-last-visit & V1 funnel telemetry | Feed API, ranker/scorer, variety guard, share metadata & retired-topic API, telemetry endpoints |
| **4** | `phase-4-reader-ui-and-keep-reading.md` | First-visit-only Row 0 intro, removal of tip nags, narrative card headers, multi-chapter **Keep reading**, retired landing card | Feed container, Intro card, Topic deck & slide cards, Chapter pagination UI, Retired landing UI |
| **5** | `phase-5-rabbit-hole-and-device-bookmarks.md` | `3–5` Related Topics trail with **Back to feed**, optimistic **Save** toggle & device-only Saved drawer | End-of-deck card, navigation trail stack, Bookmark button, Saved drawer, `localStorage` + `/api/bookmarks` |
| **6** | `phase-6-backfill-verification-and-qa.md` | Idempotent `1,000+` archive backfill, unit/integration test suite, and live browser QA verification | Seed/backfill CLI, unit tests, E2E verification across desktop (`>768px`) & mobile (`<768px`) |
| **7** | `phase_7_launch_archive_scale_and_ops.md` | Durable same-title dedupe across concurrent harvesters, archive health report, sustained scale to the `1,000+` floor, typecheck debt cleared | `server/archiveDedupe.ts`, refresh hooks, `archive:stats` / `archive:dedupe` CLIs, backfill runs |