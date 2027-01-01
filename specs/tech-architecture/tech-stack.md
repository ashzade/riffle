# Project Context — Riffle Tech Stack

Derived by `map-codebase` on 2026-11-25 from a cold scan of HEAD (`be40096`). This file is long-term memory; refresh after significant changes.

## Stack

- **Language:** TypeScript everywhere except the deck pipeline (Python 3, `riffle-pipeline/`, `riffle-deck-pipeline` 0.1.0).
- **Frontend:** React 19 + Vite + Tailwind v4 SPA (`src/`); served by the same Express process in dev/prod (`npm run dev` → `tsx server.ts`, port 3000).
- **Server:** Express (`server.ts` entry, 1751 LOC) + tsx runtime; 35 routes under `/api/*`.
- **Data:** dual-mode persistence — Supabase Postgres via Drizzle (`src/db/`, CA-pinned TLS via `certs/supabase-ca-certificate.crt`) when `SQL_HOST` is set; JSON file pools under `data/` (14 files: `contentPool.json`, `mediaIndex.json`, quotas…) otherwise.
- **Auth:** anonymous device JWT (`jsonwebtoken`, 365-day, `server/auth.ts` + `authMiddleware.ts`); Firebase used for the Firestore reported-content blocklist.
- **AI:** `@google/genai` (`server/aiCurator.ts`, `aiModels.ts`) — re-rank/label only, grounding-gated; Gemini 429 handled as terminal (`bb142b9`).
- **Observability:** pino structured logs (`server/logger.ts`, `LOG_DIR`), child loggers; optional Sentry (env-gated `SENTRY_DSN`); telemetry endpoints (`/api/telemetry/*`, DCR north star).
- **Media:** SSRF-guarded proxy (`/api/proxy-image`, `/api/proxy-video`, `server/ssrfGuard.ts` blocks private IPv4/IPv6-mapped), quota ledgers (`data/*Quota.json`), failure + report logs, cascade replacement.

## Architecture

- Flow: harvest (`fetchWiki`) → curation/eligibility (`aiCurator`, `eligibility.ts`) → deck pool (Postgres/JSON, `contentPool.ts`, `deckPipeline/`) → feed engine (`feedEngine.ts`, ranking; zero dwell-time weight by ethics rule) → `POST /api/feed` → client `App.tsx` → `FeedContainer` (snap rows, keyboard nav ←→↑↓/j/k) → card components (`NarrativeHookCard`, `StatementTwistCard`, `SummaryCard`, `IntroCard`) → `RiffleMediaViewer`.
- Signals return path: `POST /api/media/signal`, `/api/metrics/event`, `/api/report` → suppression + replacement cascade.
- `server/` is layered by module (~40 files: routes in server.ts, domain logic in modules); client state is React-local in components/services — no global state library.
- Graceful shutdown: SIGTERM/SIGINT handlers (`server/shutdown.ts`); `unhandledRejection`/`uncaughtException` logged (`server.ts:137-140`).

## Conventions (Observed)

- **Error handling:** per-route try/catch that bubbles to inline handlers; process-level last-resort logging; no global Express error middleware.
- **API shapes:** JSON camelCase; envelope is **inconsistent** — `{ success }` (8), `{ ok }` (5), `{ status }` (3) coexist in `server.ts`.
- **Type safety:** `strict: true`, `noImplicitReturns`; 70 `: any` occurrences (≈small minority; watch test + legacy client code); `noUnusedLocals: false`.
- **Rate limiting:** central scopes in `server/rateLimit.ts` (global 400/min, feed 30/min, media 90/min…) — add new endpoints to this table.
- **Logging:** structured JSON via pino; never log secrets/tokens.
- **Tests:** node:test via tsx, 40 files in `tests/`, isolated `DATA_DIR`/`LOG_DIR` under `/tmp`; hand-rolled mocks/stubs; headless verification via playwright-core scripts.
- **Exports:** named exports only; functional React components.

## Signals / Active Considerations

- **Hotspots:** `server.ts` (1751 LOC — route table should migrate into per-domain routers), `App.tsx` (1429 LOC — feed orchestration + state), `FeedContainer.tsx` (1004 LOC).
- **Consistency gap:** response envelope drift (`success`/`ok`/`status`) — worth one ADR + slow migration for the client contract.
- **Dual-mode persistence** (Postgres vs JSON pool) is a test fixture asset but doubles data-path surface; keep new stores behind `server/paths.ts` helpers.
- **Environment traps (learned this session):** TLS interception hangs media-proxy fetches in dev sandboxes; Supabase CA resolution prefers bundled cert + system roots (`f193cf9`, `d8853ae`).
- **External pipeline boundary:** `riffle-pipeline` (Python) writes decks the Node server reads — cross-language data contract; `deck:e2e` smoke exists but contract validation (`validate-contracts`) is thin.
- **No DESIGN.md yet** — visual system is open to change per PRODUCT.md; extract one before beta design work.
- **Accessibility posture undefined** (PRODUCT.md "Undecided") — reduced-motion + keyboard care exist ad hoc; needs an explicit commitment before public beta.
- **Brand:** "Riffle" binding; "smartscroll" is the retired directory name only.

## Changelog

- 2027-01-01 — Upstream call metrics (`perf/upstream-metrics`): in-memory per-day counters (7-day retention) instrumented at the `fetchWikimedia`, Gemini `generateJson`, and media `runAdapter` funnels, exposed counts-only on `/healthz` (`upstream` key) so hosting cost can be measured before further tuning.
- 2027-01-01 — Background cadence round 2 (`perf/background-cadence-2`): media-gap scheduled tick is demand-gated (empty queue only re-sweeps every `MEDIA_GAP_SWEEP_INTERVAL_HOURS`, default 8h); `fetchWikipediaCard` results cached in memory for `WIKI_CARD_CACHE_TTL_MS` (default 6h, successes only); pre-narrated/sourcing/weak-media/fact-backfill coalesced onto one `BACKGROUND_REFRESH_HOURS` (default 12h) tick; trend-aggregator interval env-configurable (`TREND_AGGREGATOR_INTERVAL_HOURS`, Render 24h — pageviews/featured TTL is 24h); CI browser+a11y steps run only on pushes to `main`. Live-edit boost stays live-only (1h window).
- 2027-01-01 — External-API / hosting-cost audit (`perf/background-api-cadence`): client `wikimediaFetch` is now proxy-only (no direct client→Wikipedia fallback, which split Wikimedia traffic across two IPs); scheduled pool refresh skips while `POOL_REFRESH_MIN_CARDS` (default 100) cards are in pool; boot backfill/hydration passes staggered to 4–5 min; media-resolver stage 2/3 adapter timeouts 15 s → 8 s. Render defaults raised: pool refresh 24 h → 72 h, media-gap 15 → 60 min, pre-narrated/sourcing/weak-media upgrade 6 h → 12 h.
