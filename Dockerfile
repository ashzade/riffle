# syntax=docker/dockerfile:1

# ── Builder: install all deps and produce the client bundle ───────────────
FROM node:22-alpine AS builder
WORKDIR /app

# Install dependencies against the committed npm lockfile for reproducible
# builds. Dev deps are needed here for `vite build`.
COPY package.json package-lock.json ./
RUN npm ci

# Copy sources and build the Vite SPA into /app/dist.
COPY . .
RUN npm run build

# ── Runtime: minimal image that runs the Express + tsx server ─────────────
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

# dumb-init gives proper PID-1 signal handling so SIGTERM reaches the
# graceful-shutdown hooks in server/shutdown.ts.
RUN apk add --no-cache dumb-init

# Runtime deps only. `tsx` ships in dependencies so the TypeScript server can
# run directly without a compile step.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# App code + the built client bundle from the builder stage.
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server ./server
COPY --from=builder /app/src ./src
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/tsconfig.json ./tsconfig.json

# The server module graph reaches this repo-root file: server code imports
# src/services/mediaSuppression.ts, which imports src/firebase.ts, which does a static
# `import firebaseConfig from '../firebase-applet-config.json'`. tsx resolves JSON imports from
# disk at load time, so without this line the container dies with ERR_MODULE_NOT_FOUND before it
# listens. `npm run deploy:check` fails if anything else in the graph reaches for a file the image
# does not copy.
COPY --from=builder /app/firebase-applet-config.json ./firebase-applet-config.json

# Supabase root + intermediate CA bundle. Read at runtime by src/db/index.ts when
# SQL_SSL_CA is set; without it every Postgres connection fails SELF_SIGNED_CERT_IN_CHAIN
# because the Supabase pooler is signed by a CA no OS trust store contains.
COPY --from=builder /app/certs ./certs

# Run as an unprivileged user.
RUN addgroup -S app && adduser -S app -G app && chown -R app:app /app
USER app

EXPOSE 8080
ENV PORT=8080

ENTRYPOINT ["dumb-init", "--"]
CMD ["npm", "run", "start:prod"]