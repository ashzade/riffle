import type { Request } from 'express';

/**
 * Rate-limit policy, kept out of `server.ts` so it can be read and tested on its own.
 *
 * The limiters exist to protect endpoints that cost something: a Gemini call, a Wikidata round
 * trip, a feed ranking pass. What they must not protect is a page load, because in development a
 * page load *is* a hundred requests — Vite's middleware mode serves every source module, every
 * dependency chunk and every source map through the same Express app, and a limiter mounted with
 * `app.use()` counts all of them against one IP.
 *
 * That is how "Too many requests, please try again later." appeared in a browser at
 * `localhost:3000` with nothing unusual going on: the second reload of one page exceeded the
 * global 100-per-minute and the response was the HTML document itself, rendered as plain text.
 */

/** Vite's own dev endpoints: the client, the transform graph, HMR pings, inline deps. */
const DEV_MODULE_REQUEST = /^(?:\/@|\/__vite|\/src\/|\/node_modules\/)/;

/** Files a browser fetches to draw a page, as opposed to data it asks for. */
const ASSET_REQUEST = /\.(?:js|mjs|cjs|css|map|svg|png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|json|txt|ts|tsx|jsx|wasm|html?)$/i;

/**
 * True when this request is part of *drawing* the app rather than asking it for something.
 *
 * `/api/*` is never skipped — that is the traffic the limits were written for. In production the
 * bundle is a handful of hashed files, so assets are skipped by extension and the HTML document
 * still counts; in development the module graph is the whole budget, so Vite's paths are skipped
 * by name as well. `GET /` is limited in both, which is what a flood actually hits.
 */
export function isPageLoadRequest(req: Pick<Request, 'path'>, nodeEnv: string | undefined = process.env.NODE_ENV): boolean {
  const path = req.path || '/';
  if (path.startsWith('/api/')) return false;
  if (ASSET_REQUEST.test(path)) return true;
  return nodeEnv !== 'production' && DEV_MODULE_REQUEST.test(path);
}

/** The body a limited request gets: the same sentence the library sends, plus which limit it was. */
export function limitMessage(scope: string, max: number, windowMs: number): string {
  const minutes = Math.round(windowMs / 60_000) || 1;
  return `Too many requests, please try again later. (${scope}: ${max} per ${minutes} min)`;
}

/**
 * One budget per kind of cost, and the number is that cost per minute from one client.
 *
 * The mistake this table exists to prevent is sharing a bucket between things that cost
 * different amounts. `/api/wikimedia` (a proxied Wikipedia call, issued dozens of times by one
 * discovery pass), `/api/feed` (one ranking pass), `/api/media/resolve` (one call per card with an
 * empty slot) and `/api/topics/:id/chapters` (one call per page a *reader* turns) all used to sit
 * in a single 30-per-minute bucket — so reading two decks, or letting the client discover topics
 * once, spent the feed's budget and the next `/api/feed` answered 429. That is how a reader loses
 * topics while nothing is broken.
 *
 * `global` is a flood guard, not a feature budget: it has to sit above the loudest minute a real
 * browser can make (a discovery pass is roughly 60 proxy calls, 20 media resolves, 6 eligibility
 * batches and a handful of telemetry flushes — call it a hundred) so that a legitimate session
 * cannot reach it. A script can exceed it in seconds, which is the point.
 *
 * Every limit here is per client IP per minute, and `/api/*` is the only thing counted.
 */
export const LIMIT_POLICIES = {
  /** Anything else: sized to a whole discovery pass, not to one page. */
  global: { max: 400, windowMs: 60_000 },
  /** One ranking pass. A reader refreshes a few times a minute at most. */
  feed: { max: 30, windowMs: 60_000 },
  /** Pool reads: chapters paging, a shared topic, a curated deck. Reading is not abuse. */
  read: { max: 180, windowMs: 60_000 },
  /** Media resolution: a cache hit most of the time, an upstream fan-out on a miss. */
  media: { max: 90, windowMs: 60_000 },
  /** Our proxy to Wikimedia. Wikimedia asks callers to identify themselves and throttle; this is the throttle. */
  wikimedia: { max: 120, windowMs: 60_000 },
  /** The living-person gate, in batches of ≤25 titles with signal hydration. */
  eligibility: { max: 30, windowMs: 60_000 },
  /** Proxying media bytes for the img/video tags the client cannot fetch itself. */
  proxy: { max: 60, windowMs: 60_000 },
  /** Fire-and-forget client telemetry: events, batches, DCR pings. */
  telemetry: { max: 200, windowMs: 60_000 },
  /** Anything that writes: bookmarks, reports, the device handshake. */
  write: { max: 10, windowMs: 60_000 },
  /** Admin actions, which are typed by a human. */
  admin: { max: 5, windowMs: 60_000 },
} as const;

export type LimitScope = keyof typeof LIMIT_POLICIES;

/**
 * Resolve Express's `trust proxy` setting so `req.ip` and `express-rate-limit`
 * work accurately behind a reverse proxy (Cloud Run, Render, AI Studio preview)
 * without triggering `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR` or
 * `ERR_ERL_PERMISSIVE_TRUST_PROXY`.
 *
 * Defaults to `1` (trust the immediate proxy hop). Honors explicit `TRUST_PROXY`
 * overrides (`0`, `1`, `2`, `false`, or CIDR/subnet keywords like `loopback`).
 */
export function resolveTrustProxy(raw: string | undefined = process.env.TRUST_PROXY): number | boolean | string {
  const trimmed = raw?.trim();
  if (!trimmed) return 1;
  const lower = trimmed.toLowerCase();
  if (lower === 'false') return false;
  if (lower === 'true') return 1;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

