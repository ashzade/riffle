# Riffle

Infinite educational feed redirecting doomscrolling into frictionless, high-retention learning across history and science.

Riffle (package name `riffle`, repo `smartscroll`) is a full-stack TypeScript application:

- **Client:** React 19 + Vite + Tailwind CSS v4 SPA (`src/`)
- **Server:** Express 4 (`server.ts`) serving both the SPA and a JSON API
- **Storage:** PostgreSQL via Drizzle ORM (`src/db/`) + Firestore (reported-media sync) + JSON file pool (`data/`)
- **Content:** Wikipedia/Wikidata Commons + NASA APOD + pre-narrated + AI-curated harvests, resolved into fact-card decks with attributed media

## Quick start

```bash
# Node 22+ required
npm install              # or: bun install
cp .env.example .env     # fill in keys
npm run dev              # tsx server.ts (Vite middleware + API on :3000)
```

`package-lock.json` is the canonical lockfile for CI and reproducible installs. `bun.lock` is not used; if you prefer bun locally, run `bun install` and ignore the lockfile difference.

The server starts on `http://localhost:3000` (or `PORT`). Without `SQL_HOST` the DB layer no-ops — the app runs fully on the JSON content pool, and bookmarks/telemetry persistence are disabled (local dev).

## Scripts

| Script | Description |
|--------|-------------|
| `npm run dev` | Start dev server (`tsx server.ts`) |
| `npm run build` | Build client SPA to `dist/` (`vite build`) |
| `npm start` | Start server (`tsx server.ts`) |
| `npm run start:prod` | Production start (`NODE_ENV=production tsx server.ts`) |
| `npm run lint` | ESLint over the whole repo |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run check` | lint + typecheck |
| `npm test` | Run `tests/*.test.ts` with `node --test` |
| `npm run db:generate` | Generate Drizzle migration |
| `npm run db:migrate` | Apply Drizzle migrations |

See `package.json` for the full list (harvest/eval/backfill scripts under `scripts/`).

## Architecture

```
src/            React SPA + client services + db schema/client
  components/   Feed UI (FeedContainer, TopicRow, cards, menus)
  services/     Client-side feed/media/telemetry/bookmark logic
  utils/        Pure deck/pipeline/chunking logic (shared with server)
  config/       Feed config + env overrides
  db/           Drizzle schema, pool, noop fallback
server/         Express API + background harvesters + media cascade
  contentPool.ts    In-memory card pool (harvest, re-resolve, fact backfill)
  archiveStore.ts   Permanent Postgres archive (topics/cards/chapters)
  feedEngine.ts     Feed ranking/variety/dedup engine
  mediaGaps.ts      Demand-driven media gap fill
  mediaResolver.ts  Multi-source media cascade (Commons/NASA/YouTube/...)
  aiCurator.ts      Gemini-based snippet curation (optional)
  auth.ts           Device JWT mint/verify
  telemetryQueue.ts Batched telemetry flush to Postgres
server.ts       Express app + routes + boot orchestration
scripts/        One-off ops (backfill, dedupe, review, funnel reports)
tests/          node:test unit tests (content pipeline, feed, media)
drizzle/        Drizzle migrations
```

## API surface (summary)

Public: `POST /api/feed`, `GET /api/topics/:id/chapters`, `POST /api/media/resolve`, `POST /api/auth/device-handshake`, `POST /api/telemetry/{event,batch}`, `GET/POST/DELETE /api/bookmarks` (JWT-auth), `GET/POST /api/report`, `POST /api/media/signal`, `POST /api/media/failure`, `GET /api/proxy-image`, `GET /api/proxy-video`, `GET /api/wikimedia`, `GET /api/share/topic`, `GET /api/reported-media`, `GET /api/media/gaps`, `GET /api/media/coverage`.

Admin (require `ADMIN_API_KEY`): `POST /api/admin/chapters/hydrate`, `POST /api/media/gaps/run`, `POST /api/feed/refresh`, `POST /api/sourcing/review`.

Health: `GET /healthz` (liveness), `GET /readyz` (readiness).

## Environment variables

See `.env.example` for the full list. Key groups:

- **AI/content harvest:** `GEMINI_API_KEY`, `YOUTUBE_API_KEY`, `SMITHSONIAN_API_KEY`, `DPLA_API_KEY`, `OPENVERSE_*`, `PEXELS_API_KEY`, `EUROPEANA_API_KEY`, `RIJKSMUSEUM_API_KEY`
- **Feed rollout flags:** `FF_INTRO_CADENCE`, `FF_FRESH_FEED_CACHE`, `FF_POOLS_VARIETY_RESURFACING`, `FF_NEW_THUMBS_DOWN`, `FF_CONTEXTUAL_TIPS`, `FF_DISLIKE_REASON_PROMPT`
- **Postgres:** `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `SQL_SSL`, `SQL_SSL_CA`, `SQL_POOL_MAX`, `SQL_QUERY_TIMEOUT_MS`
- **Auth/admin:** `JWT_SECRET` (required in prod), `ADMIN_API_KEY` (required to call admin routes)
- **Observability:** `SENTRY_DSN`, `LOG_LEVEL`, `GIT_SHA`
- **Boot resilience:** `BOOT_STEP_TIMEOUT_MS`, `ARCHIVE_BOOT_TIMEOUT_MS`
- **Media cadences:** `POOL_REFRESH_INTERVAL_HOURS`, `PRE_NARRATED_REFRESH_HOURS`, `SOURCING_REFRESH_HOURS`, `MEDIA_UPGRADE_INTERVAL_HOURS`, `MEDIA_GAP_INTERVAL_MINUTES`, `MEDIA_POOL_SAFETY_SWEEP_HOURS`, `ARCHIVE_SNAPSHOT_INTERVAL_HOURS`

## Database

Postgres via Drizzle. Schema in `src/db/schema.ts`. Migrations in `drizzle/`.

```bash
npm run db:generate   # generate migration from schema diff
npm run db:migrate    # apply migrations
```

When `SQL_HOST` is unset the DB layer is replaced by a noop proxy — the app boots and serves the JSON pool, but bookmarks/telemetry/archive persistence are off. Set `SQL_HOST` (plus Supabase creds) for production.

## Testing

```bash
npm test              # node:test over tests/*.test.ts
npm run test:rules    # Firestore rules unit tests (requires emulator)
```

Unit tests cover the content pipeline, feed engine, and media resolution. HTTP route smoke tests and auth tests live alongside them.

## Deployment

A multi-stage `Dockerfile` builds the client and runs the server on a non-root user. `render.yaml` is provided for Render blue-green deploys. The server exposes `/healthz` (liveness) and `/readyz` (readiness) for orchestrator probes and drains in-flight work on `SIGTERM`.

## License

See [LICENSE](LICENSE).