# syntax=docker/dockerfile:1

# ── Build stage: install deps, build client SPA ────────────────────────────
FROM node:22-alpine AS builder

WORKDIR /app

# Install dependencies first (layer cache)
COPY package.json package-lock.json ./
RUN npm ci

# Copy source and build the client bundle
COPY . .
RUN npm run build

# ── Runtime stage: non-root, minimal ───────────────────────────────────────
FROM node:22-alpine AS runtime

WORKDIR /app

# dumb-init for signal forwarding (graceful shutdown)
RUN apk add --no-cache dumb-init

# Copy built artifacts + runtime deps
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/server ./server
COPY --from=builder /app/src ./src
COPY --from=builder /app/tsconfig.json ./tsconfig.json
COPY --from=builder /app/drizzle ./drizzle

# Non-root user
RUN addgroup -S riffle && adduser -S riffle -G riffle
USER riffle

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

# dumb-init handles SIGTERM → graceful shutdown path in server.ts
ENTRYPOINT ["dumb-init", "--"]
CMD ["npm", "run", "start:prod"]