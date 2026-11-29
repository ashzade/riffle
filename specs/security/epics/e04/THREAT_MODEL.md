# Threat model — media proxy and device auth (e04s02)

Reviewed 2026-11-29 against `main` @ `81c139e`. Every claim cites `file:line` or states that the code is
absent. Findings are graded in `specs/tech-architecture/SECURITY_PLAN_LATEST.md`.

## Trust boundaries

| Boundary | Crossing input | Guard |
|---|---|---|
| Browser → `GET /api/proxy-image` (`server.ts:614`) | `?url=` → `decodeURIComponent` → server-side fetch | `proxyLimiter` (`server.ts:529`), `assertPublicMediaUrl` (`:628`) |
| Browser → `GET /api/proxy-video` (`server.ts:880`) | same shape | `assertPublicMediaUrl` (`:891`) |
| Browser → Wikimedia media proxy (`server.ts:~1020`) | `?url=` → `new URL` | name-only `WIKIMEDIA_ALLOWED_HOSTS` check (`:1030`) |
| Browser → `POST /api/auth/device-handshake` (`server.ts:1259`) | JSON body | `writeLimiter`; mints JWT (`server/auth.ts:30-33`) |
| Admin routes (`server.ts:756`, `:771`) | bearer token | `requireAdminAuth` (`server.ts:118`) |

## What the SSRF guard proves, and what it does not

`server/ssrfGuard.ts`:

- scheme must be `http:`/`https:` (`:65-67`);
- hostname must be in `MEDIA_PROXY_ALLOWED_HOSTS` (`:69-72`, a hard-coded `Set` at `:5-15` — not env-driven,
  so the review cannot widen or narrow it by configuration);
- every `dnsLookup` answer must be non-private (`:75-78`); `isPrivateIp`/`isPrivateIpv4` cover `0/8`, `127/8`,
  `10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `100.64/10`, `>=224` multicast, `::1`, `fc/fd` ULA,
  `fe8/fe9/fea/feb` link-local, and v4-mapped (`:17-40`).

It does **not** prove:

- **SEC-01 (high, fixed).** Nothing set a redirect policy. `grep -n redirect server.ts server/ssrfGuard.ts`
  returned no matches, so `fetch` used its default `redirect: 'follow'`: an allowlisted host answering
  `302 → http://169.254.169.254/latest/meta-data/` was fetched with the guard never re-running. One request
  from a trusted name to an untrusted address.
- **SEC-02 (medium, fixed with SEC-01).** The guard returns a normalized `URL` (`parsedUrl`) which the routes
  discarded; the cache key and the fetch both used the raw `decodedUrl` (`server.ts:638`, `:652`). Any parse
  divergence between `new URL()` and undici's input handling was a bypass surface. Per-hop validation of the
  URL actually fetched closes it.
- **SEC-03 (medium, fixed).** The Wikimedia route checked the hostname against its own allowlist but never
  resolved it, so a DNS record pointing at a private address passed; it also followed redirects.
- **SEC-04 (low, logged, not fixed).** Resolution happens twice — guard `dnsLookup` (`ssrfGuard.ts:75`) and the
  later `fetch` — a time-of-check/time-of-use window: a rebinding record can pass the check and resolve private
  at fetch time. Closing it needs pinned-IP fetching (custom `lookup`/connector), which is a refactor, not a
  review fix. Logged as `BUG-2026-11-29T04-00-00Z`.
- **SEC-05 (low, documented).** On DNS failure the guard swallows the error and returns `ok: true`
  (`ssrfGuard.ts:79-81`). The allowlist still binds, so this is defence-in-depth erosion, not a bypass.

- **SEC-07 (medium, fixed by CI).** `isPrivateIp` handed IPv6 text to `isPrivateIpv4`, whose first line
  returns `true` for anything that is not a dotted quad. Every global unicast address was therefore classified
  private, so on a runner with AAAA resolution the guard refused allowlisted CDNs with
  `Host resolves to private IP`. Fail-closed, not a bypass — but it meant the guard's real coverage was
  narrower than reading the code suggested, and it broke media on IPv6-capable networks.

## Device handshake and admin auth

`server/auth.ts:30-33` sets `expiresIn: '30d'`, issuer `riffle`, audience `riffle-device`. The story capsule's
`why` claimed a **365-day** token; that is wrong, and the capsule was corrected rather than the code, because a
threat model that starts from the wrong lifetime argues about the wrong risk.

A stolen device token can call every route that accepts an anonymous device JWT — feed reads and telemetry
writes — for 30 days, with no revocation path: the codebase has no token blacklist, no per-device session row,
and nothing that rotates the secret. It cannot reach admin routes: those go through `requireAdminAuth`
(`server.ts:118`, used at `:756`, `:771`), a separate secret check.

The 30-day lifetime is a **product decision, not a defect** — it is what lets an anonymous install keep its
state across app restarts. It is recorded here so the next reviewer does not re-litigate it, and SEC-06 is
logged as an accepted risk with its mitigation (keep admin surfaces on a distinct secret).
