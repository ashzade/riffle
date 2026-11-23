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
