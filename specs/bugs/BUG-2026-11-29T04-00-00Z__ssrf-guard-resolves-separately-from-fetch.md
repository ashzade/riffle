# BUG-2026-11-29T04-00-00Z — the SSRF guard resolves separately from the fetch it protects

**Story:** e04s02 — found during the security review of the media proxy. · **severity:** low · **status:** open (logged, not fixed)
**Status:** open
**anchors:** `server/ssrfGuard.ts:75` (guard's `dnsLookup`), `server/ssrfGuard.ts:79-81` (DNS failure → `ok: true`)

## Summary

`fetchGuardedChain` closes SEC-01/02/03 by validating every hop, but validation and use are still two separate
resolutions. The guard asks `dns.lookup(hostname, { all: true })` and rejects private answers; the later `fetch`
resolves the name again through undici. Between those two lookups an attacker who controls DNS for a name can
serve a public answer, pass the guard, then a private answer for the fetch (classic DNS rebinding).

A second, smaller gap in the same function: when `dnsLookup` throws, the `catch` returns `ok: true` so the
upstream error surfaces to the user. The allowlist still binds, so this is not a bypass — but it silently
downgrades the guard to name-only checking whenever the resolver is flaky.

## Why it was logged rather than fixed here

Both fixes need the fetch to use the *resolved* address — a custom `lookup`/connector (undici `Agent` with a
pinned dispatcher, or `http.request` with `lookup` overridden) — plus `Host` header preservation and SNI handling
for HTTPS. That is a refactor of how three routes fetch, not a review fix, and the epic's constraint is that this
story records findings rather than turning into a networking rewrite.

## Reproduction plan for the fix

1. Unit: inject a resolver that returns public-then-private for the same name; assert the fetch is refused.
2. Unit: resolver throws; assert the current `ok: true` and decide the fail-closed trade-off explicitly in the
   commit message, since fail-closed means a flaky resolver breaks every media card.
3. Integration: extend `tests/ssrfGuard.test.ts` (which already injects `fetchOnce`) so the pinned-address path is
   asserted without a socket.

## Fix

Not yet. `tests/ssrfGuard.test.ts` was added by this review and is the harness to extend.
