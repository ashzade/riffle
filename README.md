# Riffle

Riffle is a full-stack TypeScript application: a React + Vite single-page app
served by an Express API, backed by PostgreSQL (via Drizzle ORM) with
Firestore for the reported-media blocklist and JSON-file pools as a local
fallback.

- **Client:** React 19, Vite 8, Tailwind v4, `src/`
- **Server:** Express 4 + `tsx`, `server.ts` + `server/`
- **Data:** PostgreSQL via Drizzle (`src/db/`), Firestore, JSON file pools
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
| `POST` | `/api/feed/refresh` | Admin | Refresh the feed |
| `POST` | `/api/admin/chapters/hydrate` | Admin | Backfill chapter media |
| `GET` | `/healthz`, `/readyz` | — | Liveness / readiness probes |

## Deployment

A multi-stage [`Dockerfile`](./Dockerfile) builds the client and runs the
server as a non-root user behind `dumb-init` (so SIGTERM reaches the shutdown
hooks). [`render.yaml`](./render.yaml) is a Render blueprint using
`/healthz` as the health check.

```bash
docker build -t riffle .
docker run -p 8080:8080 --env-file .env riffle
```

## License

[MIT](./LICENSE) © Ash Zade