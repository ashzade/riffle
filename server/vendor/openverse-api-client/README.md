# Vendored: @openverse/api-client (official Openverse JS client)

Source: https://git.sr.ht/~sara/openverse-api-client (MIT license), the dist
of npm `@openverse/api-client@0.0.1-a1` (`client.mjs`, `types.mjs` + their
`.d.ts` declarations), copied in and renamed `.mjs` → `.js`.

**Why vendored instead of the npm dependency:** the published package's
ESM build uses extensionless relative imports (`import ... from "./client"`),
which Node's ESM loader rejects (only `client.mjs` exists, no `client.js`).
Both the `.mjs` and `.cjs` builds are broken for direct Node consumption.
The only change made here is adding `.js` extensions to the relative import
in `client.js`; the code is otherwise byte-identical to the published dist.

Re-sync by re-copying from a future fixed release and re-adding the
extensions. Used by `server/mediaSources/openverse.ts` for authenticated
Openverse requests (OAuth client-credentials → Bearer token, auto-refresh).
