# Vendored: @openverse/api-client (official Openverse JS client)

Source: https://git.sr.ht/~sara/openverse-api-client (MIT license), the dist
of npm `@openverse/api-client@0.0.1-a1` (`client.mjs`, `types.mjs` + their
`.d.ts` declarations), copied in and renamed `.mjs` → `.js`.

Why vendored instead of the npm dependency: the published package's
ESM build uses extensionless relative imports (`import ... from "./client"`),
which Node's ESM loader rejects (only `client.mjs` exists, no `client.js`).
Both the `.mjs` and `.cjs` builds are broken for direct Node consumption.

Patches applied vs the published dist (in `client.js`):
1. Relative import in `client.js` re-extended to `./types.js` (ESM fix).
2. Form POSTs use a `URLSearchParams` string instead of `FormData`. fetch()
   keeps the explicit `application/x-www-form-urlencoded` content-type when
   the body is FormData (no multipart boundary is added), so the server
   can't parse the fields and the token endpoint replies
   `unsupported_grant_type`. (Matches the official docs' curl example, which
   sends a urlencoded string.)
3. `refreshApiToken` checks `meta.status >= 400` before accepting the token
   response; without it a 4xx error body is stored as the "token" and
   requests go out as `Authorization: Bearer undefined` (401).
4. `getAuthHeaders` only appends the Authorization header when a token is
   actually present, so a failed refresh degrades to anonymous instead of
   sending `Bearer undefined`.

Everything else is byte-identical to the published dist. Re-sync by
re-copying from a future fixed release and re-applying patches 2–4.
Used by `server/mediaSources/openverse.ts` for authenticated Openverse
requests (OAuth client-credentials → Bearer token, auto-refresh; the token
endpoint must be on api.openverse.org — see the baseUrl pin there).
