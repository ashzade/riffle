# Riffle

Riffle is a full-stack TypeScript application: a React + Vite single-page app
served by an Express API, backed by PostgreSQL (via Drizzle ORM) with
with the reported-media blocklist in Postgres too (local JSON fallback
`data/reportedMedia.json` — see `server/reportedMediaStore.ts`) and JSON-file
pools as a local fallback.

- **Client:** React 19, Vite 8, Tailwind v4, `src/`
- **Server:** Express 4 + `tsx`, `server.ts` + `server/`
- **Data:** PostgreSQL via Drizzle (`src/db/`), JSON file pools
- **Observability:** pino logging, optional Sentry error tracking

## Prerequisites

- Node.js >= 22 (see `package.json` `engines`)
- npm (this repo commits `package-lock.json`)
- A PostgreSQL database (Supabase or any Postgres); optional for local dev
- A Gemini API key for AI features

## Getting started

```bash
npm install
cp .env.example .env   # then fill in the values you need
npm run dev            # Vite middleware + tsx server (http://localhost:3000)
```

Without `SQL_HOST` set, the database layer disables itself and the app runs in
a local, file-backed mode (bookmarks and telemetry persistence no-op; feed and
media still work).

## Common scripts

| Script | Description |
| --- | --- |
| `npm run dev` | Run the API + Vite dev server with hot reload |
| `npm run build` | Build the client SPA into `dist/` |
| `npm run start:prod` | Run the server in production mode (`NODE_ENV=production`) |
| `npm run lint` | ESLint |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run check` | Lint + typecheck |
| `npm test` | Node test runner (`node --test` via `tsx`) |
| `npm run db:generate` | Generate Drizzle migrations from `src/db/schema.ts` |
| `npm run db:migrate` | Apply migrations |

Additional operational scripts (archive backfill, dedupe, sourcing review,
media reports, chunking report, etc.) are listed in `package.json`.

## Environment variables

See [`.env.example`](./.env.example) for the full, documented list. Key GA
variables:

| Variable | Required | Purpose |
| --- | --- | --- |
| `JWT_SECRET` | Production | Signs anonymous device tokens. Generate with `openssl rand -hex 32`. Production boot fails fast if missing. |
| `ADMIN_API_KEY` | Admin routes | Bearer key for admin/curate/refresh endpoints. Unset → those endpoints fail closed (503). |
| `SQL_HOST` / `SQL_USER` / `SQL_PASSWORD` / `SQL_DB_NAME` | Production | PostgreSQL connection. |
| `SQL_SSL` / `SQL_SSL_CA` | Managed PG | TLS toggle + optional root CA bundle path (certificate verification is on by default when TLS is enabled). |
| `SENTRY_DSN` | Optional | Enables Sentry error reporting. |
| `LOG_LEVEL` / `GIT_SHA` | Optional | pino log level; release identifier reported to Sentry/logs. |
| `GEMINI_API_KEY` | AI features | Gemini API access for curation. |

## Architecture

```
src/                 React SPA + client services (feed, telemetry, bookmarks, share)
server.ts            Express app bootstrap (middleware, routes, static serving)
server/              API modules: auth, telemetry queue, analytics, media resolution,
                     archive store, ssrf guard, graceful shutdown, logging
src/db/              Drizzle schema, pool, and drizzle config
drizzle/             Generated migrations
scripts/             Operational/maintenance scripts
tests/               Node test runner suites
```

### Security & reliability (GA hardening)

- **Auth:** anonymous device JWTs (`server/auth.ts`, `server/authMiddleware.ts`);
  bookmarks are a private per-device resource keyed off the verified token.
  Admin routes require `ADMIN_API_KEY` (`server/adminMiddleware.ts`).
- **SSRF guard:** outbound media proxying is restricted to an allow-list of
  hosts with private-IP blocking (`server/ssrfGuard.ts`).
- **Hardening:** `helmet` headers, `compression`, and per-route
  `express-rate-limit` limiters.
- **Graceful shutdown:** SIGTERM/SIGINT flush telemetry + analytics, close the
  HTTP server and DB pool (`server/shutdown.ts`).
- **Health:** `GET /healthz` (liveness) and `GET /readyz` (readiness, checks DB).
- **Bounded memory:** capped queues/maps in telemetry, analytics, media gaps,
  and category caches so long-lived processes stay flat.

## API overview

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/api/feed` | — | Recommended feed batch |
| `POST` | `/api/auth/device-handshake` | — | Mint/refresh a device JWT |
| `GET` | `/api/bookmarks` | Device JWT | This device's saved topics |
| `POST` | `/api/bookmarks` | Device JWT | Save a topic |
| `DELETE` | `/api/bookmarks` | Device JWT | Remove a saved topic |
| `POST` | `/api/telemetry/batch` | — | Ingest telemetry events |
| `GET` | `/api/share/topic` | — | Resolve a shared `?t=` topic |
| `GET` | `/healthz`, `/readyz` | — | Liveness / readiness probes |

## Deployment

A multi-stage [`Dockerfile`](./Dockerfile) builds the client and runs the
server as a non-root user behind `dumb-init` (so SIGTERM reaches the shutdown
hooks). [`render.yaml`](./render.yaml) is a Render blueprint using
`/healthz` as the health check.

```bash
npm run deploy:check   # does the runtime image contain what the server graph imports?
docker build -t riffle .
docker run -p 8080:8080 --env-file .env riffle
```

### Why there is a deploy check

The runtime layer installs with `npm ci --omit=dev` and then copies a *named list* of paths out of
the builder, while `tsx` runs the TypeScript sources directly with no compile step. So two things
that are invisible in a `npm run dev` checkout are fatal in the image: a module-scope import of a
devDependency, and an imported file that the runtime stage never copied. Either one throws
`ERR_MODULE_NOT_FOUND` before `listen()`, the port never opens, `/healthz` never answers and the
deploy fails with nothing but a crash loop. Both happened, and `scripts/deploy-check.mjs` now walks
the real module graph from `server.ts` and checks it against the real `Dockerfile`; CI runs it as
`tests/deployImage.test.ts`.

### Environment

| variable | required | notes |
| --- | --- | --- |
| `JWT_SECRET` | **yes** in production | the process exits without it — device tokens are signed with it |
| `PORT` | yes | `render.yaml` sets 8080, matching `EXPOSE` |
| `SQL_HOST` / `SQL_USER` / `SQL_PASSWORD` / `SQL_DB_NAME` | no | unset ⇒ in-memory mode, the app runs on the JSON pool |
| `SQL_SSL` / `SQL_SSL_CA` | with the above | Supabase's pooler is signed by its own root CA, which no OS trust store contains. Without the CA file, every connection fails `SELF_SIGNED_CERT_IN_CHAIN` and `/readyz` reports `db: down` — `SQL_SSL=false` is *not* the fix, the pooler requires TLS |
| `ADMIN_API_KEY` | for admin routes | `/api/topics/curate` (manual operator use) and the four read-only status views: `/api/media/gaps`, `/api/media/coverage`, `/api/telemetry/metrics`, `/api/feed/review-queue` |
| `GEMINI_API_KEY` | for AI curation | unset ⇒ deterministic pipeline only |
| `BOOT_STEP_TIMEOUT_MS` | no | per-step cap before `listen()`; default 45000 |

Two things to know before real traffic:

- **Cold disk is the normal case.** Render's filesystem is ephemeral, so every deploy starts with an
  empty `DATA_DIR`, and seeding the 9 built-in topics measured **37.5s** before `listen()` (warm:
  0.15s). `GET /healthz` answers as soon as the port is open; nothing else is probed.
- **Rate limits key off `req.ip` and `trust proxy` is not set.** Behind Render's load balancer that
  can mean every visitor shares one bucket. Set it (and a matching key generator) deliberately —
  enabling it blindly lets a client spoof `X-Forwarded-For` to escape the limits in
  `server/rateLimit.ts`.

## License

[MIT](./LICENSE) © Ash Zade